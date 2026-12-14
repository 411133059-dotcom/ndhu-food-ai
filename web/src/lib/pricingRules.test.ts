// P11：最低消費、必要附加費、秤重計價、現場標價、營業時間與餐點供應時段對預算推薦的影響。
import { describe, expect, it } from 'vitest'
import { buildIndex, candidates, defaultConditions, emptyFilters, pickBatch, reasonsFor, searchStores, type Conditions } from './engine'
import { budgetEligible, costFits, costOf, hasFixedPrice } from './cost'
import { availabilityText, isAvailableAt } from './hours'
import { diningRuleLines, priceText, storeFlags } from './pricing'
import { summarizeStore } from './storeSummary'
import { handleAction, initialChat, send } from '../state/chat'
import type { BusinessDay, Dataset, MenuItem, Restaurant } from '../types'

const R = (o: Partial<Restaurant>): Restaurant => ({
  id: 'x', code: 'X', name: 'x', address: '', phone: null, storeTypes: ['正餐'], cuisines: [], operationConfirmedAt: '2026-12-01', hoursConfirmedAt: '2026-12-01',
  hoursIsStale: false, scheduleAlert: null, hoursNote: null, sourceId: 's', dataUpdatedAt: '', isMock: false,
  minSpendTwd: null, minSpendBasis: null, surchargePerPersonTwd: null, costComplete: true, diningNote: null, hoursSourceId: null, ...o,
})
const M = (o: Partial<MenuItem>): MenuItem => ({
  id: 'i', code: 'I', restaurantId: 'x', name: '餐點', description: null, priceTwd: 100, priceConfirmedAt: '2026-12-01', priceIsStale: false,
  role: '主餐', isMeal: 'yes', vegetarian: 'unknown', dishKinds: [], priceMode: 'fixed', weightUnitG: null, priceEvidence: null, priceStatus: 'confirmed' as const,
  availWeekdays: null, availFrom: null, availUntil: null, availNote: null, ...o,
})
const week = (f: (w: number) => Partial<BusinessDay>, id: string): BusinessDay[] =>
  [1, 2, 3, 4, 5, 6, 7].map((w) => ({ restaurantId: id, weekday: w, dayStatus: 'open', periods: [{ open: '00:00', close: '23:59' }], is24h: false, ...f(w) }))

function ds(stores: Array<{ r: Partial<Restaurant>; items: Array<Partial<MenuItem>>; hours?: (w: number) => Partial<BusinessDay> }>): Dataset {
  const restaurants: Restaurant[] = [], menuItems: MenuItem[] = [], hours: BusinessDay[] = []
  stores.forEach((s, si) => {
    const id = `r${si}`
    restaurants.push(R({ id, code: `R${si}`, name: `店${si}`, ...s.r }))
    s.items.forEach((it, ii) => menuItems.push(M({ id: `${id}-m${ii}`, code: `R${si}-M${ii}`, restaurantId: id, name: `餐${si}-${ii}`, ...it })))
    hours.push(...week(s.hours ?? (() => ({})), id))
  })
  return { restaurants, menuItems, hours, sources: [], staleDays: 180, dataUpdatedAt: '', isMock: false }
}
const NOON = { weekday: 3, minutes: 12 * 60 }
const cond = (o: Partial<Conditions>): Conditions => ({ ...defaultConditions(), ...o })
const names = (idx: ReturnType<typeof buildIndex>, c: Conditions, at = NOON) => candidates(idx, c, at, 1).map((x) => x.item.name).sort()

