// 營業時間顯示：有資料（參考／已確認）、完全沒有資料、來源衝突、部分星期待確認；
// 午晚分段、公休、跨午夜、24 小時；店家卡片、詳細頁、推薦理由用字一致；未確認的時間不說「一定營業中／休息中」。
import type { ReactElement } from 'react'
import { describe, expect, it } from 'vitest'
import { renderToString } from 'react-dom/server'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { Ctx } from '../state/DataContext'
import { buildIndex, candidates, defaultConditions, reasonsFor } from '../lib/engine'
import { describeDay, getOpenState } from '../lib/hours'
import { hoursInfoFor, openStateLabel } from '../lib/hoursInfo'
import { Layout } from '../components/Layout'
import { DishCard } from '../components/DishCard'
import { Stores } from './Stores'
import { StoreDetail } from './StoreDetail'
import type { BusinessDay, Dataset, MenuItem, Restaurant } from '../types'

const base = { phone: null, storeTypes: ['正餐'] as Restaurant['storeTypes'], cuisines: [], operationConfirmedAt: '2026-12-10', hoursConfirmedAt: '2026-12-14', hoursIsStale: false, scheduleAlert: null, hoursNote: null as string | null, sourceId: 's1', dataUpdatedAt: '2026-12-14T00:00:00Z', isMock: false,
  minSpendTwd: null, minSpendBasis: null, surchargePerPersonTwd: null, costComplete: true, diningNote: null, hoursSourceId: 'hs' as string | null }
const R = (id: string, name: string, over: Partial<Restaurant> = {}): Restaurant => ({ ...base, id, code: id.toUpperCase(), name, address: '花蓮', ...over })
const restaurants: Restaurant[] = [
  R('a', '參考時間店'),                                                       // Google Maps 參考時間：午晚分段、公休、24 小時、跨午夜
  R('b', '沒有資料店', { hoursConfirmedAt: null, hoursIsStale: true, hoursSourceId: null }),
  R('c', '來源衝突店', { hoursConfirmedAt: null, hoursIsStale: true, hoursSourceId: null, hoursNote: 'Google Maps 與店家菜單標示的營業時間不一致' }),
  R('d', '已確認時間店', { hoursSourceId: 'hc' }),
  R('e', '週三待確認店', { hoursNote: '週三：Google Maps 與菜單標示不一致' }),
]
const mi = (id: string, rid: string): MenuItem => ({ id, code: `${rid}-M1`, restaurantId: rid, name: `${rid}餐`, description: null, priceTwd: 100, priceConfirmedAt: '2026-12-14', priceIsStale: false, role: '主餐', isMeal: 'yes', vegetarian: 'unknown',
  dishKinds: [], sourceId: 's1', priceMode: 'fixed', weightUnitG: null, priceEvidence: null, priceStatus: 'confirmed', availWeekdays: null, availFrom: null, availUntil: null, availNote: null } as unknown as MenuItem)
const menuItems = restaurants.map((r) => mi(`${r.id}1`, r.id))
const day = (rid: string, weekday: number, over: Partial<BusinessDay> = {}): BusinessDay => ({ restaurantId: rid, weekday, dayStatus: 'open', periods: [{ open: '11:00', close: '20:00' }], is24h: false, ...over })
const unknown = (rid: string, weekday: number): BusinessDay => day(rid, weekday, { dayStatus: 'unknown', periods: [] })
const hours: BusinessDay[] = [
  day('a', 1, { periods: [{ open: '11:30', close: '14:00' }, { open: '17:00', close: '20:00' }] }),   // 週一 午餐＋晚餐
  day('a', 2, { dayStatus: 'closed', periods: [] }),                                                    // 週二 公休
  day('a', 3, { is24h: true, periods: [] }),                                                            // 週三 24 小時
  day('a', 4), day('a', 5, { periods: [{ open: '22:00', close: '02:00' }] }),                           // 週五 跨午夜
  day('a', 6, { dayStatus: 'closed', periods: [] }), day('a', 7),
  ...[1, 2, 3, 4, 5, 6, 7].map((w) => unknown('b', w)),
  ...[1, 2, 3, 4, 5, 6, 7].map((w) => unknown('c', w)),
  ...[1, 2, 3, 4, 5, 6, 7].map((w) => day('d', w)),
  ...[1, 2, 4, 5, 6, 7].map((w) => day('e', w)), unknown('e', 3),
]
const ds: Dataset = {
  restaurants, menuItems, hours,
  sources: [{ id: 's1', type: '其他', publicLabel: '菜單', retrievedOn: '2026-12-14' },
    { id: 'hs', type: '其他', publicLabel: 'Google Maps 營業時間（2026-12-14 查閱，未向店家確認）', retrievedOn: '2026-12-14' },
    { id: 'hc', type: '店家提供', publicLabel: '店家提供的營業時間', retrievedOn: '2026-12-14' }],
  staleDays: 180, dataUpdatedAt: '2026-12-14T00:00:00Z', isMock: false,
}
const idx = buildIndex(ds)
const wrap = (el: ReactElement, path = '/') => renderToString(
  <Ctx.Provider value={{ idx, loading: false, error: null, kind: 'supabase', reload: () => {} }}>
    <MemoryRouter initialEntries={[path]}><Routes><Route element={<Layout />}><Route path="stores" element={<Stores />} /><Route path="stores/:id" element={<StoreDetail />} /><Route path="*" element={el} /></Route></Routes></MemoryRouter>
  </Ctx.Provider>)
