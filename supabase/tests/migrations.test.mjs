// 在本機嵌入式 PostgreSQL（PGlite）驗證正式 migration：結構、權限、views、trigger、升級路徑。
// 不連線任何真實 Supabase。執行：cd supabase/tests && npm install && npm test
import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'

const here = dirname(fileURLToPath(import.meta.url))
const migDir = join(here, '..', 'migrations')
const migrations = readdirSync(migDir).filter((f) => f.endsWith('.sql')).sort()
const T = "(now() at time zone 'Asia/Taipei')::date"

const COLS = {
  v_restaurants: 'restaurant_id,code,name,address,phone,store_types,cuisines,operation_confirmed_at,hours_confirmed_at,hours_is_stale,hours_all_days_known,schedule_alert,hours_note,source_id,completeness,data_updated_at',
  v_menu_items: 'item_id,code,restaurant_id,name,description,price_twd,price_confirmed_at,price_is_stale,role,is_meal,vegetarian,dish_kinds,source_id',
  v_business_hours: 'restaurant_id,weekday,day_status,open_time,close_time,is_24h',
  v_sources_public: 'source_id,source_type,public_label,retrieved_on',
  v_site_meta: 'data_updated_at,stale_days',
}

async function platform(db) {
  // 模擬 Supabase 平台預先存在的角色
  await db.exec(`create role anon nologin; create role authenticated nologin; create role service_role nologin;`)
}
async function applyAll(db) { for (const f of migrations) await db.exec(readFileSync(join(migDir, f), 'utf8')) }
async function fresh() { const db = new PGlite(); await platform(db); await applyAll(db); return db }
const rows = async (db, sql) => (await db.query(sql)).rows
const one = async (db, sql) => Object.values((await rows(db, sql))[0] ?? {})[0]
async function rejects(db, sql, re, label) {
  await assert.rejects(() => db.exec(sql), (e) => { assert.match(String(e.message), re, label); return true }, label)
}

async function seed(db) {
  await db.exec(`
    insert into private.data_sources (code, source_type, public_label, retrieved_on) values ('S001', '現場抄錄', '現場菜單抄錄', ${T} - 5);
    insert into private.restaurants (code, name, address, lifecycle, operation_confirmed_at, hours_confirmed_at, store_types, cuisines, source_id)
      select 'R001', '小廚', '地址一號', 'active', ${T} - 10, ${T} - 10, array['正餐'], array['台式'], source_id from private.data_sources where code = 'S001';
    insert into private.menu_items (code, restaurant_id, name, price_twd, price_confirmed_at, role, is_meal, vegetarian, dish_kinds, source_id)
      select 'R001-M001', restaurant_id, '滷肉飯', 55, ${T} - 10, 'main', 'yes', 'no', array['飯類'], source_id from private.restaurants where code = 'R001';
    insert into private.business_hours (restaurant_id, weekday, day_status, open_time, close_time, period_no)
      select restaurant_id, d, case when d = 7 then 'closed' else 'open' end,
             case when d = 7 then null else time '11:00' end, case when d = 7 then null else time '14:00' end, 1
      from private.restaurants cross join generate_series(1, 7) d where code = 'R001';
    insert into private.business_hours (restaurant_id, weekday, day_status, open_time, close_time, period_no)
      select restaurant_id, d, 'open', time '17:00', time '20:30', 2 from private.restaurants cross join generate_series(1, 6) d where code = 'R001';
  `)
}

describe('migration 靜態檢查', () => {
  test('RAISE 不使用 % 佔位符（避免佔位符與參數個數不一致造成編譯錯誤）', () => {
    const optDir = join(here, '..', 'optional')
    const files = [...migrations.map((f) => join(migDir, f)), ...readdirSync(optDir).filter((f) => f.endsWith('.sql')).map((f) => join(optDir, f))]
    for (const f of files) {
      const sql = readFileSync(f, 'utf8').split('\n').filter((l) => !l.trim().startsWith('--')).join('\n')
      for (const m of sql.matchAll(/\braise\s+(?:notice|warning|exception|info|log|debug)?\s*('(?:[^']|'')*')/gi)) {
        assert.ok(!m[1].includes('%'), `${f}: RAISE 格式字串含 % → ${m[1]}`)
      }
    }
  })
})

