-- ============================================================================
-- 志學食光｜正式資料庫 migration 2/5：資料表
-- 以 PoC-2 的資料表為基礎，補上：同一天多段營業時間（period_no）、臨時異動（schedule_changes）、
-- 分類清單（tag_ref）、ETL 與更新紀錄（etl_runs、change_log）、餐點辣度與主要食材（選填，不公開）。
-- 可重複執行：全新資料庫會建立完整結構；已有 PoC 資料表的資料庫會以 add column／重建限制條件方式升級，不刪資料。
-- ============================================================================
begin;

-- ===== 基礎表（與 PoC 相同；全新資料庫才會真的建立）=====
create table if not exists private.data_sources (
  source_id     uuid primary key default gen_random_uuid(),
  code          text not null unique,
  source_type   text not null,
  public_label  text not null,          -- 可公開顯示給學生
  reference     text,                   -- 連結或說明（不公開）
  retrieved_on  date,                   -- 取得日期（可公開）
  internal_note text                    -- 不公開
);

create table if not exists private.restaurants (
  restaurant_id          uuid primary key default gen_random_uuid(),
  code                   text not null unique,       -- 穩定編號，例如 R001
  name                   text not null,
  address                text not null,
  phone                  text,                       -- 公開營業電話（選填）；私人聯絡資訊只能放 admin_notes
  lifecycle              text not null default 'pending'
                         check (lifecycle in ('active','pending','disabled')),
  operation_confirmed_at date,                       -- 營運狀態確認日期
  hours_confirmed_at     date,                       -- 營業時間確認日期
  schedule_alert         text,                       -- 已知臨時異動（不含日期的即時提醒）
  hours_note             text,                       -- 寒暑假、國定假日等文字備註
  store_types            text[] not null default '{}',
  cuisines               text[] not null default '{}',
  source_id              uuid references private.data_sources(source_id),
  updated_at             timestamptz not null default now(),
  updated_via            text not null default 'dashboard'
);

create table if not exists private.menu_items (
  item_id            uuid primary key default gen_random_uuid(),
  code               text not null unique,           -- 例如 R001-M001
  restaurant_id      uuid not null references private.restaurants(restaurant_id),
  name               text not null,
  description        text,
  price_twd          integer check (price_twd is null or price_twd > 0),   -- 空值＝價格未確認
  price_confirmed_at date,                                                  -- 價格確認日期
  role               text not null default 'main'
                     check (role in ('main','drink','side','dessert','set_meal','other')),
  is_meal            text not null default 'unknown' check (is_meal in ('yes','no','unknown')),
  vegetarian         text not null default 'unknown' check (vegetarian in ('yes','no','unknown')),
  dish_kinds         text[] not null default '{}',
  is_active          boolean not null default true,
  source_id          uuid references private.data_sources(source_id)
);

create table if not exists private.business_hours (
  hours_id      uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references private.restaurants(restaurant_id),
  weekday       smallint not null check (weekday between 1 and 7),   -- ISO：1＝星期一 … 7＝星期日
  day_status    text not null check (day_status in ('open','closed','unknown')),
  open_time     time,
  close_time    time,
  is_24h        boolean not null default false
);

create table if not exists private.admin_notes (
  note_id         uuid primary key default gen_random_uuid(),
  restaurant_id   uuid not null unique references private.restaurants(restaurant_id),
  note            text,
  private_contact text
);

create table if not exists private.app_config (
  key   text primary key,
  value text not null
);

create table if not exists quota.ai_rate_window (
  bucket       text not null,
  window_start timestamptz not null,
  calls        integer not null default 0,
  primary key (bucket, window_start)
);
create table if not exists quota.ai_quota_daily (
  day   date primary key,
  calls integer not null default 0
);

-- ===== 本次新增或擴充 =====

-- 餐點：辣度與主要食材（選填，不進公開 view）、更新紀錄欄位
alter table private.menu_items
  add column if not exists spicy_level      smallint check (spicy_level is null or spicy_level between 0 and 5),
  add column if not exists main_ingredients text,
  add column if not exists etl_row_hash     text,
  add column if not exists updated_at       timestamptz not null default now(),
  add column if not exists updated_via      text not null default 'dashboard';

alter table private.restaurants
  add column if not exists etl_row_hash text;

alter table private.data_sources
  add column if not exists etl_row_hash text;   -- ETL 內容雜湊（偵測 Dashboard 手動修改；不公開）

-- 營業時間：同一天可有多段（period_no）；跨午夜以「結束 ≤ 開始」表示
alter table private.business_hours
  add column if not exists period_no    smallint not null default 1,
  add column if not exists etl_row_hash text,
  add column if not exists updated_at   timestamptz not null default now(),
  add column if not exists updated_via  text not null default 'dashboard';

