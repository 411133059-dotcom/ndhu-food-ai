import { NavLink, Link, Outlet, useLocation } from 'react-router-dom'
import { Dices, House, MessageCircle, Utensils } from 'lucide-react'
import { Logo } from './ui'
import { useData } from '../state/DataContext'
import { DataGate } from './DataGate'
import { formatDateTime } from '../lib/links'
import { useAiAvailable } from '../state/useAi'

const NAV = [
  { to: '/', label: '首頁', Icon: House, end: true },
  { to: '/stores', label: '店家', Icon: Utensils, end: false },
  { to: '/chat', label: '食光小助手', Icon: MessageCircle, end: false },
]

export function Layout() {
  const { kind, idx } = useData()
  const { available: aiOn } = useAiAvailable()
  const { pathname } = useLocation()
  const isChat = pathname.startsWith('/chat')
  return (
    <div className={`shell${isChat ? ' is-chat' : ''}`}>
      <header className="topbar">
        <div className="container topbar-in">
          <Link to="/" className="brand" aria-label="志學食光首頁">
            <Logo size={34} />
            <span className="brand-text"><b>志學食光</b><small>校園餐飲智慧推薦</small></span>
          </Link>
          <nav className="nav-desktop" aria-label="主選單">
            {NAV.map((n) => <NavLink key={n.to} to={n.to} end={n.end}>{n.label}</NavLink>)}
            <NavLink to="/?pick=1" className="nav-cta"><Dices size={16} aria-hidden="true" />今天吃什麼</NavLink>
          </nav>
        </div>
      </header>
      <main className="container main"><DataGate><Outlet /></DataGate></main>
      {!isChat && (
        <footer className="footer">
          <div className="container">
            <p><b>志學食光</b>｜AI 校園餐飲智慧推薦與知識管理系統（第一版）</p>
            <p>{aiOn ? '聊天推薦：AI 只協助理解輸入的條件，店家與價格由程式依網站資料產生。' : '聊天推薦目前採規則式比對，並未使用 Gemini 等生成式 AI。'}</p>
            <p>{kind === 'mock' ? '目前使用測試資料（虛構），不代表真實店家。' : `資料更新時間：${idx?.ds.dataUpdatedAt ? formatDateTime(idx.ds.dataUpdatedAt) : '未提供'}`}</p>
            <p>營業狀態是依已蒐集的表定時間判斷，並非即時資訊；價格與菜單以店家現場為準。本站不提供過敏原判斷或安全保證，有食物過敏或特殊飲食需求請直接向店家確認。店家插圖為分類示意圖，非實景照片。</p>
          </div>
        </footer>
      )}
      <nav className="nav-mobile" aria-label="主選單（手機）">
        {NAV.map(({ to, label, Icon, end }) => (
          <NavLink key={to} to={to} end={end}><Icon size={22} aria-hidden="true" />{label === '食光小助手' ? '小助手' : label}</NavLink>
        ))}
        <NavLink to="/?pick=1" className={() => ""}><Dices size={22} aria-hidden="true" />吃什麼</NavLink>
      </nav>
    </div>
  )
}