describe('執行順序與相依性', () => {
  test('第一支單獨套用：建立 private／api／quota 與 api_owner；之後每多一支都能接續成功', async () => {
    const db = new PGlite(); await platform(db)
    await db.exec(readFileSync(join(migDir, migrations[0]), 'utf8'))
    assert.equal(Number(await one(db, `select count(*) from pg_namespace where nspname in ('private','api','quota')`)), 3)
    assert.equal(Number(await one(db, `select count(*) from pg_roles where rolname = 'api_owner' and not rolcanlogin and not rolinherit and not rolbypassrls`)), 1)
    await db.exec(readFileSync(join(migDir, migrations[0]), 'utf8')) // 第一支重複執行也安全
    for (const f of migrations.slice(1)) await db.exec(readFileSync(join(migDir, f), 'utf8'))
  })
  test('第一支每一個指令都在 schema 建立之後才引用它們', () => {
    const sql = readFileSync(join(migDir, migrations[0]), 'utf8').split('\n').filter((l) => !l.trim().startsWith('--')).join('\n')
    const created = Math.max(...['private', 'api', 'quota'].map((s) => sql.indexOf(`create schema if not exists ${s};`)))
    assert.ok(created > 0)
    const firstUse = sql.search(/in schema (private|api|quota)/)
    assert.ok(firstUse > created, 'schema 在建立前被引用')
    assert.ok(!/\braise\b/i.test(sql), '第一支不使用 RAISE')
  })
})

describe('全新資料庫：結構、權限、views', () => {
  test('五支 migration 依序套用成功，且可重複套用（idempotent）', async () => {
    const db = await fresh()
    await applyAll(db)
    assert.equal(Number(await one(db, `select count(*) from pg_tables where schemaname = 'private'`)), 10)
    assert.equal(Number(await one(db, `select count(*) from pg_tables where schemaname = 'quota'`)), 2)
  })

  test('RLS、政策、匿名與登入者權限', async () => {
    const db = await fresh()
    assert.equal(Number(await one(db, `select count(*) from pg_tables t join pg_class c on c.relname = t.tablename and c.relnamespace = (select oid from pg_namespace where nspname = t.schemaname) where t.schemaname in ('private','quota') and not c.relrowsecurity`)), 0)
    assert.equal(Number(await one(db, `select count(*) from pg_policies where schemaname = 'private'`)), 6)
    assert.equal(Number(await one(db, `select count(*) from pg_policies where schemaname = 'quota'`)), 0)
    for (const role of ['anon', 'authenticated']) {
      for (const s of ['private', 'quota']) assert.equal(await one(db, `select has_schema_privilege('${role}','${s}','usage')`), false, `${role} usage ${s}`)
      for (const t of ['private.restaurants', 'private.menu_items', 'private.business_hours', 'private.schedule_changes', 'private.data_sources',
                       'private.admin_notes', 'private.change_log', 'private.etl_runs', 'private.tag_ref', 'private.app_config', 'quota.ai_quota_daily'])
        assert.equal(await one(db, `select has_any_column_privilege('${role}','${t}','select')`), false, `${role} select ${t}`)
    }
    const deny = [['restaurants', 'updated_via'], ['restaurants', 'etl_row_hash'], ['menu_items', 'spicy_level'], ['menu_items', 'main_ingredients'],
                  ['menu_items', 'updated_via'], ['data_sources', 'internal_note'], ['data_sources', 'reference'], ['schedule_changes', 'etl_row_hash'], ['schedule_changes', 'code']]
    for (const [t, c] of deny) assert.equal(await one(db, `select has_column_privilege('api_owner','private.${t}','${c}','select')`), false, `api_owner ${t}.${c}`)
    for (const t of ['admin_notes', 'change_log', 'etl_runs', 'tag_ref']) assert.equal(await one(db, `select has_any_column_privilege('api_owner','private.${t}','select')`), false, t)
    assert.equal(await one(db, `select has_any_column_privilege('api_owner','quota.ai_quota_daily','select')`), false)
    assert.equal(await one(db, `select has_table_privilege('api_owner','private.restaurants','insert')`), false)
    assert.equal(await one(db, `select has_column_privilege('api_owner','private.schedule_changes','note','select')`), true)
    assert.equal(await one(db, `select has_column_privilege('api_owner','private.menu_items','updated_at','select')`), true)
  })

  test('五個 views：欄位白名單、擁有者、無 SELECT *、授權', async () => {
    const db = await fresh()
    for (const [v, list] of Object.entries(COLS)) {
      const cols = await one(db, `select string_agg(a.attname::text, ',' order by a.attnum) from pg_attribute a join pg_class c on c.oid = a.attrelid where c.relnamespace = 'api'::regnamespace and c.relname = '${v}' and a.attnum > 0 and not a.attisdropped`)
      assert.equal(cols, list, v)
      assert.equal(await one(db, `select viewowner from pg_views where schemaname = 'api' and viewname = '${v}'`), 'api_owner')
      assert.equal(await one(db, `select has_table_privilege('anon','api.${v}','select')`), true)
      assert.equal(await one(db, `select has_any_column_privilege('authenticated','api.${v}','select')`), false)
      assert.equal(await one(db, `select has_table_privilege('anon','api.${v}','insert')`), false)
      const def = await one(db, `select pg_get_viewdef('api.${v}'::regclass)`)
      assert.doesNotMatch(def, /select\s+\*|\.\*/i, `${v} 不得使用 *`)
    }
    assert.equal(Number(await one(db, `select count(*) from pg_class where relnamespace = 'api'::regnamespace and relkind = 'v' and coalesce(reloptions::text,'') like '%security_invoker%'`)), 0)
    assert.equal(await one(db, `select has_schema_privilege('anon','api','usage')`), true)
  })

  test('預設權限修補：postgres／api_owner 新建函式不授予 PUBLIC', async () => {
    const db = await fresh()
    await db.exec(`create function private.zz_probe() returns int language sql as 'select 1'`)
    assert.equal(await one(db, `select has_function_privilege('anon','private.zz_probe()','execute')`), false)
    assert.equal(await one(db, `select has_function_privilege('public','private.zz_probe()','execute')`) , false)
  })

  test('匿名角色實際查詢：views 可讀、private 與寫入被拒', async () => {
    const db = await fresh(); await seed(db)
    await db.exec('set role anon')
    try {
      assert.equal(Number(await one(db, 'select count(*) from api.v_restaurants')), 1)
      await rejects(db, 'select * from private.restaurants', /permission denied/i)
      await rejects(db, 'select * from private.admin_notes', /permission denied/i)
      await rejects(db, `insert into api.v_restaurants (code) values ('X')`, /permission denied|cannot insert/i)
      await rejects(db, 'select * from quota.ai_quota_daily', /permission denied/i)
    } finally { await db.exec('reset role') }
    await db.exec('set role authenticated')
    try { await rejects(db, 'select * from api.v_restaurants', /permission denied/i) } finally { await db.exec('reset role') }
  })
})

