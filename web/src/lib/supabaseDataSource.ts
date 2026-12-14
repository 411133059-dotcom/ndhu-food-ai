// Supabase 資料串接：只讀 `api` schema 的 5 個公開 views，只使用 publishable key（sb_publishable_…）。
// 嚴禁：secret／service_role 金鑰、寫入、讀取 private／quota。金鑰只能來自 VITE_* 環境變數，不得寫在程式碼裡。
// 欄位白名單與 supabase/migrations/20261212000500_api_views.sql 一致（不使用 select=*）。
import type { BusinessDay, Dataset, DayStatus, MenuItem, MenuRole, MinSpendBasis, PriceEvidence, PriceMode, Restaurant, Source, Tri } from '../types'
import type { DataSource } from './dataSource'

export type DataErrorKind = 'config' | 'network' | 'timeout' | 'http' | 'parse'
export class DataSourceError extends Error {
  constructor(public kind: DataErrorKind, message: string, public status?: number) { super(message); this.name = 'DataSourceError' }
}

type Row = Record<string, unknown>
type Fetcher = typeof fetch

const PAGE_SIZE = 1000 // Supabase Data API 預設單次上限；超過時以 limit／offset 分頁
const MAX_PAGES = 30
const TIMEOUT_MS = 15000

// P11 追加的欄位（migration 20261214000100）。資料庫尚未套用時，讀取這些欄位會得到 HTTP 400，
// 此時自動退回舊欄位清單（見 createSupabaseDataSource），網站仍可運作，只是沒有新規則的顯示。
const P11_RESTAURANT_COLUMNS = 'min_spend_twd,min_spend_basis,surcharge_per_person_twd,cost_complete,dining_note,hours_source_id'
const P11_MENU_COLUMNS = 'price_mode,weight_unit_g,price_evidence,price_status,avail_weekdays,avail_from,avail_until,avail_note'
const LEGACY_COLUMNS = {
  v_restaurants: 'restaurant_id,code,name,address,phone,store_types,cuisines,operation_confirmed_at,hours_confirmed_at,hours_is_stale,hours_all_days_known,schedule_alert,hours_note,source_id,completeness,data_updated_at',
  v_menu_items: 'item_id,code,restaurant_id,name,description,price_twd,price_confirmed_at,price_is_stale,role,is_meal,vegetarian,dish_kinds,source_id',
} as const
export const VIEW_COLUMNS = {
  v_restaurants: `${LEGACY_COLUMNS.v_restaurants},${P11_RESTAURANT_COLUMNS}`,
  v_menu_items: `${LEGACY_COLUMNS.v_menu_items},${P11_MENU_COLUMNS}`,
  v_business_hours: 'restaurant_id,weekday,day_status,open_time,close_time,is_24h',
  v_sources_public: 'source_id,source_type,public_label,retrieved_on',
  v_site_meta: 'data_updated_at,stale_days',
} as const
const VIEW_ORDER: Record<keyof typeof VIEW_COLUMNS, string> = {
  v_restaurants: 'code.asc', v_menu_items: 'code.asc', v_business_hours: 'restaurant_id.asc,weekday.asc,open_time.asc',
  v_sources_public: 'source_id.asc', v_site_meta: 'stale_days.asc',
}

/** 前端只允許 publishable key。偵測到 secret／service_role 就直接拒絕，避免誤把高權限金鑰打包進網站。 */
export function assertPublicKey(key: string): void {
  if (!key.trim()) throw new DataSourceError('config', '缺少 VITE_SUPABASE_PUBLISHABLE_KEY')
  if (/^sb_secret_/i.test(key)) throw new DataSourceError('config', '偵測到 secret key：前端禁止使用，請改用 publishable key（sb_publishable_…）')
  const parts = key.split('.')
  if (parts.length === 3) {
    try {
      const payload = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/'))) as { role?: string }
      if (payload.role === 'service_role') throw new DataSourceError('config', '偵測到 service_role 金鑰：前端禁止使用')
    } catch (e) { if (e instanceof DataSourceError) throw e }
  }
}

export function normalizeBaseUrl(url: string): string {
  let u: URL
  try { u = new URL(url) } catch { throw new DataSourceError('config', 'VITE_SUPABASE_URL 不是有效的網址') }
  const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1'
  if (u.protocol !== 'https:' && !local) throw new DataSourceError('config', 'VITE_SUPABASE_URL 必須使用 https')
  return u.origin
}

