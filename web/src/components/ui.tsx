import { Link } from 'react-router-dom'
import { Clock, FlaskConical } from 'lucide-react'
import type { MenuItem, OpenState, Restaurant } from '../types'
import { taipeiTime } from '../lib/hours'
import { hoursInfoFor, hoursLineText, openStateLabel, type HoursKind } from '../lib/hoursInfo'
import { priceText, REFERENCE_PRICE_NOTE } from '../lib/pricing'
import { useData } from '../state/DataContext'

/** 志學食光品牌標誌：深綠底、升起的太陽（光）與一只碗（食）。 */
export function Logo({ size = 40 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true" className="logo">
      <rect width="64" height="64" rx="16" fill="#245C43" />
      <g stroke="#F2C45A" strokeWidth="3" strokeLinecap="round"><path d="M32 8v5M17 14l3 4M47 14l-3 4M10 26h5M54 26h-5" /></g>
      <path d="M20 33a12 12 0 0 1 24 0z" fill="#F2C45A" />
      <path d="M12 35h40a20 20 0 0 1-40 0z" fill="#FAF8F2" />
    </svg>
  )
}

export function OpenBadge({ state, kind }: { state: OpenState; kind?: HoursKind }) {
  const cls = state === 'OPEN_SCHEDULED' ? 'open' : state === 'CLOSED_SCHEDULED' ? 'closed' : 'unknown'
  return <span className={`badge ${cls}`}><i aria-hidden="true" />{openStateLabel(state, kind)}</span>
}

/** 店家卡片、推薦卡片共用的營業時間一行字：今天的時段，或「尚未取得／待確認」，未向店家確認者加註參考營業時間。 */
export function HoursLine({ r }: { r: Restaurant }) {
  const { idx } = useData()
  if (!idx) return null
  const info = hoursInfoFor(r, idx.ds.hours, idx.ds.sources)
  const today = idx.ds.hours.find((d) => d.restaurantId === r.id && d.weekday === taipeiTime().weekday)
  return <p className={`sc-hours ${info.kind}`}><Clock size={13} aria-hidden="true" />{hoursLineText(info, today)}</p>
}

export function TestBanner({ compact = false }: { compact?: boolean }) {
  const { kind } = useData()
  if (kind !== 'mock') return null // 正式資料模式不顯示「測試資料」提示
  return (
    <div className={`test-banner${compact ? ' compact' : ''}`} role="note">
      <FlaskConical size={16} aria-hidden="true" />
      <strong>測試資料</strong>
      <span>目前使用虛構的測試店家、地址與價格，僅供開發展示，並非真實店家資訊。</span>
    </div>
  )
}

export function PriceTag({ item }: { item: MenuItem }) {
  const p = priceText(item)
  // 固定價格與有單價的秤重計價用主色；現場標價、價格未提供、價格未確認用灰色（沒有可比較的價格，不估價）
  const real = item.priceTwd !== null && (item.priceMode === 'fixed' || item.priceMode === 'by_weight')
  return (
    <span className={real ? 'price' : 'price unknown'}>
      {p.main}
      {p.sub && <small className={p.sub === '參考價格' ? 'price-sub price-ref' : 'price-sub'} title={p.sub === '參考價格' ? REFERENCE_PRICE_NOTE : undefined}>{p.sub}</small>}
      {real && item.priceIsStale && <small className="stale" title={`價格確認日期：${item.priceConfirmedAt ?? '未知'}`}>價格可能已變動</small>}
    </span>
  )
}

export function VegBadge({ v }: { v: MenuItem['vegetarian'] }) {
  if (v === 'yes') return <span className="badge veg">素食（已確認）</span>
  return null
}

export function StoreMeta({ r }: { r: Restaurant }) {
  return (
    <div className="chips-inline">
      {r.storeTypes.map((t) => <span className="tag" key={t}>{t}</span>)}
      {r.cuisines.map((t) => <span className="tag soft" key={t}>{t}</span>)}
    </div>
  )
}

export function StoreLink({ r, children }: { r: Restaurant; children: React.ReactNode }) {
  return <Link to={`/stores/${r.id}`}>{children}</Link>
}

export function Notice({ children }: { children: React.ReactNode }) {
  return <p className="notice">{children}</p>
}