describe('公開規則與 180 天有效期限', () => {
  test('店家可見性、完整度、多段營業時間', async () => {
    const db = await fresh(); await seed(db)
    const r = (await rows(db, 'select code, completeness, hours_is_stale, hours_all_days_known, schedule_alert from api.v_restaurants'))[0]
    assert.deepEqual(r, { code: 'R001', completeness: 'complete', hours_is_stale: false, hours_all_days_known: true, schedule_alert: null })
    assert.equal(Number(await one(db, 'select count(*) from api.v_business_hours')), 13) // 7 天 + 6 天第二段
    assert.equal(Number(await one(db, `select count(*) from api.v_business_hours where weekday = 1`)), 2)
    assert.equal(await one(db, 'select count(*) from api.v_site_meta where stale_days = 180') > 0, true)
  })

  test('180 天邊界：剛好 180 天有效、181 天過期（營運、價格、營業時間）', async () => {
    const db = await fresh(); await seed(db)
    await db.exec(`update private.restaurants set operation_confirmed_at = ${T} - 180, hours_confirmed_at = ${T} - 180`)
    await db.exec(`update private.menu_items set price_confirmed_at = ${T} - 180`)
    let r = (await rows(db, 'select hours_is_stale, completeness from api.v_restaurants'))[0]
    assert.deepEqual(r, { hours_is_stale: false, completeness: 'complete' })
    assert.equal(await one(db, 'select price_is_stale from api.v_menu_items'), false)
    await db.exec(`update private.restaurants set hours_confirmed_at = ${T} - 181`)
    r = (await rows(db, 'select hours_is_stale, completeness from api.v_restaurants'))[0]
    assert.deepEqual(r, { hours_is_stale: true, completeness: 'basic_valid' })
    await db.exec(`update private.menu_items set price_confirmed_at = ${T} - 181`)
    assert.equal(Number(await one(db, 'select count(*) from api.v_restaurants')), 0, '沒有任何有效價格 → 店家隱藏')
    await db.exec(`update private.menu_items set price_confirmed_at = ${T} - 10`)
    assert.equal(Number(await one(db, 'select count(*) from api.v_restaurants')), 1, '重新確認價格後立即恢復')
    await db.exec(`update private.restaurants set operation_confirmed_at = ${T} - 181`)
    assert.equal(Number(await one(db, 'select count(*) from api.v_restaurants')), 0, '營運確認過期 → 隱藏')
  })

  test('lifecycle 非 active、未填來源、缺類型 都不公開', async () => {
    const db = await fresh(); await seed(db)
    for (const sql of [`update private.restaurants set lifecycle = 'pending'`, `update private.restaurants set lifecycle = 'disabled'`,
                       `update private.restaurants set source_id = null`, `update private.restaurants set store_types = '{}'`]) {
      await db.exec(`update private.restaurants set lifecycle = 'active', store_types = array['正餐'], source_id = (select source_id from private.data_sources where code='S001')`)
      await db.exec(sql)
      assert.equal(Number(await one(db, 'select count(*) from api.v_restaurants')), 0, sql)
    }
  })

  test('價格空白＝未確認：不是過期，仍顯示於菜單', async () => {
    const db = await fresh(); await seed(db)
    await db.exec(`insert into private.menu_items (code, restaurant_id, name, role) select 'R001-M002', restaurant_id, '季節餐', 'main' from private.restaurants where code = 'R001'`)
    const r = (await rows(db, `select price_twd, price_is_stale from api.v_menu_items where code = 'R001-M002'`))[0]
    assert.deepEqual(r, { price_twd: null, price_is_stale: false })
  })

  test('只被隱藏店家引用的來源不會出現在 v_sources_public', async () => {
    const db = await fresh(); await seed(db)
    await db.exec(`insert into private.data_sources (code, source_type, public_label) values ('S002', '其他', '只被隱藏店家引用')`)
    await db.exec(`insert into private.restaurants (code, name, address, lifecycle, store_types, source_id) select 'R002','隱藏店','地址二號','pending',array['正餐'],source_id from private.data_sources where code='S002'`)
    assert.deepEqual((await rows(db, 'select public_label from api.v_sources_public')).map((x) => x.public_label), ['現場菜單抄錄'])
  })

  test('data_updated_at 取店家、餐點、營業時間最新者', async () => {
    const db = await fresh(); await seed(db)
    await db.exec(`alter table private.restaurants disable trigger z_touch; update private.restaurants set updated_at = now() - interval '10 days'; alter table private.restaurants enable trigger z_touch`)
    await db.exec(`alter table private.menu_items disable trigger z_touch; update private.menu_items set updated_at = now() - interval '1 day'; alter table private.menu_items enable trigger z_touch`)
    await db.exec(`alter table private.business_hours disable trigger z_touch; update private.business_hours set updated_at = now() - interval '5 days'; alter table private.business_hours enable trigger z_touch`)
    const gap = Number(await one(db, `select extract(epoch from (now() - data_updated_at))/86400 from api.v_restaurants`))
    assert.ok(gap > 0.9 && gap < 1.1, `預期約 1 天前，實際 ${gap}`)
  })
})

