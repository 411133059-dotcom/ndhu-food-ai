// ===== 測試資料（模擬）=====
// 以下店家、地址、電話、菜單與價格全部是為了開發與展示而虛構的測試資料，不代表任何真實店家。
// 日期以「今天往前推幾天」產生，讓「資料過期」「價格過期」等情境隨時都能示範。
import type { BusinessDay, Dataset, DayStatus, MenuItem, MenuRole, Period, Restaurant, StoreType, Tri } from '../types'
import { taipeiTime } from '../lib/hours'

const STALE_DAYS = 180

function daysAgo(n: number): string {
  const [y, m, d] = taipeiTime().date.split('-').map(Number)
  const t = new Date(Date.UTC(y, m - 1, d - n))
  return t.toISOString().slice(0, 10)
}

type DaySpec = 'closed' | 'unknown' | '24h' | Period[]
const P = (open: string, close: string): Period => ({ open, close })

interface StoreDef {
  code: string; name: string; address: string; phone: string | null
  types: StoreType[]; cuisines: string[]
  hoursAge: number | null // 營業時間確認距今天數；null＝從未確認
  alert?: string
  // 預設每天的時段，再以 overrides（週一=1…週日=7）覆蓋
  base: DaySpec; overrides?: Record<number, DaySpec>
}

const LUNCH_DINNER = [P('11:00', '14:00'), P('17:00', '20:30')]

const STORES: StoreDef[] = [
  { code: 'T001', name: '測試・志學小廚', address: '花蓮縣壽豐鄉志學街 101 號（測試地址）', phone: '03-000-0001', types: ['正餐'], cuisines: ['台式'], hoursAge: 20, base: LUNCH_DINNER, overrides: { 7: 'closed' } },
  { code: 'T002', name: '測試・晨光早午餐', address: '花蓮縣壽豐鄉志學街 118 號（測試地址）', phone: '03-000-0002', types: ['早餐', '飲料'], cuisines: ['西式'], hoursAge: 12, base: [P('06:30', '13:00')] },
  { code: 'T003', name: '測試・麵線伯小吃', address: '花蓮縣壽豐鄉志學街 135 號（測試地址）', phone: null, types: ['小吃'], cuisines: ['台式'], hoursAge: 45, base: [P('10:00', '22:00')], overrides: { 3: 'closed' } },
  { code: 'T004', name: '測試・綠芽蔬食堂', address: '花蓮縣壽豐鄉志學街 142 號（測試地址）', phone: '03-000-0004', types: ['正餐'], cuisines: ['中式'], hoursAge: 200, base: [P('11:00', '20:00')], overrides: { 7: 'closed' } },
  { code: 'T005', name: '測試・太平洋咖啡甜點', address: '花蓮縣壽豐鄉志學街 160 號（測試地址）', phone: '03-000-0005', types: ['飲料', '甜點'], cuisines: ['西式'], hoursAge: 8, base: [P('12:00', '21:00')] },
  { code: 'T006', name: '測試・夜貓炸物宵夜', address: '花蓮縣壽豐鄉志學街 177 號（測試地址）', phone: null, types: ['小吃'], cuisines: ['台式'], hoursAge: 30, base: [P('18:00', '02:00')], overrides: { 1: 'closed' } },
  { code: 'T007', name: '測試・東洋丼飯屋', address: '花蓮縣壽豐鄉志學街 188 號（測試地址）', phone: '03-000-0007', types: ['正餐'], cuisines: ['日式'], hoursAge: 5, base: [P('11:00', '14:00'), P('17:00', '21:00')], overrides: { 3: 'closed' } },
  { code: 'T008', name: '測試・韓式小鍋', address: '花蓮縣壽豐鄉志學街 203 號（測試地址）', phone: '03-000-0008', types: ['正餐'], cuisines: ['韓式'], hoursAge: 60, base: [P('11:00', '21:00')], overrides: { 6: 'unknown', 7: 'unknown' } },
  { code: 'T009', name: '測試・越南河粉', address: '花蓮縣壽豐鄉志學街 215 號（測試地址）', phone: '03-000-0009', types: ['正餐'], cuisines: ['越式'], hoursAge: 15, alert: '寒假期間營業時間可能調整，無法確認當日時段（測試資料）', base: [P('11:00', '20:00')], overrides: { 1: 'closed' } },
  { code: 'T010', name: '測試・不打烊水餃', address: '花蓮縣壽豐鄉志學街 230 號（測試地址）', phone: '03-000-0010', types: ['小吃', '正餐'], cuisines: ['中式'], hoursAge: 25, base: '24h' },
  { code: 'T011', name: '測試・珍珠奶茶鋪', address: '花蓮縣壽豐鄉志學街 246 號（測試地址）', phone: '03-000-0011', types: ['飲料'], cuisines: ['台式'], hoursAge: 10, base: [P('10:00', '22:00')] },
  { code: 'T012', name: '測試・泰式小館', address: '花蓮縣壽豐鄉志學街 259 號（測試地址）', phone: '03-000-0012', types: ['正餐'], cuisines: ['泰式'], hoursAge: 18, base: [P('11:00', '14:30'), P('17:00', '21:00')], overrides: { 1: 'closed' } },
]

