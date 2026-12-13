// 規則式自由文字解析：只靠關鍵字與正則，不是生成式 AI，也不呼叫任何外部服務。
import type { BudgetMode, StoreType } from '../types'

export interface ParseResult {
  reset: boolean
  budgetNone: boolean
  budgetAmount: number | null
  budgetMode: BudgetMode | null
  switchMode: BudgetMode | null // 只說「改成總預算／每人預算」
  partySize: number | null
  typeAnyMeal: boolean // 餐點不限（預設只含可作一餐者）
  typeAll: boolean // 全部類型都可以
  dishKinds: string[]
  cuisines: string[]
  storeTypes: StoreType[]
  vegetarian: boolean
  keywords: string[]
  excludeKeywords: string[]
  openOnly: boolean | null
  occasion: 'afternoon_tea' | 'late_night' | null
  diningMinutes: number | null
  multiCue: boolean // 有多人線索（我們、一起…）
  recognized: boolean
}

const CN: Record<string, number> = { 零: 0, 〇: 0, 一: 1, 二: 2, 兩: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 }
/** 中文或阿拉伯數字（1～99）轉數字。 */
export function toNum(s: string): number | null {
  if (/^\d+$/.test(s)) return Number(s)
  if (s === '十') return 10
  if (s.startsWith('十')) return 10 + (CN[s[1]] ?? 0)
  if (s.length === 2 && s[1] === '十') return (CN[s[0]] ?? 0) * 10
  if (s.length === 3 && s[1] === '十') return (CN[s[0]] ?? 0) * 10 + (CN[s[2]] ?? 0)
  if (s.length === 1 && s in CN) return CN[s]
  return null
}

const KIND_RX: Array<[string, RegExp]> = [
  ['飯類', /飯|便當|丼|拌飯/], ['麵類', /麵|河粉|米粉/], ['水餃', /水餃|餃子|煎餃/], ['火鍋', /火鍋|鍋物|小鍋|鍋/],
  ['漢堡', /漢堡/], ['吐司', /吐司|三明治/], ['炸物', /炸物|炸雞|鹹酥雞|雞排|薯條/], ['滷味', /滷味/], ['湯品', /湯/],
  ['飲料', /飲料|喝|茶|咖啡|奶茶|豆漿/], ['甜點', /甜點|蛋糕|布丁|甜食/],
]
const CUISINE_RX: Array<[string, RegExp]> = [
  ['台式', /台式|台灣|臺式/], ['中式', /中式/], ['日式', /日式|日本|日系/], ['韓式', /韓式|韓國/], ['泰式', /泰式|泰國/], ['越式', /越式|越南/], ['西式', /西式|美式|義式|歐美/],
]
const VOCAB_ALL = [...KIND_RX, ...CUISINE_RX].map(([, rx]) => rx)

function parseTime(text: string, isLate: boolean): number | null {
  const m = text.match(/(凌晨|半夜|晚上|夜裡|下午|今晚|傍晚)?\s*(\d{1,2}|[一二兩三四五六七八九十]{1,3})\s*(?:[:：點点时時])\s*(\d{1,2})?/)
  if (!m) return null
  const h0 = toNum(m[2])
  if (h0 === null || h0 > 24) return null
  let h = h0 % 24
  const min = m[3] ? Number(m[3]) : 0
  if ((m[1] === '晚上' || m[1] === '夜裡' || m[1] === '下午' || m[1] === '今晚' || m[1] === '傍晚') && h < 12) h += 12
  else if (!m[1] && isLate && h >= 6 && h < 12) h += 12
  return h * 60 + min
}