describe('未來確認日期驗證', () => {
  test('trigger 拒絕未來的營運、營業時間、價格確認日期與來源取得日期', async () => {
    const db = await fresh(); await seed(db)
    await rejects(db, `update private.restaurants set operation_confirmed_at = ${T} + 1`, /不得晚於今天/)
    await rejects(db, `update private.restaurants set hours_confirmed_at = ${T} + 1`, /不得晚於今天/)
    await rejects(db, `update private.menu_items set price_confirmed_at = ${T} + 1`, /不得晚於今天/)
    await rejects(db, `update private.data_sources set retrieved_on = ${T} + 1`, /不得晚於今天/)
    await db.exec(`update private.restaurants set operation_confirmed_at = ${T}`) // 今天可以
  })
  test('價格與確認日期必須成對', async () => {
    const db = await fresh(); await seed(db)
    await rejects(db, `update private.menu_items set price_confirmed_at = null`, /沒有價格確認日期/)
    await rejects(db, `update private.menu_items set price_twd = null`, /價格確認日期必須留空/)
    await rejects(db, `update private.menu_items set price_twd = 0`, /check|violates/i)
    await rejects(db, `update private.menu_items set price_twd = -5`, /check|violates/i)
  })
  test('第二層防護：即使繞過 trigger 寫入未來日期，views 也不採信', async () => {
    const db = await fresh(); await seed(db)
    await db.exec(`set session_replication_role = replica; update private.restaurants set operation_confirmed_at = ${T} + 3; set session_replication_role = origin`)
    assert.equal(Number(await one(db, 'select count(*) from api.v_restaurants')), 0)
    await db.exec(`set session_replication_role = replica; update private.restaurants set operation_confirmed_at = ${T} - 1, hours_confirmed_at = ${T} + 3; update private.menu_items set price_confirmed_at = ${T} - 1; set session_replication_role = origin`)
    assert.equal(await one(db, 'select hours_is_stale from api.v_restaurants'), true)
    await db.exec(`set session_replication_role = replica; insert into private.menu_items (code, restaurant_id, name, price_twd, price_confirmed_at) select 'R001-M009', restaurant_id, '未來價格', 50, ${T} + 5 from private.restaurants where code='R001'; set session_replication_role = origin`)
    assert.equal(await one(db, `select price_is_stale from api.v_menu_items where code = 'R001-M009'`), true)
  })
})