type Y = 'y' | 'n' | 'u'
const T = (v: Y): Tri => (v === 'y' ? 'yes' : v === 'n' ? 'no' : 'unknown')

// [店家, 餐點, 價格（null＝未確認）, 價格確認距今天數, 角色, 可作一餐, 素食, 餐點種類, 說明]
type Dish = [string, string, number | null, number | null, MenuRole, Y, Y, string[], string?]
const DISHES: Dish[] = [
  ['T001', '滷肉飯', 55, 20, '主餐', 'y', 'n', ['飯類'], '古早味滷肉燥飯'],
  ['T001', '排骨便當', 95, 20, '主餐', 'y', 'n', ['飯類'], '附三樣配菜'],
  ['T001', '雞腿便當', 110, 20, '主餐', 'y', 'n', ['飯類'], '附三樣配菜'],
  ['T001', '招牌牛肉麵', 130, 20, '主餐', 'y', 'n', ['麵類', '湯品'], '紅燒湯頭'],
  ['T001', '蛋炒飯', 70, 20, '主餐', 'y', 'u', ['飯類']],
  ['T001', '燙青菜', 40, 20, '配菜', 'n', 'y', [], '當季青菜'],
  ['T001', '古早味紅茶', 25, 20, '飲料', 'n', 'y', ['飲料']],
  ['T001', '豪華三寶套餐', 180, 200, '套餐', 'y', 'n', ['飯類'], '價格確認已逾 180 天'],
  ['T002', '火腿蛋吐司', 45, 12, '主餐', 'y', 'n', ['吐司']],
  ['T002', '鐵板麵', 60, 12, '主餐', 'y', 'n', ['麵類'], '黑胡椒或蘑菇醬'],
  ['T002', '起司漢堡', 70, 12, '主餐', 'y', 'n', ['漢堡']],
  ['T002', '蔬菜蛋餅', 40, 12, '主餐', 'y', 'u', []],
  ['T002', '花生醬吐司', 35, 12, '主餐', 'y', 'y', ['吐司'], '全素確認'],
  ['T002', '總匯三明治', 75, 12, '主餐', 'y', 'n', ['吐司']],
  ['T002', '美式咖啡', 45, 12, '飲料', 'n', 'y', ['飲料']],
  ['T002', '奶茶', 30, 12, '飲料', 'n', 'u', ['飲料']],
  ['T002', '季節限定套餐', null, null, '套餐', 'y', 'u', [], '價格尚未確認'],
  ['T003', '大腸麵線', 60, 45, '主餐', 'y', 'n', ['麵類', '湯品']],
  ['T003', '蚵仔麵線', 65, 45, '主餐', 'y', 'n', ['麵類', '湯品']],
  ['T003', '乾麵', 45, 45, '主餐', 'y', 'n', ['麵類']],
  ['T003', '滷味拼盤', 80, 45, '配菜', 'u', 'u', ['滷味']],
  ['T003', '豆干', 20, 45, '配菜', 'n', 'y', ['滷味']],
  ['T003', '鹹酥雞', 70, 45, '配菜', 'n', 'n', ['炸物']],
  ['T004', '素滷飯', 60, 40, '主餐', 'y', 'y', ['飯類']],
  ['T004', '麻婆豆腐飯', 85, 40, '主餐', 'y', 'y', ['飯類']],
  ['T004', '蔬菜炒麵', 75, 40, '主餐', 'y', 'y', ['麵類']],
  ['T004', '素水餃（8 顆）', 60, 40, '主餐', 'y', 'y', ['水餃']],
  ['T004', '菇菇湯', 50, 40, '配菜', 'n', 'y', ['湯品']],
  ['T004', '無糖豆漿', 25, 40, '飲料', 'n', 'y', ['飲料']],
  ['T005', '拿鐵', 70, 8, '飲料', 'n', 'y', ['飲料']],
  ['T005', '手沖咖啡', 90, 8, '飲料', 'n', 'y', ['飲料']],
  ['T005', '檸檬塔', 85, 8, '甜點', 'n', 'u', ['甜點']],
  ['T005', '提拉米蘇', 95, 8, '甜點', 'n', 'n', ['甜點']],
  ['T005', '焦糖布丁', 65, 8, '甜點', 'n', 'n', ['甜點']],
  ['T005', '鬆餅', 110, 8, '甜點', 'n', 'u', ['甜點']],
  ['T005', '火腿起司鹹派', 120, 8, '主餐', 'y', 'n', []],
  ['T006', '鹹酥雞', 75, 30, '主餐', 'u', 'n', ['炸物']],
  ['T006', '雞排', 70, 30, '主餐', 'u', 'n', ['炸物']],
  ['T006', '甜不辣', 50, 30, '配菜', 'n', 'n', ['炸物']],
  ['T006', '薯條', 45, 30, '配菜', 'n', 'y', ['炸物']],
  ['T006', '滷味盒', 90, 30, '主餐', 'u', 'u', ['滷味']],
  ['T006', '炸物拼盤', 120, 30, '套餐', 'y', 'n', ['炸物'], '適合多人分食'],
  ['T007', '親子丼', 120, 5, '主餐', 'y', 'n', ['飯類']],
  ['T007', '牛丼', 130, 5, '主餐', 'y', 'n', ['飯類']],
  ['T007', '豬排丼', 125, 5, '主餐', 'y', 'n', ['飯類']],
  ['T007', '咖哩飯', 105, 5, '主餐', 'y', 'u', ['飯類']],
  ['T007', '蔬菜天婦羅丼', 110, 5, '主餐', 'y', 'u', ['飯類']],
  ['T007', '味噌湯', 25, 5, '配菜', 'n', 'u', ['湯品']],
  ['T007', '玉子燒', 45, 5, '配菜', 'n', 'n', []],
  ['T008', '泡菜鍋', 140, 60, '主餐', 'y', 'n', ['火鍋']],
  ['T008', '部隊鍋', 160, 60, '主餐', 'y', 'n', ['火鍋']],
  ['T008', '石鍋拌飯', 130, 60, '主餐', 'y', 'n', ['飯類']],
  ['T008', '蔬菜拌飯', 120, 60, '主餐', 'y', 'y', ['飯類']],
  ['T008', '韓式炸雞（半隻）', 180, 60, '主餐', 'u', 'n', ['炸物']],
  ['T008', '海帶芽湯', 40, 60, '配菜', 'n', 'u', ['湯品']],
  ['T009', '牛肉河粉', 120, 15, '主餐', 'y', 'n', ['麵類', '湯品']],
  ['T009', '雞肉河粉', 110, 15, '主餐', 'y', 'n', ['麵類', '湯品']],
  ['T009', '蔬食河粉', 105, 15, '主餐', 'y', 'y', ['麵類', '湯品']],
  ['T009', '越式法國麵包', 85, 15, '主餐', 'y', 'n', []],
  ['T009', '越式春捲', 70, 15, '配菜', 'n', 'u', []],
  ['T010', '豬肉水餃（10 顆）', 70, 25, '主餐', 'y', 'n', ['水餃']],
  ['T010', '韭菜水餃（10 顆）', 70, 25, '主餐', 'y', 'n', ['水餃']],
  ['T010', '蔬菜水餃（10 顆）', 65, 25, '主餐', 'y', 'y', ['水餃']],
  ['T010', '煎餃（10 顆）', 70, 25, '主餐', 'y', 'n', ['水餃']],
  ['T010', '酸辣湯', 35, 25, '配菜', 'n', 'n', ['湯品']],
  ['T010', '蛋花湯', 30, 25, '配菜', 'n', 'u', ['湯品']],
  ['T011', '珍珠奶茶', 55, 10, '飲料', 'n', 'u', ['飲料']],
  ['T011', '四季春茶', 30, 10, '飲料', 'n', 'y', ['飲料']],
  ['T011', '綠茶', 30, 10, '飲料', 'n', 'y', ['飲料']],
  ['T011', '冬瓜茶', 30, 10, '飲料', 'n', 'y', ['飲料']],
  ['T011', '水果茶', 65, 10, '飲料', 'n', 'y', ['飲料']],
  ['T011', '季節特調', null, null, '飲料', 'n', 'u', ['飲料'], '價格尚未確認'],
  ['T012', '打拋豬飯', 110, 18, '主餐', 'y', 'n', ['飯類']],
  ['T012', '綠咖哩雞飯', 120, 18, '主餐', 'y', 'n', ['飯類']],
  ['T012', '泰式炒河粉', 105, 18, '主餐', 'y', 'u', ['麵類']],
  ['T012', '蔬食椒香飯', 100, 18, '主餐', 'y', 'y', ['飯類']],
  ['T012', '酸辣海鮮湯', 150, 18, '配菜', 'n', 'n', ['湯品']],
  ['T012', '芒果糯米', 90, 18, '甜點', 'n', 'y', ['甜點']],
]

