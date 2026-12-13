-- ============================================================================
-- 【選用，不在主 migration 順序內】ETL 專用資料庫角色（architecture 4.5：優先使用 ETL 專用角色）
-- 在「正式匯入功能」啟用前不需要執行。這個檔案只建立不能登入的角色與最小權限；
-- 登入密碼由管理者本機另行設定（請勿寫進任何檔案或 Git）：  alter role etl login password '<自行產生的強密碼>';
-- 角色只存在於資料庫；連線字串只放在本機 etl/.env（已被 .gitignore 排除）。
-- ============================================================================
begin;
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'etl') then
    create role etl nologin noinherit nobypassrls;
  end if;
end $$;

grant usage on schema private to etl;
grant select, insert, update on private.restaurants, private.menu_items, private.business_hours,
                                private.schedule_changes, private.data_sources to etl;
grant select, insert, update on private.admin_notes to etl;              -- 店家內部備註（Excel「內部備註」欄）
grant delete on private.business_hours to etl;                          -- 僅供「整天時段重寫」：同一天的時段有變動時先刪後建（trigger 會記錄 change_log）
grant select on private.tag_ref, private.app_config to etl;
grant execute on function private.bh_start(time) to etl;                -- 營業時間重疊檢查 trigger 以呼叫者身分執行時需要（trigger 函式本身不需要授權）
grant insert, update, select on private.etl_runs to etl;
-- ETL 只有 business_hours 的 DELETE（整天時段重寫用）；其他表沒有刪除權限（Excel 的列被刪除不會使資料庫刪除資料，下架一律設 lifecycle=disabled）；也不需要 change_log 的直接寫入權（trigger 代寫）。
-- etl 若需要讀取私人備註：預設不授權。

do $$
declare t text;
begin
  foreach t in array array['restaurants', 'menu_items', 'business_hours', 'schedule_changes', 'data_sources', 'admin_notes', 'tag_ref', 'app_config', 'etl_runs'] loop
    execute 'drop policy if exists etl_all on private.' || quote_ident(t);
    execute 'create policy etl_all on private.' || quote_ident(t) || ' for all to etl using (true) with check (true)';
  end loop;
end $$;
commit;