// 店0 一般；店1 每人低消100；店2 共鍋加收90；店3 規則不完整；店4 秤重；店5 現場標價；店6 價格未提供；店7 每桌低消300
const BASE = ds([
  { r: {}, items: [{ priceTwd: 80 }] },
  { r: { minSpendTwd: 100, minSpendBasis: 'per_person' }, items: [{ priceTwd: 60 }] },
  { r: { surchargePerPersonTwd: 90 }, items: [{ priceTwd: 150 }] },
  { r: { costComplete: false, minSpendTwd: 70, minSpendBasis: 'unknown' }, items: [{ priceTwd: 50 }] },
  { r: {}, items: [{ priceMode: 'by_weight', weightUnitG: 100, priceTwd: 90 }] },
  { r: {}, items: [{ priceMode: 'on_site', priceTwd: null, priceConfirmedAt: null }] },
  { r: {}, items: [{ priceMode: 'not_provided', priceTwd: null, priceConfirmedAt: null }] },
  { r: { minSpendTwd: 300, minSpendBasis: 'per_table' }, items: [{ priceTwd: 100 }] },
])
const idx = buildIndex(BASE)

describe('完整用餐成本 costOf', () => {
  const store = (o: Partial<Restaurant>) => R(o)
  const item = (p: number) => M({ priceTwd: p })
  it('一般：每人實付＝標價', () => {
    expect(costOf(item(80), store({}), 1)).toMatchObject({ perPerson: 80, total: 80, minSpendApplied: false })
  })
  it('每人最低消費：標價不足時改以最低消費計；達標則不變', () => {
    const r = store({ minSpendTwd: 100, minSpendBasis: 'per_person' })
    expect(costOf(item(60), r, 2)).toMatchObject({ perPerson: 100, total: 200, minSpendApplied: true })
    expect(costOf(item(100), r, 1)).toMatchObject({ perPerson: 100, minSpendApplied: false })
    expect(costOf(item(130), r, 1)).toMatchObject({ perPerson: 130, minSpendApplied: false })
  })
  it('必要附加費每人另計，且不計入最低消費', () => {
    expect(costOf(item(150), store({ surchargePerPersonTwd: 90 }), 3)).toMatchObject({ perPerson: 240, total: 720, surcharge: 90 })
    // 低消 100 ＋ 附加費 90：標價 60 → max(60,100)+90 ＝ 190
    expect(costOf(item(60), store({ minSpendTwd: 100, minSpendBasis: 'per_person', surchargePerPersonTwd: 90 }), 1)?.perPerson).toBe(190)
  })
  it('每桌最低消費：整桌取 max(人數×標價, 低消)，每人無條件進位', () => {
    const r = store({ minSpendTwd: 300, minSpendBasis: 'per_table' })
    expect(costOf(item(100), r, 2)).toMatchObject({ total: 300, perPerson: 150, minSpendApplied: true })
    expect(costOf(item(100), r, 3)).toMatchObject({ total: 300, perPerson: 100, minSpendApplied: false })
    expect(costOf(item(100), r, 4)).toMatchObject({ total: 400, perPerson: 100 })
    expect(costOf(item(100), store({ minSpendTwd: 250, minSpendBasis: 'per_table' }), 3)?.perPerson).toBe(100) // 300 ≥ 250
    expect(costOf(item(100), store({ minSpendTwd: 301, minSpendBasis: 'per_table' }), 3)).toMatchObject({ total: 301, perPerson: 101 })
  })
  it('非固定價格（秤重、現場標價、未提供）算不出成本', () => {
    for (const mode of ['by_weight', 'on_site', 'not_provided'] as const) expect(costOf(M({ priceMode: mode, priceTwd: mode === 'by_weight' ? 90 : null, weightUnitG: mode === 'by_weight' ? 100 : null }), R({}), 1)).toBeNull()
  })
  it('預算比較：等於預算者符合；每人與總預算分開比較', () => {
    const c = costOf(item(150), store({ surchargePerPersonTwd: 90 }), 2)!
    expect(costFits(c, { mode: 'per_person', amount: 240 })).toBe(true)
    expect(costFits(c, { mode: 'per_person', amount: 239 })).toBe(false)
    expect(costFits(c, { mode: 'total', amount: 480 })).toBe(true)
    expect(costFits(c, { mode: 'total', amount: 479 })).toBe(false)
    expect(costFits(c, null)).toBe(true)
  })
  it('固定預算資格：規則不完整或低消方式未確認的店家不合格', () => {
    expect(budgetEligible(item(50), store({}))).toBe(true)
    expect(budgetEligible(item(50), store({ costComplete: false }))).toBe(false)
    expect(budgetEligible(item(50), store({ minSpendTwd: 70, minSpendBasis: 'unknown' }))).toBe(false)
    expect(hasFixedPrice(M({ priceIsStale: true }))).toBe(false)
    expect(hasFixedPrice(M({ priceTwd: null }))).toBe(false)
  })
})

