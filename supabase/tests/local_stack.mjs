// 本機模擬環境（不連線任何真實服務）：
//  1. 嵌入式 PostgreSQL（PGlite）套用全部 migration、建立 etl 角色
//  2. TCP 伺服器（供 Python psycopg 連線，測試 ETL 匯入）
//  3. 簡易「PostgREST 模擬」HTTP 伺服器：以 anon 角色讀取 api views（供網站 supabase 模式本機驗證）
// 用法：node local_stack.mjs <pg-port> <rest-port>    （啟動後輸出 READY）
import { PGlite } from '@electric-sql/pglite'
import { PGLiteSocketServer } from '@electric-sql/pglite-socket'
import { readFileSync, readdirSync } from 'node:fs'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const [pgPort, restPort] = [Number(process.argv[2] ?? 5544), Number(process.argv[3] ?? 5545)]
const db = await PGlite.create()
await db.exec('create role anon nologin; create role authenticated nologin; create role service_role nologin;')
// 升級演練用：MIGRATIONS_UPTO=<檔名前綴> 只套用到該支（含）為止，模擬尚未升級的資料庫
const upto = process.env.MIGRATIONS_UPTO
for (const f of readdirSync(join(root, 'migrations')).filter((x) => x.endsWith('.sql') && (!upto || x.slice(0, upto.length) <= upto)).sort()) await db.exec(readFileSync(join(root, 'migrations', f), 'utf8'))
await db.exec(readFileSync(join(root, 'optional', 'etl_role.sql'), 'utf8'))
const server = new PGLiteSocketServer({ db, port: pgPort, host: '127.0.0.1' })
await server.start()

const VIEWS = new Set(['v_restaurants', 'v_menu_items', 'v_business_hours', 'v_sources_public', 'v_site_meta'])
const rest = createServer(async (req, res) => {
  const send = (code, body) => { res.writeHead(code, { 'content-type': 'application/json', 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }); res.end(JSON.stringify(body)) }
  if (req.method === 'OPTIONS') return send(204, {})
  const u = new URL(req.url, 'http://x')
  const view = u.pathname.replace('/rest/v1/', '')
  if (req.method !== 'GET' || !u.pathname.startsWith('/rest/v1/') || !VIEWS.has(view) || req.headers['accept-profile'] !== 'api') return send(404, { message: 'not found' })
  if (!req.headers['apikey']) return send(401, { message: 'No API key' })
  const cols = (u.searchParams.get('select') ?? '').split(',').filter((c) => /^[a-z_0-9]+$/.test(c))
  const order = (u.searchParams.get('order') ?? '').split(',').filter(Boolean).map((o) => o.split('.')).filter(([c]) => /^[a-z_0-9]+$/.test(c)).map(([c, d]) => `${c} ${d === 'desc' ? 'desc' : 'asc'}`)
  const limit = Math.min(Number(u.searchParams.get('limit') ?? 1000), 1000), offset = Number(u.searchParams.get('offset') ?? 0)
  try {
    await db.exec('begin; set local role anon')
    const r = await db.query(`select ${cols.join(',') || '*'} from api.${view}${order.length ? ' order by ' + order.join(',') : ''} limit ${limit} offset ${offset}`)
    await db.exec('commit')
    send(200, r.rows)
  } catch (e) { try { await db.exec('rollback') } catch {} ; send(500, { message: String(e.message) }) }
})
rest.listen(restPort, '127.0.0.1', () => console.log('READY'))
process.on('SIGTERM', async () => { await server.stop(); rest.close(); process.exit(0) })
