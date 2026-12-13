import { useState } from 'react'
import { HashRouter, Link, Route, Routes } from 'react-router-dom'
import { Layout } from './components/Layout'
import { Home } from './pages/Home'
import { Stores } from './pages/Stores'
import { StoreDetail } from './pages/StoreDetail'
import { Chat } from './pages/Chat'
import { DataProvider } from './state/DataContext'
import { initialChat } from './state/chat'
import { DATA_MODE } from './lib/dataSource'

function NotFound() {
  return (
    <div className="card empty">
      <h1>找不到頁面</h1>
      <Link className="btn primary" to="/">回首頁</Link>
    </div>
  )
}

export default function App() {
  // 對話狀態只存在記憶體，切換頁面不會遺失，重新整理即清除（不儲存對話紀錄）。
  const [chat, setChat] = useState(() => initialChat(DATA_MODE === 'mock'))
  return (
    <DataProvider>
      <HashRouter>
        <Routes>
          <Route element={<Layout />}>
            <Route index element={<Home />} />
            <Route path="stores" element={<Stores />} />
            <Route path="stores/:id" element={<StoreDetail />} />
            <Route path="chat" element={<Chat chat={chat} setChat={setChat} />} />
            <Route path="*" element={<NotFound />} />
          </Route>
        </Routes>
      </HashRouter>
    </DataProvider>
  )
}
