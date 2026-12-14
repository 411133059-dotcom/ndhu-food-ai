// verify_data_isolation.sql 的測試：正常資料全部 OK；各種洩漏／權限過寬的情況必須被抓到。
import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'

const here = dirname(fileURLToPath(import.meta.url))
const migDir = join(here, '..', 'migrations')
const sqlTpl = readFileSync(join(here, '..', 'verify', 'verify_data_isolation.sql'), 'utf8')
const diagSql = readFileSync(join(here, '..', 'verify', 'diagnose_data_isolation.sql'), 'utf8')
const etlRole = readFileSync(join(here, '..', 'optional', 'etl_role.sql'), 'utf8')
const T = "(now() at time zone 'Asia/Taipei')::date"

async function fresh() {
  const db = new PGlite()
  await db.exec('create role anon nologin; create role authenticated nologin; create role service_role nologin;')
  for (const f of readdirSync(migDir).filter((x) => x.endsWith('.sql')).sort()) await db.exec(readFileSync(join(migDir, f), 'utf8'))
  await db.exec(`
    insert into private.data_sources (code, source_type, public_label, retrieved_on, reference, internal_note)
      values ('S001', '其他', '公開來源', ${T}, 'https://internal.example/ref-secret', '內部備註-來源不可公開');
    -- 公開美食店 R100（有效價格、含一道過期價格與一道停售）
    insert into private.restaurants (code, name, address, lifecycle, operation_confirmed_at, hours_confirmed_at, store_types, cuisines, source_id)
      select 'R100', '公開美食店', '地址一', 'active', ${T} - 3, ${T} - 3, array['正餐'], array['台式'], source_id from private.data_sources;
    insert into private.restaurants (code, name, address, lifecycle, operation_confirmed_at, store_types, cuisines, source_id)
      select 'R200', '待確認店', '地址二', 'pending', ${T} - 3, array['正餐'], array['台式'], source_id from private.data_sources;
    insert into private.restaurants (code, name, address, lifecycle, operation_confirmed_at, store_types, cuisines, source_id)
      select 'R300', '價格全過期店', '地址三', 'active', ${T} - 3, array['正餐'], array['台式'], source_id from private.data_sources;
    insert into private.restaurants (code, name, address, lifecycle, operation_confirmed_at, store_types, cuisines, source_id)
      select 'R400', '營運過期店', '地址四', 'active', ${T} - 200, array['正餐'], array['台式'], source_id from private.data_sources;
    insert into private.menu_items (code, restaurant_id, name, price_twd, price_confirmed_at, source_id)
      select 'R100-M001', restaurant_id, '有效價格餐', 80, ${T} - 3, source_id from private.restaurants where code = 'R100';
    insert into private.menu_items (code, restaurant_id, name, price_twd, price_confirmed_at, source_id)
      select 'R100-M002', restaurant_id, '過期價格餐', 70, ${T} - 200, source_id from private.restaurants where code = 'R100';
    insert into private.menu_items (code, restaurant_id, name, price_twd, price_confirmed_at, is_active, source_id)
      select 'R100-M003', restaurant_id, '停售餐', 60, ${T} - 3, false, source_id from private.restaurants where code = 'R100';
    insert into private.menu_items (code, restaurant_id, name, source_id)
      select 'R100-M004', restaurant_id, '無價格餐', source_id from private.restaurants where code = 'R100';
    insert into private.menu_items (code, restaurant_id, name, price_twd, price_confirmed_at, source_id)
      select 'R200-M001', restaurant_id, '待確認店的餐', 50, ${T} - 3, source_id from private.restaurants where code = 'R200';
    insert into private.menu_items (code, restaurant_id, name, price_twd, price_confirmed_at, source_id)
      select 'R300-M001', restaurant_id, '全過期價格餐', 50, ${T} - 300, source_id from private.restaurants where code = 'R300';
    insert into private.menu_items (code, restaurant_id, name, price_twd, price_confirmed_at, source_id)
      select 'R400-M001', restaurant_id, '營運過期店的餐', 50, ${T} - 3, source_id from private.restaurants where code = 'R400';
    insert into private.business_hours (restaurant_id, weekday, day_status, open_time, close_time, period_no)
      select restaurant_id, d, 'open', time '11:00', time '14:00', 1 from private.restaurants cross join generate_series(1, 7) d;
    insert into private.admin_notes (restaurant_id, note, private_contact)
      select restaurant_id, '內部備註：老闆私下電話請勿公開', '0912-345-678' from private.restaurants;
  `)
  return db
}
const run = async (db, codes = ['R100']) => {
  const sql = sqlTpl.replace(/values \('R\d+'\)(,\s*\('R\d+'\))*/, 'values ' + codes.map((c) => `('${c}')`).join(', '))
  return (await db.query(sql)).rows
}
const bad = (rows) => rows.filter((r) => r.result !== 'OK').map((r) => r.item)

