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
  -- ---- RLS policies on private.*: api_owner_read (6, always) and etl_all (9, only when the optional etl role exists) ----
  union all select 'policy: total on private (6; 15 when etl role exists)', (select count(*) from pg_policies where schemaname = 'private')::text,
         (select case when exists (select 1 from pg_roles where rolname = 'etl') then '15' else '6' end)
  union all select 'policy: names other than api_owner_read / etl_all (0)',
         (select count(*) from pg_policies where schemaname = 'private' and policyname not in ('api_owner_read','etl_all'))::text, '0'
  union all select 'policy: api_owner_read count (6)', (select count(*) from pg_policies where schemaname = 'private' and policyname = 'api_owner_read')::text, '6'
  union all select 'policy: api_owner_read tables',
         (select coalesce(string_agg(tablename::text, ',' order by tablename), '') from pg_policies where schemaname = 'private' and policyname = 'api_owner_read'),
         'app_config,business_hours,data_sources,menu_items,restaurants,schedule_changes'
  union all select 'policy: api_owner_read shape (permissive / role / cmd / using / with check)',
         (select coalesce(string_agg(distinct permissive || '/' || roles::text || '/' || cmd || '/' || coalesce(qual, 'null') || '/' || coalesce(with_check, 'null'), ' ; '), '')
            from pg_policies where schemaname = 'private' and policyname = 'api_owner_read'),
         'PERMISSIVE/{api_owner}/SELECT/true/null'
  union all select 'policy: etl_all count (9 if etl role exists, else 0)', (select count(*) from pg_policies where schemaname = 'private' and policyname = 'etl_all')::text,
         (select case when exists (select 1 from pg_roles where rolname = 'etl') then '9' else '0' end)
  union all select 'policy: etl_all tables',
         (select coalesce(string_agg(tablename::text, ',' order by tablename), '') from pg_policies where schemaname = 'private' and policyname = 'etl_all'),
         (select case when exists (select 1 from pg_roles where rolname = 'etl')
                      then 'admin_notes,app_config,business_hours,data_sources,etl_runs,menu_items,restaurants,schedule_changes,tag_ref' else '' end)
  union all select 'policy: etl_all shape (permissive / role / cmd / using / with check)',
         (select coalesce(string_agg(distinct permissive || '/' || roles::text || '/' || cmd || '/' || coalesce(qual, 'null') || '/' || coalesce(with_check, 'null'), ' ; '), '')
            from pg_policies where schemaname = 'private' and policyname = 'etl_all'),
         (select case when exists (select 1 from pg_roles where rolname = 'etl') then 'PERMISSIVE/{etl}/ALL/true/true' else '' end)
  -- ---- etl role: least privilege (only checked when the role exists) ----
  union all select 'etl role: not superuser / createrole / createdb / bypassrls / inherit',
         (select case when r.rolname is null then 'n/a (no etl role)'
                      else r.rolsuper::text || '/' || r.rolcreaterole::text || '/' || r.rolcreatedb::text || '/' || r.rolbypassrls::text || '/' || r.rolinherit::text end
            from (select 1) x left join pg_roles r on r.rolname = 'etl'),
         (select case when exists (select 1 from pg_roles where rolname = 'etl') then 'false/false/false/false/false' else 'n/a (no etl role)' end)
  union all select 'etl role: table privileges on private.* (S=select I=insert U=update D=delete; others must be absent)',
         (select case when not exists (select 1 from pg_roles where rolname = 'etl') then 'n/a (no etl role)' else
            (select string_agg(c.relname || '=' ||
                     case when has_table_privilege('etl', c.oid, 'select') then 'S' else '' end ||
                     case when has_table_privilege('etl', c.oid, 'insert') then 'I' else '' end ||
                     case when has_table_privilege('etl', c.oid, 'update') then 'U' else '' end ||
                     case when has_table_privilege('etl', c.oid, 'delete') then 'D' else '' end ||
                     case when has_table_privilege('etl', c.oid, 'truncate') then 'T' else '' end ||
                     case when has_table_privilege('etl', c.oid, 'references') then 'R' else '' end ||
                     case when has_table_privilege('etl', c.oid, 'trigger') then 'G' else '' end, ' ' order by c.relname)
               from pg_class c where c.relnamespace = 'private'::regnamespace and c.relkind = 'r') end),
         (select case when exists (select 1 from pg_roles where rolname = 'etl')
                      then 'admin_notes=SIU app_config=S business_hours=SIUD change_log= data_sources=SIU etl_runs=SIU menu_items=SIU restaurants=SIU schedule_changes=SIU tag_ref=S'
                      else 'n/a (no etl role)' end)
  union all select 'etl role: no privileges on quota / api objects (0)',
         (select case when not exists (select 1 from pg_roles where rolname = 'etl') then 'n/a (no etl role)' else
            (select count(*)::text from pg_class c where c.relnamespace in ('quota'::regnamespace, 'api'::regnamespace) and c.relkind in ('r', 'v')
                and (has_any_column_privilege('etl', c.oid, 'select') or has_table_privilege('etl', c.oid, 'insert') or has_table_privilege('etl', c.oid, 'update') or has_table_privilege('etl', c.oid, 'delete'))) end),
         (select case when exists (select 1 from pg_roles where rolname = 'etl') then '0' else 'n/a (no etl role)' end)
  union all select 'etl role: executable private functions (bh_start only)',
         (select case when not exists (select 1 from pg_roles where rolname = 'etl') then 'n/a (no etl role)' else
            coalesce((select string_agg(p.proname::text, ',' order by p.proname) from pg_proc p where p.pronamespace = 'private'::regnamespace and has_function_privilege('etl', p.oid, 'execute')), '') end),
         (select case when exists (select 1 from pg_roles where rolname = 'etl') then 'bh_start' else 'n/a (no etl role)' end)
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
         'restaurant_id,code,name,address,phone,store_types,cuisines,operation_confirmed_at,hours_confirmed_at,hours_is_stale,hours_all_days_known,schedule_alert,hours_note,source_id,completeness,data_updated_at,min_spend_twd,min_spend_basis,surcharge_per_person_twd,cost_complete,dining_note,hours_source_id'
  union all select 'columns v_menu_items', (select list from cols where relname = 'v_menu_items'),
         'item_id,code,restaurant_id,name,description,price_twd,price_confirmed_at,price_is_stale,role,is_meal,vegetarian,dish_kinds,source_id,price_mode,weight_unit_g,price_evidence,price_status,avail_weekdays,avail_from,avail_until,avail_note'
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
