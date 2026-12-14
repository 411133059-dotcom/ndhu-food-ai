import { describe, expect, it } from 'vitest'
import { affordable, perPersonLimit } from './budget'
import { candidates, buildIndex, defaultConditions, pickBatch, searchStores, emptyFilters } from './engine'
import { getOpenState } from './hours'
import { parseText } from './chatParser'
import { buildMockDataset } from '../data/mockData'
import { initialChat, send } from '../state/chat'
import type { BusinessDay, Restaurant } from '../types'

const R = (o: Partial<Restaurant> = {}): Restaurant => ({ id: 'x', code: 'X', name: 'x', address: '', phone: null, storeTypes: [], cuisines: [], operationConfirmedAt: '', hoursConfirmedAt: '', hoursIsStale: false, scheduleAlert: null, hoursNote: null, sourceId: '', dataUpdatedAt: '', isMock: true, minSpendTwd: null, minSpendBasis: null, surchargePerPersonTwd: null, costComplete: true, diningNote: null, hoursSourceId: null, ...o })
const day = (w: number, spec: Partial<BusinessDay>): BusinessDay => ({ restaurantId: 'x', weekday: w, dayStatus: 'open', periods: [], is24h: false, ...spec })
const week = (f: (w: number) => Partial<BusinessDay>) => [1, 2, 3, 4, 5, 6, 7].map((w) => day(w, f(w)))
const m = (h: number, mi = 0) => h * 60 + mi

describe('營業狀態（architecture 9.3）', () => {
  const lunchDinner = week(() => ({ periods: [{ open: '11:00', close: '14:00' }, { open: '17:00', close: '21:00' }] }))
  it('營業中／非營業', () => {
    expect(getOpenState(R(), lunchDinner, { weekday: 1, minutes: m(12) })).toBe('OPEN_SCHEDULED')
    expect(getOpenState(R(), lunchDinner, { weekday: 1, minutes: m(15) })).toBe('CLOSED_SCHEDULED')
  })
  it('跨午夜，結束時間不含', () => {
    const late = week((w) => (w === 1 ? { periods: [{ open: '17:00', close: '02:00' }] } : { dayStatus: 'closed' }))
    expect(getOpenState(R(), late, { weekday: 2, minutes: m(1, 30) })).toBe('OPEN_SCHEDULED')
    expect(getOpenState(R(), late, { weekday: 2, minutes: m(2) })).toBe('CLOSED_SCHEDULED')
  })
  it('24 小時、公休、未知、過期、臨時異動', () => {
    expect(getOpenState(R(), week(() => ({ is24h: true })), { weekday: 4, minutes: m(3) })).toBe('OPEN_SCHEDULED')
    const closed = week((w) => (w === 3 ? { dayStatus: 'closed' } : { periods: [{ open: '00:00', close: '23:59' }] }))
    expect(getOpenState(R(), closed, { weekday: 3, minutes: m(12) })).toBe('CLOSED_SCHEDULED')
    const unk = week((w) => (w === 3 ? { dayStatus: 'unknown' } : { periods: [{ open: '09:00', close: '18:00' }] }))
    expect(getOpenState(R(), unk, { weekday: 3, minutes: m(12) })).toBe('UNCONFIRMED')
    expect(getOpenState(R({ hoursIsStale: true }), lunchDinner, { weekday: 1, minutes: m(12) })).toBe('UNCONFIRMED')
    expect(getOpenState(R({ scheduleAlert: '異動' }), lunchDinner, { weekday: 1, minutes: m(12) })).toBe('UNCONFIRMED')
  })
})

describe('預算（architecture 9.5）', () => {
  it('每人上限等於符合、超過不符合', () => {
    expect(affordable(150, { mode: 'per_person', amount: 150 }, 1)).toBe(true)
    expect(affordable(151, { mode: 'per_person', amount: 150 }, 1)).toBe(false)
  })
  it('總預算 450、4 人：112 符合、113 不符合', () => {
    const b = { mode: 'total' as const, amount: 450 }
    expect(affordable(112, b, 4)).toBe(true)
    expect(affordable(113, b, 4)).toBe(false)
    expect(perPersonLimit(b, 4)).toBe(112)
  })
})

describe('推薦引擎（測試資料）', () => {
  const idx = buildIndex(buildMockDataset())
  const now = { weekday: 3, minutes: m(12) }
  it('每批最多 3 筆、店家不重複、不放寬條件', () => {
    const c = { ...defaultConditions(), budget: { mode: 'per_person' as const, amount: 100 } }
    const batch = pickBatch(candidates(idx, c, now, 1), new Set())
    expect(batch.length).toBe(3)
    expect(new Set(batch.map((b) => b.restaurant.id)).size).toBe(3)
    expect(batch.every((b) => (b.item.priceTwd as number) <= 100)).toBe(true)
  })
  it('推薦不含價格未確認或過期的餐點', () => {
    const all = candidates(idx, { ...defaultConditions(), scope: 'all' }, now, 1)
    expect(all.every((x) => x.item.priceTwd !== null && !x.item.priceIsStale)).toBe(true)
  })
  it('素食只含已確認素食；僅營業中只含營業中', () => {
    const v = candidates(idx, { ...defaultConditions(), vegetarianOnly: true, scope: 'all' }, now, 1)
    expect(v.length).toBeGreaterThan(0)
    expect(v.every((x) => x.item.vegetarian === 'yes')).toBe(true)
    const o = candidates(idx, { ...defaultConditions(), openOnly: true }, now, 1)
    expect(o.every((x) => x.state === 'OPEN_SCHEDULED')).toBe(true)
  })
  it('換一批不重複已推薦餐點', () => {
    const sorted = candidates(idx, defaultConditions(), now, 7)
    const a = pickBatch(sorted, new Set())
    const b = pickBatch(sorted, new Set(a.map((x) => x.item.id)))
    expect(b.some((x) => a.some((y) => y.item.id === x.item.id))).toBe(false)
  })
  it('搜尋：店名與餐點關鍵字', () => {
    expect(searchStores(idx, { ...emptyFilters(), q: '牛肉麵' }, now).map((r) => r.restaurant.code)).toContain('T001')
  })
})

describe('規則式聊天流程', () => {
  const idx = buildIndex(buildMockDataset())
  it('解析：總預算與人數', () => {
    const p = parseText('我們4個人總預算600')
    expect(p.partySize).toBe(4)
    expect(p.budgetAmount).toBe(600)
    expect(p.budgetMode).toBe('total')
    expect(parseText('每人 120').budgetMode).toBe('per_person')
    expect(parseText('不限預算').budgetNone).toBe(true)
  })
  it('完整流程：預算→人數→偏好→推薦 3 間→換一批', () => {
    let s = initialChat()
    s = send(s, '總預算 600', idx)
    s = send(s, '4 人', idx)
    s = send(s, '餐點不限', idx)
    const rec = [...s.msgs].reverse().find((x) => x.cards)!
    expect(rec.cards!.length).toBe(3)
    expect(new Set(rec.cards!.map((c) => c.c.restaurant.id)).size).toBe(3)
    expect(rec.cards!.every((c) => c.groupTotal === c.perPerson * 4)).toBe(true)
    s = send(s, '換一批', idx)
  })
  it('一次給完整條件就直接推薦；多人線索未給人數會追問', () => {
    let s = send(initialChat(), '每人 150，2 人，想吃日式', idx)
    expect([...s.msgs].some((x) => x.cards)).toBe(true)
    s = send(initialChat(), '我們一起吃，每人 100', idx)
    expect(s.msgs[s.msgs.length - 1].text).toContain('幾個人')
  })
})
