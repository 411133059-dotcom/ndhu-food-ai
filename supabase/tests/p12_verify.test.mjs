// verify_p12_update.sql 的測試：P12 更新後的狀態全部 OK；各項不符的情況必須被抓到。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'

const here = dirname(fileURLToPath(import.meta.url))
const migDir = join(here, '..', 'migrations')
const tpl = readFileSync(join(here, '..', 'verify', 'verify_p12_update.sql'), 'utf8')
const T = "(now() at time zone 'Asia/Taipei')::date"
const CODES = ['R003', 'R007', 'R008', 'R010', 'R011', 'R013', 'R015', 'R025', 'R028', 'R029', 'R031', 'R043', 'R045', 'R047', 'R050']
const MOBILE_KEEP = ['R008', 'R013', 'R043', 'R047']
const LABEL = 'Google Maps 營業時間（2026-12-13 查閱，未向店家確認）'
const CONFLICT = 'Google Maps 與店家菜單標示不一致，營業時間待確認'
// 測試資料只有 15 家、15 道餐點；把正式數量 49／2763 換成測試資料的數量
const sql = tpl.replaceAll('= 49', `= ${CODES.length}`).replaceAll('= 2763', `= ${CODES.length}`)

async function p12State() {
  const db = new PGlite()
  await db.exec('create role anon nologin; create role authenticated nologin; create role service_role nologin;')
  for (const f of readdirSync(migDir).filter((x) => x.endsWith('.sql')).sort()) await db.exec(readFileSync(join(migDir, f), 'utf8'))
  await db.exec(`
    insert into private.data_sources (code, source_type, public_label, retrieved_on, reference, internal_note) values
      ('S001', '其他', '菜單', ${T}, 'ref', 'x內部備註x'),
      ('S074', '其他', '${LABEL}', date '2026-12-13', 'ref2', 'x內部備註2x');
    insert into private.restaurants (code, name, address, phone, lifecycle, operation_confirmed_at, hours_confirmed_at, hours_note, store_types, cuisines, source_id, hours_source_id)
      select c.code, c.code || '店', '地址', c.phone, 'active', ${T} - 3, c.hconf, c.hnote, array['正餐'], array['台式'],
             (select source_id from private.data_sources where code = 'S001'),
             case when c.hconf is null then null else (select source_id from private.data_sources where code = 'S074') end
      from (values
        ('R003', null, date '2026-12-14', '週三：Google Maps 與店家菜單標示不一致，營業時間待確認'),
        ('R007', null, null, null), ('R008', '0900-000-001', date '2026-12-14', null), ('R010', null, date '2026-12-14', null),
        ('R011', null, date '2026-12-14', null), ('R013', '0900-000-002', date '2026-12-14', null),
        ('R015', null, date '2026-12-13', null), ('R025', null, date '2026-12-14', null), ('R028', null, date '2026-12-14', null),
        ('R029', '02-0000-0003', null, '${CONFLICT}'), ('R031', null, date '2026-12-14', null),
        ('R043', '0900-000-004', null, '${CONFLICT}'), ('R045', '02-0000-0005', date '2026-12-13', null),
        ('R047', '0900-000-006', date '2026-12-14', null), ('R050', '02-0000-0007', date '2026-12-13', null)
      ) as c(code, phone, hconf, hnote);
    insert into private.menu_items (code, restaurant_id, name, price_twd, price_confirmed_at, source_id)
      select code || '-M001', restaurant_id, '餐', 80, ${T} - 3, source_id from private.restaurants;
    -- 營業時間：預設 7 天 11:00–14:00；以下再調整
    insert into private.business_hours (restaurant_id, weekday, day_status, open_time, close_time, period_no)
      select restaurant_id, d, 'open', time '11:00', time '14:00', 1 from private.restaurants cross join generate_series(1, 7) d
      where code not in ('R003', 'R007', 'R029', 'R043');
    insert into private.business_hours (restaurant_id, weekday, day_status, period_no)
      select restaurant_id, d, 'unknown', 1 from private.restaurants cross join generate_series(1, 7) d where code in ('R007', 'R029', 'R043');
    insert into private.business_hours (restaurant_id, weekday, day_status, open_time, close_time, period_no)
      select restaurant_id, d, 'open', time '16:00', time '19:30', 1 from private.restaurants cross join (values (1), (2), (4), (5)) v(d) where code = 'R003';
    insert into private.business_hours (restaurant_id, weekday, day_status, period_no)
      select restaurant_id, d, case when d = 3 then 'unknown' else 'closed' end, 1 from private.restaurants cross join (values (3), (6), (7)) v(d) where code = 'R003';
    -- R015 午晚分段：週一至五、日兩段，週六公休（共 13 列）；R050 週四公休
    delete from private.business_hours where restaurant_id = (select restaurant_id from private.restaurants where code = 'R015');
    insert into private.business_hours (restaurant_id, weekday, day_status, open_time, close_time, period_no)
      select restaurant_id, d, 'open', time '11:45', time '14:00', 1 from private.restaurants cross join (values (1), (2), (3), (4), (5), (7)) v(d) where code = 'R015';
    insert into private.business_hours (restaurant_id, weekday, day_status, open_time, close_time, period_no)
      select restaurant_id, d, 'open', time '17:00', time '20:00', 2 from private.restaurants cross join (values (1), (2), (3), (4), (5), (7)) v(d) where code = 'R015';
    insert into private.business_hours (restaurant_id, weekday, day_status, period_no)
      select restaurant_id, 6, 'closed', 1 from private.restaurants where code = 'R015';
    update private.business_hours set day_status = 'closed', open_time = null, close_time = null
      where weekday = 4 and restaurant_id = (select restaurant_id from private.restaurants where code = 'R050');
    insert into private.admin_notes (restaurant_id, note)
      select restaurant_id, case when code in ('R003', 'R010', 'R011', 'R025', 'R028', 'R031') then '內部；2026-12-15 暫停公開電話：原號碼為行動號碼' else '內部備註' end from private.restaurants;
  `)
  return db
}
const run = async (db) => (await db.query(sql)).rows
const bad = (rows) => rows.filter((r) => r.result !== 'OK').map((r) => r.name)