describe('預算推薦（每人預算）', () => {
  it('每人 100 元：一般店與剛好達低消的店可推薦；附加費、規則不完整、每桌低消、秤重、現場標價、未提供都不可', () => {
    const got = names(idx, cond({ budget: { mode: 'per_person', amount: 100 } }))
    expect(got).toEqual(['餐0-0', '餐1-0'])
  })
  it('每人 99 元：低消 100 的店被排除（不能用標價 60 騙過預算）', () => {
    expect(names(idx, cond({ budget: { mode: 'per_person', amount: 99 } }))).toEqual(['餐0-0'])
  })
  it('每人 240 元：共鍋店 150＋90 剛好符合；239 元不符合', () => {
    expect(names(idx, cond({ budget: { mode: 'per_person', amount: 240 } }))).toContain('餐2-0')
    expect(names(idx, cond({ budget: { mode: 'per_person', amount: 239 } }))).not.toContain('餐2-0')
  })
  it('標價 150 元的共鍋，在「每人 200 元」預算下不會被推薦（舊邏輯會誤判符合）', () => {
    expect(names(idx, cond({ budget: { mode: 'per_person', amount: 200 } }))).not.toContain('餐2-0')
  })
  it('規則不完整的店家不得參與固定預算推薦，但預算不限時可出現，並提示成本不完整', () => {
    expect(names(idx, cond({ budget: { mode: 'per_person', amount: 500 } }))).not.toContain('餐3-0')
    const open = candidates(idx, cond({}), NOON, 1)
    const c = open.find((x) => x.item.name === '餐3-0')!
    expect(c).toBeTruthy()
    expect(reasonsFor(c, cond({})).join('｜')).toContain('消費規則不完整')
  })
  it('秤重、現場標價、價格未提供：即使預算不限也不會被推薦', () => {
    const got = names(idx, cond({}))
    for (const n of ['餐4-0', '餐5-0', '餐6-0']) expect(got).not.toContain(n)
  })
})

describe('預算推薦（總預算與人數）', () => {
  it('3 人總預算 300：一般店（240）與達低消的店（300）可；共鍋（720）不可；每桌低消 300 的店 3 人剛好 300 可', () => {
    const got = names(idx, cond({ budget: { mode: 'total', amount: 300 }, partySize: 3 }))
    expect(got).toEqual(expect.arrayContaining(['餐0-0', '餐1-0', '餐7-0']))
    expect(got).not.toContain('餐2-0')
  })
  it('4 人總預算 300：一般店 320 超過；低消店 400 超過；每桌低消店 400 超過', () => {
    expect(names(idx, cond({ budget: { mode: 'total', amount: 300 }, partySize: 4 }))).toEqual([])
  })
  it('2 人每桌低消 300：每人實付 150，每人預算 120 不可、150 可', () => {
    expect(names(idx, cond({ budget: { mode: 'per_person', amount: 120 }, partySize: 2 }))).not.toContain('餐7-0')
    expect(names(idx, cond({ budget: { mode: 'per_person', amount: 150 }, partySize: 2 }))).toContain('餐7-0')
  })
  it('推薦理由寫明每人實付、低消與附加費的算法', () => {
    const c1 = candidates(idx, cond({ budget: { mode: 'per_person', amount: 100 } }), NOON, 1).find((x) => x.item.name === '餐1-0')!
    expect(reasonsFor(c1, cond({ budget: { mode: 'per_person', amount: 100 } })).join('｜')).toContain('未達最低消費，改以 100 元計')
    const cc = cond({ budget: { mode: 'total', amount: 480 }, partySize: 2 })
    const c2 = candidates(idx, cc, NOON, 1).find((x) => x.item.name === '餐2-0')!
    const text = reasonsFor(c2, cc).join('｜')
    expect(text).toContain('每人實付 240 元（餐點 150 元＋必要附加費 90 元）')
    expect(text).toContain('2 人合計 480 元')
  })
  it('聊天流程：2 人總預算 480 會（在換批後）推薦共鍋店且卡片金額含附加費；479 不會；所有卡片金額都不超過預算', () => {
    const run = (amount: number) => {
      let s = initialChat(false)
      for (const t of [`總預算 ${amount}`, '2 人', '餐點不限']) s = send(s, t, idx)
      for (let i = 0; i < 4; i++) s = handleAction(s, { label: '換一批', action: 'reroll' }, idx)
      return s.msgs.flatMap((m) => m.cards ?? [])
    }
    const cards480 = run(480)
    const hit = cards480.find((c) => c.c.item.name === '餐2-0')
    expect(hit).toBeTruthy()
    expect(hit!.perPerson).toBe(240)
    expect(hit!.groupTotal).toBe(480)
    expect(cards480.every((c) => c.groupTotal <= 480)).toBe(true)
    const cards479 = run(479)
    expect(cards479.find((c) => c.c.item.name === '餐2-0')).toBeUndefined()
    expect(cards479.every((c) => c.groupTotal <= 479)).toBe(true)
  })
})

