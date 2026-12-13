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
