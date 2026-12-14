import { Link } from 'react-router-dom'
import { Check, MapPinned, Store, UtensilsCrossed } from 'lucide-react'
import type { Card } from '../state/chat'
import { mapsUrl } from '../lib/links'
import { isReferencePrice, REFERENCE_PRICE_NOTE } from '../lib/pricing'
import { HoursLine, OpenBadge, VegBadge } from './ui'

export function DishCard({ card, rank }: { card: Card; rank: number }) {
  const { c, reasons, partySize, groupTotal } = card
  const r = c.restaurant
  return (
    <article className="dish-card">
      <div className="dc-top">
        <span className="dc-rank" aria-label={`推薦 ${rank}`}>{rank}</span>
        <div className="dc-title">
          <h4>{c.item.name}</h4>
          <p><Store size={14} aria-hidden="true" /><Link to={`/stores/${r.id}`}>{r.name}</Link></p>
        </div>
        <div className="dc-price">
          <b>NT$ {c.item.priceTwd}</b>
          {isReferencePrice(c.item) && <small className="price-ref" title={REFERENCE_PRICE_NOTE}>參考價格</small>}
          {c.cost.perPerson !== c.cost.dish && <small>每人實付約 NT$ {c.cost.perPerson}</small>}
          {partySize > 1 && <small>{partySize} 人各一份 NT$ {groupTotal}</small>}
        </div>
      </div>
      <div className="dc-badges"><OpenBadge state={c.state} kind={c.hoursKind} /><VegBadge v={c.item.vegetarian} /></div>
      <HoursLine r={r} />
      <ul className="reasons">
        {reasons.map((t, i) => <li key={i}><Check size={14} aria-hidden="true" /><span>{t}</span></li>)}
      </ul>
      <div className="dish-actions">
        <Link className="btn small" to={`/stores/${r.id}`}><UtensilsCrossed size={14} aria-hidden="true" />完整菜單</Link>
        <a className="btn small" href={mapsUrl(r)} target="_blank" rel="noreferrer noopener"><MapPinned size={14} aria-hidden="true" />地圖導航</a>
      </div>
    </article>
  )
}