describe('店家列表的預算篩選', () => {
  const filt = (amount: number) => searchStores(idx, { ...emptyFilters(), budget: { mode: 'per_person', amount } }, NOON).map((x) => x.restaurant.name).sort()
  it('預算篩選採用完整用餐成本，且排除規則不完整與非固定價格的店', () => {
    expect(filt(100)).toEqual(['店0', '店1'])
    expect(filt(99)).toEqual(['店0'])
  })
  it('沒有預算限制時，現場標價與價格未提供的店仍列在一般店家列表', () => {
    const all = searchStores(idx, emptyFilters(), NOON).map((x) => x.restaurant.name)
    expect(all).toEqual(expect.arrayContaining(['店4', '店5', '店6']))
  })
})

describe('營業時間與供應時段', () => {
  const lateNight = ds([
    { r: {}, items: [{ priceTwd: 70 }], hours: () => ({ periods: [{ open: '18:00', close: '02:00' }] }) },
    { r: {}, items: [{ priceTwd: 70 }], hours: () => ({ dayStatus: 'closed', periods: [] }) },
    { r: {}, items: [{ priceTwd: 70 }], hours: () => ({ is24h: true, periods: [] }) },
  ])
  const li = buildIndex(lateNight)
  const open = (at: { weekday: number; minutes: number }) => names(li, cond({ openOnly: true }), at)
  it('跨午夜：前一天 18:00 開到隔天 02:00，01:30 仍營業、02:00 結束', () => {
    expect(open({ weekday: 2, minutes: 90 })).toEqual(['餐0-0', '餐2-0'])
    expect(open({ weekday: 2, minutes: 120 })).toEqual(['餐2-0'])
  })
  it('24 小時營業全天可用；公休店不出現', () => {
    expect(open({ weekday: 6, minutes: 4 * 60 })).toEqual(['餐2-0'])
  })
  it('宵夜指定用餐時間以該時間點判斷營業與供應', () => {
    const c = cond({ occasion: 'late_night', diningMinutes: 60, openOnly: true })
    expect(names(li, c, { weekday: 3, minutes: 12 * 60 })).toEqual(['餐0-0', '餐2-0'])
  })

  const limited = ds([
    { r: {}, items: [{ name: '週三四限定', availWeekdays: [3, 4], priceTwd: 100 }, { name: '十點後', availFrom: '10:00', priceTwd: 100 },
      { name: '午餐時段', availFrom: '11:00', availUntil: '14:00', priceTwd: 100 }, { name: '宵夜時段', availFrom: '22:00', availUntil: '02:00', priceTwd: 100 }, { name: '不限', priceTwd: 100 }] },
  ])
  const lx = buildIndex(limited)
  const at = (weekday: number, h: number, mi = 0) => names(lx, cond({}), { weekday, minutes: h * 60 + mi })
  it('星期限定：週三可點、週一不可', () => {
    expect(at(3, 12)).toContain('週三四限定')
    expect(at(1, 12)).not.toContain('週三四限定')
  })
  it('開始時間：9:59 不可、10:00 可', () => {
    expect(at(1, 9, 59)).not.toContain('十點後')
    expect(at(1, 10)).toContain('十點後')
  })
  it('結束時間不含：14:00 結束', () => {
    expect(at(1, 13, 59)).toContain('午餐時段')
    expect(at(1, 14)).not.toContain('午餐時段')
    expect(at(1, 10, 59)).not.toContain('午餐時段')
  })
  it('跨午夜供應：23:00 與次日 01:00 可點，03:00 不可', () => {
    expect(at(1, 23)).toContain('宵夜時段')
    expect(at(2, 1)).toContain('宵夜時段')
    expect(at(2, 3)).not.toContain('宵夜時段')
  })
  it('跨午夜加星期：週五 22:00 開始的時段，週六 01:00 仍可，週日 01:00 不可', () => {
    const m = M({ availWeekdays: [5], availFrom: '22:00', availUntil: '02:00' })
    expect(isAvailableAt(m, { weekday: 5, minutes: 23 * 60 })).toBe(true)
    expect(isAvailableAt(m, { weekday: 6, minutes: 60 })).toBe(true)
    expect(isAvailableAt(m, { weekday: 7, minutes: 60 })).toBe(false)
    expect(isAvailableAt(m, { weekday: 1, minutes: 60 })).toBe(false)
  })
  it('週日跨午夜延伸到週一', () => {
    const m = M({ availWeekdays: [7], availFrom: '22:00', availUntil: '02:00' })
    expect(isAvailableAt(m, { weekday: 1, minutes: 30 })).toBe(true)
  })
  it('供應時段說明：優先使用店家文字，否則由欄位組成', () => {
    expect(availabilityText(M({ availNote: '上午 10:00 後供應' }))).toBe('上午 10:00 後供應')
    expect(availabilityText(M({ availWeekdays: [3, 4], availFrom: '10:00' }))).toBe('限定供應：週三、週四 10:00 後')
    expect(availabilityText(M({}))).toBeNull()
  })
  it('用餐時間點買不到的限定餐點不會出現在 pickBatch 的推薦中', () => {
    const sorted = candidates(lx, cond({}), { weekday: 1, minutes: 9 * 60 }, 1)
    expect(pickBatch(sorted, new Set(), 3).map((c) => c.item.name)).not.toContain('十點後')
  })
})

