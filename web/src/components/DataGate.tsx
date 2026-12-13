import type { ReactNode } from 'react'
import { DatabaseZap, RefreshCw, Store } from 'lucide-react'
import { useData } from '../state/DataContext'

/** 載入中、讀取失敗、空資料三種狀態；資料正常時直接顯示內容。 */
export function DataGate({ children }: { children: ReactNode }) {
  const { idx, loading, error, reload, kind } = useData()
  if (loading) {
    return (
      <div className="state-card" role="status" aria-live="polite" aria-busy="true">
        <div className="skeleton-row"><i /><i /><i /></div>
        <p className="muted">正在載入店家資料…</p>
      </div>
    )
  }
  if (error || !idx) {
    return (
      <div className="state-card error" role="alert">
        <DatabaseZap size={28} aria-hidden="true" />
        <h2>資料暫時無法載入</h2>
        <p>{error ?? '沒有取得資料'}</p>
        <p className="muted small">{kind === 'supabase' ? '正式資料模式不會改用測試資料。請確認網路後重試，或稍後再回來。' : ''}</p>
        <button className="btn primary" onClick={reload}><RefreshCw size={16} aria-hidden="true" />重新載入</button>
      </div>
    )
  }
  if (idx.ds.restaurants.length === 0) {
    return (
      <div className="state-card" role="status">
        <Store size={28} aria-hidden="true" />
        <h2>目前沒有公開的店家資料</h2>
        <p>店家資料正在整理中，或資料已超過確認期限而暫時隱藏（重新確認後會自動恢復）。</p>
        <button className="btn" onClick={reload}><RefreshCw size={16} aria-hidden="true" />重新整理</button>
      </div>
    )
  }
  return <>{children}</>
}