const detail = (id: string) => wrap(<></>, `/stores/${id}`)
const list = () => wrap(<></>, '/stores')
const at = (weekday: number, h: number, m = 0) => ({ weekday, minutes: h * 60 + m })
const REF = '參考營業時間，尚未向店家確認'

describe('營業時間資料狀態', () => {
  const kind = (id: string) => hoursInfoFor(ds.restaurants.find((r) => r.id === id)!, ds.hours, ds.sources)
  it('參考／無資料／來源衝突／已確認／部分待確認', () => {
    expect(kind('a').kind).toBe('reference')
    expect(kind('b').kind).toBe('none')
    expect(kind('c').kind).toBe('pending')
    expect(kind('d').kind).toBe('confirmed')
    expect(kind('e')).toMatchObject({ kind: 'reference', knownDays: 6, partial: true })
  })
  it('徽章用字：未確認的時間不說「一定營業中／休息中」', () => {
    expect(openStateLabel('OPEN_SCHEDULED', 'reference')).toBe('依參考時間營業中')
    expect(openStateLabel('CLOSED_SCHEDULED', 'reference')).toBe('依參考時間非營業')
    expect(openStateLabel('OPEN_SCHEDULED', 'confirmed')).toBe('依表定時間營業中')
    expect(openStateLabel('UNCONFIRMED', 'none')).toBe('營業時間尚未取得')
    expect(openStateLabel('UNCONFIRMED', 'pending')).toBe('營業時間待確認')
    expect(openStateLabel('UNCONFIRMED', 'reference')).toBe('營業時間待確認')
    for (const k of ['none', 'pending'] as const) expect(openStateLabel('UNCONFIRMED', k)).not.toMatch(/營業中|休息|非營業/)
  })
  it('沒有資料與來源衝突的店，任何時間點都是 UNCONFIRMED（不猜測）；部分待確認的店只有待確認那天（與隔天凌晨）是 UNCONFIRMED', () => {
    for (const id of ['b', 'c']) for (const w of [1, 3, 6, 7]) expect(getOpenState(ds.restaurants.find((r) => r.id === id)!, ds.hours, at(w, 12))).toBe('UNCONFIRMED')
    const e = ds.restaurants.find((r) => r.id === 'e')!
    expect(getOpenState(e, ds.hours, at(3, 12))).toBe('UNCONFIRMED')
    expect(getOpenState(e, ds.hours, at(2, 12))).toBe('OPEN_SCHEDULED')
  })
})

