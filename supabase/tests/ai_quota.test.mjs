// AI 額度計數：以本機 PostgreSQL（PGlite）驗證 quota.ts 的 SQL（原子性、回滾、清理、太平洋時間日期、最小權限角色）。
import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { PgQuotaStore } from '../functions/_shared/ai/quota.ts'

const here = dirname(fileURLToPath(import.meta.url))
const migDir = join(here, '..', 'migrations')
const roleSql = readFileSync(join(here, '..', 'optional', 'ai_quota_role.sql'), 'utf8')

async function fresh() {
  const db = new PGlite()
  await db.exec('create role anon nologin; create role authenticated nologin; create role service_role nologin;')
  for (const f of readdirSync(migDir).filter((x) => x.endsWith('.sql')).sort()) await db.exec(readFileSync(join(migDir, f), 'utf8'))
  await db.exec(roleSql)
  const runner = { transaction: (fn) => db.transaction((tx) => fn({ query: (sql, params) => tx.query(sql, params) })) }
  return { db, store: new PgQuotaStore(runner) }
}
const daily = async (db) => Number((await db.query(`select coalesce(sum(calls),0) n from quota.ai_quota_daily`)).rows[0].n)

describe('AI 額度計數（SQL）', () => {
  test('每日上限：50 個並發請求、上限 10 → 恰好放行 10 次', async () => {
    const { db, store } = await fresh()
    const r = await Promise.all(Array.from({ length: 50 }, (_, i) => store.consume([{ key: 'ip:b' + (i % 25), limit: 100 }], 10)))
    assert.equal(r.filter((x) => x === 'ok').length, 10)
    assert.equal(r.filter((x) => x === 'quota').length, 40)
    assert.equal(await daily(db), 10)
  })
  test('頻率限制：同一桶超過上限回 rate，且「不會」扣日額度（整筆回滾）', async () => {
    const { db, store } = await fresh()
    const res = []
    for (let i = 0; i < 7; i++) res.push(await store.consume([{ key: 'sid:a', limit: 5 }], 100))
    assert.deepEqual(res, ['ok', 'ok', 'ok', 'ok', 'ok', 'rate', 'rate'])
    assert.equal(await daily(db), 5)
  })
  test('兩個桶：任一超限即整筆回滾，另一個桶也不會被扣', async () => {
    const { db, store } = await fresh()
    for (let i = 0; i < 2; i++) await store.consume([{ key: 'sid:x', limit: 2 }], 100)
    assert.equal(await store.consume([{ key: 'ip:y', limit: 10 }, { key: 'sid:x', limit: 2 }], 100), 'rate')
    const y = (await db.query(`select coalesce(sum(calls),0) n from quota.ai_rate_window where bucket = 'ip:y'`)).rows[0].n
    assert.equal(Number(y), 0)
  })
  test('日額度用完後回 quota；頻率桶也不被扣', async () => {
    const { db, store } = await fresh()
    for (let i = 0; i < 3; i++) assert.equal(await store.consume([{ key: 'ip:z', limit: 50 }], 3), 'ok')
    assert.equal(await store.consume([{ key: 'ip:z', limit: 50 }], 3), 'quota')
    assert.equal(Number((await db.query(`select calls from quota.ai_rate_window where bucket = 'ip:z'`)).rows[0].calls), 3)
  })
  test('日期以太平洋時間計；寫入時順手清理 2 小時前的頻率窗與 7 天前的日額度', async () => {
    const { db, store } = await fresh()
    await db.exec(`insert into quota.ai_rate_window values ('ip:old', now() - interval '3 hours', 9), ('ip:new', now() - interval '30 minutes', 1);
                   insert into quota.ai_quota_daily values (((now() at time zone 'America/Los_Angeles')::date - 9), 99), (((now() at time zone 'America/Los_Angeles')::date - 3), 5)`)
    assert.equal(await store.consume([{ key: 'ip:q', limit: 5 }], 10), 'ok')
    const b = (await db.query(`select bucket from quota.ai_rate_window order by bucket`)).rows.map((r) => r.bucket)
    assert.deepEqual(b, ['ip:new', 'ip:q'])
    const d = (await db.query(`select day::text d from quota.ai_quota_daily order by day`)).rows
    assert.equal(d.length, 2)                                              // 9 天前的被清掉，3 天前與今天保留
    const pt = (await db.query(`select (now() at time zone 'America/Los_Angeles')::date::text d`)).rows[0].d
    assert.equal(d[1].d, pt)
  })
  test('連線或 SQL 失敗會丟出錯誤（呼叫端視為額度檢查失敗＝不呼叫 AI）', async () => {
    const store = new PgQuotaStore({ transaction: async () => { throw new Error('connection refused') } })
    await assert.rejects(() => store.consume([{ key: 'a', limit: 1 }], 1), /connection refused/)
  })
  test('專用角色 ai_quota_worker：只能操作兩張計數表，讀不到 private／api，也不能動別的 schema', async () => {
    const { db } = await fresh()
    await db.exec(`set role ai_quota_worker; insert into quota.ai_quota_daily values ('2000-01-01', 1); delete from quota.ai_quota_daily where day = '2000-01-01';`)
    for (const sql of ['select * from private.restaurants', 'select * from api.v_restaurants', 'insert into private.app_config values (\'x\',\'y\')', 'create table quota.t (a int)'])
      await assert.rejects(() => db.exec(`set role ai_quota_worker; ${sql}`), /permission denied/i, sql)
    await db.exec('reset role')
    for (const r of ['anon', 'authenticated']) for (const t of ['quota.ai_quota_daily', 'quota.ai_rate_window'])
      assert.equal((await db.query(`select has_any_column_privilege('${r}','${t}','select') v`)).rows[0].v, false)
  })
  test('角色建立後，結構驗證 SQL 與資料隔離驗證 SQL 仍全部 OK', async () => {
    const { db } = await fresh()
    const v = readFileSync(join(here, '..', 'verify', 'verify_formal_schema.sql'), 'utf8')
    const bad = (await db.query(v)).rows.filter((r) => r.result !== 'OK')
    assert.deepEqual(bad, [])
    const iso = readFileSync(join(here, '..', 'verify', 'verify_data_isolation.sql'), 'utf8').replace(/values \('R007'\)[^)]*\)(, \('R\d+'\))*/, "values ('R999')")
    const bad2 = (await db.query(iso)).rows.filter((r) => r.result !== 'OK').map((r) => r.item)
    assert.deepEqual(bad2.filter((i) => !i.includes('預期清單')), [])   // 沒有資料時只有「預期清單」一項不同（刻意設成不存在的代碼）
  })
})
