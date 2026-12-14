import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, SlidersHorizontal } from 'lucide-react'
import { useSearchParams } from 'react-router-dom'
import { DISH_KINDS, STORE_TYPES } from '../lib/categories'
import { emptyFilters, searchStores, type SearchFilters } from '../lib/engine'
import { taipeiTime } from '../lib/hours'
import { StoreCard } from '../components/StoreCard'
import { Notice, TestBanner } from '../components/ui'
import { useData } from '../state/DataContext'
import type { BudgetMode, StoreType } from '../types'

const BUDGET_PRESETS = [80, 100, 150, 200]

/** 自訂預算輸入框顯示的文字：只有「不是快速按鈕金額」的預算才放進輸入框。 */
function customBudgetText(amount: number | undefined): string {
  return amount !== undefined && !BUDGET_PRESETS.includes(amount) ? String(amount) : ''
}

function read(p: URLSearchParams): SearchFilters {
  const f = emptyFilters()
  f.q = p.get('q') ?? ''
  const amt = Number(p.get('budget'))
  if (amt > 0) f.budget = { mode: (p.get('mode') as BudgetMode) === 'total' ? 'total' : 'per_person', amount: amt }
  f.dishKinds = p.getAll('kind')
  f.storeTypes = p.getAll('type').filter((t): t is StoreType => (STORE_TYPES as string[]).includes(t))
  f.vegetarianOnly = p.get('veg') === '1'
  f.openOnly = p.get('open') === '1'
  return f
}