export function parseText(raw: string): ParseResult {
  const t = raw.trim()
  const r: ParseResult = {
    reset: false, budgetNone: false, budgetAmount: null, budgetMode: null, switchMode: null, partySize: null,
    typeAnyMeal: false, typeAll: false, dishKinds: [], cuisines: [], storeTypes: [], vegetarian: false,
    keywords: [], excludeKeywords: [], openOnly: null, occasion: null, diningMinutes: null, multiCue: false, recognized: false,
  }
  if (!t) return r
  if (/重新開始|重來|清除條件|從頭/.test(t)) { r.reset = true; r.recognized = true; return r }

  // 預算
  if (/不限預算|預算不限|沒有預算|沒預算|不限制預算|價格不限|不在意價格|預算沒限制/.test(t)) { r.budgetNone = true; r.recognized = true }
  const total = t.match(/(?:總預算|總共|一共|共計|合計|總額|全部)\D{0,4}?(\d{2,5})/) ?? t.match(/(\d{2,5})\s*(?:元|塊)?\s*(?:總共|一共|合計|全部|總預算)/)
  if (total && !r.budgetNone) { r.budgetAmount = Number(total[1]); r.budgetMode = 'total'; r.recognized = true }
  if (r.budgetAmount === null && !r.budgetNone) {
    const per = t.match(/(?:每人|一人|人均|平均|預算)\D{0,3}?(\d{2,4})/) ?? t.match(/(\d{2,4})\s*(?:元|塊|以內|以下|內)/)
    if (per) { r.budgetAmount = Number(per[1]); r.budgetMode = /每人|一人|人均|平均/.test(t) ? 'per_person' : null; r.recognized = true }
  }
  if (r.budgetAmount === null && !r.budgetNone) {
    if (/改成?總預算|總預算算|用總預算/.test(t)) { r.switchMode = 'total'; r.recognized = true }
    else if (/改成?每人|每人預算算|用每人/.test(t)) { r.switchMode = 'per_person'; r.recognized = true }
  }

  // 人數
  const party = t.match(/(\d{1,2}|[一二兩三四五六七八九十]{1,3})\s*(?:個)?\s*人(?!均|份)/)
  if (party) { const n = toNum(party[1]); if (n && n >= 1 && n <= 30) { r.partySize = n; r.recognized = true } }
  if (/我們|一起|朋友|大家|同學|多人|室友/.test(t)) r.multiCue = true

  // 場合與時間
  if (/下午茶/.test(t)) { r.occasion = 'afternoon_tea'; r.recognized = true }
  if (/宵夜/.test(t)) { r.occasion = 'late_night'; r.recognized = true }
  if (r.occasion === 'late_night' || /(\d|[一二兩三四五六七八九十])\s*[點点:：]/.test(t)) {
    const mins = parseTime(t, r.occasion === 'late_night')
    if (mins !== null && (r.occasion === 'late_night' || /用餐|吃|去/.test(t))) { r.diningMinutes = mins; r.recognized = true; if (!r.occasion && mins !== null) r.occasion = null }
  }

  // 類型
  if (/全部類型|所有類型|類型都可以|什麼類型都|所有餐點/.test(t)) { r.typeAll = true; r.recognized = true }
  else if (/餐點不限|類型不限|不限類型|都可以|都行|隨便|什麼都好|不挑/.test(t)) { r.typeAnyMeal = true; r.recognized = true }
  for (const [k, rx] of KIND_RX) if (rx.test(t)) { r.dishKinds.push(k); r.recognized = true }
  for (const [k, rx] of CUISINE_RX) if (rx.test(t)) { r.cuisines.push(k); r.recognized = true }
  if (/早餐|早午餐/.test(t)) { r.storeTypes.push('早餐'); r.recognized = true }
  if (/小吃/.test(t)) { r.storeTypes.push('小吃'); r.recognized = true }
  if (/素食|吃素|蔬食|素的|全素|蛋奶素/.test(t) && !/不要素|不吃素/.test(t)) { r.vegetarian = true; r.recognized = true }
  if (/不限營業|營業狀態不限|不限制營業/.test(t)) { r.openOnly = false; r.recognized = true }
  else if (/現在.{0,4}(營業|開)|目前.{0,4}營業|營業中|有開的|只要.{0,3}營業/.test(t)) { r.openOnly = true; r.recognized = true }

  // 排除與關鍵字
  const ex = t.match(/不要(?:吃)?([\u4e00-\u9fff]{1,4})/)
  if (ex && !VOCAB_ALL.some((rx) => rx.test(ex[1])) && !/素/.test(ex[1])) { r.excludeKeywords.push(ex[1]); r.recognized = true }
  const kw = t.match(/(?:想吃|要吃|來點|想要|我要|吃)([\u4e00-\u9fff]{1,6})/)
  if (kw) {
    let c = kw[1].replace(/^(一個|一份|點|些)/, '').replace(/(的|吧|嗎|好了|好|東西|什麼|料理|餐點)$/, '')
    if (c && !VOCAB_ALL.some((rx) => rx.test(c)) && !/素|不限|預算|宵夜|下午茶/.test(c) && !/^(什麼|啥|甚麼)/.test(c)) { r.keywords.push(c); r.recognized = true }
  } else if (!r.recognized && t.length <= 6 && /^[\u4e00-\u9fff]+$/.test(t)) {
    r.keywords.push(t); r.recognized = true
  }
  return r
}
