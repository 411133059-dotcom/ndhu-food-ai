// 升級驗證：已有舊結構（migration 1～5）與資料的資料庫，套用 migration 6（P11）前後的
// 資料隔離、匿名權限、公開欄位與舊版網站相容性。只用本機 PGlite，不連線真實服務。
import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'

const here = dirname(fileURLToPath(import.meta.url))
const migDir = join(here, '..', 'migrations')
const migrations = readdirSync(migDir).filter((f) => f.endsWith('.sql')).sort()
const OLD = migrations.slice(0, 5)
const P11 = migrations.find((f) => f.startsWith('20261214000100'))
const T = "(now() at time zone 'Asia/Taipei')::date"
const sql = (f) => readFileSync(join(migDir, f), 'utf8')
const rows = async (db, q) => (await db.query(q)).rows
const one = async (db, q) => Object.values((await rows(db, q))[0] ?? {})[0]

// 舊版網站（部署中）讀取的欄位：與上一版 web/src/lib/supabaseDataSource.ts 的白名單完全相同
const LEGACY = {
  v_restaurants: 'restaurant_id,code,name,address,phone,store_types,cuisines,operation_confirmed_at,hours_confirmed_at,hours_is_stale,hours_all_days_known,schedule_alert,hours_note,source_id,completeness,data_updated_at',
  v_menu_items: 'item_id,code,restaurant_id,name,description,price_twd,price_confirmed_at,price_is_stale,role,is_meal,vegetarian,dish_kinds,source_id',
  v_business_hours: 'restaurant_id,weekday,day_status,open_time,close_time,is_24h',
  v_sources_public: 'source_id,source_type,public_label,retrieved_on',
  v_site_meta: 'data_updated_at,stale_days',
}
const ORDER = { v_restaurants: 'code', v_menu_items: 'code', v_business_hours: 'restaurant_id,weekday,open_time', v_sources_public: 'source_id', v_site_meta: 'stale_days' }
const PRIVATE_TABLES = ['restaurants', 'menu_items', 'business_hours', 'data_sources', 'schedule_changes']

async function legacyDb() {
  const db = new PGlite()
  await db.exec(`create role anon nologin; create role authenticated nologin; create role service_role nologin;`)
  for (const f of OLD) await db.exec(sql(f))
  await db.exec(`
    insert into private.data_sources (code, source_type, public_label, retrieved_on, internal_note) values ('S001','現場抄錄','現場菜單抄錄',${T}-5,'內部：不可外洩');
    insert into private.restaurants (code,name,address,lifecycle,operation_confirmed_at,hours_confirmed_at,store_types,cuisines,source_id)
      select c,n,'地址','active',${T}-10,${T}-10,array['正餐'],array['台式'],source_id
      from private.data_sources, (values ('R001','小廚'),('R002','老店'),('R003','停售店')) v(c,n) where code='S001';
    insert into private.admin_notes (restaurant_id, note) select restaurant_id, '內部備註-不可外洩' from private.restaurants where code='R001';
    insert into private.menu_items (code,restaurant_id,name,price_twd,price_confirmed_at,role,is_meal,vegetarian,dish_kinds,source_id)
      select 'R001-M001',restaurant_id,'滷肉飯',55,${T}-10,'main','yes','no',array['飯類'],source_id from private.restaurants where code='R001';
    insert into private.menu_items (code,restaurant_id,name,price_twd,price_confirmed_at,role,is_meal,vegetarian,dish_kinds,source_id)
      select 'R002-M001',restaurant_id,'舊價便當',80,${T}-400,'main','yes','no',array['飯類'],source_id from private.restaurants where code='R002';
    insert into private.business_hours (restaurant_id,weekday,day_status,open_time,close_time,period_no)
      select restaurant_id,d,'open',time '11:00',time '14:00',1 from private.restaurants cross join generate_series(1,6) d where code='R001';
  `)
  return db
}

async function snapshot(db) {
  const out = { views: {}, cols: {}, anonPrivate: {}, anonWrite: {} }
  await db.exec('begin; set local role anon')
  for (const [v, cols] of Object.entries(LEGACY)) out.views[v] = await rows(db, `select ${cols} from api.${v} order by ${ORDER[v]}`)
  await db.exec('commit')
  for (const v of Object.keys(LEGACY)) out.cols[v] = (await rows(db, `select column_name from information_schema.columns where table_schema='api' and table_name='${v}' order by ordinal_position`)).map((r) => r.column_name)
  for (const t of PRIVATE_TABLES) {
    out.anonPrivate[t] = await one(db, `select has_table_privilege('anon','private.${t}','select')`)
    out.anonWrite[t] = await one(db, `select has_table_privilege('anon','private.${t}','insert') or has_table_privilege('anon','private.${t}','update') or has_table_privilege('anon','private.${t}','delete')`)
  }
  return out
}

