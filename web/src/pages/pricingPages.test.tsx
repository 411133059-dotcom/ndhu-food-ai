// P11：店家頁、店家列表與推薦卡片實際顯示最低消費、附加費、秤重、現場標價、供應時段、資料來源與確認日期。
import { describe, expect, it } from 'vitest'
import { renderToString } from 'react-dom/server'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { Ctx } from '../state/DataContext'
import { buildIndex } from '../lib/engine'
import { Layout } from '../components/Layout'
import { Stores } from './Stores'
import { StoreDetail } from './StoreDetail'
import type { BusinessDay, Dataset, MenuItem, Restaurant } from '../types'

const base = { phone: null, storeTypes: ['正餐'] as Restaurant['storeTypes'], cuisines: [], operationConfirmedAt: '2026-12-10', hoursConfirmedAt: '2026-12-14', hoursIsStale: false, scheduleAlert: null, hoursNote: null, sourceId: 's1', dataUpdatedAt: '2026-12-14T00:00:00Z', isMock: false }
const rule = { minSpendTwd: null, minSpendBasis: null, surchargePerPersonTwd: null, costComplete: true, diningNote: null, hoursSourceId: null }
const it0 = { description: null, priceConfirmedAt: '2026-12-14', priceIsStale: false, role: '主餐' as const, isMeal: 'yes' as const, vegetarian: 'unknown' as const, dishKinds: [], priceMode: 'fixed' as const, weightUnitG: null, priceEvidence: null, priceStatus: 'confirmed' as const, availWeekdays: null, availFrom: null, availUntil: null, availNote: null }
const restaurants: Restaurant[] = [
  { ...base, ...rule, id: 'a', code: 'A', name: '火鍋店', address: '花蓮', minSpendTwd: 80, minSpendBasis: 'per_person', surchargePerPersonTwd: 90, diningNote: '尖峰用餐時間 100 分鐘', hoursSourceId: 'hs' },
  { ...base, ...rule, id: 'b', code: 'B', name: '麻辣燙店', address: '花蓮' },
  { ...base, ...rule, id: 'c', code: 'C', name: '滷味店', address: '花蓮' },
  { ...base, ...rule, id: 'd', code: 'D', name: '冰品店', address: '花蓮' },
  { ...base, ...rule, id: 'e', code: 'E', name: '成本不明店', address: '花蓮', minSpendTwd: 70, minSpendBasis: 'unknown', costComplete: false },
  { ...base, ...rule, id: 'f', code: 'F', name: '照片價小吃', address: '花蓮' },
]
const menuItems: MenuItem[] = [
  { ...it0, id: 'a1', code: 'A-M1', restaurantId: 'a', name: '招牌鍋', priceTwd: 150, priceEvidence: 'menu_photo', availWeekdays: [3, 4], availNote: '週三、週四限定' },
  { ...it0, id: 'b1', code: 'B-M1', restaurantId: 'b', name: '骨湯麻辣燙（秤重）', priceTwd: 90, priceMode: 'by_weight', weightUnitG: 100, description: '依重量計價' },
  { ...it0, id: 'c1', code: 'C-M1', restaurantId: 'c', name: '滷味', priceTwd: null, priceConfirmedAt: null, priceMode: 'on_site' },
  { ...it0, id: 'd1', code: 'D-M1', restaurantId: 'd', name: '豆花', priceTwd: null, priceConfirmedAt: null, priceMode: 'not_provided', role: '甜點', isMeal: 'no' },
  { ...it0, id: 'e1', code: 'E-M1', restaurantId: 'e', name: '黑板小菜', priceTwd: 30 },
  { ...it0, id: 'f1', code: 'F-M1', restaurantId: 'f', name: '照片牛肉麵', priceTwd: 120, priceStatus: 'reference' as const, priceEvidence: 'menu_photo' as const, priceConfirmedAt: '2026-12-14' },
]
const days = (id: string): BusinessDay[] => [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ restaurantId: id, weekday, dayStatus: 'open', periods: [{ open: '11:00', close: '20:00' }], is24h: false }))
const ds: Dataset = {
  restaurants, menuItems, hours: restaurants.flatMap((r) => days(r.id)),
  sources: [{ id: 's1', type: '其他', publicLabel: 'Google Maps 菜單照片', retrievedOn: '2026-12-14' }, { id: 'hs', type: '其他', publicLabel: 'Google Maps 營業時間（2026-12-14 查閱，未向店家確認）', retrievedOn: '2026-12-14' }],
  staleDays: 180, dataUpdatedAt: '2026-12-14T00:00:00Z', isMock: false,
}
const idx = buildIndex(ds)
function html(path: string) {
  return renderToString(
    <Ctx.Provider value={{ idx, loading: false, error: null, kind: 'supabase', reload: () => {} }}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route element={<Layout />}>
            <Route path="stores" element={<Stores />} />
            <Route path="stores/:id" element={<StoreDetail />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </Ctx.Provider>,
  )
}

describe('店家頁：用餐規則、供應時段、來源與確認日期', () => {
  const h = html('/stores/a')
  it('顯示最低消費、必要附加費與店家用餐規則', () => {
    expect(h).toContain('用餐規則與消費提醒')
    expect(h).toContain('最低消費：每人 80 元')
    expect(h).toContain('必要附加費：每人 90 元')
    expect(h).toContain('尖峰用餐時間 100 分鐘')
  })
  it('顯示餐點供應時段', () => { expect(h).toContain('週三、週四限定') })
  it('營業時間來源明確標示 Google Maps 且不宣稱已向店家確認', () => {
    expect(h).toContain('營業時間來源：Google Maps 營業時間（2026-12-14 查閱，未向店家確認）')
    expect(h).toContain('（查閱於 2026／12／14）')
    expect(h).not.toContain('已向店家確認')
  })
  it('價格確認日期、價格依據與資料來源', () => {
    expect(h).toContain('價格確認日期：')
    expect(h).toContain('價格依據：菜單照片')
    expect(h).toContain('資料來源：Google Maps 菜單照片')
    expect(h).toContain('沒有標示價格的餐點代表尚未取得可靠價格，不會用估計值代替')
  })
  it('一般店家沒有用餐規則區塊', () => { expect(html('/stores/c')).not.toContain('用餐規則與消費提醒') })
})

describe('計價方式的顯示', () => {
  it('秤重計價：明確顯示每 100 克 90 元與「秤重計價」，不是一餐價格', () => {
    const h = html('/stores/b')
    expect(h).toContain('每 100 克 NT$ 90')
    expect(h).toContain('秤重計價，總價依重量而定')
    expect(h).not.toContain('class="price">NT$ 90<')
    expect(h).not.toMatch(/class="price">NT\$ 90/)
  })
  it('現場標價與價格未提供', () => {
    expect(html('/stores/c')).toContain('現場標價')
    expect(html('/stores/d')).toContain('價格未提供')
    expect(html('/stores/c')).not.toContain('價格未確認')
  })
  it('成本不完整的店家說明原因', () => { expect(html('/stores/e')).toContain('不參與固定預算推薦') })
})

describe('店家列表', () => {
  it('沒有固定價格的店（秤重、現場標價、價格未提供）也出現在一般列表，並有清楚標示', () => {
    const h = html('/stores')
    for (const n of ['麻辣燙店', '滷味店', '冰品店', '火鍋店']) expect(h).toContain(n)
    expect(h).toContain('秤重計價')
    expect(h).toContain('現場標價')
    expect(h).toContain('價格未提供')
    expect(h).toContain('最低消費 80 元／人')
    expect(h).toContain('另加附加費 90 元／人')
  })
  it('套用預算篩選後，沒有固定價格或規則不完整的店不會出現', () => {
    const h = html('/stores?budget=500')
    expect(h).not.toContain('麻辣燙店')
    expect(h).not.toContain('滷味店')
    expect(h).not.toContain('冰品店')
    expect(h).not.toContain('成本不明店')
  })
  it('預算篩選採完整成本：標價 150 加附加費 90＝240，預算 200 看不到火鍋店、250 看得到', () => {
    expect(html('/stores?budget=200')).not.toContain('火鍋店')
    expect(html('/stores?budget=250')).toContain('火鍋店')
  })
})

describe('參考價格：保留來源與日期，並明確標示不是店家最新售價', () => {
  const h = html('/stores/f')
  it('價格旁標示「參考價格」，並說明依據、資料取得日期與尚未向店家確認', () => {
    expect(h).toContain('NT$ 120')
    expect(h).toContain('參考價格')
    expect(h).toContain('依菜單照片整理，資料取得於 2026／12／14，尚未向店家確認現行售價，不是店家最新售價')
  })
  it('參考價格不會被寫成「價格確認日期」', () => { expect(h).not.toContain('價格確認日期：') })
  it('一般店家（確認價格）不出現參考價格字樣', () => { expect(html('/stores/a')).not.toContain('參考價格') })
  it('店家列表卡片標示參考價格', () => { expect(html('/stores')).toContain('參考價格') })
})
