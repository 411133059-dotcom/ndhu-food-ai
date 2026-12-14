import { Link } from 'react-router-dom'
import { ChevronRight, MapPin } from 'lucide-react'
import type { StoreResult } from '../lib/engine'
import { storeFlags } from '../lib/pricing'
import { summarizeStore } from '../lib/storeSummary'
import { Illustration, illusKindFor } from './Illustration'
import { useData } from '../state/DataContext'
import { HoursLine, OpenBadge, StoreMeta } from './ui'

export function StoreCard({ res, items }: { res: StoreResult; items: import('../types').MenuItem[] }) {
  const { restaurant: r, state, matched } = res
  const { idx } = useData()
  const sum = summarizeStore(res, items)
  const flags = storeFlags(r, items)
  return (
    <article className="store-card">
      <Illustration kind={illusKindFor(r, items)} />
      <div className="sc-body">
        <div className="sc-head">
          <h3>
            {/* 整張卡片可點：連結以 ::after 撐滿卡片，鍵盤焦點與螢幕閱讀器只會讀到這一個連結 */}
            <Link to={`/stores/${r.id}`} className="sc-link">{r.name}</Link>
          </h3>
          <OpenBadge state={state} kind={idx?.hoursKindOf(r)} />
        </div>
        <StoreMeta r={r} />
        <p className="sc-addr"><MapPin size={14} aria-hidden="true" />{r.address}</p>
        <HoursLine r={r} />
        <div className="sc-price">
          {sum.range ? (
            <p><span className="sc-label">主餐價格</span><b>NT$ {sum.range.min}{sum.range.max > sum.range.min ? `–${sum.range.max}` : ''}</b></p>
          ) : (
            <p className="muted small">{sum.hint}</p>
          )}
          {sum.featured.length > 0 && (
            <ul className="sc-dishes" aria-label={sum.featuredAreMains ? '主餐' : '其他餐點'}>
              {sum.featured.map((m) => <li key={m.id}><span>{m.name}</span><em>NT$ {m.priceTwd}</em></li>)}
            </ul>
          )}
        </div>
        {flags.length > 0 && <p className="sc-flags" aria-label="消費提醒">{flags.map((f) => <span className="tag warn" key={f}>{f}</span>)}</p>}
        <div className="sc-foot">
          <span className="muted small">符合條件 {matched.length} 道・共 {res.total} 道</span>
          <ChevronRight size={18} aria-hidden="true" />
        </div>
      </div>
    </article>
  )
}
