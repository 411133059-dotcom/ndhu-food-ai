import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { ArrowRight, Dices, Search, Sparkles } from 'lucide-react'
import { CATEGORIES, categoryHref } from '../lib/categories'
import { emptyFilters, searchStores } from '../lib/engine'
import { taipeiTime } from '../lib/hours'
import { CATEGORY_ICON } from '../components/icons'
import { StoreCard } from '../components/StoreCard'
import { QuickPick } from '../components/QuickPick'
import { Logo, TestBanner } from '../components/ui'
import { useData } from '../state/DataContext'
import { useAiAvailable } from '../state/useAi'

export function Home() {
  const { idx } = useData()
  const { available: aiOn } = useAiAvailable()
  const nav = useNavigate()
  const [params] = useSearchParams()
  const [q, setQ] = useState('')
  const pickRef = useRef<HTMLDivElement>(null)
  const wantPick = params.get('pick') === '1'

  useEffect(() => { if (wantPick) pickRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }) }, [wantPick])

  const stores = useMemo(() => (idx ? searchStores(idx, emptyFilters(), taipeiTime()) : []), [idx])

  function submit(e: FormEvent) {
    e.preventDefault()
    nav(q.trim() ? `/stores?q=${encodeURIComponent(q.trim())}` : '/stores')
  }

  return (
    <>
      <section className="hero" aria-labelledby="hero-title">
        <svg className="hero-deco" viewBox="0 0 400 240" aria-hidden="true" preserveAspectRatio="xMaxYMin slice">
          <circle cx="330" cy="70" r="120" fill="#ffffff0d" />
          <circle cx="330" cy="70" r="78" fill="#F2C45A22" />
          <circle cx="330" cy="70" r="40" fill="#F2C45A33" />
          <g stroke="#F2C45A55" strokeWidth="3" strokeLinecap="round"><path d="M330 -10v22M268 12l12 16M392 12l-12 16M236 70h22M424 70h-22" /></g>
        </svg>
        <div className="hero-inner">
          <p className="eyebrow"><Logo size={22} />志學食光</p>
          <h1 id="hero-title">今天想吃什麼？</h1>
          <p className="hero-sub">探索志學美食，找到適合你的每一餐</p>
          <form className="searchbar" onSubmit={submit} role="search">
            <Search size={18} aria-hidden="true" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜尋店家或餐點，例如：牛肉麵、水餃、日式" aria-label="搜尋店家或餐點" />
            <button className="btn accent" type="submit">搜尋</button>
          </form>
          <div className="entry-grid">
            <Link to="/chat" className="entry entry-ai">
              <span className="entry-icon"><Sparkles size={22} aria-hidden="true" /></span>
              <span className="entry-text"><b>{aiOn ? 'AI 協助的智慧推薦' : '規則式智慧推薦'}</b><small>與食光小助手聊聊預算與人數</small></span>
              <ArrowRight size={18} aria-hidden="true" />
            </Link>
            <Link to="/?pick=1" className="entry entry-pick" onClick={() => pickRef.current?.scrollIntoView({ behavior: 'smooth' })}>
              <span className="entry-icon"><Dices size={22} aria-hidden="true" /></span>
              <span className="entry-text"><b>今天吃什麼</b><small>一鍵抽 3 間，懶得決定就交給我</small></span>
              <ArrowRight size={18} aria-hidden="true" />
            </Link>
          </div>
        </div>
      </section>

      <TestBanner />

      <section aria-labelledby="cat-title" className="section">
        <h2 id="cat-title">餐飲分類</h2>
        <div className="cat-row">
          {CATEGORIES.map((c) => {
            const Icon = CATEGORY_ICON[c.key]
            return (
              <Link key={c.key} to={categoryHref(c)} className={`cat cat-${c.key}`}>
                <span className="cat-icon"><Icon size={22} strokeWidth={1.8} /></span>
                <span className="cat-label">{c.label}</span>
              </Link>
            )
          })}
        </div>
      </section>

      <div ref={pickRef} className="section scroll-anchor">
        {idx && <QuickPick key={wantPick ? 'auto' : 'manual'} idx={idx} autoStart={wantPick} />}
      </div>

      <section aria-labelledby="store-title" className="section">
        <div className="section-head">
          <h2 id="store-title">校園周邊店家</h2>
          <Link to="/stores" className="link-btn">看全部<ArrowRight size={15} aria-hidden="true" /></Link>
        </div>
        <div className="grid">
          {idx && stores.slice(0, 6).map((s) => <StoreCard key={s.restaurant.id} res={s} items={idx.itemsByStore.get(s.restaurant.id) ?? []} />)}
        </div>
      </section>
    </>
  )
}
