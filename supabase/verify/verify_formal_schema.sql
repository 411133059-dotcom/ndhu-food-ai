-- ============================================================================
-- 志學食光｜正式 migration 套用後驗證（唯讀；單一 SELECT；不修改任何資料或權限）
-- 在 Supabase SQL Editor 貼上整段執行。預期：result 欄全部為 OK（不符的列排在最上面）。
-- 這支檢查「結構與權限」。完整的 REST 匿名測試沿用 work/poc2_step10d_rest_readonly.ps1
-- （注意：其中的筆數期望值是 PoC 假資料的筆數，用於正式資料時需改成實際筆數，或只看權限相關項目）。
-- ============================================================================
with cols as (
  select c.relname, string_agg(a.attname::text, ',' order by a.attnum) as list
  from pg_attribute a join pg_class c on c.oid = a.attrelid
  where c.relnamespace = 'api'::regnamespace and c.relkind = 'v' and a.attnum > 0 and not a.attisdropped
  group by c.relname
),
checks(item, actual, expected) as (
  select 'schemas private/api/quota 存在 (3)', (select count(*) from pg_namespace where nspname in ('private','api','quota'))::text, '3'
  union all select 'api_owner 角色：nologin/noinherit/nobypassrls/非超級',
         (select rolcanlogin::text || '/' || rolinherit::text || '/' || rolbypassrls::text || '/' || rolsuper::text from pg_roles where rolname = 'api_owner'), 'false/false/false/false'
  union all select 'private 資料表數 (10)', (select count(*) from pg_tables where schemaname = 'private')::text, '10'
  union all select 'quota 資料表數 (2)', (select count(*) from pg_tables where schemaname = 'quota')::text, '2'
  union all select 'private+quota 未啟用 RLS 的資料表 (0)',
         (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
           where n.nspname in ('private','quota') and c.relkind = 'r' and not c.relrowsecurity)::text, '0'
  union all select 'private 政策數 (6：僅 api_owner_read)', (select count(*) from pg_policies where schemaname = 'private')::text, '6'
  union all select 'private 政策中非 api_owner_read／etl_all 者 (0)',
         (select count(*) from pg_policies where schemaname = 'private' and policyname not in ('api_owner_read','etl_all'))::text, '0'
  union all select 'quota 政策數 (0；已建立 ai_quota_worker 角色則為 2)', (select count(*) from pg_policies where schemaname = 'quota')::text,
         (select case when exists (select 1 from pg_roles where rolname = 'ai_quota_worker') then '2' else '0' end)
  union all select 'anon 對 private/quota 有 USAGE (false)',
         (has_schema_privilege('anon','private','usage') or has_schema_privilege('anon','quota','usage'))::text, 'false'
  union all select 'authenticated 對 private/quota 有 USAGE (false)',
         (has_schema_privilege('authenticated','private','usage') or has_schema_privilege('authenticated','quota','usage'))::text, 'false'
  union all select 'anon／authenticated 對 private+quota 任一表有欄位 SELECT (0)',
         (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
           where n.nspname in ('private','quota') and c.relkind = 'r'
             and (has_any_column_privilege('anon', c.oid, 'select') or has_any_column_privilege('authenticated', c.oid, 'select')))::text, '0'
  union all select 'api_owner 可讀的不公開欄位 (0)',
         (select count(*) from (values ('restaurants','updated_via'),('restaurants','etl_row_hash'),('menu_items','updated_via'),('menu_items','spicy_level'),
                                 ('menu_items','main_ingredients'),('menu_items','etl_row_hash'),('data_sources','internal_note'),('data_sources','reference'),
                                 ('schedule_changes','code'),('schedule_changes','etl_row_hash')) v(t, c)
           where has_column_privilege('api_owner', format('private.%I', v.t), v.c, 'select'))::text, '0'
  union all select 'api_owner 可讀 admin_notes／change_log／etl_runs／tag_ref／quota (false)',
         (has_any_column_privilege('api_owner','private.admin_notes','select') or has_any_column_privilege('api_owner','private.change_log','select')
          or has_any_column_privilege('api_owner','private.etl_runs','select') or has_any_column_privilege('api_owner','private.tag_ref','select')
          or has_any_column_privilege('api_owner','quota.ai_quota_daily','select'))::text, 'false'
  union all select 'api_owner 對任一表有寫入權 (0)',
         (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
           where n.nspname = 'private' and c.relkind = 'r'
             and (has_table_privilege('api_owner', c.oid, 'insert') or has_any_column_privilege('api_owner', c.oid, 'update') or has_table_privilege('api_owner', c.oid, 'delete')))::text, '0'
  union all select 'api views 數且皆由 api_owner 擁有 (5)',
         (select count(*) from pg_views where schemaname = 'api' and viewowner = 'api_owner')::text, '5'
  union all select 'api views 非 security_invoker (0)',
         (select count(*) from pg_class where relnamespace = 'api'::regnamespace and relkind = 'v' and coalesce(reloptions::text,'') like '%security_invoker%')::text, '0'
  union all select 'api 內非 view 物件 (0)',
         (select count(*) from pg_class where relnamespace = 'api'::regnamespace and relkind <> 'v')::text, '0'
  union all select 'api 內函式 (0)', (select count(*) from pg_proc where pronamespace = 'api'::regnamespace)::text, '0'
  union all select 'anon 可 SELECT 五個 views (5)',
         (select count(*) from pg_class where relnamespace = 'api'::regnamespace and relkind = 'v' and has_table_privilege('anon', oid, 'select'))::text, '5'
  union all select 'anon 對 views 的寫入權 (0)',
         (select count(*) from pg_class where relnamespace = 'api'::regnamespace and relkind = 'v'
            and (has_table_privilege('anon', oid, 'insert') or has_table_privilege('anon', oid, 'update') or has_table_privilege('anon', oid, 'delete')))::text, '0'
  union all select 'authenticated 對 views 任何欄位 SELECT (0)',
         (select count(*) from pg_class where relnamespace = 'api'::regnamespace and relkind = 'v' and has_any_column_privilege('authenticated', oid, 'select'))::text, '0'
  union all select 'views 定義不含 SELECT * (0)',
         (select count(*) from pg_class c where c.relnamespace = 'api'::regnamespace and c.relkind = 'v' and pg_get_viewdef(c.oid) ~* 'select\s+\*|\.\*')::text, '0'
  union all select 'columns v_restaurants', (select list from cols where relname = 'v_restaurants'),
         'restaurant_id,code,name,address,phone,store_types,cuisines,operation_confirmed_at,hours_confirmed_at,hours_is_stale,hours_all_days_known,schedule_alert,hours_note,source_id,completeness,data_updated_at'
  union all select 'columns v_menu_items', (select list from cols where relname = 'v_menu_items'),
         'item_id,code,restaurant_id,name,description,price_twd,price_confirmed_at,price_is_stale,role,is_meal,vegetarian,dish_kinds,source_id'
  union all select 'columns v_business_hours', (select list from cols where relname = 'v_business_hours'), 'restaurant_id,weekday,day_status,open_time,close_time,is_24h'
  union all select 'columns v_sources_public', (select list from cols where relname = 'v_sources_public'), 'source_id,source_type,public_label,retrieved_on'
  union all select 'columns v_site_meta', (select list from cols where relname = 'v_site_meta'), 'data_updated_at,stale_days'
  union all select 'stale_days 設定', (select value from private.app_config where key = 'stale_days'), '180'
  union all select '分類清單數量 (store_type 5／cuisine 8／dish_kind 12)',
         (select string_agg(kind || ':' || n, ',' order by kind) from (select kind, count(*) n from private.tag_ref where kind in ('store_type','cuisine','dish_kind') group by kind) x),
         'cuisine:8,dish_kind:12,store_type:5'
  union all select '驗證與更新紀錄 trigger 數 (15)',
         (select count(*) from pg_trigger t join pg_class c on c.oid = t.tgrelid where c.relnamespace = 'private'::regnamespace and not t.tgisinternal)::text, '15'
  union all select '營業時間唯一鍵含 period_no',
         (select count(*) from pg_constraint where conrelid = 'private.business_hours'::regclass and conname = 'bh_period_unique')::text, '1'
  union all select 'PoC 舊唯一鍵 (restaurant_id, weekday) 已移除 (0)',
         (select count(*) from pg_constraint con where con.conrelid = 'private.business_hours'::regclass and con.contype = 'u' and con.conname <> 'bh_period_unique')::text, '0'
  union all select '新建函式不授予 PUBLIC（private schema 內可被 PUBLIC 執行的函式 0）',
         (select count(*) from pg_proc p where p.pronamespace = 'private'::regnamespace and has_function_privilege('public', p.oid, 'execute'))::text, '0'
  union all select 'private 函式可被 anon／authenticated 執行 (0)',
         (select count(*) from pg_proc p where p.pronamespace = 'private'::regnamespace
            and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute')))::text, '0'
  union all select '資料庫目前時間（Asia/Taipei 今天，供人工核對）', ((now() at time zone 'Asia/Taipei')::date)::text, ((now() at time zone 'Asia/Taipei')::date)::text
)
select item, actual, expected, case when actual = expected then 'OK' else 'MISMATCH' end as result
from checks
order by result, item;
