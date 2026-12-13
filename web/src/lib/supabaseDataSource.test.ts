import { describe, expect, it } from 'vitest'
import { assertPublicKey, createSupabaseDataSource, DataSourceError, hhmm, mapDataset, normalizeBaseUrl, VIEW_COLUMNS } from './supabaseDataSource'
import { pickDataSource, envWarnings } from './dataSource'
import { buildIndex, candidates, defaultConditions, pickBatch } from './engine'
import { getOpenState } from './hours'

const R1 = { restaurant_id: 'r1', code: 'R001', name: '志學小廚', address: '壽豐鄉志學街 1 號', phone: '03-8000000', store_types: ['正餐'], cuisines: ['台式'], operation_confirmed_at: '2026-12-01', hours_confirmed_at: '2026-12-01', hours_is_stale: false, hours_all_days_known: true, schedule_alert: null, hours_note: null, source_id: 's1', completeness: 'complete', data_updated_at: '2026-12-02T03:00:00+00:00' }
const items = [
  { item_id: 'm1', code: 'R001-M001', restaurant_id: 'r1', name: '滷肉飯', description: null, price_twd: 55, price_confirmed_at: '2026-12-01', price_is_stale: false, role: 'main', is_meal: 'yes', vegetarian: 'no', dish_kinds: ['飯類'], source_id: 's1' },
  { item_id: 'm2', code: 'R001-M002', restaurant_id: 'r1', name: '紅茶', description: null, price_twd: 25, price_confirmed_at: '2026-12-01', price_is_stale: false, role: 'drink', is_meal: 'no', vegetarian: 'yes', dish_kinds: ['飲料'], source_id: 's1' },
  { item_id: 'm3', code: 'R001-M003', restaurant_id: 'r1', name: '季節套餐', description: '價格未確認', price_twd: null, price_confirmed_at: null, price_is_stale: false, role: 'set_meal', is_meal: 'weird', vegetarian: null, dish_kinds: [], source_id: 's1' },
  { item_id: 'mx', code: 'X-M1', restaurant_id: 'not-public', name: '不該出現', price_twd: 1, role: 'main', is_meal: 'yes', vegetarian: 'no', dish_kinds: [] },
]
const hours = (w: number, st: string, o: string | null, c: string | null, h = false) => ({ restaurant_id: 'r1', weekday: w, day_status: st, open_time: o, close_time: c, is_24h: h })
const H = [hours(1, 'open', '17:00:00', '20:30:00'), hours(1, 'open', '11:00:00', '14:00:00'), hours(2, 'open', '18:00:00', '02:00:00'), hours(3, 'closed', null, null), hours(4, 'open', null, null, true), hours(5, 'unknown', null, null), hours(6, 'closed', null, null), hours(7, 'closed', null, null)]
const raw = { restaurants: [R1], menuItems: items, hours: H, sources: [{ source_id: 's1', source_type: '現場抄錄', public_label: '現場菜單抄錄', retrieved_on: '2026-12-01' }], meta: [{ data_updated_at: '2026-12-02T03:00:00+00:00', stale_days: 180 }] }

describe('mapDataset：資料庫列 → 前端模型', () => {
  const ds = mapDataset(raw)
  it('不是測試資料；欄位轉換與預設值', () => {
    expect(ds.isMock).toBe(false)
    expect(ds.restaurants[0].isMock).toBe(false)
    expect(ds.restaurants[0]).toMatchObject({ id: 'r1', code: 'R001', storeTypes: ['正餐'], hoursIsStale: false, scheduleAlert: null })
    expect(ds.dataUpdatedAt).toBe('2026-12-02T03:00:00+00:00')
    expect(ds.staleDays).toBe(180)
  })
  it('餐點角色英文代碼轉中文；未知值保守處理；不屬於公開店家的餐點被丟棄', () => {
    expect(ds.menuItems.map((m) => m.role)).toEqual(['主餐', '飲料', '套餐'])
    expect(ds.menuItems[2]).toMatchObject({ isMeal: 'unknown', vegetarian: 'unknown', priceTwd: null })
    expect(ds.menuItems.find((m) => m.code === 'X-M1')).toBeUndefined()
  })
  it('營業時間：同一天多段合併並排序、跨午夜、24 小時、公休、未確認', () => {
    const d = (w: number) => ds.hours.find((x) => x.weekday === w)!
    expect(d(1).periods).toEqual([{ open: '11:00', close: '14:00' }, { open: '17:00', close: '20:30' }])
    expect(d(2).periods).toEqual([{ open: '18:00', close: '02:00' }])
    expect(d(3)).toMatchObject({ dayStatus: 'closed', periods: [] })
    expect(d(4)).toMatchObject({ dayStatus: 'open', is24h: true })
    expect(d(5).dayStatus).toBe('unknown')
  })
  it('與營業狀態與推薦引擎相容（跨午夜、公休、未確認）', () => {
    const r = ds.restaurants[0]
    const at = (weekday: number, h: number, m = 0) => ({ weekday, minutes: h * 60 + m })
    expect(getOpenState(r, ds.hours, at(1, 12))).toBe('OPEN_SCHEDULED')
    expect(getOpenState(r, ds.hours, at(1, 15))).toBe('CLOSED_SCHEDULED')
    expect(getOpenState(r, ds.hours, at(3, 1, 30))).toBe('OPEN_SCHEDULED') // 週二 18:00–02:00 延伸到週三凌晨
    expect(getOpenState(r, ds.hours, at(3, 12))).toBe('CLOSED_SCHEDULED')  // 週三公休
    expect(getOpenState(r, ds.hours, at(5, 12))).toBe('UNCONFIRMED')        // 週五未確認
    const idx = buildIndex(ds)
    const batch = pickBatch(candidates(idx, defaultConditions(), at(1, 12), 1), new Set())
    expect(batch.map((b) => b.item.name)).toEqual(['滷肉飯']) // 價格未確認的套餐、飲料都不會被預設一餐推薦
  })
  it('時間格式與臨時異動／過期旗標', () => {
    expect(hhmm('11:00:00')).toBe('11:00'); expect(hhmm('24:00:00')).toBe('00:00'); expect(hhmm(null)).toBe('')
    const alert = mapDataset({ ...raw, restaurants: [{ ...R1, schedule_alert: '寒假休息', hours_is_stale: true }] }).restaurants[0]
    expect(alert).toMatchObject({ scheduleAlert: '寒假休息', hoursIsStale: true })
  })
  it('空資料不會出錯', () => {
    const e = mapDataset({ restaurants: [], menuItems: [], hours: [], sources: [], meta: [] })
    expect(e.restaurants).toEqual([]); expect(e.staleDays).toBe(180)
  })
})