describe('顯示文字與店家摘要', () => {
  it('價格文字：固定、秤重、現場標價、未提供、未確認', () => {
    expect(priceText(M({ priceTwd: 85 })).main).toBe('NT$ 85')
    expect(priceText(M({ priceMode: 'by_weight', weightUnitG: 100, priceTwd: 90 }))).toMatchObject({ main: '每 100 克 NT$ 90', comparable: false })
    expect(priceText(M({ priceMode: 'on_site', priceTwd: null }))).toMatchObject({ main: '現場標價', comparable: false })
    expect(priceText(M({ priceMode: 'not_provided', priceTwd: null })).main).toBe('價格未提供')
    expect(priceText(M({ priceTwd: null })).main).toBe('價格未確認')
  })
  it('用餐規則條列', () => {
    expect(diningRuleLines(R({ minSpendTwd: 80, minSpendBasis: 'per_person' }))).toEqual(['最低消費：每人 80 元'])
    expect(diningRuleLines(R({ surchargePerPersonTwd: 90 }))).toEqual(['必要附加費：每人 90 元（菜單標價之外另付）'])
    expect(diningRuleLines(R({ minSpendTwd: 70, minSpendBasis: 'unknown', costComplete: false })).join('')).toContain('計算方式未確認')
    expect(diningRuleLines(R({}))).toEqual([])
  })
  it('店家卡片標示', () => {
    const items = [M({ priceMode: 'by_weight', weightUnitG: 100, priceTwd: 90 })]
    expect(storeFlags(R({ minSpendTwd: 80, minSpendBasis: 'per_person', surchargePerPersonTwd: 90 }), items)).toEqual(['最低消費 80 元／人', '另加附加費 90 元／人', '秤重計價'])
    expect(storeFlags(R({}), [M({ priceMode: 'on_site', priceTwd: null })])).toEqual(['現場標價'])
    expect(storeFlags(R({}), [M({ priceMode: 'not_provided', priceTwd: null }), M({ priceMode: 'not_provided', priceTwd: null })])).toEqual(['價格未提供'])
  })
  it('店家摘要：秤重的 90 元不會被當成主餐價格區間', () => {
    const weighIdx = buildIndex(ds([{ r: {}, items: [{ priceMode: 'by_weight', weightUnitG: 100, priceTwd: 90 }] }]))
    const res = searchStores(weighIdx, emptyFilters(), NOON)[0]
    const sum = summarizeStore(res, weighIdx.itemsByStore.get('r0')!)
    expect(sum.range).toBeNull()
    expect(sum.hint).toContain('秤重')
  })
  it('只有現場標價或價格未提供的店，摘要說明原因而不是顯示「價格未確認」', () => {
    for (const [mode, word] of [['on_site', '現場標價'], ['not_provided', '未提供']] as const) {
      const i = buildIndex(ds([{ r: {}, items: [{ priceMode: mode, priceTwd: null, priceConfirmedAt: null }] }]))
      const res = searchStores(i, emptyFilters(), NOON)[0]
      expect(summarizeStore(res, i.itemsByStore.get('r0')!).hint).toContain(word)
    }
  })
})

