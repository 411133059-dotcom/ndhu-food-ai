import { useMemo, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { ArrowLeft, MapPin, Phone } from 'lucide-react'
import { Illustration, illusKindFor } from '../components/Illustration'
import { OpenBadge, PriceTag, StoreMeta, TestBanner, VegBadge } from '../components/ui'
import { availabilityText, describeDay, hasAvailabilityLimit, taipeiTime, WEEKDAY_NAMES } from '../lib/hours'
import { hoursInfoFor, NO_HOURS_TEXT, PENDING_HOURS_TEXT, REFERENCE_HOURS_NOTE } from '../lib/hoursInfo'
import { diningRuleLines, isReferencePrice, PRICE_EVIDENCE_LABEL } from '../lib/pricing'
import { formatDate, formatDateTime, mapsUrl } from '../lib/links'
import { useData } from '../state/DataContext'
import type { MenuItem, MenuRole } from '../types'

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
  const hours = hoursInfoFor(r, idx.ds.hours, idx.ds.sources)
  const days = new Map(idx.ds.hours.filter((h) => h.restaurantId === r.id).map((h) => [h.weekday, h]))
  const source = idx.ds.sources.find((s) => s.id === r.sourceId)
  const hoursSource = r.hoursSourceId ? idx.ds.sources.find((s) => s.id === r.hoursSourceId) : undefined
  const rules = diningRuleLines(r)
  // 價格確認日期與價格依據（只統計有價格的固定價格／秤重品項）
  const priced = items.filter((m) => m.priceTwd !== null && (m.priceMode === 'fixed' || m.priceMode === 'by_weight'))
  const confirmedPriced = priced.filter((m) => !isReferencePrice(m))
  const refPriced = priced.filter(isReferencePrice)
  const dateRange = (list: MenuItem[]) => [...new Set(list.map((m) => m.priceConfirmedAt).filter((d): d is string => Boolean(d)))].sort()
  const confirmDates = dateRange(confirmedPriced)
  const refDates = dateRange(refPriced)
  const evidences = [...new Set(confirmedPriced.map((m) => m.priceEvidence).filter((e): e is NonNullable<typeof e> => Boolean(e)))]
  const refEvidences = [...new Set(refPriced.map((m) => m.priceEvidence).filter((e): e is NonNullable<typeof e> => Boolean(e)))]

  return (
    <>
      <p className="crumb"><Link to="/stores"><ArrowLeft size={16} aria-hidden="true" />店家列表</Link></p>
      {r.isMock && <TestBanner compact />}
      <header className="card detail-head">
        <Illustration kind={illusKindFor(r, items)} className="detail-illus" />
        <div className="sc-head">
          <h1>{r.name}</h1>
          <OpenBadge state={state} kind={hours.kind} />
        </div>
        <StoreMeta r={r} />
        <dl className="info">
          <div><dt><MapPin size={14} aria-hidden="true" />地址</dt><dd>{r.address}　<a href={mapsUrl(r)} target="_blank" rel="noreferrer noopener">Google 地圖導航 ↗</a></dd></div>
          <div><dt><Phone size={14} aria-hidden="true" />電話</dt><dd>{r.phone ? <a href={`tel:${r.phone.replace(/[^\d+]/g, '')}`}>{r.phone}</a> : <span className="muted">未提供</span>}</dd></div>
          <div><dt>資料更新時間</dt><dd>{formatDateTime(r.dataUpdatedAt)}<span className="muted small">　（營業時間確認於 {formatDate(r.hoursConfirmedAt)}）</span></dd></div>
          {source && <div><dt>資料來源</dt><dd>{source.publicLabel}<span className="muted small">　（取得於 {formatDate(source.retrievedOn)}）</span></dd></div>}
        </dl>
        {(rules.length > 0 || r.diningNote) && (
          <div className="notice warn rules" role="note">
            <strong>用餐規則與消費提醒</strong>
            <ul>{rules.map((t) => <li key={t}>{t}</li>)}{r.diningNote && <li>{r.diningNote}</li>}</ul>
          </div>
        )}
        {r.scheduleAlert && <p className="notice warn">⚠ {r.scheduleAlert}</p>}
        {r.hoursIsStale && r.hoursConfirmedAt && <p className="notice warn">營業時間超過 {idx.ds.staleDays} 天未確認，目前視為「營業時間待確認」。</p>}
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
                      {hasAvailabilityLimit(m) && availabilityText(m) && <p className="small avail">⏰ {availabilityText(m)}</p>}
                    </div>
                    <PriceTag item={m} />
                  </li>
                ))}
              </ul>
            </div>
          ))}
          {confirmDates.length > 0 && (
            <p className="muted small price-source">
              價格確認日期：{formatDate(confirmDates[0])}{confirmDates.length > 1 ? `～${formatDate(confirmDates[confirmDates.length - 1])}` : ''}
              {evidences.length > 0 && `；價格依據：${evidences.map((e) => PRICE_EVIDENCE_LABEL[e]).join('、')}`}
              {source && `；資料來源：${source.publicLabel}`}。
            </p>
          )}
          {refPriced.length > 0 && (
            <p className="notice warn price-ref-note" role="note">
              {`標示「參考價格」的價格${refEvidences.length > 0 ? `依${refEvidences.map((e) => PRICE_EVIDENCE_LABEL[e]).join('、')}` : ''}整理，資料取得於 ${refDates.length > 1 ? `${formatDate(refDates[0])}～${formatDate(refDates[refDates.length - 1])}` : formatDate(refDates[0])}，尚未向店家確認現行售價，不是店家最新售價；實際價格以店家現場為準。`}
            </p>
          )}
          <p className="muted small">標示「價格可能已變動」者資料日期已超過 {idx.ds.staleDays} 天。現場標價、秤重計價與價格未提供的餐點沒有固定價格可比較，請向店家確認；沒有標示價格的餐點代表尚未取得可靠價格，不會用估計值代替。有食物過敏或特殊飲食需求請直接向店家確認。</p>
        </section>

        <section className="card" aria-labelledby="hours-title">
          <h2 id="hours-title">營業時間</h2>
          {hours.kind === 'none' && <p className="notice hours-none" role="note"><strong>{NO_HOURS_TEXT}</strong>　目前沒有可用的營業時間資料，出發前請先向店家確認。</p>}
          {hours.kind === 'pending' && <p className="notice warn hours-pending" role="note"><strong>{PENDING_HOURS_TEXT}</strong>　{r.hoursNote}　系統不自行猜測，出發前請先向店家確認。</p>}
          {(hours.kind === 'reference' || hours.kind === 'confirmed') && (
            <>
              {hours.kind === 'reference' && <p className="notice warn hours-ref" role="note"><strong>{REFERENCE_HOURS_NOTE}</strong>。時間依第三方資料（例如 Google Maps）整理，實際營業時間以店家為準。</p>}
              {hours.partial && <p className="notice warn" role="note">部分星期的營業時間待確認，標示「待確認」的日子請向店家確認。</p>}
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
              {r.hoursNote && <p className="muted small hours-note">{r.hoursNote}</p>}
            </>
          )}
          {hoursSource && hours.kind !== 'none' && <p className="muted small hours-source">{`營業時間來源：${hoursSource.publicLabel}（查閱於 ${formatDate(hoursSource.retrievedOn)}）。`}</p>}
          <p className="muted small">{hours.kind === 'none' || hours.kind === 'pending'
            ? '寒暑假、國定假日與臨時公休請向店家確認。'
            : `營業狀態是依已蒐集的${hours.kind === 'confirmed' ? '表定' : '參考'}時間判斷（台北時間，現在是 ${now.label}），並非即時資訊；寒暑假、國定假日與臨時公休請向店家確認。`}</p>
        </section>
      </div>
    </>
  )
}
