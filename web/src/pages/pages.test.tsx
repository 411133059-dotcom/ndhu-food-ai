import { describe, expect, it } from 'vitest'
import { renderToString } from 'react-dom/server'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { Ctx } from '../state/DataContext'
import { buildIndex } from '../lib/engine'
import { buildMockDataset } from '../data/mockData'
import { Layout } from '../components/Layout'
import { Home } from './Home'
import { Stores } from './Stores'
import { StoreDetail } from './StoreDetail'
import { Chat } from './Chat'
import { initialChat, send } from '../state/chat'

const idx = buildIndex(buildMockDataset())
const chat = send(send(send(initialChat(), '每人 150', idx), '2 人', idx), '餐點不限', idx)
function html(path: string) {
  return renderToString(
    <Ctx.Provider value={{ idx, loading: false, error: null, kind: 'mock', reload: () => {} }}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route element={<Layout />}>
            <Route index element={<Home />} />
            <Route path="stores" element={<Stores />} />
            <Route path="stores/:id" element={<StoreDetail />} />
            <Route path="chat" element={<Chat chat={chat} setChat={() => {}} />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </Ctx.Provider>,
  )
}
describe('頁面渲染煙霧測試', () => {
  it('首頁', () => { const h = html('/'); expect(h).toContain('今天想吃什麼？'); expect(h).toContain('測試資料'); expect(h).toContain('規則式智慧推薦'); expect(h).not.toContain('AI 智慧推薦'); expect(h).toContain('測試・') })
  it('AI 未啟用時，頁尾與首頁清楚標示規則式推薦，不出現會讓人誤以為使用 Gemini 的字樣', () => { const h = html('/'); expect(h).toContain('聊天推薦目前採規則式比對，並未使用 Gemini 等生成式 AI。'); expect(h).not.toContain('AI 協助'); expect(h).not.toContain('AI 校園餐飲智慧推薦</small>') })
  it('店家列表與篩選', () => {
    expect(html('/stores')).toContain('找到 <b>12</b> 間店')
    const v = html('/stores?veg=1&budget=70'); expect(v).toContain('綠芽蔬食堂'); expect(v).not.toContain('測試・東洋丼飯屋')
  })
  it('店家詳細頁', () => { const h = html('/stores/r-t001'); expect(h).toContain('菜單與價格'); expect(h).toContain('價格可能已變動'); expect(h).toContain('資料更新時間') })
  it('AI 聊天頁', () => { const h = html('/chat'); expect(h).toContain('不是生成式 AI'); expect(h).toContain('換一批'); expect(h).toContain('google.com/maps'); expect(h).toContain('地圖導航') })
})