describe('分類驗證', () => {
  test('不在分類清單的值被拒絕；新增分類只需新增一列', async () => {
    const db = await fresh(); await seed(db)
    await rejects(db, `update private.restaurants set store_types = array['正餐','不存在類型']`, /店家類型不在分類清單/)
    await rejects(db, `update private.restaurants set cuisines = array['火星料理']`, /料理風格不在分類清單/)
    await rejects(db, `update private.menu_items set dish_kinds = array['魔法料理']`, /餐點種類不在分類清單/)
    await db.exec(`insert into private.tag_ref (kind, name) values ('dish_kind', '便當')`)
    await db.exec(`update private.menu_items set dish_kinds = array['便當','飯類']`)
  })
})

describe('營業時間：多段、跨午夜、公休、臨時異動', () => {
  const ins = (db, w, st, o, c, p = 1, h24 = false) => db.exec(
    `insert into private.business_hours (restaurant_id, weekday, day_status, open_time, close_time, period_no, is_24h)
     select restaurant_id, ${w}, '${st}', ${o ? `time '${o}'` : 'null'}, ${c ? `time '${c}'` : 'null'}, ${p}, ${h24} from private.restaurants where code = 'R001'`)
  const clear = (db) => db.exec(`delete from private.business_hours`)

  test('合法：同一天多段、緊鄰時段、跨午夜、24 小時、公休、未確認', async () => {
    const db = await fresh(); await seed(db); await clear(db)
    await ins(db, 1, 'open', '11:00', '14:00', 1); await ins(db, 1, 'open', '14:00', '17:00', 2); await ins(db, 1, 'open', '17:00', '23:00', 3) // 緊鄰不算重疊
    await ins(db, 2, 'open', '18:00', '02:00', 1)       // 跨午夜
    await ins(db, 3, 'open', '02:00', '05:00', 1)       // 星期二 02:00 結束，星期三 02:00 開始皆不衝突
    await ins(db, 4, 'open', null, null, 1, true)       // 24 小時
    await ins(db, 5, 'closed', null, null, 1)
    await ins(db, 6, 'unknown', null, null, 1)
    assert.equal(Number(await one(db, 'select count(*) from private.business_hours')), 8)
  })
  test('拒絕：重疊、跨日重疊、混合狀態、公休多列、24 小時多列、缺時間、開始＝結束', async () => {
    const db = await fresh(); await seed(db); await clear(db)
    await ins(db, 1, 'open', '11:00', '14:00', 1)
    await rejects(db, `insert into private.business_hours (restaurant_id, weekday, day_status, open_time, close_time, period_no) select restaurant_id, 1, 'open', time '13:00', time '15:00', 2 from private.restaurants where code='R001'`, /重疊/)
    await ins(db, 2, 'open', '18:00', '02:00', 1)
    await rejects(db, `insert into private.business_hours (restaurant_id, weekday, day_status, open_time, close_time, period_no) select restaurant_id, 3, 'open', time '01:00', time '03:00', 1 from private.restaurants where code='R001'`, /重疊/)
    await rejects(db, `insert into private.business_hours (restaurant_id, weekday, day_status, period_no) select restaurant_id, 1, 'closed', 2 from private.restaurants where code='R001'`, /一致|只能有一列/)
    await ins(db, 5, 'closed', null, null, 1)
    await rejects(db, `insert into private.business_hours (restaurant_id, weekday, day_status, period_no) select restaurant_id, 5, 'closed', 2 from private.restaurants where code='R001'`, /一致|只能有一列|check/)
    await ins(db, 6, 'open', null, null, 1, true)
    await rejects(db, `insert into private.business_hours (restaurant_id, weekday, day_status, open_time, close_time, period_no) select restaurant_id, 6, 'open', time '10:00', time '12:00', 2 from private.restaurants where code='R001'`, /一致|只能有一列|重疊/)
    await rejects(db, `insert into private.business_hours (restaurant_id, weekday, day_status, period_no) select restaurant_id, 7, 'open', 1 from private.restaurants where code='R001'`, /check|violates/i)
    await rejects(db, `insert into private.business_hours (restaurant_id, weekday, day_status, open_time, close_time, period_no) select restaurant_id, 7, 'open', time '10:00', time '10:00', 1 from private.restaurants where code='R001'`, /check|violates/i)
  })
  test('星期日跨午夜延伸到星期一同樣被檢查（週循環）', async () => {
    const db = await fresh(); await seed(db); await clear(db)
    await ins(db, 7, 'open', '22:00', '03:00', 1)
    await rejects(db, `insert into private.business_hours (restaurant_id, weekday, day_status, open_time, close_time, period_no) select restaurant_id, 1, 'open', time '02:00', time '04:00', 1 from private.restaurants where code='R001'`, /重疊/)
    await ins(db, 1, 'open', '03:00', '09:00', 1)
  })

  test('臨時異動：生效中顯示、過期與未開始不顯示、可疊加店家即時提醒', async () => {
    const db = await fresh(); await seed(db)
    const alert = () => one(db, `select schedule_alert from api.v_restaurants`)
    const sc = (code, s, e, note) => db.exec(`insert into private.schedule_changes (code, restaurant_id, start_date, end_date, note) select '${code}', restaurant_id, ${s}, ${e}, '${note}' from private.restaurants where code = 'R001'`)
    assert.equal(await alert(), null)
    await sc('R001-C001', `${T} - 1`, `${T} + 1`, '期中考週提早打烊')
    assert.equal(await alert(), '期中考週提早打烊')
    await sc('R001-C002', `${T} + 3`, `${T} + 5`, '未來異動')
    await sc('R001-C003', `${T} - 9`, `${T} - 2`, '已過期異動')
    assert.equal(await alert(), '期中考週提早打烊')
    await sc('R001-C004', `${T}`, 'null', '寒假休息，日期未定')
    assert.match(await alert(), /期中考週提早打烊；寒假休息，日期未定|寒假休息，日期未定；期中考週提早打烊/)
    await db.exec(`update private.restaurants set schedule_alert = '今日臨時公休'`)
    assert.match(await alert(), /今日臨時公休/)
    await rejects(db, `insert into private.schedule_changes (code, restaurant_id, start_date, end_date, note) select 'R001-C009', restaurant_id, ${T}, ${T} - 1, 'x' from private.restaurants where code='R001'`, /check|violates/i)
    await rejects(db, `insert into private.schedule_changes (code, restaurant_id, start_date, note) select 'R001-C010', restaurant_id, ${T}, '  ' from private.restaurants where code='R001'`, /check|violates/i)
  })
})