async function fetchView(f: Fetcher, base: string, key: string, view: keyof typeof VIEW_COLUMNS, columns: string = VIEW_COLUMNS[view]): Promise<Row[]> {
  const out: Row[] = []
  for (let page = 0; page < MAX_PAGES; page++) {
    const ctl = new AbortController()
    const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS)
    let res: Response
    try {
      const q = `select=${columns}&order=${VIEW_ORDER[view]}&limit=${PAGE_SIZE}&offset=${page * PAGE_SIZE}`
      res = await f(`${base}/rest/v1/${view}?${q}`, { method: 'GET', headers: { apikey: key, Accept: 'application/json', 'Accept-Profile': 'api' }, signal: ctl.signal })
    } catch (e) {
      throw e instanceof DOMException && e.name === 'AbortError' ? new DataSourceError('timeout', '連線逾時，請稍後再試') : new DataSourceError('network', '無法連線到資料服務，請檢查網路')
    } finally { clearTimeout(timer) }
    if (!res.ok) {
      const hint = res.status === 401 || res.status === 403 ? '金鑰無效或沒有讀取權限' : res.status === 404 || res.status === 406 ? '資料介面未開放（請確認 Exposed schemas 只含 api）' : res.status >= 500 ? '資料服務暫時發生錯誤' : '讀取失敗'
      throw new DataSourceError('http', `${hint}（${view}，HTTP ${res.status}）`, res.status)
    }
    let batch: unknown
    try { batch = await res.json() } catch { throw new DataSourceError('parse', `${view} 回傳的不是有效的 JSON`) }
    if (!Array.isArray(batch)) throw new DataSourceError('parse', `${view} 回傳格式不符`)
    out.push(...(batch as Row[]))
    if (batch.length < PAGE_SIZE) return out
  }
  throw new DataSourceError('parse', `${view} 資料量超過上限`)
}

// ---------------------------------------------------------------- 欄位轉換（資料庫英文代碼 → 前端模型）
const str = (v: unknown): string => (v == null ? '' : String(v))
const strOrNull = (v: unknown): string | null => (v == null || v === '' ? null : String(v))
const strArr = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : [])
const ROLE: Record<string, MenuRole> = { main: '主餐', drink: '飲料', side: '配菜', dessert: '甜點', set_meal: '套餐', other: '其他' }
const numOrNull = (v: unknown): number | null => (v == null || v === '' || Number.isNaN(Number(v)) ? null : Number(v))
const PRICE_MODES = new Set(['fixed', 'by_weight', 'on_site', 'not_provided'])
const EVIDENCE = new Set(['menu_photo', 'online_menu', 'onsite_copy', 'shop_provided', 'other'])
const minBasis = (v: unknown): MinSpendBasis | null => (v === 'per_person' || v === 'per_table' || v === 'unknown' ? v : null)
const weekdays = (v: unknown): number[] | null => {
  const a = Array.isArray(v) ? v.map(Number).filter((n) => n >= 1 && n <= 7) : []
  return a.length ? [...new Set(a)].sort() : null
}
const tri = (v: unknown): Tri => (v === 'yes' || v === 'no' ? v : 'unknown')
const dayStatus = (v: unknown): DayStatus => (v === 'open' || v === 'closed' ? v : 'unknown')
/** "11:00:00" → "11:00"；"24:00:00" → "00:00"（結束時間 ≤ 開始時間即視為跨午夜） */
export function hhmm(v: unknown): string {
  const m = /^(\d{1,2}):(\d{2})/.exec(str(v))
  if (!m) return ''
  return `${String(Number(m[1]) % 24).padStart(2, '0')}:${m[2]}`
}

export interface RawViews { restaurants: Row[]; menuItems: Row[]; hours: Row[]; sources: Row[]; meta: Row[] }