test('P12 更新後的狀態：全部 OK', async () => {
  const rows = await run(await p12State())
  assert.deepEqual(bad(rows), [], JSON.stringify(rows.filter((r) => r.result !== 'OK')))
  assert.ok(rows.length >= 14)
})
test('電話沒有取消公開、R007 被誤補、衝突說明遺失、R003 多一天未確認、來源標示錯誤，都會被抓到', async () => {
  const cases = [
    ['仍公開行動電話', "update private.restaurants set phone = '0900-000-008' where code = 'R003'", '6 家無法佐證'],
    ['其他店電話被清掉', "update private.restaurants set phone = null where code = 'R008'", '其餘有電話'],
    ['R007 被補了營業時間說明', "update private.restaurants set hours_note = '亂填' where code = 'R007'", 'R007 維持'],
    ['R029 說明遺失', "update private.restaurants set hours_note = null where code = 'R029'", 'R029／R043'],
    ['R003 週四也變未確認', "update private.business_hours set day_status = 'unknown', open_time = null, close_time = null where weekday = 4 and restaurant_id = (select restaurant_id from private.restaurants where code = 'R003')", 'R003 僅週三'],
    ['R045 沒有已知營業時間', "update private.business_hours set day_status = 'unknown', open_time = null, close_time = null where weekday = 2 and restaurant_id = (select restaurant_id from private.restaurants where code = 'R045')", 'R015／R045／R050 七天'],
    ['來源標示不是 Google Maps 參考', "update private.data_sources set public_label = '店家提供' where code = 'S074'", 'R015／R045／R050 營業時間確認日'],
    ['原電話沒有留在內部備註', "update private.admin_notes set note = '內部' where restaurant_id = (select restaurant_id from private.restaurants where code = 'R010')", '原電話保留'],
    ['公開店家被多隱藏一家', "update private.restaurants set lifecycle = 'disabled' where code = 'R047'", '公開店家數'],
  ]
  for (const [label, stmt, expectName] of cases) {
    const db = await p12State()
    await db.exec(stmt)
    const failed = bad(await run(db))
    assert.ok(failed.some((n) => n.includes(expectName)), `${label}：應抓到「${expectName}」，實際：${JSON.stringify(failed)}`)
  }
})