describe('更新紀錄（Dashboard 與 ETL 同步機制）', () => {
  test('updated_via、updated_at 與 change_log', async () => {
    const db = await fresh()
    await db.exec(`set app.via = 'etl'`); await seed(db)
    assert.equal(await one(db, `select updated_via from private.restaurants`), 'etl')
    assert.ok(Number(await one(db, `select count(*) from private.change_log where table_name = 'restaurants' and op = 'INSERT' and via = 'etl' and row_code = 'R001'`)) === 1)
    const before = await one(db, `select updated_at::text from private.restaurants`)
    await db.exec(`update private.restaurants set name = name`)                 // 內容沒變
    assert.equal(await one(db, `select updated_at::text from private.restaurants`), before)
    const logs0 = Number(await one(db, `select count(*) from private.change_log`))
    await db.exec(`update private.restaurants set etl_row_hash = 'abc'`)        // 只改雜湊
    assert.equal(await one(db, `select updated_at::text from private.restaurants`), before)
    assert.equal(Number(await one(db, `select count(*) from private.change_log`)), logs0)
    await db.exec(`select pg_sleep(0.01); reset app.via; update private.restaurants set phone = '03-123'`) // 以 Dashboard（預設）修改
    assert.equal(await one(db, `select updated_via from private.restaurants`), 'dashboard')
    assert.notEqual(await one(db, `select updated_at::text from private.restaurants`), before)
    const ch = await one(db, `select changes::text from private.change_log where table_name = 'restaurants' and op = 'UPDATE' order by log_id desc limit 1`)
    assert.match(ch, /"phone"/); assert.match(ch, /03-123/); assert.doesNotMatch(ch, /updated_at|updated_via/)
    await db.exec(`delete from private.menu_items; `)
    assert.ok(Number(await one(db, `select count(*) from private.change_log where table_name = 'menu_items' and op = 'DELETE'`)) >= 1)
  })
})