export function mapDataset(raw: RawViews): Dataset {
  const restaurants: Restaurant[] = raw.restaurants.filter((r) => r.restaurant_id).map((r) => ({
    id: str(r.restaurant_id), code: str(r.code), name: str(r.name), address: str(r.address), phone: strOrNull(r.phone),
    storeTypes: strArr(r.store_types) as Restaurant['storeTypes'], cuisines: strArr(r.cuisines),
    operationConfirmedAt: str(r.operation_confirmed_at), hoursConfirmedAt: strOrNull(r.hours_confirmed_at),
    hoursIsStale: r.hours_is_stale === true, scheduleAlert: strOrNull(r.schedule_alert), hoursNote: strOrNull(r.hours_note),
    sourceId: str(r.source_id), dataUpdatedAt: str(r.data_updated_at), isMock: false,
    minSpendTwd: numOrNull(r.min_spend_twd), minSpendBasis: minBasis(r.min_spend_basis), surchargePerPersonTwd: numOrNull(r.surcharge_per_person_twd),
    // 舊版資料庫（尚未套用 P11 migration）沒有此欄位時，視為完整；欄位存在但為 false 才算不完整
    costComplete: r.cost_complete !== false, diningNote: strOrNull(r.dining_note), hoursSourceId: strOrNull(r.hours_source_id),
  }))
  const known = new Set(restaurants.map((r) => r.id))
  const menuItems: MenuItem[] = raw.menuItems.filter((m) => m.item_id && known.has(str(m.restaurant_id))).map((m) => ({
    id: str(m.item_id), code: str(m.code), restaurantId: str(m.restaurant_id), name: str(m.name), description: strOrNull(m.description),
    priceTwd: m.price_twd == null ? null : Number(m.price_twd), priceConfirmedAt: strOrNull(m.price_confirmed_at),
    priceIsStale: m.price_is_stale === true, role: ROLE[str(m.role)] ?? '其他', isMeal: tri(m.is_meal), vegetarian: tri(m.vegetarian),
    dishKinds: strArr(m.dish_kinds),
    priceMode: PRICE_MODES.has(str(m.price_mode)) ? (str(m.price_mode) as PriceMode) : 'fixed', weightUnitG: numOrNull(m.weight_unit_g),
    priceEvidence: EVIDENCE.has(str(m.price_evidence)) ? (str(m.price_evidence) as PriceEvidence) : null,
    priceStatus: m.price_status === 'reference' ? 'reference' : 'confirmed',
    availWeekdays: weekdays(m.avail_weekdays), availFrom: hhmm(m.avail_from) || null, availUntil: hhmm(m.avail_until) || null, availNote: strOrNull(m.avail_note),
  }))
  // v_business_hours 每列一個時段；同一天可有多列（午餐、晚餐、跨午夜）。公休與未確認的日子只有一列且沒有時間。
  const days = new Map<string, BusinessDay>()
  for (const h of raw.hours) {
    if (!known.has(str(h.restaurant_id))) continue
    const weekday = Number(h.weekday)
    if (!(weekday >= 1 && weekday <= 7)) continue
    const k = `${str(h.restaurant_id)}|${weekday}`
    const day = days.get(k) ?? { restaurantId: str(h.restaurant_id), weekday, dayStatus: dayStatus(h.day_status), periods: [], is24h: false }
    if (h.is_24h === true) day.is24h = true
    const open = hhmm(h.open_time), close = hhmm(h.close_time)
    if (open && close) day.periods.push({ open, close })
    days.set(k, day)
  }
  for (const d of days.values()) d.periods.sort((a, b) => a.open.localeCompare(b.open))
  const sources: Source[] = raw.sources.map((s) => ({ id: str(s.source_id), type: str(s.source_type), publicLabel: str(s.public_label), retrievedOn: str(s.retrieved_on) }))
  const meta = raw.meta[0] ?? {}
  const latest = restaurants.map((r) => r.dataUpdatedAt).filter(Boolean).sort().pop() ?? ''
  return {
    restaurants, menuItems, hours: [...days.values()], sources,
    staleDays: Number(meta.stale_days ?? 180) || 180, dataUpdatedAt: str(meta.data_updated_at) || latest, isMock: false,
  }
}

export function createSupabaseDataSource(url: string, key: string, fetcher: Fetcher = (...a) => fetch(...a)): DataSource {
  return {
    kind: 'supabase',
    async load(): Promise<Dataset> {
      assertPublicKey(key)
      const base = normalizeBaseUrl(url)
      // 五個 view 平行讀取；任何一個失敗就整體失敗，不會顯示不完整的資料
      const readAll = (cols: { v_restaurants: string; v_menu_items: string }) => Promise.all([
        fetchView(fetcher, base, key, 'v_restaurants', cols.v_restaurants), fetchView(fetcher, base, key, 'v_menu_items', cols.v_menu_items),
        fetchView(fetcher, base, key, 'v_business_hours'), fetchView(fetcher, base, key, 'v_sources_public'),
        fetchView(fetcher, base, key, 'v_site_meta'),
      ])
      let result
      try {
        result = await readAll(VIEW_COLUMNS)
      } catch (e) {
        // 資料庫還沒套用 P11 migration（欄位不存在 → HTTP 400）：退回舊欄位，網站照常運作；其他錯誤照常回報
        if (e instanceof DataSourceError && e.kind === 'http' && e.status === 400) result = await readAll(LEGACY_COLUMNS)
        else throw e
      }
      const [restaurants, menuItems, hours, sources, meta] = result
      return mapDataset({ restaurants, menuItems, hours, sources, meta })
    },
  }
}
