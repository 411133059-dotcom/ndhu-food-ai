import { describe, expect, it } from 'vitest'
import { renderToString } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { Ctx, type DataState } from '../state/DataContext'
import { DataGate } from './DataGate'
import { TestBanner } from './ui'
import { buildIndex } from '../lib/engine'
import { buildMockDataset } from '../data/mockData'
import { mapDataset } from '../lib/supabaseDataSource'

const base: DataState = { idx: null, loading: false, error: null, kind: 'supabase', reload: () => {} }
const render = (s: Partial<DataState>, child = <p>內容</p>) =>
  renderToString(<Ctx.Provider value={{ ...base, ...s }}><MemoryRouter><DataGate>{child}</DataGate><TestBanner /></MemoryRouter></Ctx.Provider>)

describe('資料狀態', () => {
  it('載入中', () => { const h = render({ loading: true }); expect(h).toContain('正在載入店家資料'); expect(h).toContain('aria-busy="true"'); expect(h).not.toContain('內容') })
  it('讀取失敗：顯示原因與重試按鈕，正式模式明確說不會改用測試資料', () => {
    const h = render({ error: '連線逾時，請稍後再試' })
    expect(h).toContain('資料暫時無法載入'); expect(h).toContain('連線逾時'); expect(h).toContain('重新載入'); expect(h).toContain('不會改用測試資料'); expect(h).not.toContain('內容')
  })
  it('空資料（正式模式）', () => {
    const empty = buildIndex(mapDataset({ restaurants: [], menuItems: [], hours: [], sources: [], meta: [] }))
    const h = render({ idx: empty }); expect(h).toContain('目前沒有公開的店家資料'); expect(h).not.toContain('內容')
  })
  it('有資料：顯示內容；正式模式沒有「測試資料」提示，測試模式才有', () => {
    const real = buildIndex(mapDataset({ restaurants: [{ restaurant_id: 'r', code: 'R001', name: 'x', address: 'y', store_types: ['正餐'] }], menuItems: [], hours: [], sources: [], meta: [] }))
    expect(render({ idx: real })).toContain('內容'); expect(render({ idx: real })).not.toContain('測試資料')
    expect(render({ idx: buildIndex(buildMockDataset()), kind: 'mock' })).toContain('測試資料')
  })
})