describe('分段、公休、跨午夜、24 小時', () => {
  const a = ds.restaurants.find((r) => r.id === 'a')!
  it('文字：午餐與晚餐分段、公休、24 小時、跨午夜', () => {
    const d = (w: number) => ds.hours.find((x) => x.restaurantId === 'a' && x.weekday === w)
    expect(describeDay(d(1))).toBe('11:30–14:00、17:00–20:00')
    expect(describeDay(d(2))).toBe('公休')
    expect(describeDay(d(3))).toBe('24 小時營業')
    expect(describeDay(d(5))).toBe('22:00–02:00')
    expect(describeDay(undefined)).toBe('待確認')
  })
  it('狀態：午休不營業、晚餐營業、公休、24 小時、跨午夜延伸到隔天凌晨', () => {
    expect(getOpenState(a, ds.hours, at(1, 12))).toBe('OPEN_SCHEDULED')
    expect(getOpenState(a, ds.hours, at(1, 15))).toBe('CLOSED_SCHEDULED')
    expect(getOpenState(a, ds.hours, at(1, 18))).toBe('OPEN_SCHEDULED')
    expect(getOpenState(a, ds.hours, at(2, 12))).toBe('CLOSED_SCHEDULED')
    expect(getOpenState(a, ds.hours, at(3, 3))).toBe('OPEN_SCHEDULED')
    expect(getOpenState(a, ds.hours, at(5, 23))).toBe('OPEN_SCHEDULED')
    expect(getOpenState(a, ds.hours, at(6, 1))).toBe('OPEN_SCHEDULED')       // 週五 22:00–02:00 延伸到週六 01:00
    expect(getOpenState(a, ds.hours, at(6, 3))).toBe('CLOSED_SCHEDULED')
  })
})

describe('詳細頁', () => {
  it('參考營業時間：顯示具體時段、標示「參考營業時間，尚未向店家確認」與來源，不宣稱已確認', () => {
    const h = detail('a')
    expect(h).toContain(REF)
    expect(h).toContain('11:30–14:00、17:00–20:00')
    expect(h).toContain('24 小時營業')
    expect(h).toContain('營業時間來源：Google Maps 營業時間（2026-12-14 查閱，未向店家確認）')
    expect(h).toContain('營業狀態是依已蒐集的參考時間判斷')
  })
  it('完全沒有資料：顯示「營業時間尚未取得」，沒有 7 天「未確認」表格，也沒有誤導的「超過 180 天」提示', () => {
    const h = detail('b')
    expect(h).toContain('營業時間尚未取得')
    expect(h).not.toContain('<table class="hours"')
    expect(h).not.toContain('超過 180 天')
    expect(h).not.toContain(REF)
  })
  it('來源衝突：顯示「營業時間待確認」與說明，不列出任何猜測的時段', () => {
    const h = detail('c')
    expect(h).toContain('營業時間待確認')
    expect(h).toContain('Google Maps 與店家菜單標示的營業時間不一致')
    expect(h).not.toContain('<table class="hours"')
    expect(h).not.toContain('營業時間尚未取得')
  })
  it('已確認的營業時間正常顯示，不加「參考」標示', () => {
    const h = detail('d')
    expect(h).toContain('11:00–20:00')
    expect(h).not.toContain(REF)
    expect(h).toContain('營業狀態是依已蒐集的表定時間判斷')
  })
  it('部分星期待確認：該日顯示「待確認」並提醒，其他日子照常顯示；店家的營業時間說明會顯示', () => {
    const h = detail('e')
    expect(h).toContain('待確認')
    expect(h).toContain('部分星期的營業時間待確認')
    expect(h).toContain('週三：Google Maps 與菜單標示不一致')
    expect(h).toContain('11:00–20:00')
  })
})

describe('店家列表卡片與推薦結果用字與詳細頁一致', () => {
  const l = list()
  it('卡片：每家店都有營業時間一行，不留白', () => {
    expect(l).toContain('營業時間尚未取得')
    expect(l).toContain('營業時間待確認')
    expect(l).toContain(REF)
    expect((l.match(/class="sc-hours/g) ?? []).length).toBe(5)
  })
  it('推薦理由與推薦卡片：參考時間、尚未取得、待確認都用同樣的字', () => {
    const cands = candidates(idx, defaultConditions(), at(1, 12), 1)
    const by = (id: string) => cands.find((c) => c.restaurant.id === id)!
    const reasons = (id: string) => reasonsFor(by(id), defaultConditions()).join('｜')
    expect(reasons('a')).toContain(`依參考營業時間判斷為營業時段（${REF}`)
    expect(reasons('b')).toContain('營業時間尚未取得')
    expect(reasons('c')).toContain('營業時間待確認')
    expect(reasons('d')).toContain('依表定時間營業中')
    const card = (id: string) => wrap(<DishCard rank={1} card={{ c: by(id), reasons: reasonsFor(by(id), defaultConditions()), partySize: 1, perPerson: 100, groupTotal: 100 }} />, '/x')
    expect(card('a')).toContain(REF)
    expect(card('b')).toContain('營業時間尚未取得')
    expect(card('c')).toContain('營業時間待確認')
  })
})