describe('金鑰與網址防護', () => {
  it('拒絕 secret key 與 service_role JWT；接受 publishable key', () => {
    expect(() => assertPublicKey('sb_secret_abcdef')).toThrow(/secret/)
    const jwt = (role: string) => `x.${btoa(JSON.stringify({ role })).replace(/=/g, '')}.y`
    expect(() => assertPublicKey(jwt('service_role'))).toThrow(/service_role/)
    expect(() => assertPublicKey(jwt('anon'))).not.toThrow()
    expect(() => assertPublicKey('sb_publishable_abc123')).not.toThrow()
    expect(() => assertPublicKey('  ')).toThrow(/缺少/)
  })
  it('網址必須是 https（本機除外），並正規化成 origin', () => {
    expect(normalizeBaseUrl('https://abc.supabase.co/')).toBe('https://abc.supabase.co')
    expect(() => normalizeBaseUrl('http://abc.supabase.co')).toThrow(/https/)
    expect(() => normalizeBaseUrl('not a url')).toThrow(/網址/)
    expect(normalizeBaseUrl('http://localhost:54321')).toBe('http://localhost:54321')
  })
  it('檢視表欄位白名單不含 *', () => { for (const v of Object.values(VIEW_COLUMNS)) expect(v).not.toContain('*') })
})

