import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { pickDataSource } from '../lib/dataSource'
import { buildIndex, type Index } from '../lib/engine'

export interface DataState {
  idx: Index | null
  loading: boolean
  error: string | null
  kind: 'mock' | 'supabase'
  reload: () => void
}
export const Ctx = createContext<DataState>({ idx: null, loading: true, error: null, kind: 'mock', reload: () => {} })

export function DataProvider({ children }: { children: ReactNode }) {
  const source = useMemo(() => pickDataSource(), [])
  const [state, setState] = useState<Omit<DataState, 'reload'>>({ idx: null, loading: true, error: null, kind: source.kind })
  const [tick, setTick] = useState(0)
  const reload = useCallback(() => { setState((s) => ({ ...s, loading: true, error: null })); setTick((t) => t + 1) }, [])
  useEffect(() => {
    let alive = true
    source.load().then(
      (ds) => {
        if (!alive) return
        // 只輸出筆數與資料模式（不含任何設定值），方便在瀏覽器主控台核對資料來源
        console.info(`[資料來源] ${source.kind}${ds.isMock ? '（測試資料）' : ''}：店家 ${ds.restaurants.length}、餐點 ${ds.menuItems.length}、營業時間 ${ds.hours.length}、來源 ${ds.sources.length}`)
        setState({ idx: buildIndex(ds), loading: false, error: null, kind: source.kind })
      },
      (e: unknown) => alive && setState({ idx: null, loading: false, error: e instanceof Error ? e.message : '資料載入失敗', kind: source.kind }),
    )
    return () => { alive = false }
  }, [source, tick])
  return <Ctx.Provider value={{ ...state, reload }}>{children}</Ctx.Provider>
}

export const useData = () => useContext(Ctx)
