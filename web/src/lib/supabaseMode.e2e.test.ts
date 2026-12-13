// 本機端對端：網站 supabase 模式 ← 模擬 REST（本機嵌入式資料庫，已用 ETL 匯入 56 家「模擬店家」）。
// 只在設定 E2E_REST_URL 時執行（見 supabase/README.md「本機端對端」）。不連線任何真實服務。
import { beforeAll, describe, expect, it } from 'vitest'
import { createSupabaseDataSource } from './supabaseDataSource'
import type { Dataset } from '../types'
import { buildIndex, candidates, defaultConditions, emptyFilters, pickBatch, searchStores } from './engine'
import { getOpenState } from './hours'
import { buildMockDataset } from '../data/mockData'

const URL_ = process.env.E2E_REST_URL
const at = (weekday: number, h: number, m = 0) => ({ weekday, minutes: h * 60 + m })

describe.skipIf(!URL_)('supabase 模式（本機模擬環境）', () => {
  let ds: Dataset
  let idx: ReturnType<typeof buildIndex>
  beforeAll(async () => { ds = await createSupabaseDataSource(URL_!, 'sb_publishable_local_e2e').load(); idx = buildIndex(ds) })
  const mockNames = new Set(buildMockDataset().restaurants.map((r) => r.name))

  it('五個 views 都讀到資料，且完全沒有測試資料', () => {
    expect(ds.isMock).toBe(false)
    expect(ds.restaurants.length).toBe(52)              // 56 家匯入：2 家待確認、2 家價格全過期 → 不公開
    expect(ds.menuItems.length).toBeGreaterThan(150)
    expect(ds.hours.length).toBeGreaterThan(300)
    expect(ds.sources.length).toBe(2)
    expect(ds.staleDays).toBe(180)
    expect(ds.dataUpdatedAt).toMatch(/^\d{4}-\d{2}-\d{2}/)
    for (const r of ds.restaurants) { expect(r.isMock).toBe(false); expect(mockNames.has(r.name)).toBe(false) }
    const codes = new Set(ds.restaurants.map((r) => r.code))
    for (const hidden of ['R009', 'R010', 'R011', 'R012']) expect(codes.has(hidden)).toBe(false)
    expect(ds.menuItems.every((m) => ds.restaurants.some((r) => r.id === m.restaurantId))).toBe(true)
  })

  it('不含不公開欄位', () => {
    const s = JSON.stringify(ds)
    for (const bad of ['內部備註', 'etl_row_hash', 'updated_via', 'private_contact']) expect(s).not.toContain(bad)
  })

  it('搜尋與篩選', () => {
    const t = at(1, 12)
    expect(searchStores(idx, emptyFilters(), t)).toHaveLength(52)
    expect(searchStores(idx, { ...emptyFilters(), q: '模擬店家 007' }, t).map((x) => x.restaurant.code)).toEqual(['R007'])
    const breakfast = searchStores(idx, { ...emptyFilters(), storeTypes: ['早餐'] }, t)
    expect(breakfast.length).toBeGreaterThan(5)
    expect(breakfast.every((x) => x.restaurant.storeTypes.includes('早餐'))).toBe(true)
    const veg = searchStores(idx, { ...emptyFilters(), vegetarianOnly: true }, t)
    expect(veg.length).toBeGreaterThan(0)
    expect(veg.every((x) => x.matched.every((m) => m.vegetarian === 'yes'))).toBe(true)
    const budget = searchStores(idx, { ...emptyFilters(), budget: { mode: 'per_person', amount: 60 } }, t)
    expect(budget.length).toBeGreaterThan(0)
    expect(budget.every((x) => x.matched.length > 0 && x.matched.every((m) => m.priceTwd !== null && m.priceTwd <= 60))).toBe(true)
  })

  it('營業時間：多時段、跨午夜、公休、未確認、臨時異動', () => {
    const r = (code: string) => idx.ds.restaurants.find((x) => x.code === code)!
    expect(getOpenState(r('R015'), ds.hours, at(1, 12))).toBe('OPEN_SCHEDULED')      // 午晚兩段
    expect(getOpenState(r('R015'), ds.hours, at(1, 15))).toBe('CLOSED_SCHEDULED')
    expect(getOpenState(r('R015'), ds.hours, at(1, 18))).toBe('OPEN_SCHEDULED')
    expect(getOpenState(r('R014'), ds.hours, at(3, 1, 30))).toBe('OPEN_SCHEDULED')   // 18:00–02:00 跨午夜（前一天延伸）
    expect(getOpenState(r('R014'), ds.hours, at(3, 12))).toBe('CLOSED_SCHEDULED')
    expect(getOpenState(r('R022'), ds.hours, at(6, 12))).toBe('UNCONFIRMED')         // 週六未確認
    expect(getOpenState(r('R022'), ds.hours, at(7, 12))).toBe('UNCONFIRMED')         // 週日公休，但前一天（週六）未確認 → 保守顯示未確認
    expect(getOpenState(r('R022'), ds.hours, at(1, 3))).toBe('CLOSED_SCHEDULED')     // 週日公休、週一尚未開始
    expect(getOpenState(r('R003'), ds.hours, at(1, 12))).toBe('UNCONFIRMED')         // 沒有營業時間資料
    expect(r('R005').scheduleAlert).toContain('今日臨時公休')
    expect(getOpenState(r('R005'), ds.hours, at(1, 12))).toBe('UNCONFIRMED')
    expect(r('R008').scheduleAlert).toContain('期中考週')                              // schedule_changes 生效中
    expect(getOpenState(r('R008'), ds.hours, at(1, 12))).toBe('UNCONFIRMED')
  })

  it('聊天推薦：預設一餐、每批 3 家、一店一道、換一批不重複', () => {
    const now = at(2, 12)
    const sorted = candidates(idx, defaultConditions(), now, 42)
    expect(sorted.length).toBeGreaterThan(20)
    expect(sorted.every((c) => c.item.isMeal === 'yes' && c.item.priceTwd !== null && !c.item.priceIsStale)).toBe(true)
    const shown = new Set<string>()
    const seen: string[] = []
    for (let i = 0; i < 4; i++) {
      const b = pickBatch(sorted, shown)
      expect(b).toHaveLength(3)
      expect(new Set(b.map((x) => x.restaurant.id)).size).toBe(3)
      b.forEach((x) => { shown.add(x.item.id); seen.push(x.item.id) })
    }
    expect(new Set(seen).size).toBe(12)   // 換一批不重複推薦同一道餐點
    expect(sorted.every((c) => !mockNames.has(c.restaurant.name))).toBe(true)
  })
})
