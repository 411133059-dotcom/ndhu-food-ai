// 規則式聊天流程（純函式）：由程式判斷缺少哪些條件並以固定模板追問；快捷選項與自由文字都由本機規則解析，
// 不呼叫任何 AI。依 requirements D5、D6、D10 與 architecture 9.x。
import type { Candidate, Conditions, Index } from '../lib/engine'
import { candidates, defaultConditions, hash, pickBatch, reasonsFor } from '../lib/engine'
import { budgetText } from '../lib/budget'
import { minutesLabel, taipeiTime } from '../lib/hours'
import { parseText, type ParseResult } from '../lib/chatParser'
import { aiReasonText, patchToParse, type AiResult, type AiApply } from '../lib/aiClient'

export interface Chip { label: string; action?: 'reroll' | 'edit_budget' | 'edit_party' | 'edit_pref' | 'restart' | 'restart_pick' }
export interface Card { c: Candidate; reasons: string[]; partySize: number; perPerson: number; groupTotal: number }
export interface Msg { id: number; from: 'bot' | 'user'; text: string; chips?: Chip[]; cards?: Card[]; note?: string }

export interface ChatState {
  cond: Conditions
  budgetSet: boolean
  partySet: boolean
  prefSet: boolean
  seed: number
  shown: string[]
  msgs: Msg[]
  nextId: number
  rounds: number
  isMock: boolean // 目前是否為測試資料模式（決定提示文字，正式模式不顯示「測試資料」）
  aiNoticed?: boolean // 是否已顯示過「AI 只協助理解文字」的說明（AI 功能開啟時才會用到）
}

export const ASSISTANT_NAME = '食光小助手'
export const noticeText = (isMock: boolean) =>
  `目前是規則式推薦：用本機程式規則解析你的條件並篩選資料，不是生成式 AI，也沒有連到任何外部 AI 服務${isMock ? '；資料為測試資料' : ''}。`
export const NOT_AI_NOTICE = noticeText(true)

const INTRO_CHIPS: Chip[] = [{ label: '150 元以內吃什麼？' }, { label: '我想吃麵。' }, { label: '兩個人總預算 300 元。' }, { label: '幫我推薦素食。' }]

const BUDGET_CHIPS: Chip[] = [
  { label: '每人 100 元以內' }, { label: '每人 150 元以內' }, { label: '每人 200 元以內' },
  { label: '總預算 300 元' }, { label: '總預算 500 元' }, { label: '不限預算' },
]
const PARTY_CHIPS: Chip[] = [{ label: '1 人' }, { label: '2 人' }, { label: '3 人' }, { label: '4 人' }, { label: '6 人' }]
const PREF_CHIPS: Chip[] = [
  { label: '餐點不限' }, { label: '飯類' }, { label: '麵類' }, { label: '素食' }, { label: '日式' },
  { label: '飲料' }, { label: '下午茶' }, { label: '宵夜' }, { label: '現在有營業的店' },
]
const TIME_CHIPS: Chip[] = [{ label: '22:00 用餐' }, { label: '23:00 用餐' }, { label: '00:00 用餐' }, { label: '01:00 用餐' }]
const AFTER_CHIPS: Chip[] = [
  { label: '換一批', action: 'reroll' }, { label: '改預算', action: 'edit_budget' }, { label: '改人數', action: 'edit_party' },
  { label: '改偏好', action: 'edit_pref' }, { label: '重新開始', action: 'restart' },
]

export function initialChat(isMock = true): ChatState {
  const s: ChatState = {
    cond: defaultConditions(), budgetSet: false, partySet: false, prefSet: false,
    seed: Math.floor(Math.random() * 1e9), shown: [], msgs: [], nextId: 1, rounds: 0, isMock,
  }
  push(s, { from: 'bot', text: `嗨，我是${ASSISTANT_NAME}！告訴我預算、用餐人數和想吃的，我會從資料中挑出 3 間不同的店給你。可以點下面的快速提問，也可以直接輸入，例如「我們 4 個人總預算 600，想吃日式」。`, note: noticeText(isMock), chips: INTRO_CHIPS })
  return s
}

function push(s: ChatState, m: Omit<Msg, 'id'>) { s.msgs.push({ ...m, id: s.nextId++ }) }

