import { useMemo, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { ArrowLeft, MapPin, Phone } from 'lucide-react'
import { Illustration, illusKindFor } from '../components/Illustration'
import { OpenBadge, PriceTag, StoreMeta, TestBanner, VegBadge } from '../components/ui'
import { describeDay, taipeiTime, WEEKDAY_NAMES } from '../lib/hours'
import { formatDate, formatDateTime, mapsUrl } from '../lib/links'
import { useData } from '../state/DataContext'
import type { MenuRole } from '../types'

const ROLE_ORDER: MenuRole[] = ['套餐', '主餐', '配菜', '飲料', '甜點', '其他']

export function StoreDetail() {
  const { id } = useParams()
  const { idx, loading } = useData()
  const [vegOnly, setVegOnly] = useState(false)
  const now = taipeiTime()

  const r = idx?.byId.get(id ?? '')
  const items = useMemo(() => (r && idx ? idx.itemsByStore.get(r.id) ?? [] : []), [r, idx])
  const grouped = useMemo(() => {
    const list = vegOnly ? items.filter((m) => m.vegetarian === 'yes') : items
    return ROLE_ORDER.map((role) => ({ role, list: list.filter((m) => m.role === role) })).filter((g) => g.list.length)
  }, [items, vegOnly])

  if (loading) return <p className="notice">載入中…</p>
  if (!r || !idx) {
    return (
      <div className="card empty">
        <h1>找不到這間店</h1>
        <p className="muted">它可能不存在，或目前沒有公開。</p>
        <Link className="btn primary" to="/stores">回到店家列表</Link>
      </div>
    )
  }
  const state = idx.stateOf(r, now)
  const days = new Map(idx.ds.hours.filter((h) => h.restaurantId === r.id).map((h) => [h.weekday, h]))
  const source = idx.ds.sources.find((s) => s.id === r.sourceId)

  return (
    <>
      <p className="crumb"><Link to="/stores"><ArrowLeft size={16} aria-hidden="true" />店家列表</Link></p>
      {r.isMock && <TestBanner compact />}
      <header className="card detail-head">
        <Illustration kind={illusKindFor(r, items)} className="detail-illus" />
        <div className="sc-head">
          <h1>{r.name}</h1>
          <OpenBadge state={state} />
        </div>
        <StoreMeta r={r} />
        <dl className="info">
          <div><dt><MapPin size={14} aria-hidden="true" />地址</dt><dd>{r.address}　<a href={mapsUrl(r)} target="_blank" rel="noreferrer noopener">Google 地圖導航 ↗</a></dd></div>
          <div><dt><Phone size={14} aria-hidden="true" />電話</dt><dd>{r.phone ? <a href={`tel:${r.phone.replace(/[^\d+]/g, '')}`}>{r.phone}</a> : <span className="muted">未提供</span>}</dd></div>
          <div><dt>資料更新時間</dt><dd>{formatDateTime(r.dataUpdatedAt)}<span className="muted small">　（營業時間確認於 {formatDate(r.hoursConfirmedAt)}）</span></dd></div>
          {source && <div><dt>資料來源</dt><dd>{source.publicLabel}<span className="muted small">　（取得於 {formatDate(source.retrievedOn)}）</span></dd></div>}
        </dl>
        {r.scheduleAlert && <p className="notice warn">⚠ {r.scheduleAlert}</p>}
        {r.hoursIsStale && <p className="notice warn">營業時間超過 {idx.ds.staleDays} 天未確認，目前視為「營業時間未確認」。</p>}
      </header>

      <div className="detail-grid">
        <section className="card" aria-labelledby="menu-title">
          <div className="section-head">
            <h2 id="menu-title">菜單與價格</h2>
            <label className="switch"><input type="checkbox" checked={vegOnly} onChange={(e) => setVegOnly(e.target.checked)} /><span>只看素食</span></label>
          </div>
          {grouped.length === 0 && <p className="notice">沒有符合的餐點。</p>}
          {grouped.map((g) => (
            <div key={g.role} className="menu-group">
              <h3>{g.role}</h3>
              <ul className="menu">
                {g.list.map((m) => (
                  <li key={m.id}>
                    <div>
                      <span className="menu-name">{m.name}</span>
                      <VegBadge v={m.vegetarian} />
                      {m.description && <p className="muted small">{m.description}</p>}
                    </div>
                    <PriceTag item={m} />
                  </li>
                ))}
              </ul>
            </div>
          ))}
          <p className="muted small">價格為「已確認」資料；標示「價格可能已變動」者確認日期已超過 {idx.ds.staleDays} 天。有食物過敏或特殊飲食需求請直接向店家確認。</p>
        </section>

        <section className="card" aria-labelledby="hours-title">
          <h2 id="hours-title">營業時間</h2>
          <table className="hours">
            <tbody>
              {WEEKDAY_NAMES.map((name, i) => (
                <tr key={name} className={now.weekday === i + 1 ? 'today' : ''}>
                  <th scope="row">{name}{now.weekday === i + 1 && <small>（今天）</small>}</th>
                  <td>{describeDay(days.get(i + 1))}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="muted small">營業狀態是依已蒐集的表定時間判斷（台北時間，現在是 {now.label}），並非即時資訊；寒暑假、國定假日與臨時公休請向店家確認。</p>
        </section>
      </div>
    </>
  )
}
