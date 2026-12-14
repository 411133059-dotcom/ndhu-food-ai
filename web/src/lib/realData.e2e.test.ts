// 完整流程驗證：Excel →（ETL 匯入）→ 資料庫（本機 PGlite）→ 匿名 REST → 網站資料層與推薦引擎。
// 只在設定 E2E_REAL_REST_URL（與 E2E_EXPECT_PUBLIC）時執行；資料來自本機、不進版控的「模擬全部確認後」Excel。
// 不連線任何真實服務。流程見 supabase/PRODUCTION_SETUP.md 第 11 節與 docs 的演練說明。
import { beforeAll, describe, expect, it } from 'vitest'
import { createSupabaseDataSource } from './supabaseDataSource'
import type { Dataset } from '../types'
import { buildIndex, candidates, defaultConditions, emptyFilters, reasonsFor, searchStores } from './engine'
import { getOpenState } from './hours'
import { costOf } from './cost'

const URL_ = process.env.E2E_REAL_REST_URL
const EXPECT_PUBLIC = Number(process.env.E2E_EXPECT_PUBLIC ?? 0)
const at = (weekday: number, h: number, m = 0) => ({ weekday, minutes: h * 60 + m })
const NOON = at(3, 12)
const budget = (amount: number) => ({ ...defaultConditions(), budget: { mode: 'per_person' as const, amount } })