describe('資料隔離驗證 SQL', () => {
  test('正常資料：待確認、價格全過期、營運過期、停售、無價格、內部備註都被隔離，全部 OK', async () => {
    const db = await fresh()
    const rows = await run(db)
    assert.deepEqual(bad(rows), [], JSON.stringify(rows.filter((r) => r.result !== 'OK')))
    assert.ok(rows.length >= 20)
    const vis = (await db.query('select code from api.v_restaurants')).rows.map((r) => r.code)
    assert.deepEqual(vis, ['R100'])
    const items = (await db.query('select code, price_is_stale from api.v_menu_items order by code')).rows
    assert.deepEqual(items.map((i) => i.code), ['R100-M001', 'R100-M002', 'R100-M004'])    // 停售、其他店的餐點都不公開
    assert.equal(items.find((i) => i.code === 'R100-M002').price_is_stale, true)             // 過期價格會公開但標示過期
  })
  test('R020／R048／R049 不得公開：即使把它們放進預期清單也必須 MISMATCH；不在清單則一律 OK', async () => {
    for (const code of ['R020', 'R048', 'R049']) {
      const db = await fresh()
      await db.exec(`update private.restaurants set code = '${code}' where code = 'R100'; update private.menu_items set code = replace(code, 'R100', '${code}') where code like 'R100-%'`)
      const rows = await run(db, [code])           // 預期清單同意公開，也必須被「明確不公開」檢查抓到
      assert.ok(bad(rows).some((i) => i.includes('R020／R048／R049')), code)
      assert.ok(!bad(rows).some((i) => i.includes('預期清單')), code)
    }
    const ok = await run(await fresh())
    assert.ok(!bad(ok).some((i) => i.includes('R020／R048／R049')))
  })
  test('隨附的預期清單：49 家、不含 R020／R048／R049、代碼不重複', () => {
    const m = sqlTpl.match(/values \('R\d+'\)(,\s*\('R\d+'\))*/)[0]
    const codes = [...m.matchAll(/R\d+/g)].map((x) => x[0])
    assert.equal(codes.length, 49); assert.equal(new Set(codes).size, 49)
    for (const c of ['R020', 'R048', 'R049']) assert.ok(!codes.includes(c), c)
    for (const c of ['R007', 'R009', 'R015', 'R045', 'R050', 'R051', 'R052', 'R035', 'R005', 'R042']) assert.ok(codes.includes(c), c)
  })
  test('預期清單與實際公開不同 → MISMATCH', async () => {
    const db = await fresh()
    assert.ok(bad(await run(db, ['R100', 'R200'])).some((i) => i.includes('預期清單')))
  })
  test('內部備註被寫進公開欄位（hours_note）→ 被抓到', async () => {
    const db = await fresh()
    await db.exec(`update private.restaurants set hours_note = '內部備註：老闆私下電話請勿公開' where code = 'R100'`)
    assert.ok(bad(await run(db)).some((i) => i.includes('內部備註')))
  })
  test('來源參考連結被寫進公開名稱 → 被抓到', async () => {
    const db = await fresh()
    await db.exec(`update private.data_sources set public_label = 'https://internal.example/ref-secret'`)
    assert.ok(bad(await run(db)).some((i) => i.includes('內部備註')))
  })
  const VIEW_COLS = 'select s.source_id, s.source_type, s.public_label, s.retrieved_on from private.data_sources s'
  const withHoursSource = async () => {
    const db = await fresh()
    await db.exec(`
      insert into private.data_sources (code, source_type, public_label, retrieved_on) values ('S002', '其他', 'Google Maps 營業時間來源', ${T});
      update private.restaurants set hours_source_id = (select source_id from private.data_sources where code = 'S002') where code = 'R100';
      insert into private.data_sources (code, source_type, public_label, retrieved_on) values ('S003', '其他', '完全沒被引用的來源', ${T});
      insert into private.data_sources (code, source_type, public_label, retrieved_on) values ('S004', '其他', '只被不公開店家引用的來源', ${T});
      update private.restaurants set hours_source_id = (select source_id from private.data_sources where code = 'S004') where code = 'R200';
    `)
    return db
  }
  test('營業時間來源（hours_source_id）是合法的公開來源：只被它引用的來源公開且驗證全部 OK；沒被引用或只被不公開店家引用的來源不公開', async () => {
    const db = await withHoursSource()
    const pub = (await db.query('select public_label from api.v_sources_public order by public_label')).rows.map((r) => r.public_label)
    assert.deepEqual(pub, ['Google Maps 營業時間來源', '公開來源'])
    assert.deepEqual(bad(await run(db)), [])
  })
  test('來源洩漏：沒被引用、或只被不公開店家引用的來源出現在 v_sources_public → 被抓到（多餘）', async () => {
    for (const where of ["s.public_label = '完全沒被引用的來源'", "s.public_label = '只被不公開店家引用的來源'", 'true']) {
      const db = await withHoursSource()
      await db.exec(`create or replace view api.v_sources_public as ${VIEW_COLS} where s.public_label in ('公開來源', 'Google Maps 營業時間來源') or ${where}`)
      assert.ok(bad(await run(db)).some((i) => i.includes('多餘')), where)
    }
  })
  test('來源遺漏：公開店家的營業時間來源或資料來源沒有公開 → 被抓到（缺漏）', async () => {
    let db = await withHoursSource()
    await db.exec(`create or replace view api.v_sources_public as ${VIEW_COLS} where s.public_label = '公開來源'`)           // 舊定義：漏了營業時間來源
    assert.ok(bad(await run(db)).some((i) => i.includes('缺漏')))
    db = await withHoursSource()
    await db.exec(`create or replace view api.v_sources_public as ${VIEW_COLS} where s.public_label = 'Google Maps 營業時間來源'`)           // 漏了資料來源
    assert.ok(bad(await run(db)).some((i) => i.includes('缺漏')))
  })
  test('權限過寬：anon 成為 api_owner 成員、anon 可在 api 建立物件、api_owner 可寫 private → 各自被抓到', async () => {
    let db = await fresh(); await db.exec('grant api_owner to anon')
    assert.ok(bad(await run(db)).some((i) => i.includes('成員')))
    db = await fresh(); await db.exec('grant create on schema api to anon')
    assert.ok(bad(await run(db)).some((i) => i.includes('CREATE')))
    db = await fresh(); await db.exec('grant select on private.admin_notes to api_owner')
    assert.ok(bad(await run(db)).some((i) => i.includes('admin_notes')))
    db = await fresh(); await db.exec('grant update (name) on private.restaurants to api_owner')
    assert.ok(bad(await run(db)).some((i) => i.includes('寫入權限')))
    db = await fresh(); await db.exec('create function api.f() returns int language sql as $$ select 1 $$')
    assert.ok(bad(await run(db)).some((i) => i.includes('函式')))
  })
  test('etl 角色：依 etl_role.sql 建立後全部 OK；多給 menu_items 的 DELETE 或繞過 RLS 會被抓到', async () => {
    let db = await fresh(); await db.exec(etlRole)
    assert.deepEqual(bad(await run(db)), [])
    await db.exec('grant delete on private.menu_items to etl')
    assert.ok(bad(await run(db)).some((i) => i.includes('etl')))
    db = await fresh(); await db.exec(etlRole); await db.exec('alter role etl bypassrls')
    assert.ok(bad(await run(db)).some((i) => i.includes('etl')))
  })

  test('誤判案例（正式匯入實際發生）：來源內部備註剛好是公開美食店名 → 不算外洩；診斷 SQL 標示「名稱相同」且不輸出完整內容', async () => {
    const db = await fresh()
    await db.exec(`update private.data_sources set internal_note = '公開美食店' where code = 'S001'`)
    assert.deepEqual(bad(await run(db)), [])
    const rows = (await db.query(diagSql)).rows
    assert.equal(rows.length, 1)
    assert.equal(rows[0]['判定'], '名稱相同（不算）')
    assert.equal(rows[0]['公開欄位'], 'name')
  })
  test('真正外洩仍被抓到：內部文字出現在名稱以外欄位、參考連結／私人聯絡出現在任何欄位、內部文字嵌在較長的公開文字裡', async () => {
    const cases = [
      [`update private.data_sources set internal_note = '公開美食店'; update private.menu_items set description = '公開美食店' where code = 'R100-M001'`, 'data_sources.internal_note 等於店名但在餐點說明欄', null],
      [`update private.data_sources set internal_note = '公開美食店', public_label = '公開美食店'`, '名稱以外欄位（來源公開名稱）', null],
      [`update private.data_sources set reference = '公開美食店'`, '參考連結等於店名也算外洩', null],
      [`update private.admin_notes set private_contact = '公開美食店' where restaurant_id = (select restaurant_id from private.restaurants where code = 'R100')`, '私人聯絡等於店名也算外洩', null],
      [`update private.restaurants set hours_note = '備註：' || (select note from private.admin_notes limit 1) where code = 'R100'`, '內部備註嵌在較長的公開文字', null],
    ]
    for (const [stmt, label] of cases) {
      const db = await fresh()
      await db.exec(stmt)
      const rows = await run(db)
      assert.ok(bad(rows).some((i) => i.includes('內部備註')), label)
      const diag = (await db.query(diagSql)).rows
      assert.ok(diag.some((r) => r['判定'] === '外洩'), label)
    }
  })
  test('診斷 SQL 不輸出完整內部文字與私人聯絡', async () => {
    const db = await fresh()
    await db.exec(`update private.restaurants set hours_note = '0912-345-678 老闆私人手機' where code = 'R100'`)
    await db.exec(`update private.admin_notes set private_contact = '0912-345-678 老闆私人手機' where restaurant_id = (select restaurant_id from private.restaurants where code = 'R100')`)
    const diag = JSON.stringify((await db.query(diagSql)).rows)
    assert.ok(diag.includes('外洩'))
    assert.ok(!diag.includes('0912-345-678'))
    assert.ok(!diag.includes('老闆私人手機'))
    assert.ok(diag.includes('私人聯絡，不顯示'))
  })
  test('欄位名稱檢查：公開 view 若多出內部欄位名稱會被抓到', async () => {
    const db = await fresh()
    await db.exec(`set role api_owner; create or replace view api.v_site_meta as select (select max(data_updated_at) from api.v_restaurants) as data_updated_at, 180 as stale_days, 'x'::text as internal_note; reset role;`)
    assert.ok(bad(await run(db)).some((i) => i.includes('欄位名稱')))
  })
})
