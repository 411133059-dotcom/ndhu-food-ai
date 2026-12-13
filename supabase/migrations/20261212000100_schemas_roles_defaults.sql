-- ============================================================================
-- 志學食光｜正式資料庫 migration 1/5：schema、api_owner 角色、預設權限
-- 沿用 PoC-2 已驗證的權限架構（PoC 第 3、5 步與第 10c 步），不重新設計。
-- 可重複執行（idempotent）。不含任何密碼或金鑰。
-- ============================================================================
begin;

-- 三個 schema：private＝內部資料表（匿名完全不可存取）、api＝公開 views、quota＝額度計數（預留）
create schema if not exists private;
create schema if not exists api;
create schema if not exists quota;

-- api_owner：不能登入、不繼承其他角色權限、不繞過 RLS；只擁有 api views
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'api_owner') then
    create role api_owner nologin noinherit nobypassrls;
  end if;
end
$$;

-- 讓執行 migration 的管理者角色（Supabase 為 postgres）能 set role api_owner，以便以 api_owner 身分建立 views
do $$
begin
  execute 'grant api_owner to ' || quote_ident(current_user);
exception when others then
  -- 已是成員或平台不允許時略過；若真的缺少成員資格，migration 5 的 set role api_owner 會明確報錯。
  -- 本檔刻意不使用 RAISE 與 % 佔位符。
  null;
end
$$;

-- PoC 第 10c 步（方案 A）：新建的函式／型別不自動授權給 PUBLIC。只影響 postgres 與 api_owner 之後建立的物件，
-- 不動 public schema 的平台預設權限，也不動任何既有物件。
alter default privileges for role postgres revoke execute on functions from public;
alter default privileges for role postgres revoke usage on types from public;
alter default privileges for role api_owner revoke execute on functions from public;
alter default privileges for role api_owner revoke usage on types from public;

-- PoC 第 5 步：private、quota、api 之後新建的資料表不自動授權給 anon／authenticated
alter default privileges for role postgres in schema private revoke all on tables from anon, authenticated;
alter default privileges for role postgres in schema quota   revoke all on tables from anon, authenticated;
alter default privileges for role postgres in schema api     revoke all on tables from anon, authenticated;

commit;