describe('升級路徑：PoC-2 資料庫 → 正式 migration', () => {
  async function poc() {
    const db = new PGlite(); await platform(db)
    await db.exec(readFileSync(join(here, 'fixtures', 'poc_baseline.sql'), 'utf8'))
    return db
  }
  test('套用後 PoC 假資料的公開結果與 PoC 第 6 步驗收完全一致', async () => {
    const db = await poc()
    const pre = {
      stores: await one(db, `select string_agg(code, ',' order by code) from api.v_restaurants`),
      comp: await one(db, `select string_agg(code || ':' || completeness, ',' order by code) from api.v_restaurants`),
      items: await one(db, `select string_agg(code, ',' order by code) from api.v_menu_items`),
      hours: Number(await one(db, `select count(*) from api.v_business_hours`)),
    }
    assert.equal(pre.stores, 'T001,T002,T007')   // 基準自我檢查
    await applyAll(db)
    await applyAll(db) // 升級後再套用一次也不能出錯
    assert.equal(await one(db, `select string_agg(code, ',' order by code) from api.v_restaurants`), pre.stores)
    assert.equal(await one(db, `select string_agg(code || ':' || completeness, ',' order by code) from api.v_restaurants`), 'T001:complete,T002:basic_valid,T007:basic_valid')
    assert.equal(await one(db, `select string_agg(code, ',' order by code) from api.v_menu_items`), pre.items)
    assert.equal(await one(db, `select string_agg(code, ',' order by code) from api.v_menu_items where price_is_stale`), 'T001-M04')
    assert.equal(await one(db, `select string_agg(code, ',' order by code) from api.v_menu_items where price_twd is null`), 'T002-M03')
    assert.equal(Number(await one(db, `select count(*) from api.v_business_hours`)), pre.hours)
    assert.equal(await one(db, `select string_agg(public_label, ',') from api.v_sources_public`), 'TEST-公開來源：現場菜單抄錄')
    const leak = await one(db, `select count(*) from (select to_jsonb(x)::text t from api.v_restaurants x union all select to_jsonb(x)::text from api.v_menu_items x union all select to_jsonb(x)::text from api.v_business_hours x union all select to_jsonb(x)::text from api.v_sources_public x union all select to_jsonb(x)::text from api.v_site_meta x) s where t like '%SECRET%' or t like '%DECOY%' or t like '%FAKE_CONTACT%'`)
    assert.equal(Number(leak), 0)
    for (const [v, list] of Object.entries(COLS)) {
      assert.equal(await one(db, `select string_agg(a.attname::text, ',' order by a.attnum) from pg_attribute a join pg_class c on c.oid = a.attrelid where c.relnamespace = 'api'::regnamespace and c.relname = '${v}' and a.attnum > 0 and not a.attisdropped`), list)
    }
    // 升級後新規則生效：PoC 原本只能一天一段，現在可以新增第二段
    await db.exec(`insert into private.business_hours (restaurant_id, weekday, day_status, open_time, close_time, period_no) select restaurant_id, 1, 'open', time '21:00', time '23:00', 2 from private.restaurants where code = 'T001'`)
    assert.equal(Number(await one(db, `select count(*) from api.v_business_hours where weekday = 1 and restaurant_id = (select restaurant_id from private.restaurants where code='T001')`)), 2)
  })
})