/** 目前條件的文字摘要（顯示在推薦前或結果中，D6-11）。 */
export function conditionSummary(s: ChatState): string[] {
  const c = s.cond
  const out: string[] = []
  out.push(s.budgetSet ? budgetText(c.budget, c.partySize) : '預算：未設定')
  out.push(`${c.partySize} 人`)
  if (c.occasion === 'afternoon_tea') out.push('下午茶（飲料、甜點）')
  else if (c.occasion === 'late_night') out.push(`宵夜${c.diningMinutes !== null ? `（${minutesLabel(c.diningMinutes)} 用餐）` : ''}`)
  else if (c.scope === 'all') out.push('全部餐點類型')
  else if (c.scope === 'default_meal' && !c.dishKinds.length) out.push('餐點不限（預設只含可作為一餐者）')
  if (c.dishKinds.length) out.push(c.dishKinds.join('、'))
  if (c.cuisines.length) out.push(c.cuisines.join('、'))
  if (c.storeTypes.length) out.push(c.storeTypes.join('、') + '店')
  if (c.keywords.length) out.push(`想吃：${c.keywords.join('、')}`)
  if (c.excludeKeywords.length) out.push(`不要：${c.excludeKeywords.join('、')}`)
  if (c.vegetarianOnly) out.push('素食（僅已確認者）')
  out.push(c.openOnly ? '只看依表定時間營業中' : '營業狀態不限')
  return out
}

function ask(s: ChatState, kind: 'budget' | 'party' | 'time' | 'pref') {
  if (kind === 'budget') push(s, { from: 'bot', text: '請問預算多少？可選「每人」或「總預算」，也可以選不限預算。', chips: BUDGET_CHIPS })
  else if (kind === 'party') push(s, { from: 'bot', text: '幾個人一起用餐？（沒有說明的話我會以 1 人計算）', chips: PARTY_CHIPS })
  else if (kind === 'time') push(s, { from: 'bot', text: '想幾點用餐？（用來判斷那個時間點有沒有依表定時間營業）', chips: TIME_CHIPS })
  else push(s, { from: 'bot', text: '想吃什麼類型？可以點選項，或直接輸入，例如「想吃麵」「日式」「素食」「滷肉飯」。選「餐點不限」會只推薦已確認可作為一餐的餐點。', chips: PREF_CHIPS })
}

function recommend(s: ChatState, idx: Index, fresh: boolean) {
  const now = taipeiTime()
  const cond = s.cond
  const sorted = candidates(idx, cond, now, s.seed)
  const batch = pickBatch(sorted, new Set(s.shown))
  const summary = conditionSummary(s).join('｜')
  if (batch.length === 0) {
    if (sorted.length > 0) {
      push(s, { from: 'bot', text: `符合條件的餐點都已經推薦過了（共 ${new Set(sorted.map((x) => x.restaurant.id)).size} 間店）。要不要重新推薦一輪，或修改條件？`, note: `目前條件：${summary}`, chips: [{ label: '重新推薦', action: 'restart_pick' }, { label: '改預算', action: 'edit_budget' }, { label: '改偏好', action: 'edit_pref' }, { label: '重新開始', action: 'restart' }] })
    } else {
      push(s, { from: 'bot', text: '目前沒有符合這些條件的餐點。我不會自動放寬條件，你可以調整預算或偏好再試試。', note: `目前條件：${summary}`, chips: [{ label: '改預算', action: 'edit_budget' }, { label: '改偏好', action: 'edit_pref' }, { label: '重新開始', action: 'restart' }] })
    }
    return
  }
  const cards: Card[] = batch.map((c) => ({
    c, reasons: reasonsFor(c, cond), partySize: cond.partySize,
    perPerson: c.item.priceTwd as number, groupTotal: (c.item.priceTwd as number) * cond.partySize,
  }))
  s.shown.push(...batch.map((b) => b.item.id))
  s.rounds++
  const short = batch.length < 3
  const more = pickBatch(sorted, new Set(s.shown)).length > 0
  push(s, {
    from: 'bot',
    text: `${fresh ? '依照你的條件，' : '換一批：'}為你找到 ${batch.length} 間不同的店${short ? '（符合條件的店家不足 3 間，我沒有放寬條件）' : ''}。`,
    note: `目前條件：${summary}`,
    cards,
    chips: more ? AFTER_CHIPS : AFTER_CHIPS.filter((c) => c.action !== 'reroll'),
  })
  if (!more && !short) push(s, { from: 'bot', text: '這已經是目前條件下最後一批了；再按「換一批」前，你可以先修改條件。' })
}