export function Stores() {
  const { idx, loading, error } = useData()
  const [params, setParams] = useSearchParams()
  // 手機版預設收合進階篩選（搜尋欄始終可見）；桌面版永遠展開
  const [open, setOpen] = useState(false)
  const f = useMemo(() => read(params), [params])

  // 輸入框的文字放在本機 state，不直接綁網址：網址更新（含 React Router 的轉場更新）會讓受控輸入框的值落後，
  // 中文輸入法選字中途被重設，造成注音殘留或文字消失。網址只在輸入完成（非 IME 組字中）時同步。
  const [qText, setQText] = useState(f.q)
  const [budgetText, setBudgetText] = useState(customBudgetText(f.budget?.amount))
  const composing = useRef(false)
  const lastQ = useRef(f.q)
  const lastBudget = useRef(f.budget?.amount ?? null)
  useEffect(() => {   // 網址被外部改變（上一頁、從首頁帶入搜尋、重設）時，才覆蓋本機文字
    if (f.q !== lastQ.current) { lastQ.current = f.q; if (!composing.current) setQText(f.q) }
    const b = f.budget?.amount ?? null
    if (b !== lastBudget.current) { lastBudget.current = b; setBudgetText(customBudgetText(b ?? undefined)) }
  }, [f.q, f.budget?.amount])

  function update(mut: (n: URLSearchParams) => void) {
    setParams((prev) => { const n = new URLSearchParams(prev); mut(n); return n }, { replace: true })
  }
  const toggleMulti = (key: string, v: string) => update((n) => {
    const cur = n.getAll(key)
    n.delete(key)
    ;(cur.includes(v) ? cur.filter((x) => x !== v) : [...cur, v]).forEach((x) => n.append(key, x))
  })
  const setBudget = (amt: number | null) => update((n) => { if (amt) n.set('budget', String(amt)); else { n.delete('budget'); n.delete('mode') } })
  function commitQ(v: string) {
    lastQ.current = v
    update((n) => { if (v) n.set('q', v); else n.delete('q') })
  }
  function onBudgetInput(v: string) {
    setBudgetText(v)
    const amt = Number(v) > 0 ? Math.floor(Number(v)) : null
    lastBudget.current = amt
    setBudget(amt)
  }

  const results = useMemo(() => (idx ? searchStores(idx, f, taipeiTime()) : []), [idx, f])
  const active = params.toString() !== ''
  const activeCount = (f.budget ? 1 : 0) + f.storeTypes.length + f.dishKinds.length + (f.vegetarianOnly ? 1 : 0) + (f.openOnly ? 1 : 0)

  if (loading) return <p className="notice">載入中…</p>
  if (error) return <p className="notice error">資料載入失敗：{error}</p>

  return (
    <>
      <h1 className="page-title">店家列表</h1>
      <TestBanner compact />
      <section className="card filters" aria-label="搜尋與篩選">
        <div className="field">
          <label htmlFor="q">搜尋店家或餐點</label>
          <input id="q" type="search" value={qText} onChange={(e) => { setQText(e.target.value); if (!composing.current) commitQ(e.target.value) }} onCompositionStart={() => { composing.current = true }} onCompositionEnd={(e) => { composing.current = false; setQText(e.currentTarget.value); commitQ(e.currentTarget.value) }} placeholder="店名、餐點、料理風格…（可用空白分隔多個關鍵字）" />
        </div>

        <button type="button" className="filter-toggle btn" aria-expanded={open} aria-controls="filter-body" onClick={() => setOpen((v) => !v)}>
          <SlidersHorizontal size={16} aria-hidden="true" />篩選條件{activeCount > 0 && <span className="count">{activeCount}</span>}<ChevronDown size={16} aria-hidden="true" className={open ? "flip" : ""} />
        </button>
        <div id="filter-body" className={"filter-body" + (open ? "" : " collapsed")}>
        <div className="field">
          <span className="label">預算（餐點價格上限，等於預算也符合）</span>
          <div className="chip-row">
            <button className={`chip${!f.budget ? ' on' : ''}`} onClick={() => setBudget(null)}>不限</button>
            {BUDGET_PRESETS.map((a) => (
              <button key={a} className={`chip${f.budget?.amount === a ? ' on' : ''}`} onClick={() => setBudget(a)}>{a} 元以內</button>
            ))}
            <label className="inline-input">
              自訂
              <input type="number" min={1} inputMode="numeric" value={budgetText} placeholder="元" onChange={(e) => onBudgetInput(e.target.value)} />
            </label>
          </div>
          {f.budget && <p className="muted small">設定預算後，價格未確認或已過期的餐點不會列入結果。</p>}
        </div>

        <div className="field">
          <span className="label">店家類型</span>
          <div className="chip-row">
            {STORE_TYPES.map((t) => <button key={t} className={`chip${f.storeTypes.includes(t) ? ' on' : ''}`} onClick={() => toggleMulti('type', t)}>{t}</button>)}
          </div>
        </div>

        <div className="field">
          <span className="label">餐點類型</span>
          <div className="chip-row">
            {DISH_KINDS.map((k) => <button key={k} className={`chip${f.dishKinds.includes(k) ? ' on' : ''}`} onClick={() => toggleMulti('kind', k)}>{k}</button>)}
          </div>
        </div>

        <div className="field two">
          <label className="switch">
            <input type="checkbox" checked={f.vegetarianOnly} onChange={(e) => update((n) => { if (e.target.checked) n.set('veg', '1'); else n.delete('veg') })} />
            <span>素食需求（只顯示已確認為素食的餐點）</span>
          </label>
          <label className="switch">
            <input type="checkbox" checked={f.openOnly} onChange={(e) => update((n) => { if (e.target.checked) n.set('open', '1'); else n.delete('open') })} />
            <span>營業時間：只看依表定時間營業中</span>
          </label>
        </div>
        <div className="row between">
          <span className="muted small">營業狀態依表定時間判斷，非即時資訊。素食與關鍵字搜尋不是飲食安全保證。</span>
          {active && <button className="btn ghost" onClick={() => setParams(new URLSearchParams(), { replace: true })}>清除所有條件</button>}
        </div>
        </div>
      </section>

      <p className="result-count" aria-live="polite">找到 <b>{results.length}</b> 間店</p>
      {results.length === 0 ? (
        <Notice>沒有符合條件的店家。試試放寬預算、取消部分類型，或清除所有條件。</Notice>
      ) : (
        <div className="grid">{results.map((r) => <StoreCard key={r.restaurant.id} res={r} items={idx?.itemsByStore.get(r.restaurant.id) ?? []} />)}</div>
      )}
    </>
  )
}