describe.skipIf(!URL_)('正式資料流程（Excel → ETL → 資料庫 → 網站）', () => {
  let ds: Dataset
  let idx: ReturnType<typeof buildIndex>
  const store = (code: string) => ds.restaurants.find((r) => r.code === code)!
  const item = (code: string) => ds.menuItems.find((m) => m.code === code)
  beforeAll(async () => { ds = await createSupabaseDataSource(URL_!, 'sb_publishable_local_e2e').load(); idx = buildIndex(ds) })

  it('公開店家數符合預期；R048、R020 不公開；其餘規則店家依確認狀態公開', () => {
    expect(ds.isMock).toBe(false)
    expect(ds.restaurants.length).toBe(EXPECT_PUBLIC)
    const codes = new Set(ds.restaurants.map((r) => r.code))
    expect(codes.has('R048')).toBe(false)
    expect(codes.has('R020')).toBe(false)
    for (const c of ['R005', 'R035', 'R042', 'R017', 'R019', 'R034', 'R036', 'R039', 'R049']) expect(codes.has(c)).toBe(true)
  })

  it('沒有任何內部字樣或內部欄位外洩；已公開店家的說明乾淨', () => {
    const dirty = /待核|待確認|待補|待合併|線索|遮擋|模糊|照片標價|現行價格待|原主檔/
    for (const m of ds.menuItems) expect(m.description ?? '', m.code).not.toMatch(dirty)
    const all = JSON.stringify(ds)
    for (const bad of ['內部備註', 'etl_row_hash', 'updated_via', 'internal_note', 'admin_notes']) expect(all).not.toContain(bad)
  })

  it('照片標價以「參考價格」公開，保留依據與資料取得日期；已公開 7 家維持確認價格', () => {
    const refs = ds.menuItems.filter((m) => m.priceStatus === 'reference')
    expect(refs.length).toBeGreaterThan(1500)
    for (const m of refs) {
      expect(m.priceEvidence, m.code).toBe('menu_photo')
      expect(String(m.priceConfirmedAt).slice(0, 10), m.code).toBe('2026-12-14')
      expect(m.priceMode, m.code).toBe('fixed')
    }
    for (const m of ds.menuItems.filter((x) => /^R0(07|09|15|45|50|51|52)-/.test(x.code) && x.priceTwd !== null)) expect(m.priceStatus, m.code).toBe('confirmed')
    expect(item('R001-M001')!.priceStatus).toBe('reference')
  })

  it('275 筆存疑價格不被採用：沒有價格，也沒有因此擋住同店其他餐點', () => {
    const doubtful = ds.menuItems.filter((m) => m.priceMode === 'fixed' && m.priceTwd === null)
    expect(doubtful.length).toBeGreaterThan(100)
    expect(store('R010')).toBeTruthy()
    expect(ds.menuItems.filter((m) => m.restaurantId === store('R010').id && m.priceTwd !== null).length).toBeGreaterThan(5)
  })

  it('R035 秤重、R005 現場標價、R042 價格未提供：可在店家列表看到，但不進預算推薦與預算篩選', () => {
    expect(item('R035-M001')).toMatchObject({ priceMode: 'by_weight', priceTwd: 90, weightUnitG: 100, priceStatus: 'confirmed' })
    expect(item('R005-M001')).toMatchObject({ priceMode: 'on_site', priceTwd: null })
    expect(item('R042-M001')).toMatchObject({ priceMode: 'not_provided', priceTwd: null })
    const listed = new Set(searchStores(idx, emptyFilters(), NOON).map((x) => x.restaurant.code))
    for (const c of ['R005', 'R035', 'R042']) expect(listed.has(c), c).toBe(true)
    const inBudget = new Set(searchStores(idx, { ...emptyFilters(), budget: { mode: 'per_person', amount: 5000 } }, NOON).map((x) => x.restaurant.code))
    const recommended = new Set(candidates(idx, budget(5000), NOON, 7).map((c) => c.restaurant.code))
    for (const c of ['R005', 'R035', 'R042', 'R017']) { expect(inBudget.has(c), `${c} 篩選`).toBe(false); expect(recommended.has(c), `${c} 推薦`).toBe(false) }
    expect(recommended.size).toBeGreaterThan(25)
  })

  it('最低消費與附加費：R019 每人低消 400、R049 每人加收 90、R017 規則不完整；預算以完整用餐成本計算', () => {
    expect(store('R019')).toMatchObject({ minSpendTwd: 400, minSpendBasis: 'per_person', costComplete: true })
    expect(store('R049')).toMatchObject({ surchargePerPersonTwd: 90, costComplete: true })
    expect(store('R017')).toMatchObject({ minSpendTwd: 70, minSpendBasis: 'unknown', costComplete: false })
    const r019 = candidates(idx, budget(399), NOON, 1).filter((c) => c.restaurant.code === 'R019')
    expect(r019).toHaveLength(0)                                         // 低消 400 > 預算 399，即使單品只要 60 元
    const r049 = candidates(idx, budget(5000), at(3, 18), 1).find((c) => c.restaurant.code === 'R049')
    if (r049) expect(r049.cost.perPerson).toBe(r049.item.priceTwd! + 90)
    for (const c of candidates(idx, budget(120), NOON, 3)) {
      const cost = costOf(c.item, c.restaurant, 1)!
      expect(cost.perPerson, c.item.code).toBeLessThanOrEqual(120)
    }
  })

  it('推薦理由對參考價格明確標示，且不宣稱是最新售價', () => {
    const c = candidates(idx, budget(200), NOON, 5).find((x) => x.item.priceStatus === 'reference')!
    expect(c).toBeTruthy()
    const text = reasonsFor(c, budget(200)).join('｜')
    expect(text).toContain('參考價格')
    expect(text).toContain('尚未向店家確認現行售價')
    expect(text).not.toMatch(/最新售價(?!，)/)
  })

  it('營業時間來源：新增 44 家為 Google Maps（未向店家確認）；R009／R051／R052 補上原始來源', () => {
    const label = (code: string) => ds.sources.find((s) => s.id === store(code).hoursSourceId)?.publicLabel
    expect(label('R001')).toBe('Google Maps 營業時間（2026-12-14 查閱，未向店家確認）')
    for (const c of ['R009', 'R051', 'R052']) expect(label(c), c).toBe('Google Maps 店家資訊截圖')
    expect(label('R035')).toBe('Google Maps 營業時間（2026-12-14 查閱，未向店家確認）')
    expect(ds.sources.find((s) => s.id === store('R035').sourceId)?.publicLabel).toBe('使用者提供之秤重價格與Google Maps營業資訊')
  })

  it('營業時間：跨午夜、24 小時、公休；衝突日保持未確認', () => {
    expect(getOpenState(store('R017'), ds.hours, at(1, 23, 30))).toBe('OPEN_SCHEDULED')   // 17:30–00:00
    expect(getOpenState(store('R017'), ds.hours, at(6, 19))).toBe('CLOSED_SCHEDULED')      // 週六公休
    expect(getOpenState(store('R026'), ds.hours, at(2, 0, 30))).toBe('OPEN_SCHEDULED')   // 18:10–隔日 01:00 的延伸
    expect(getOpenState(store('R026'), ds.hours, at(2, 1, 30))).toBe('CLOSED_SCHEDULED')
    expect(getOpenState(store('R030'), ds.hours, at(3, 3))).toBe('OPEN_SCHEDULED')       // 24 小時
    if (ds.restaurants.some((r) => r.code === 'R003')) expect(getOpenState(store('R003'), ds.hours, at(3, 17))).toBe('UNCONFIRMED') // 週三資訊衝突
  })

  it('餐點供應時段：R036 套餐上午 10:00 後才推薦；R002 德州煙燻豬肋排只在週三、週四', () => {
    const r036 = item('R036-M083')
    expect(r036).toMatchObject({ availFrom: '10:00' })
    expect(item('R002-M003')).toMatchObject({ availWeekdays: [3, 4] })
    const pick = (t: ReturnType<typeof at>) => candidates(idx, defaultConditions(), t, 11).map((c) => c.item.code)
    expect(pick(at(3, 9, 30))).not.toContain('R036-M083')
    expect(pick(at(1, 12))).not.toContain('R002-M003')
    expect(pick(at(1, 12)).length).toBeGreaterThan(20)
  })

  it('已確定被新版取代的舊品項已停用（代碼保留在資料庫、不再公開）；未確定者保留', () => {
    for (const c of ['R014-M001', 'R014-M004', 'R019-M001', 'R024-M001', 'R029-M004', 'R029-M005', 'R038-M001', 'R038-M002', 'R038-M003', 'R043-M001']) expect(item(c), c).toBeUndefined()
    for (const c of ['R027-M003', 'R029-M003', 'R040-M002', 'R043-M002']) expect(item(c), c).toBeTruthy()
  })
})
