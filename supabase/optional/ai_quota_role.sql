-- ============================================================================
-- 【選用，AI 功能啟用前才需要】Edge Function 額度計數專用角色 ai_quota_worker（docs/architecture.md 12.3）
-- 只能操作 quota schema 的兩張計數表；對 private、api 沒有任何權限；不是超級使用者、不繞過 RLS。
-- 登入密碼由管理者另行設定（請勿寫進任何檔案或 Git）：  alter role ai_quota_worker login password '<英數字強密碼>';
-- 連線字串（Session pooler，使用者 ai_quota_worker.<專案ref>）只放 Edge Function 的 Secret QUOTA_DB_URL。
-- 可重複執行。
-- ============================================================================
begin;

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'ai_quota_worker') then
    create role ai_quota_worker nologin noinherit nobypassrls;
  end if;
end
$$;

grant usage on schema quota to ai_quota_worker;
grant select, insert, update, delete on quota.ai_rate_window, quota.ai_quota_daily to ai_quota_worker;

-- quota 的資料表已啟用 RLS 且原本沒有任何政策；只對這個角色開放
do $$
declare t text;
begin
  foreach t in array array['ai_rate_window', 'ai_quota_daily'] loop
    execute 'drop policy if exists ai_quota_worker_all on quota.' || quote_ident(t);
    execute 'create policy ai_quota_worker_all on quota.' || quote_ident(t) || ' for all to ai_quota_worker using (true) with check (true)';
  end loop;
end
$$;

commit;