function progress(s: ChatState, idx: Index) {
  const c = s.cond
  if (!s.budgetSet) return ask(s, 'budget')
  if (!s.partySet) return ask(s, 'party')
  if (c.occasion === 'late_night' && c.diningMinutes === null) return ask(s, 'time')
  if (!s.prefSet) return ask(s, 'pref')
  recommend(s, idx, true)
}

function clone(s: ChatState): ChatState {
  return { ...s, cond: { ...s.cond, dishKinds: [...s.cond.dishKinds], cuisines: [...s.cond.cuisines], storeTypes: [...s.cond.storeTypes], roles: [...s.cond.roles], keywords: [...s.cond.keywords], excludeKeywords: [...s.cond.excludeKeywords] }, shown: [...s.shown], msgs: [...s.msgs] }
}

const SPECIFIC_KINDS = new Set(['炸物', '滷味', '湯品', '飲料', '甜點'])

function reseed(s: ChatState) { s.shown = []; s.seed = hash(`${s.seed}|${s.nextId}`) }

export function handleAction(prev: ChatState, chip: Chip, idx: Index): ChatState {
  const s = clone(prev)
  push(s, { from: 'user', text: chip.label })
  switch (chip.action) {
    case 'reroll': recommend(s, idx, false); return s
    case 'restart_pick': s.shown = []; recommend(s, idx, true); return s
    case 'edit_budget': s.budgetSet = false; ask(s, 'budget'); return s
    case 'edit_party': s.partySet = false; ask(s, 'party'); return s
    case 'edit_pref': s.prefSet = false; ask(s, 'pref'); return s
    case 'restart': return restart(s.isMock)
  }
  return apply(s, chip.label, idx)
}

function restart(isMock: boolean): ChatState {
  const s = initialChat(isMock)
  push(s, { from: 'bot', text: '已清除所有條件，我們重新開始。' })
  return s
}

export function send(prev: ChatState, text: string, idx: Index): ChatState {
  const t = text.trim()
  if (!t) return prev
  const s = clone(prev)
  push(s, { from: 'user', text: t })
  return apply(s, t, idx)
}

/** 解析一句話並更新條件；s 已含使用者訊息。 */
function apply(s: ChatState, t: string, idx: Index): ChatState {
  if (/^(換一批|再一批|再來一批|換一些|再推薦|下一批)/.test(t)) {
    if (!(s.budgetSet && s.partySet && s.prefSet)) { push(s, { from: 'bot', text: '還沒有完成條件設定，先告訴我預算、人數與偏好吧。' }); progress(s, idx); return s }
    recommend(s, idx, false); return s
  }
  return applyParsed(s, idx, parseText(t))
}