-- 移除 PoC 的 (restaurant_id, weekday) 唯一限制（它使同一天只能有一段）
do $$
declare c record;
begin
  for c in
    select con.conname
    from pg_constraint con
    where con.conrelid = 'private.business_hours'::regclass and con.contype = 'u'
      and (select array_agg(a.attname::text order by a.attname::text)
           from pg_attribute a where a.attrelid = con.conrelid and a.attnum = any (con.conkey))
          = array['restaurant_id', 'weekday']
  loop
    execute 'alter table private.business_hours drop constraint ' || quote_ident(c.conname::text);
  end loop;
end
$$;

alter table private.business_hours drop constraint if exists bh_period_unique;
alter table private.business_hours add constraint bh_period_unique unique (restaurant_id, weekday, period_no);

alter table private.business_hours drop constraint if exists bh_period_no_range;
alter table private.business_hours add constraint bh_period_no_range check (period_no between 1 and 6);

-- 營業＝24 小時（不填時間）或 有開始與結束且不相同；公休／未確認＝不得有時間
alter table private.business_hours drop constraint if exists bh_status_times;
alter table private.business_hours add constraint bh_status_times check (
  (day_status = 'open' and (
      (is_24h and open_time is null and close_time is null)
   or (not is_24h and open_time is not null and close_time is not null and open_time <> close_time)))
  or (day_status <> 'open' and not is_24h and open_time is null and close_time is null and period_no = 1)
);

create index if not exists bh_restaurant_weekday_idx on private.business_hours (restaurant_id, weekday);

-- 臨時營業異動（有日期區間的文字提醒；不建立特殊公休「日曆」，仍遵守 D7-11：只提供文字與有效期間）。
-- 生效期間內，v_restaurants.schedule_alert 會有值，營業狀態依 D7-12 一律為「營業時間未確認」。
create table if not exists private.schedule_changes (
  change_id    uuid primary key default gen_random_uuid(),
  code         text not null unique,                        -- 例如 R001-C001（供 ETL 冪等更新）
  restaurant_id uuid not null references private.restaurants(restaurant_id),
  start_date   date not null,
  end_date     date,                                        -- 空白＝尚未確定結束日
  note         text not null check (btrim(note) <> ''),
  etl_row_hash text,
  updated_at   timestamptz not null default now(),
  updated_via  text not null default 'dashboard',
  check (end_date is null or end_date >= start_date)
);
create index if not exists sc_restaurant_idx on private.schedule_changes (restaurant_id);

-- 分類清單（取代寫死的 CHECK；新增分類只要新增一列，不必改 schema）
create table if not exists private.tag_ref (
  kind       text not null check (kind in ('store_type','cuisine','dish_kind','source_type')),
  name       text not null check (btrim(name) <> ''),
  sort_order integer not null default 0,
  primary key (kind, name)
);

-- ETL 執行紀錄與更新紀錄（Excel 匯入與管理介面同步機制用，見 architecture 4.6）
create table if not exists private.etl_runs (
  run_id      uuid primary key default gen_random_uuid(),
  started_at  timestamptz not null default now(),
  finished_at timestamptz,
  file_name   text,
  file_hash   text,
  mode        text not null check (mode in ('dry_run','import')),
  status      text not null default 'running' check (status in ('running','succeeded','failed','aborted')),
  counts      jsonb not null default '{}'::jsonb
);

create table if not exists private.change_log (
  log_id     bigint generated always as identity primary key,
  changed_at timestamptz not null default now(),
  table_name text not null,
  record_id  text not null,
  row_code   text,
  op         text not null check (op in ('INSERT','UPDATE','DELETE')),
  via        text not null,
  changes    jsonb not null default '{}'::jsonb
);
create index if not exists change_log_table_idx on private.change_log (table_name, changed_at desc);

-- ===== 種子資料（設定與分類清單；不含任何店家資料）=====
insert into private.app_config (key, value) values ('stale_days', '180') on conflict (key) do nothing;

insert into private.tag_ref (kind, name, sort_order) values
  ('store_type','早餐',1), ('store_type','正餐',2), ('store_type','飲料',3), ('store_type','甜點',4), ('store_type','小吃',5),
  ('cuisine','台式',1), ('cuisine','中式',2), ('cuisine','日式',3), ('cuisine','韓式',4), ('cuisine','泰式',5),
  ('cuisine','越式',6), ('cuisine','西式',7), ('cuisine','其他',8),
  ('dish_kind','飯類',1), ('dish_kind','麵類',2), ('dish_kind','水餃',3), ('dish_kind','火鍋',4), ('dish_kind','漢堡',5),
  ('dish_kind','吐司',6), ('dish_kind','炸物',7), ('dish_kind','滷味',8), ('dish_kind','湯品',9), ('dish_kind','飲料',10),
  ('dish_kind','甜點',11), ('dish_kind','其他',12),
  ('source_type','現場抄錄',1), ('source_type','店家提供',2), ('source_type','官方網站',3), ('source_type','社群平台',4),
  ('source_type','電話確認',5), ('source_type','其他',6)
on conflict (kind, name) do nothing;

commit;
