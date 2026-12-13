// 資料存取層：畫面只透過 DataSource 取得 Dataset，不直接碰資料來源。
// 兩種模式（由 VITE_DATA_SOURCE 決定，預設 mock）：
//   mock     ＝ 本機虛構測試資料（開發與展示用）
//   supabase ＝ Supabase 公開 views（正式資料）。此模式下絕不退回測試資料：設定不完整或讀取失敗都會顯示錯誤，
//              避免把虛構店家混進正式網站。
import type { Dataset } from '../types'
import { buildMockDataset } from '../data/mockData'
import { createSupabaseDataSource, DataSourceError } from './supabaseDataSource'

export interface DataSource {
  readonly kind: 'mock' | 'supabase'
  load(): Promise<Dataset>
}

export const mockDataSource: DataSource = { kind: 'mock', load: async () => buildMockDataset() }

export type DataMode = 'mock' | 'supabase'
export function resolveMode(raw: string | undefined): DataMode {
  return raw === 'supabase' ? 'supabase' : 'mock'
}

export interface EnvLike { VITE_DATA_SOURCE?: string; VITE_SUPABASE_URL?: string; VITE_SUPABASE_PUBLISHABLE_KEY?: string }

/** 設定檢查（只回傳訊息，不含任何設定值）：偵測「已設定 Supabase 卻仍落入測試資料模式」的常見原因，例如 .env.local 以含 BOM 的 UTF-8 儲存。 */
export function envWarnings(env: object): string[] {
  const keys = Object.keys(env)
  const w: string[] = []
  if (keys.some((k) => k.charCodeAt(0) === 0xfeff)) w.push('.env.local 的第一個變數名稱開頭有 BOM（不可見字元），該變數不會生效；請存成「UTF-8（無 BOM）」。')
  const e = env as EnvLike
  if (resolveMode(e.VITE_DATA_SOURCE) === 'mock' && (e.VITE_SUPABASE_URL || e.VITE_SUPABASE_PUBLISHABLE_KEY))
    w.push('已設定 VITE_SUPABASE_*，但 VITE_DATA_SOURCE 不是 supabase，目前使用的是測試資料。')
  return w
}

export function pickDataSource(env: EnvLike = import.meta.env as EnvLike): DataSource {
  envWarnings(env).forEach((m) => console.warn('[資料來源] ' + m))
  if (resolveMode(env.VITE_DATA_SOURCE) === 'mock') return mockDataSource
  const url = env.VITE_SUPABASE_URL?.trim()
  const key = env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim()
  if (!url || !key) {
    const missing = [!url && 'VITE_SUPABASE_URL', !key && 'VITE_SUPABASE_PUBLISHABLE_KEY'].filter(Boolean).join('、')
    return { kind: 'supabase', load: async () => { throw new DataSourceError('config', `正式資料模式缺少設定：${missing}（不會改用測試資料）`) } }
  }
  return createSupabaseDataSource(url, key)
}

/** 目前建置採用的資料模式（建置時決定，供畫面上決定是否顯示「測試資料」等文字）。 */
export const DATA_MODE: DataMode = resolveMode((import.meta.env as EnvLike).VITE_DATA_SOURCE)
