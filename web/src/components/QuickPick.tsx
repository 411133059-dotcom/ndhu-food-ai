import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { Dices, RefreshCw, Shuffle } from 'lucide-react'
import { candidates, defaultConditions, pickBatch, reasonsFor, type Index } from '../lib/engine'
import { taipeiTime } from '../lib/hours'
import type { Card } from '../state/chat'
import { DishCard } from './DishCard'

/** 「今天吃什麼」快速推薦：預算不限、預設只含可作為一餐的餐點，優先依表定時間營業中的店家；換一批不重複。 */
export function QuickPick({ idx, autoStart = false }: { idx: Index; autoStart?: boolean }) {
  const [seed, setSeed] = useState(() => Math.floor(Math.random() * 1e9))
  const [shown, setShown] = useState<string[]>([])
  const [cards, setCards] = useState<Card[] | null>(null)
  const [openOnly, setOpenOnly] = useState(true)
  const [started, setStarted] = useState(false)
  const [exhausted, setExhausted] = useState(false)

  const cond = useMemo(() => ({ ...defaultConditions(), openOnly }), [openOnly])

  function run(nextShown: string[], nextSeed: number) {
    const sorted = candidates(idx, cond, taipeiTime(), nextSeed)
    const batch = pickBatch(sorted, new Set(nextShown))
    if (batch.length === 0) { setExhausted(true); setCards([]); return }
    setExhausted(false)
    setShown([...nextShown, ...batch.map((b) => b.item.id)])
    setCards(batch.map((c) => ({ c, reasons: reasonsFor(c, cond), partySize: 1, perPerson: c.item.priceTwd as number, groupTotal: c.item.priceTwd as number })))
  }
  function start() { setStarted(true); run([], seed) }
  useEffect(() => { if (autoStart) start() }, [autoStart]) // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <section className="quickpick" id="pick" aria-labelledby="pick-title">
      <div className="quickpick-head">
        <div>
          <h2 id="pick-title"><Dices size={22} aria-hidden="true" />今天吃什麼？</h2>
          <p className="muted small">不想煩惱？一鍵抽 3 間不同的店，每次都不一樣。</p>
        </div>
        <label className="switch">
          <input type="checkbox" checked={openOnly} onChange={(e) => { setOpenOnly(e.target.checked); setStarted(false); setCards(null); setShown([]) }} />
          <span>只看依表定時間營業中</span>
        </label>
      </div>
      {!started || cards === null ? (
        <button className="btn primary big" onClick={start}><Shuffle size={18} aria-hidden="true" />幫我決定！</button>
      ) : (
        <>
          {cards.length === 0 && (
            <p className="notice">{exhausted && shown.length > 0 ? '符合條件的餐點都抽過了。' : '現在沒有符合條件的餐點（目前沒有依表定時間營業中的店家時，可取消「只看依表定時間營業中」）。'}</p>
          )}
          <div className="dish-list">{cards.map((cd, i) => <DishCard key={cd.c.item.id} card={cd} rank={i + 1} />)}</div>
          <div className="row gap">
            <button className="btn primary" onClick={() => run(shown, seed)}><RefreshCw size={16} aria-hidden="true" />換一批</button>
            <button className="btn" onClick={() => { const s = Math.floor(Math.random() * 1e9); setSeed(s); setShown([]); run([], s) }}>重新抽</button>
            <Link className="btn ghost" to="/chat">自己設條件</Link>
          </div>
        </>
      )}
    </section>
  )
}
