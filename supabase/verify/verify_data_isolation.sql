-- ============================================================================
-- 志學食光｜匯入後「資料隔離」驗證（唯讀；單一 SELECT；不修改任何資料或權限）
-- 在 Supabase SQL Editor 貼上整段執行。預期：result 欄全部 OK（不符的列排在最上面）。
--
-- 原理：公開 views 由 api_owner 以擁有者身分執行，任何有 SELECT 權限的呼叫者看到的列都相同，
--       所以這裡直接把「公開 views 的輸出」與「private 原始資料」逐項比對；
--       「誰能不能讀」的部分則用系統目錄檢查（與 rest_anon_check.ps1 的實際 REST 結果互相印證）。
--
-- 預期公開清單 expected_public ＝ 第二階段確認版 Excel（志學店家資料_52家_P11_第二階段確認版.xlsx）dry-run 的「匯入後是否公開＝是」共 49 家（2026-12-14）。
--   不公開：R020（已停業）、R048（價格與共鍋費用未確認）、R049（附加費與完整用餐成本未確認）——下方另有明確檢查。
--   之後每次增量匯入，依新版 Excel 的 dry-run 結果同步更新清單再執行一次；不要為了通過而刪除這項檢查。
-- ============================================================================
with expected_public(code) as (
  values ('R001'), ('R002'), ('R003'), ('R004'), ('R005'), ('R006'), ('R007'), ('R008'),
         ('R009'), ('R010'), ('R011'), ('R012'), ('R013'), ('R014'), ('R015'), ('R017'),
         ('R018'), ('R019'), ('R021'), ('R022'), ('R023'), ('R024'), ('R025'), ('R026'),
         ('R027'), ('R028'), ('R029'), ('R030'), ('R031'), ('R032'), ('R033'), ('R034'),
         ('R035'), ('R036'), ('R037'), ('R038'), ('R039'), ('R040'), ('R041'), ('R042'),
         ('R043'), ('R044'), ('R045'), ('R046'), ('R047'), ('R050'), ('R051'), ('R052'),
         ('R053')
),
cfg as (
  select (select value::int from private.app_config where key = 'stale_days') as stale_days,
         (now() at time zone 'Asia/Taipei')::date as today
),
vis as (select * from api.v_restaurants),
hidden as (                                          -- 不該公開的店家（含待確認、停用、營運過期、無有效價格）
  select p.* from private.restaurants p where p.restaurant_id not in (select restaurant_id from vis)
),
secret_texts as (                                    -- 不得出現在任何公開 view 的內部文字（4 字元以上才比對，避免誤判）
  select 'admin_notes.note' as src, note as t from private.admin_notes where length(btrim(coalesce(note, ''))) >= 4
  union all select 'admin_notes.private_contact', private_contact from private.admin_notes where length(btrim(coalesce(private_contact, ''))) >= 4
  union all select 'data_sources.reference', reference from private.data_sources where length(btrim(coalesce(reference, ''))) >= 4
  union all select 'data_sources.internal_note', internal_note from private.data_sources where length(btrim(coalesce(internal_note, ''))) >= 4
),
public_cells as (                                    -- 五個公開 views 的每一格：(view, 欄位, 值)
  select 'v_restaurants' as vw, e.key as col, e.value as val from api.v_restaurants v, jsonb_each_text(to_jsonb(v)) e
  union all select 'v_menu_items', e.key, e.value from api.v_menu_items v, jsonb_each_text(to_jsonb(v)) e
  union all select 'v_business_hours', e.key, e.value from api.v_business_hours v, jsonb_each_text(to_jsonb(v)) e
  union all select 'v_sources_public', e.key, e.value from api.v_sources_public v, jsonb_each_text(to_jsonb(v)) e
  union all select 'v_site_meta', e.key, e.value from api.v_site_meta v, jsonb_each_text(to_jsonb(v)) e
),
leaks as (                                           -- 內部文字完整出現在公開格子裡
  -- 唯一不算外洩的情況：自由備註（admin_notes.note／data_sources.internal_note）的整段文字剛好等於該格的公開「名稱」
  -- （店家名稱或餐點名稱）。例如來源的內部備註只寫了店名，名稱本來就公開，沒有洩漏任何新資訊。
  -- 參考連結、私人聯絡、以及出現在名稱以外欄位（說明、備註、提醒、來源名稱…）的任何比對，一律算外洩。
  select s.src, c.vw, c.col
  from secret_texts s join public_cells c on strpos(c.val, s.t) > 0
  where not (s.src in ('admin_notes.note', 'data_sources.internal_note')
             and c.vw in ('v_restaurants', 'v_menu_items') and c.col = 'name' and btrim(c.val) = btrim(s.t))
),
checks(item, actual, expected) as (
  -- ① 公開集合
  select '公開店家代碼＝預期清單',
         coalesce((select string_agg(code, ',' order by code) from vis), ''),
         coalesce((select string_agg(code, ',' order by code) from expected_public), '')
  union all select '明確不公開的店家 R020／R048／R049 出現在公開 view 的數量 (0)',
         (select count(*) from vis where code in ('R020', 'R048', 'R049'))::text, '0'
  union all select '公開店家都是營運中 (非營運中出現數 0)',
         (select count(*) from vis v join private.restaurants p using (restaurant_id) where p.lifecycle <> 'active')::text, '0'
  union all select '公開店家營運確認日期缺漏／未來／超過 180 天 (0)',
         (select count(*) from vis v, cfg c where v.operation_confirmed_at is null or v.operation_confirmed_at > c.today or c.today - v.operation_confirmed_at > c.stale_days)::text, '0'
  union all select '公開店家沒有任何明確計價的餐點（有效價格／現場標價／價格未提供）(0)',
         (select count(*) from vis v, cfg c where not exists (
            select 1 from private.menu_items m
             where m.restaurant_id = v.restaurant_id and m.is_active
               and (m.price_mode in ('on_site', 'not_provided')
                    or (m.price_twd is not null and m.price_confirmed_at is not null and m.price_confirmed_at <= c.today and c.today - m.price_confirmed_at <= c.stale_days))))::text, '0'
  -- ② 餐點
  union all select '公開餐點都屬於公開店家 (孤立 0)',
         (select count(*) from api.v_menu_items m where m.restaurant_id not in (select restaurant_id from vis))::text, '0'
  union all select '公開餐點數＝公開店家的供應中餐點數',
         (select count(*) from api.v_menu_items)::text,
         (select count(*) from private.menu_items m where m.is_active and m.restaurant_id in (select restaurant_id from vis))::text
  union all select '停售餐點出現在公開 view (0)',
         (select count(*) from api.v_menu_items v join private.menu_items m using (item_id) where not m.is_active)::text, '0'
  union all select '過期價格旗標與日期一致 (不一致 0；過期價格會公開但標示過期，沒有價格者不標過期)',
         (select count(*) from api.v_menu_items v, cfg c
           where v.price_is_stale is distinct from (v.price_twd is not null and (v.price_confirmed_at is null or v.price_confirmed_at > c.today or c.today - v.price_confirmed_at > c.stale_days)))::text, '0'
  union all select '公開餐點代碼不屬於不公開店家 (0)',
         (select count(*) from api.v_menu_items m where split_part(m.code, '-', 1) in (select code from hidden))::text, '0'
  -- ③ 營業時間與來源
  union all select '公開營業時間都屬於公開店家 (孤立 0)',
         (select count(*) from api.v_business_hours h where h.restaurant_id not in (select restaurant_id from vis))::text, '0'
  union all select '公開營業時間列數＝公開店家的營業時間列數',
         (select count(*) from api.v_business_hours)::text,
         (select count(*) from private.business_hours b where b.restaurant_id in (select restaurant_id from vis))::text
  -- 公開來源的合法引用有三種：公開店家的資料來源（source_id）、公開店家的營業時間來源（hours_source_id，migration 6）、公開餐點的來源。
  -- 只被不公開店家引用、或完全沒被引用的來源，不得出現在 v_sources_public。
  union all select '公開來源都被公開店家（資料來源或營業時間來源）或公開餐點引用 (多餘 0)',
         (select count(*) from api.v_sources_public s
           where not exists (select 1 from vis v where v.source_id = s.source_id or v.hours_source_id = s.source_id)
             and not exists (select 1 from api.v_menu_items m where m.source_id = s.source_id))::text, '0'
  union all select '公開店家與公開餐點引用的來源（含營業時間來源）都已公開 (缺漏 0)',
         (select count(*) from (
            select source_id from vis union select hours_source_id from vis where hours_source_id is not null
            union select source_id from api.v_menu_items) r(sid)
           where r.sid is not null and r.sid not in (select source_id from api.v_sources_public))::text, '0'
  union all select '不公開店家的代碼出現在公開店家 view (0)',
         (select count(*) from vis v where v.code in (select code from hidden))::text, '0'
  -- ④ 內部資料
  union all select '內部備註／私人聯絡／參考連結／來源內部備註出現在公開 view 文字 (0)',
         (select count(*) from leaks)::text, '0'
  union all select '公開 view 的欄位名稱含 etl_row_hash／updated_via／lifecycle／private_contact／internal_note／reference (0)',
         (select count(*) from pg_attribute a join pg_class c on c.oid = a.attrelid
           where c.relnamespace = 'api'::regnamespace and c.relkind = 'v' and a.attnum > 0 and not a.attisdropped
             and a.attname ~* 'etl_row_hash|updated_via|lifecycle|private_contact|internal_note|reference|^note$')::text, '0'
  -- ⑤ 角色與權限
  union all select 'api_owner 不是任何角色的成員 (0)',
         (select count(*) from pg_auth_members m join pg_roles r on r.oid = m.member where r.rolname = 'api_owner')::text, '0'
  union all select 'anon／authenticated／service_role 都不是 api_owner 的成員 (0)',
         (select count(*) from pg_auth_members m join pg_roles r on r.oid = m.member join pg_roles g on g.oid = m.roleid
           where g.rolname = 'api_owner' and r.rolname in ('anon', 'authenticated', 'service_role'))::text, '0'
  union all select 'api_owner 對 admin_notes／change_log／etl_runs／tag_ref／quota 無任何欄位權限 (0)',
         (select count(*) from (values ('private.admin_notes'), ('private.change_log'), ('private.etl_runs'), ('private.tag_ref'), ('quota.ai_quota_daily'), ('quota.ai_rate_window')) t(n)
           where has_any_column_privilege('api_owner', t.n::regclass, 'select') or has_any_column_privilege('api_owner', t.n::regclass, 'insert')
              or has_any_column_privilege('api_owner', t.n::regclass, 'update'))::text, '0'
  union all select 'api_owner 對 private 資料表沒有寫入權限 (0)',
         (select count(*) from pg_class c where c.relnamespace in ('private'::regnamespace, 'quota'::regnamespace) and c.relkind = 'r'
            and (has_table_privilege('api_owner', c.oid, 'insert') or has_any_column_privilege('api_owner', c.oid, 'update') or has_table_privilege('api_owner', c.oid, 'delete')))::text, '0'
  union all select 'anon／authenticated 對 api／private／quota 沒有 CREATE 權限 (0；無法建立自訂函式，因此不存在洩漏型函式攻擊面)',
         (select count(*) from pg_namespace n cross join (values ('anon'), ('authenticated')) r(rolname)
           where n.nspname in ('api', 'private', 'quota') and has_schema_privilege(r.rolname, n.oid, 'create'))::text, '0'
  union all select 'api schema 內沒有任何函式 (0；沒有可經 RPC 呼叫的入口)',
         (select count(*) from pg_proc where pronamespace = 'api'::regnamespace)::text, '0'
  union all select 'api schema 內只有 5 個 views、沒有資料表',
         (select count(*) filter (where relkind = 'v')::text || '/' || count(*) filter (where relkind <> 'v')::text from pg_class where relnamespace = 'api'::regnamespace and relkind in ('r', 'v', 'm', 'f', 'p')), '5/0'
  union all select 'etl 角色（已建立才檢查）：非超級、不繞過 RLS、對 business_hours 以外的表沒有 DELETE (0)',
         (select case when exists (select 1 from pg_roles where rolname = 'etl') then
                 (select count(*) from pg_roles r where r.rolname = 'etl' and (r.rolsuper or r.rolbypassrls))::int
                 + (select count(*) from pg_class c where c.relnamespace in ('private'::regnamespace, 'quota'::regnamespace) and c.relkind = 'r'
                      and c.relname <> 'business_hours' and has_table_privilege('etl', c.oid, 'delete'))::int
               else 0 end)::text, '0'
  union all select 'etl 角色（已建立才檢查）：不是 anon／authenticated／api_owner 的成員 (0)',
         (select case when exists (select 1 from pg_roles where rolname = 'etl') then
                 (select count(*) from pg_auth_members m join pg_roles r on r.oid = m.member join pg_roles g on g.oid = m.roleid
                   where r.rolname = 'etl' and g.rolname in ('anon', 'authenticated', 'api_owner', 'service_role'))::int
               else 0 end)::text, '0'
  union all select 'ai_quota_worker 角色（已建立才檢查）：非超級、不繞過 RLS、對 private／api 無 USAGE、對 quota 只有兩張計數表 (違規 0)',
         (select case when exists (select 1 from pg_roles where rolname = 'ai_quota_worker') then
                 (select count(*) from pg_roles r where r.rolname = 'ai_quota_worker' and (r.rolsuper or r.rolbypassrls))::int
                 + (select count(*) from pg_namespace n where n.nspname in ('private', 'api') and has_schema_privilege('ai_quota_worker', n.oid, 'usage'))::int
                 + (select count(*) from pg_class c where c.relnamespace in ('private'::regnamespace, 'api'::regnamespace) and c.relkind in ('r', 'v')
                      and (has_any_column_privilege('ai_quota_worker', c.oid, 'select') or has_any_column_privilege('ai_quota_worker', c.oid, 'insert') or has_any_column_privilege('ai_quota_worker', c.oid, 'update')))::int
                 + (select count(*) from pg_auth_members m join pg_roles r on r.oid = m.member join pg_roles g on g.oid = m.roleid
                     where r.rolname = 'ai_quota_worker' and g.rolname in ('anon', 'authenticated', 'api_owner', 'service_role', 'etl'))::int
               else 0 end)::text, '0'
)
select item, actual, expected, case when actual = expected then 'OK' else 'MISMATCH' end as result
from checks
order by result, item;
