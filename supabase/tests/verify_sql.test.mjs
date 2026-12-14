// 驗證「正式 migration 套用後驗證 SQL」本身：在本機全新與升級後的資料庫上，結果必須全部 OK。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
const here = dirname(fileURLToPath(import.meta.url))
const migDir = join(here, '..', 'migrations')
const verify = readFileSync(join(here, '..', 'verify', 'verify_formal_schema.sql'), 'utf8')
async function run(db) {
  for (const f of readdirSync(migDir).filter((x) => x.endsWith('.sql')).sort()) await db.exec(readFileSync(join(migDir, f), 'utf8'))
  return (await db.query(verify)).rows
}
const stub = (db) => db.exec('create role anon nologin; create role authenticated nologin; create role service_role nologin;')
for (const mode of ['全新資料庫', 'PoC 升級後']) {
  test(`驗證 SQL 在「${mode}」全部 OK`, async () => {
    const db = new PGlite(); await stub(db)
    if (mode !== '全新資料庫') await db.exec(readFileSync(join(here, 'fixtures', 'poc_baseline.sql'), 'utf8'))
    const rows = await run(db)
    const bad = rows.filter((r) => r.result !== 'OK')
    assert.deepEqual(bad, [], JSON.stringify(bad, null, 1))
    assert.ok(rows.length >= 34)
  })
}

// ---- ETL 角色與 RLS 政策：兩種環境（角色尚未建立／已建立）與負向測試 ----
const etlSql = readFileSync(join(here, '..', 'optional', 'etl_role.sql'), 'utf8')
const find = (rows, re) => rows.find((r) => re.test(r.item))
async function prepared(withEtl) {
  const db = new PGlite(); await stub(db)
  for (const f of readdirSync(migDir).filter((x) => x.endsWith('.sql')).sort()) await db.exec(readFileSync(join(migDir, f), 'utf8'))
  if (withEtl) await db.exec(etlSql)
  return db
}
test('ETL 角色尚未建立：政策 6 項、etl 相關檢查標示 n/a，全部 OK', async () => {
  const db = await prepared(false)
  const rows = (await db.query(verify)).rows
  assert.deepEqual(rows.filter((r) => r.result !== 'OK'), [])
  assert.equal(find(rows, /^policy: total/).actual, '6')
  assert.equal(find(rows, /^policy: etl_all count/).actual, '0')
  assert.match(find(rows, /^etl role: table privileges/).actual, /^n\/a/)
})
test('ETL 角色已建立（etl_role.sql）：政策 15 項（6＋9）、最小權限全部 OK，且重跑 etl_role.sql 仍 OK', async () => {
  const db = await prepared(true)
  await db.exec(etlSql)   // 可重複執行
  const rows = (await db.query(verify)).rows
  assert.deepEqual(rows.filter((r) => r.result !== 'OK'), [])
  assert.equal(find(rows, /^policy: total/).actual, '15')
  assert.equal(find(rows, /^policy: etl_all tables/).actual, 'admin_notes,app_config,business_hours,data_sources,etl_runs,menu_items,restaurants,schedule_changes,tag_ref')
  assert.equal(find(rows, /^policy: etl_all shape/).actual, 'PERMISSIVE/{etl}/ALL/true/true')
  assert.equal(find(rows, /^policy: api_owner_read shape/).actual, 'PERMISSIVE/{api_owner}/SELECT/true/null')
  assert.match(find(rows, /^etl role: table privileges/).actual, /business_hours=SIUD/)
  assert.equal(find(rows, /^etl role: executable private functions/).actual, 'bh_start')
})
test('ETL 角色模擬正式環境（已 alter role etl login）仍 OK', async () => {
  const db = await prepared(true)
  await db.exec(`alter role etl login password 'x'`)
  const bad = (await db.query(verify)).rows.filter((r) => r.result !== 'OK')
  assert.deepEqual(bad, [])
})
const mutations = [
  ['etl 多了 restaurants 的 DELETE', `grant delete on private.restaurants to etl`, /^etl role: table privileges/],
  ['etl 多了 TRUNCATE', `grant truncate on private.menu_items to etl`, /^etl role: table privileges/],
  ['etl 能讀 change_log', `grant select on private.change_log to etl`, /^etl role: table privileges/],
  ['etl 能讀 quota', `grant usage on schema quota to etl; grant select on all tables in schema quota to etl`, /^etl role: no privileges on quota/],
  ['etl 變成 BYPASSRLS', `alter role etl bypassrls`, /^etl role: not superuser/],
  ['etl_all 被改成只有 SELECT', `drop policy etl_all on private.menu_items; create policy etl_all on private.menu_items for select to etl using (true)`, /^policy: etl_all shape/],
  ['etl_all 條件被收窄', `drop policy etl_all on private.tag_ref; create policy etl_all on private.tag_ref for all to etl using (false) with check (true)`, /^policy: etl_all shape/],
  ['etl_all 少一張表', `drop policy etl_all on private.tag_ref`, /^policy: etl_all (count|tables)/],
  ['api_owner_read 條件被改', `drop policy api_owner_read on private.restaurants; create policy api_owner_read on private.restaurants for select to api_owner using (lifecycle = 'active')`, /^policy: api_owner_read shape/],
  ['api_owner_read 改授予 anon', `drop policy api_owner_read on private.restaurants; create policy api_owner_read on private.restaurants for select to anon using (true)`, /^policy: api_owner_read (shape|tables|count)/],
  ['出現不明政策', `create policy sneaky on private.restaurants for select to anon using (true)`, /^policy: (total|names)/],
]
for (const [name, sql, re] of mutations) {
  test(`負向：${name} → 驗證必須 MISMATCH`, async () => {
    const db = await prepared(true)
    await db.exec(sql)
    const bad = (await db.query(verify)).rows.filter((r) => r.result !== 'OK')
    assert.ok(bad.some((r) => re.test(r.item)), JSON.stringify(bad))
  })
}