const STATUS_SQL = readFileSync(join(here, '..', 'verify', 'check_migration6_status.sql'), 'utf8')
describe('migration 6 狀態檢查 SQL（唯讀；供正式資料庫判斷是否已部分套用）', () => {
  test('升級前全部 NOT_APPLIED（INFO 列除外）；套用後全部 OK；唯讀', async () => {
    const db = await legacyDb()
    const q = async () => (await db.query(STATUS_SQL)).rows
    const before = (await q()).filter((r) => !r.item.startsWith('INFO'))
    assert.ok(before.every((r) => r.status === 'NOT_APPLIED'), JSON.stringify(before))
    const rowsBefore = Number(await one(db, 'select count(*) from private.menu_items'))
    await db.exec(sql(P11))
    const after = (await q()).filter((r) => !r.item.startsWith('INFO'))
    assert.ok(after.length === 6 && after.every((r) => r.status === 'OK'), JSON.stringify(after))
    assert.equal(Number(await one(db, 'select count(*) from private.menu_items')), rowsBefore)
  })
  test('狀態檢查 SQL 與 migration 6 都是純 ASCII（避免複製貼上的編碼問題）', () => {
    for (const text of [STATUS_SQL, sql(P11)]) assert.deepEqual([...text].filter((c) => c.charCodeAt(0) > 127), [])
  })
  test('migration 6 在中途失敗時整體回復：不會留下半套結構', async () => {
    const db = await legacyDb()
    const broken = sql(P11).replace(/\ncommit;\s*$/, '\nselect 1/0;\ncommit;\n')
    assert.notEqual(broken, sql(P11))
    await assert.rejects(() => db.exec(broken), /division by zero/)
    await db.exec('rollback').catch(() => {})
    const st = (await db.query(STATUS_SQL)).rows.filter((r) => !r.item.startsWith('INFO'))
    assert.ok(st.every((r) => r.status === 'NOT_APPLIED'), JSON.stringify(st))
    await db.exec(sql(P11))   // 失敗後重新執行可以成功
  })
})

describe('migration 6 套用前後：資料隔離、匿名權限、公開欄位、舊版網站相容', async () => {
  const db = await legacyDb()
  const before = await snapshot(db)
  await db.exec(sql(P11))
  const after = await snapshot(db)

  test('升級前基準：匿名只能讀公開 views，且停售店／價格過期的資料有正確處理', () => {
    assert.deepEqual(before.views.v_restaurants.map((r) => r.code), ['R001'])
    assert.ok(Object.values(before.anonPrivate).every((v) => v === false))
    assert.ok(Object.values(before.anonWrite).every((v) => v === false))
  })

  test('舊版網站（部署中）使用的欄位清單，升級後仍可讀取，且資料逐列完全相同', () => {
    assert.deepEqual(after.views, before.views)
  })

  test('公開 views 的舊欄位順序不變，新欄位只追加在最後', () => {
    for (const v of Object.keys(LEGACY)) {
      assert.deepEqual(after.cols[v].slice(0, before.cols[v].length), before.cols[v], v)
    }
    assert.deepEqual(after.cols.v_business_hours, before.cols.v_business_hours)
    assert.deepEqual(after.cols.v_site_meta, before.cols.v_site_meta)
    assert.ok(after.cols.v_menu_items.includes('price_mode') && after.cols.v_menu_items.includes('price_status'))
    assert.ok(after.cols.v_restaurants.includes('min_spend_twd') && after.cols.v_restaurants.includes('dining_note'))
  })

  test('升級後匿名仍不能讀寫任何 private 資料表', () => {
    assert.deepEqual(after.anonPrivate, before.anonPrivate)
    assert.deepEqual(after.anonWrite, before.anonWrite)
  })

  test('升級後匿名不能直接讀新欄位（private）；api views 不含任何內部欄位', async () => {
    await db.exec('begin; set local role anon')
    for (const col of ['min_spend_twd', 'price_mode', 'price_status', 'dining_note']) {
      await assert.rejects(() => db.query(`select ${col} from private.${col.startsWith('p') ? 'menu_items' : 'restaurants'}`), /permission denied/i, col)
      await db.exec('rollback; begin; set local role anon')
    }
    await db.exec('rollback')
    for (const v of Object.keys(LEGACY)) {
      for (const bad of ['internal_note', 'etl_row_hash', 'updated_via', 'private_contact', 'lifecycle', 'is_active']) assert.ok(!after.cols[v].includes(bad), `${v}.${bad}`)
    }
    const dump = JSON.stringify(after.views)
    assert.ok(!dump.includes('內部'))
  })

  test('匿名仍不能寫入 api views，也不能執行 private 函式', async () => {
    for (const v of Object.keys(LEGACY)) for (const p of ['insert', 'update', 'delete']) assert.equal(await one(db, `select has_table_privilege('anon','api.${v}','${p}')`), false, `${v} ${p}`)
    assert.equal(Number(await one(db, `select count(*) from information_schema.routine_privileges where grantee='anon' and routine_schema in ('private','quota')`)), 0)
  })

  test('新欄位對既有資料的預設值：固定價格、確認價格、成本完整、無限制', async () => {
    await db.exec('begin; set local role anon')
    const m = await rows(db, `select price_mode, weight_unit_g, price_evidence, price_status, avail_weekdays, avail_from, avail_until, avail_note from api.v_menu_items order by code`)
    const r = await rows(db, `select min_spend_twd, min_spend_basis, surcharge_per_person_twd, cost_complete, dining_note, hours_source_id from api.v_restaurants order by code`)
    await db.exec('commit')
    assert.equal(m[0].price_mode, 'fixed'); assert.equal(m[0].price_status, 'confirmed'); assert.equal(m[0].weight_unit_g, null); assert.equal(m[0].avail_from, null)
    assert.equal(r[0].cost_complete, true); assert.equal(r[0].min_spend_twd, null); assert.equal(r[0].dining_note, null)
  })

  test('migration 6 與 migration 5 依序重複套用都安全（可重複執行）', async () => {
    await db.exec(sql(P11)); await db.exec(sql(OLD[4])); await db.exec(sql(P11))
    const again = await snapshot(db)
    assert.deepEqual(again.views, before.views)
  })

  test('公開條件放寬只影響沒有固定價格的店：舊資料的公開店家集合不變', async () => {
    await db.exec('begin; set local role anon')
    const codes = (await rows(db, `select code from api.v_restaurants order by code`)).map((r) => r.code)
    await db.exec('commit')
    assert.deepEqual(codes, before.views.v_restaurants.map((r) => r.code))
  })
})