/** 把「已解析好的條件」套用到對話：規則式解析與 AI 解析共用這一段，所以推薦一律由同一套規則引擎與真實資料產生。 */
function applyParsed(s: ChatState, idx: Index, p: ParseResult, ai?: AiApply): ChatState {
  if (ai?.reroll) {
    if (!(s.budgetSet && s.partySet && s.prefSet)) { push(s, { from: 'bot', text: '還沒有完成條件設定，先告訴我預算、人數與偏好吧。' }); progress(s, idx); return s }
    recommend(s, idx, false); return s
  }
  if (p.reset) return restart(s.isMock)
  if (!p.recognized && !p.multiCue && !ai?.clear.length) {
    push(s, { from: 'bot', text: '我還看不懂這句話（規則式助理只認得預算、人數、餐點類型、素食、營業狀態等條件）。可以換個說法，或直接點下面的選項。' })
    const missing = !s.budgetSet ? 'budget' : !s.partySet ? 'party' : !s.prefSet ? 'pref' : null
    if (missing) ask(s, missing)
    else push(s, { from: 'bot', text: '想調整條件的話：', chips: AFTER_CHIPS })
    return s
  }
  const c = s.cond
  let changed = false
  for (const k of ai?.clear ?? []) {
    changed = true
    if (k === 'budget') { c.budget = null; s.budgetSet = false }
    else if (k === 'dishKinds') { c.dishKinds = []; c.roles = []; if (c.scope === 'specific' && c.occasion !== 'afternoon_tea') c.scope = 'default_meal' }
    else if (k === 'cuisines') c.cuisines = []
    else if (k === 'storeTypes') c.storeTypes = []
    else if (k === 'vegetarian') c.vegetarianOnly = false
    else if (k === 'keywords') c.keywords = []
    else if (k === 'excludeKeywords') c.excludeKeywords = []
    else if (k === 'openOnly') c.openOnly = false
    else if (k === 'occasion') { c.occasion = null; c.diningMinutes = null; if (c.scope === 'specific' && !c.dishKinds.length) c.scope = 'default_meal' }
  }
  if (p.budgetNone) { c.budget = null; s.budgetSet = true; changed = true }
  if (p.budgetAmount !== null) {
    c.budget = { mode: p.budgetMode ?? c.budget?.mode ?? 'per_person', amount: p.budgetAmount }
    s.budgetSet = true; changed = true
  }
  if (p.switchMode && c.budget) { c.budget = { ...c.budget, mode: p.switchMode }; changed = true }
  if (p.partySize !== null) { c.partySize = p.partySize; s.partySet = true; changed = true }
  if (p.multiCue && !s.partySet && p.partySize === null) {
    // 有多人線索但沒有人數：必須追問人數（D5-12）
    if (changed) reseed(s)
    ask(s, 'party')
    return s
  }
  if (p.occasion) {
    c.occasion = p.occasion; s.prefSet = true; changed = true
    if (p.occasion === 'afternoon_tea') { c.scope = 'specific'; c.diningMinutes = null }
  }
  if (p.diningMinutes !== null) { c.diningMinutes = p.diningMinutes; changed = true; if (c.occasion === null) c.occasion = null }
  if (p.typeAnyMeal) { Object.assign(c, { scope: 'default_meal', dishKinds: [], cuisines: [], storeTypes: [], roles: [], keywords: [], occasion: c.occasion === 'late_night' ? 'late_night' : null }); s.prefSet = true; changed = true }
  if (p.typeAll) { c.scope = 'all'; s.prefSet = true; changed = true }
  if (p.dishKinds.length) {
    c.dishKinds = p.dishKinds
    const roles: Array<'飲料' | '甜點'> = []
    if (p.dishKinds.includes('飲料')) roles.push('飲料')
    if (p.dishKinds.includes('甜點')) roles.push('甜點')
    c.roles = roles
    c.scope = p.dishKinds.some((k) => SPECIFIC_KINDS.has(k)) ? 'specific' : 'default_meal'
    if (c.occasion === 'afternoon_tea') c.occasion = null
    s.prefSet = true; changed = true
  }
  if (p.cuisines.length) { c.cuisines = p.cuisines; s.prefSet = true; changed = true }
  if (p.storeTypes.length) { c.storeTypes = p.storeTypes; s.prefSet = true; changed = true }
  if (p.vegetarian) { c.vegetarianOnly = true; s.prefSet = true; changed = true }
  if (p.keywords.length) { c.keywords = p.keywords; s.prefSet = true; changed = true }
  if (p.excludeKeywords.length) { c.excludeKeywords = p.excludeKeywords; s.prefSet = true; changed = true }
  if (p.openOnly !== null) { c.openOnly = p.openOnly; s.prefSet = true; changed = true }
  if (ai?.spicy) {
    push(s, { from: 'bot', text: `辣度資料網站上尚未確認，所以我只能依餐點名稱含「辣」來${ai.spicy === 'avoid' ? '排除' : '挑選'}，不保證一定${ai.spicy === 'avoid' ? '不辣' : '夠辣'}；有忌口請向店家確認。` })
  }
  if (changed) reseed(s) // 修改條件後重置本次推薦紀錄（D10-10）
  progress(s, idx)
  return s
}

/**
 * AI 解析版的送出：r 是 Edge Function 回傳（已通過驗證）的結構化條件，或失敗原因。
 * 失敗（關閉、額度、頻率、逾時、輸出無效、網路）時不重試、不猜測，改用本機規則式解析同一句話，並明確告知。
 */
export function sendAi(prev: ChatState, text: string, r: AiResult, idx: Index): ChatState {
  const t = text.trim()
  if (!t) return prev
  const s = clone(prev)
  push(s, { from: 'user', text: t })
  if (!r.ok) {
    push(s, { from: 'bot', text: `${aiReasonText(r.reason)}已改用規則式解析這句話。` })
    return apply(s, t, idx)
  }
  const x = patchToParse(r.patch)
  if (!x.p.recognized && !x.ai.reroll && !x.ai.clear.length) return apply(s, t, idx)   // AI 看不懂：交給規則式解析
  if (!s.aiNoticed) {
    s.aiNoticed = true
    push(s, { from: 'bot', text: '提醒：AI 只協助理解你輸入的文字；推薦的店家、餐點、價格與營業狀態都由程式依網站資料產生，不是 AI 編寫的。' })
  }
  return applyParsed(s, idx, x.p, x.ai)
}