function daySpecToDay(restaurantId: string, weekday: number, spec: DaySpec): BusinessDay {
  const status: DayStatus = spec === 'closed' ? 'closed' : spec === 'unknown' ? 'unknown' : 'open'
  return {
    restaurantId, weekday, dayStatus: status,
    is24h: spec === '24h',
    periods: Array.isArray(spec) ? spec : [],
  }
}

export function buildMockDataset(): Dataset {
  const restaurants: Restaurant[] = []
  const hours: BusinessDay[] = []
  for (const s of STORES) {
    const id = `r-${s.code.toLowerCase()}`
    restaurants.push({
      id, code: s.code, name: s.name, address: s.address, phone: s.phone,
      storeTypes: s.types, cuisines: s.cuisines,
      operationConfirmedAt: daysAgo(s.hoursAge === null ? 30 : Math.min(s.hoursAge, 60)),
      hoursConfirmedAt: s.hoursAge === null ? null : daysAgo(s.hoursAge),
      hoursIsStale: s.hoursAge === null || s.hoursAge > STALE_DAYS,
      scheduleAlert: s.alert ?? null,
      hoursNote: null,
      sourceId: 's-mock',
      dataUpdatedAt: new Date().toISOString(),
      isMock: true,
      minSpendTwd: null, minSpendBasis: null, surchargePerPersonTwd: null, costComplete: true, diningNote: null, hoursSourceId: null,
    })
    for (let w = 1; w <= 7; w++) hours.push(daySpecToDay(id, w, s.overrides?.[w] ?? s.base))
  }
  const byCode = new Map(restaurants.map((r) => [r.code, r]))
  const counters = new Map<string, number>()
  const menuItems: MenuItem[] = DISHES.map(([store, name, price, age, role, meal, veg, kinds, desc]) => {
    const r = byCode.get(store)!
    const n = (counters.get(store) ?? 0) + 1
    counters.set(store, n)
    return {
      id: `m-${store.toLowerCase()}-${String(n).padStart(2, '0')}`,
      code: `${store}-M${String(n).padStart(2, '0')}`,
      restaurantId: r.id, name, description: desc ?? null,
      priceTwd: price,
      priceConfirmedAt: age === null ? null : daysAgo(age),
      priceIsStale: price !== null && (age === null || age > STALE_DAYS),
      role, isMeal: T(meal), vegetarian: T(veg), dishKinds: kinds,
      priceMode: 'fixed', weightUnitG: null, priceEvidence: null, priceStatus: 'confirmed', availWeekdays: null, availFrom: null, availUntil: null, availNote: null,
    }
  })
  return {
    restaurants, menuItems, hours,
    sources: [{ id: 's-mock', type: 'mock', publicLabel: '開發用測試資料（虛構，非真實店家）', retrievedOn: daysAgo(2) }],
    staleDays: STALE_DAYS,
    dataUpdatedAt: new Date(Date.now() - 2 * 86400000).toISOString(),
    isMock: true,
  }
}
