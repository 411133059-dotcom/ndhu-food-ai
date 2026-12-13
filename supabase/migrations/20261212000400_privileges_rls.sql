-- ============================================================================
-- 志學食光｜正式資料庫 migration 4/5：權限與 RLS（沿用 PoC-2 已驗證的設計）
--  * anon／authenticated 對 private、quota 完全沒有權限
--  * private、quota 所有資料表一律啟用 RLS
--  * api_owner 只拿到「必要欄位」的 SELECT；內部備註、參考連結、updated_via、etl_row_hash、change_log、etl_runs、tag_ref、admin_notes 一律不給
--  * RLS 政策只開放 api_owner 讀取 6 張表
-- 可重複執行。
-- ============================================================================
begin;

revoke all on schema private from public, anon, authenticated;
revoke all on schema quota   from public, anon, authenticated;
revoke all on all tables    in schema private from public, anon, authenticated;
revoke all on all tables    in schema quota   from public, anon, authenticated;
revoke all on all sequences in schema private from public, anon, authenticated;
revoke all on all sequences in schema quota   from public, anon, authenticated;
revoke all on all functions in schema private from public, anon, authenticated;

-- private、quota 目前與未來（執行本檔時已存在）的所有資料表都啟用 RLS
do $$
declare t record;
begin
  for t in select schemaname, tablename from pg_tables where schemaname in ('private', 'quota') loop
    execute 'alter table ' || quote_ident(t.schemaname::text) || '.' || quote_ident(t.tablename::text) || ' enable row level security';
  end loop;
end
$$;

grant usage on schema private to api_owner;
grant usage, create on schema api to api_owner;

-- 欄位層級的 SELECT：沒有列在這裡的欄位，api_owner 讀不到
grant select (restaurant_id, code, name, address, phone, lifecycle, operation_confirmed_at, hours_confirmed_at,
              schedule_alert, hours_note, store_types, cuisines, source_id, updated_at)
  on private.restaurants to api_owner;
grant select (item_id, code, restaurant_id, name, description, price_twd, price_confirmed_at,
              role, is_meal, vegetarian, dish_kinds, is_active, source_id, updated_at)
  on private.menu_items to api_owner;
grant select (restaurant_id, weekday, day_status, open_time, close_time, is_24h, updated_at)
  on private.business_hours to api_owner;
grant select (restaurant_id, start_date, end_date, note)
  on private.schedule_changes to api_owner;
grant select (source_id, source_type, public_label, retrieved_on)
  on private.data_sources to api_owner;
grant select (key, value) on private.app_config to api_owner;

-- RLS 政策：只讓 api_owner 讀（匿名與登入使用者沒有任何政策＝完全看不到列）
do $$
declare t text;
begin
  foreach t in array array['restaurants', 'menu_items', 'business_hours', 'schedule_changes', 'data_sources', 'app_config'] loop
    execute 'drop policy if exists api_owner_read on private.' || quote_ident(t);
    execute 'create policy api_owner_read on private.' || quote_ident(t) || ' for select to api_owner using (true)';
  end loop;
end
$$;

commit;