function fakeFetch(handler: (url: URL, init: RequestInit) => { status?: number; body?: unknown; throws?: Error }) {
  const calls: Array<{ url: URL; init: RequestInit }> = []
  const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input)); calls.push({ url, init: init ?? {} })
    const r = handler(url, init ?? {})
    if (r.throws) throw r.throws
    return new Response(JSON.stringify(r.body ?? []), { status: r.status ?? 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  return { f, calls }
}
const KEY = 'sb_publishable_test'
const rowsFor = (v: string) => ({ v_restaurants: [R1], v_menu_items: items, v_business_hours: H, v_sources_public: raw.sources, v_site_meta: raw.meta } as Record<string, unknown[]>)[v] ?? []

describe('createSupabaseDataSource', () => {
  it('只發出 GET、只讀五個 view、帶 apikey 與 Accept-Profile: api、不帶 Authorization、明確欄位', async () => {
    const { f, calls } = fakeFetch((u) => ({ body: rowsFor(u.pathname.split('/').pop()!) }))
    const ds = await createSupabaseDataSource('https://abc.supabase.co', KEY, f).load()
    expect(ds.restaurants).toHaveLength(1)
    expect(calls).toHaveLength(5)
    expect(new Set(calls.map((c) => c.url.pathname))).toEqual(new Set(['/rest/v1/v_restaurants', '/rest/v1/v_menu_items', '/rest/v1/v_business_hours', '/rest/v1/v_sources_public', '/rest/v1/v_site_meta']))
    for (const c of calls) {
      expect(c.init.method).toBe('GET')
      const h = c.init.headers as Record<string, string>
      expect(h.apikey).toBe(KEY); expect(h['Accept-Profile']).toBe('api'); expect(h.Authorization).toBeUndefined()
      expect(c.url.searchParams.get('select')).not.toContain('*')
      expect(c.url.host).toBe('abc.supabase.co')
    }
  })
  it('超過 1000 筆時自動分頁', async () => {
    const many = Array.from({ length: 1500 }, (_, i) => ({ ...items[0], item_id: `m${i}`, code: `C${i}` }))
    const { f, calls } = fakeFetch((u) => {
      const v = u.pathname.split('/').pop()!, off = Number(u.searchParams.get('offset')), lim = Number(u.searchParams.get('limit'))
      return { body: v === 'v_menu_items' ? many.slice(off, off + lim) : rowsFor(v) }
    })
    const ds = await createSupabaseDataSource('https://abc.supabase.co', KEY, f).load()
    expect(ds.menuItems).toHaveLength(1500)
    expect(calls.filter((c) => c.url.pathname.endsWith('v_menu_items'))).toHaveLength(2)
  })
  it('HTTP 錯誤、網路錯誤、逾時、格式錯誤都轉成明確的 DataSourceError（不洩漏金鑰）', async () => {
    const run = (h: Parameters<typeof fakeFetch>[0]) => createSupabaseDataSource('https://abc.supabase.co', KEY, fakeFetch(h).f).load()
    await expect(run(() => ({ status: 401 }))).rejects.toMatchObject({ kind: 'http', status: 401 })
    await expect(run(() => ({ status: 406 }))).rejects.toThrow(/Exposed schemas/)
    await expect(run(() => ({ status: 503 }))).rejects.toThrow(/暫時發生錯誤/)
    await expect(run(() => ({ throws: new TypeError('fetch failed') }))).rejects.toMatchObject({ kind: 'network' })
    await expect(run(() => ({ throws: new DOMException('aborted', 'AbortError') }))).rejects.toMatchObject({ kind: 'timeout' })
    await expect(run(() => ({ body: { not: 'array' } }))).rejects.toMatchObject({ kind: 'parse' })
    const err = await run(() => ({ status: 401 })).catch((e: Error) => e)
    expect(String((err as Error).message)).not.toContain(KEY)
  })
  it('金鑰不合法時完全不發出請求', async () => {
    const { f, calls } = fakeFetch(() => ({ body: [] }))
    await expect(createSupabaseDataSource('https://abc.supabase.co', 'sb_secret_x', f).load()).rejects.toBeInstanceOf(DataSourceError)
    expect(calls).toHaveLength(0)
  })
})

describe('模式切換：正式模式絕不混入測試資料', () => {
  it('預設與 mock 使用測試資料', async () => {
    expect(pickDataSource({}).kind).toBe('mock')
    expect(pickDataSource({ VITE_DATA_SOURCE: 'mock' }).kind).toBe('mock')
    expect((await pickDataSource({}).load()).isMock).toBe(true)
  })
  it('supabase 模式但設定不完整：顯示錯誤，不退回測試資料', async () => {
    const s = pickDataSource({ VITE_DATA_SOURCE: 'supabase' })
    expect(s.kind).toBe('supabase')
    await expect(s.load()).rejects.toThrow(/VITE_SUPABASE_URL.*VITE_SUPABASE_PUBLISHABLE_KEY.*不會改用測試資料/)
    await expect(pickDataSource({ VITE_DATA_SOURCE: 'supabase', VITE_SUPABASE_URL: 'https://a.supabase.co' }).load()).rejects.toThrow(/VITE_SUPABASE_PUBLISHABLE_KEY/)
  })
  it('supabase 模式且設定齊全：使用 Supabase 資料來源', () => {
    expect(pickDataSource({ VITE_DATA_SOURCE: 'supabase', VITE_SUPABASE_URL: 'https://a.supabase.co', VITE_SUPABASE_PUBLISHABLE_KEY: KEY }).kind).toBe('supabase')
  })
  it('設定檔以含 BOM 的 UTF-8 儲存（變數名稱開頭多一個不可見字元）：不會當成 supabase 模式，但會明確警告原因', () => {
    const env = { '\ufeffVITE_DATA_SOURCE': 'supabase', VITE_SUPABASE_URL: 'https://a.supabase.co', VITE_SUPABASE_PUBLISHABLE_KEY: KEY }
    expect(pickDataSource(env as never).kind).toBe('mock')
    const w = envWarnings(env)
    expect(w.some((m) => m.includes('BOM'))).toBe(true)
    expect(w.some((m) => m.includes('VITE_DATA_SOURCE 不是 supabase'))).toBe(true)
    expect(JSON.stringify(w)).not.toContain(KEY)           // 警告訊息不含任何設定值
  })
  it('設定正常時沒有警告；沒有設定 Supabase 的純測試資料模式也沒有警告', () => {
    expect(envWarnings({ VITE_DATA_SOURCE: 'supabase', VITE_SUPABASE_URL: 'https://a.supabase.co', VITE_SUPABASE_PUBLISHABLE_KEY: KEY })).toEqual([])
    expect(envWarnings({})).toEqual([])
  })
  it('正式模式讀取失敗（網路錯誤／HTTP 5xx）：丟出錯誤，不退回測試資料', async () => {
    const { f } = fakeFetch(() => ({ status: 500, body: { code: 'XX000', message: 'boom' } }))
    const s = createSupabaseDataSource('https://abc.supabase.co', KEY, f)
    await expect(s.load()).rejects.toBeInstanceOf(DataSourceError)
    const boom = createSupabaseDataSource('https://abc.supabase.co', KEY, (() => { throw new TypeError('network') }) as never)
    await expect(boom.load()).rejects.toBeInstanceOf(DataSourceError)
  })
})