describe('參考價格（只依菜單照片、尚未確認現行售價）', () => {
  const refIdx = buildIndex(ds([
    { r: {}, items: [{ priceTwd: 80, priceStatus: 'reference', priceEvidence: 'menu_photo', priceConfirmedAt: '2026-12-14' }] },
    { r: {}, items: [{ priceTwd: 80 }] },
  ]))
  it('參考價格可參與預算比對（價格是明確數字），但推薦理由必須標示為參考價格並說明來源與日期', () => {
    const c = cond({ budget: { mode: 'per_person', amount: 100 } })
    const got = candidates(refIdx, c, NOON, 1)
    expect(got).toHaveLength(2)
    const ref = got.find((x) => x.item.priceStatus === 'reference')!
    const text = reasonsFor(ref, c).join('｜')
    expect(text).toContain('參考價格 80 元')
    expect(text).toContain('尚未向店家確認現行售價')
    expect(text).toContain('依菜單照片')
    expect(text).toContain('資料取得於 2026-12-14')
    const normal = got.find((x) => x.item.priceStatus === 'confirmed')!
    expect(reasonsFor(normal, c).join('｜')).not.toContain('參考價格')
  })
  it('價格文字：參考價格附註，確認價格不附註；店家卡片旗標', () => {
    expect(priceText(M({ priceStatus: 'reference', priceEvidence: 'menu_photo' })).sub).toBe('參考價格')
    expect(priceText(M({})).sub).toBeNull()
    expect(storeFlags(R({}), [M({ priceStatus: 'reference', priceEvidence: 'menu_photo' })])).toContain('參考價格')
    expect(storeFlags(R({}), [M({})])).not.toContain('參考價格')
  })
  it('參考價格過期（超過 180 天）後不再參與推薦', () => {
    const stale = buildIndex(ds([{ r: {}, items: [{ priceTwd: 80, priceStatus: 'reference', priceEvidence: 'menu_photo', priceIsStale: true }] }]))
    expect(candidates(stale, cond({}), NOON, 1)).toHaveLength(0)
  })
})
