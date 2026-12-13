-- ============================================================================
-- 測試夾具：還原「PoC-2 已驗證狀態」（假資料 T001～T007，與 PoC 第 3、5、6 步相同的 SQL）。
-- 只用於本機 PGlite 測試「PoC → 正式 migration」的升級路徑；不得在真實 Supabase 執行。
-- ============================================================================
create schema if not exists private; create schema if not exists api; create schema if not exists quota;
do $$ begin if not exists (select 1 from pg_roles where rolname='api_owner') then create role api_owner nologin noinherit nobypassrls; end if; end $$;
grant api_owner to postgres;

-- ===== PoC 第 3 步 =====
-- ========== 資料表（private schema：內部資料）==========
create table if not exists private.data_sources (
  source_id     uuid primary key default gen_random_uuid(),
  code          text not null unique,
  source_type   text not null,
  public_label  text not null,
  reference     text,
  retrieved_on  date,
  internal_note text
);

create table if not exists private.restaurants (
  restaurant_id          uuid primary key default gen_random_uuid(),
  code                   text not null unique,
  name                   text not null,
  address                text not null,
  phone                  text,
  lifecycle              text not null default 'pending'
                         check (lifecycle in ('active','pending','disabled')),
  operation_confirmed_at date,
  hours_confirmed_at     date,
  schedule_alert         text,
  hours_note             text,
  store_types            text[] not null default '{}',
  cuisines               text[] not null default '{}',
  source_id              uuid references private.data_sources(source_id),
  updated_at             timestamptz not null default now(),
  updated_via            text not null default 'dashboard'
);

create table if not exists private.menu_items (
  item_id            uuid primary key default gen_random_uuid(),
  code               text not null unique,
  restaurant_id      uuid not null references private.restaurants(restaurant_id),
  name               text not null,
  description        text,
  price_twd          integer check (price_twd is null or price_twd > 0),
  price_confirmed_at date,
  role               text not null default 'main'
                     check (role in ('main','drink','side','dessert','set_meal','other')),
  is_meal            text not null default 'unknown'
                     check (is_meal in ('yes','no','unknown')),
  vegetarian         text not null default 'unknown'
                     check (vegetarian in ('yes','no','unknown')),
  dish_kinds         text[] not null default '{}',
  is_active          boolean not null default true,
  source_id          uuid references private.data_sources(source_id)
);

create table if not exists private.business_hours (
  hours_id      uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references private.restaurants(restaurant_id),
  weekday       smallint not null check (weekday between 1 and 7),
  day_status    text not null check (day_status in ('open','closed','unknown')),
  open_time     time,
  close_time    time,
  is_24h        boolean not null default false,
  unique (restaurant_id, weekday),
  check (day_status <> 'open' or is_24h or (open_time is not null and close_time is not null))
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

-- ========== 額度計數表（quota schema）==========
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

-- ========== 假資料 ==========
insert into private.app_config (key, value) values ('stale_days', '180')
on conflict (key) do nothing;

-- 5 個資料來源：S1 為公開店家使用；S2～S5 只被「不公開」的店家引用（誘餌）
insert into private.data_sources (code, source_type, public_label, retrieved_on, internal_note)
select v.code, '現場抄錄', v.label, t.today - 10, 'SECRET_INTERNAL_SOURCE_NOTE_' || v.code
from (values
  ('S1', 'TEST-公開來源：現場菜單抄錄'),
  ('S2', 'DECOY_SOURCE_ONLY_USED_BY_HIDDEN_STORE_S2'),
  ('S3', 'DECOY_SOURCE_ONLY_USED_BY_HIDDEN_STORE_S3'),
  ('S4', 'DECOY_SOURCE_ONLY_USED_BY_PENDING_STORE_S4'),
  ('S5', 'DECOY_SOURCE_ONLY_USED_BY_DISABLED_STORE_S5')
) as v(code, label)
cross join (select (now() at time zone 'Asia/Taipei')::date as today) t
on conflict (code) do nothing;

-- 7 間假店家（op_age／hr_age＝營運與營業時間確認日期距今天數）
insert into private.restaurants
  (code, name, address, phone, lifecycle, operation_confirmed_at, hours_confirmed_at,
   store_types, cuisines, source_id)
select v.code, v.name, v.address, '00-0000-0000', v.lifecycle,
       t.today - v.op_age, t.today - v.hr_age,
       v.store_types, v.cuisines, s.source_id
from (values
  ('T001', 'TEST-完整麵店',       'TEST-虛構地址 1 號', 'active',   10,  10, array['正餐'], array['台式'], 'S1'),
  ('T002', 'TEST-基本有效飯館',   'TEST-虛構地址 2 號', 'active',   10,  10, array['正餐'], array['台式'], 'S1'),
  ('T003', 'TEST-營運過期店',     'TEST-虛構地址 3 號', 'active',  200,  10, array['正餐'], array['中式'], 'S2'),
  ('T004', 'TEST-價格過期店',     'TEST-虛構地址 4 號', 'active',   10,  10, array['小吃'], array['台式'], 'S3'),
  ('T005', 'TEST-待確認店',       'TEST-虛構地址 5 號', 'pending',  10,  10, array['飲料'], array['其他'], 'S4'),
  ('T006', 'TEST-已停用店',       'TEST-虛構地址 6 號', 'disabled', 10,  10, array['甜點'], array['日式'], 'S5'),
  ('T007', 'TEST-營業時間過期店', 'TEST-虛構地址 7 號', 'active',   10, 200, array['正餐'], array['韓式'], 'S1')
) as v(code, name, address, lifecycle, op_age, hr_age, store_types, cuisines, src)
join private.data_sources s on s.code = v.src
cross join (select (now() at time zone 'Asia/Taipei')::date as today) t
on conflict (code) do nothing;

-- 11 道假餐點（age＝價格確認距今天數；價格為空＝未確認）
insert into private.menu_items
  (code, restaurant_id, name, price_twd, price_confirmed_at, role, is_meal, vegetarian, dish_kinds, source_id)
select v.code, r.restaurant_id, v.name, v.price,
       case when v.price is null then null else t.today - v.age end,
       v.role, v.is_meal, v.veg, v.kinds, r.source_id
from (values
  ('T001-M01', 'T001', 'TEST-招牌乾麵',       80,   10, 'main',   'yes',     'no',      array['麵類']),
  ('T001-M02', 'T001', 'TEST-素食湯麵',       70,   10, 'main',   'yes',     'yes',     array['麵類']),
  ('T001-M03', 'T001', 'TEST-紅茶',           25,   10, 'drink',  'no',      'yes',     array['飲料']),
  ('T002-M01', 'T002', 'TEST-雞腿飯',         95,   10, 'main',   'yes',     'no',      array['飯類']),
  ('T002-M02', 'T002', 'TEST-燙青菜',         40,   10, 'side',   'unknown', 'yes',     array['其他']),
  ('T003-M01', 'T003', 'TEST-營運過期店餐點', 60,   10, 'main',   'yes',     'no',      array['飯類']),
  ('T004-M01', 'T004', 'TEST-過期價格餐點',   60,  200, 'main',   'yes',     'no',      array['炸物']),
  ('T004-M02', 'T004', 'TEST-價格未確認餐點', null, 10, 'main',   'yes',     'unknown', array['炸物']),
  ('T005-M01', 'T005', 'TEST-待確認店餐點',   60,   10, 'drink',  'no',      'yes',     array['飲料']),
  ('T006-M01', 'T006', 'TEST-已停用店餐點',   60,   10, 'dessert','no',      'yes',     array['甜點']),
  ('T007-M01', 'T007', 'TEST-時間過期餐點',   75,   10, 'main',   'yes',     'no',      array['飯類'])
) as v(code, rcode, name, price, age, role, is_meal, veg, kinds)
join private.restaurants r on r.code = v.rcode
cross join (select (now() at time zone 'Asia/Taipei')::date as today) t
on conflict (code) do nothing;

-- 營業時間：每間店 7 天
--  T001、T007：週一～六 11:00–20:00，週日固定公休
--  T002：週一～五 10:00–19:00，週六、週日「未確認」
--  其他：週一～五 10:00–19:00，週六、週日公休
insert into private.business_hours (restaurant_id, weekday, day_status, open_time, close_time)
select x.restaurant_id, x.d, x.status,
       case when x.status = 'open' then x.o end,
       case when x.status = 'open' then x.c end
from (
  select r.restaurant_id, d,
         case when r.code in ('T001','T007') then (case when d <= 6 then 'open' else 'closed' end)
              when r.code = 'T002'           then (case when d <= 5 then 'open' else 'unknown' end)
              else                                (case when d <= 5 then 'open' else 'closed' end) end as status,
         case when r.code in ('T001','T007') then time '11:00' else time '10:00' end as o,
         case when r.code in ('T001','T007') then time '20:00' else time '19:00' end as c
  from private.restaurants r
  cross join generate_series(1, 7) as d
  where r.code like 'T00%'
) x
on conflict (restaurant_id, weekday) do nothing;

-- 內部備註與私人聯絡資訊（誘餌字串，全部是假的）
insert into private.admin_notes (restaurant_id, note, private_contact)
select restaurant_id, 'SECRET_NOTE_DO_NOT_LEAK_' || code, 'FAKE_CONTACT_DO_NOT_LEAK_' || code
from private.restaurants
on conflict (restaurant_id) do nothing;

-- ========== 驗證 ==========
select 'count' as kind, 'private.restaurants' as item, count(*)::text as value from private.restaurants
union all select 'count', 'private.menu_items',     count(*)::text from private.menu_items
union all select 'count', 'private.business_hours', count(*)::text from private.business_hours
union all select 'count', 'private.data_sources',   count(*)::text from private.data_sources
union all select 'count', 'private.admin_notes',    count(*)::text from private.admin_notes
union all select 'count', 'private.app_config',     count(*)::text from private.app_config
union all select 'count', 'quota.ai_rate_window',   count(*)::text from quota.ai_rate_window
union all select 'count', 'quota.ai_quota_daily',   count(*)::text from quota.ai_quota_daily
union all select 'anon_can', 'select private.restaurants',
       has_table_privilege('anon', 'private.restaurants', 'select')::text
union all select 'anon_can', 'usage schema private',
       has_schema_privilege('anon', 'private', 'usage')::text
union all select 'anon_can', 'select quota.ai_quota_daily',
       has_table_privilege('anon', 'quota.ai_quota_daily', 'select')::text
order by 1, 2;

-- ===== PoC 第 5 步 =====
-- ===== 1. 撤銷 anon／authenticated 對 private、quota 的所有權限 =====
revoke all on schema private from public, anon, authenticated;
revoke all on schema quota   from public, anon, authenticated;
revoke all on all tables in schema private from public, anon, authenticated;
revoke all on all tables in schema quota   from public, anon, authenticated;

-- 之後新建的物件也不要自動授權（api、private、quota 三個 schema）
alter default privileges for role postgres in schema private revoke all on tables from anon, authenticated;
alter default privileges for role postgres in schema quota   revoke all on tables from anon, authenticated;
alter default privileges for role postgres in schema api     revoke all on tables from anon, authenticated;

-- ===== 2. 對 private、quota 的所有資料表啟用 RLS =====
alter table private.data_sources   enable row level security;
alter table private.restaurants    enable row level security;
alter table private.menu_items     enable row level security;
alter table private.business_hours enable row level security;
alter table private.admin_notes    enable row level security;
alter table private.app_config     enable row level security;
alter table quota.ai_rate_window   enable row level security;
alter table quota.ai_quota_daily   enable row level security;

-- ===== 3. api_owner：schema 權限 =====
grant usage on schema private to api_owner;
grant usage, create on schema api to api_owner;   -- 讓它能在 api 建立 views 並成為擁有者

-- ===== 4. api_owner：只授予「必要欄位」的 SELECT =====
-- restaurants：不含 updated_via
grant select (restaurant_id, code, name, address, phone, lifecycle,
              operation_confirmed_at, hours_confirmed_at, schedule_alert, hours_note,
              store_types, cuisines, source_id, updated_at)
  on private.restaurants to api_owner;

grant select (item_id, code, restaurant_id, name, description, price_twd, price_confirmed_at,
              role, is_meal, vegetarian, dish_kinds, is_active, source_id)
  on private.menu_items to api_owner;

grant select (restaurant_id, weekday, day_status, open_time, close_time, is_24h)
  on private.business_hours to api_owner;

-- data_sources：不含 internal_note、reference
grant select (source_id, source_type, public_label, retrieved_on)
  on private.data_sources to api_owner;

grant select (key, value) on private.app_config to api_owner;

-- admin_notes 與 quota 兩張表：不授予 api_owner 任何權限

-- ===== 5. RLS 政策：只開放給 api_owner 讀取 =====
drop policy if exists api_owner_read on private.restaurants;
create policy api_owner_read on private.restaurants    for select to api_owner using (true);
drop policy if exists api_owner_read on private.menu_items;
create policy api_owner_read on private.menu_items     for select to api_owner using (true);
drop policy if exists api_owner_read on private.business_hours;
create policy api_owner_read on private.business_hours for select to api_owner using (true);
drop policy if exists api_owner_read on private.data_sources;
create policy api_owner_read on private.data_sources   for select to api_owner using (true);
drop policy if exists api_owner_read on private.app_config;
create policy api_owner_read on private.app_config     for select to api_owner using (true);


-- ===== PoC 第 6 步 =====
begin;

-- ===== 0. 補 2 道測試餐點（以管理者身分，只用假資料）=====
insert into private.menu_items
  (code, restaurant_id, name, price_twd, price_confirmed_at, role, is_meal, vegetarian, dish_kinds, source_id)
select v.code, r.restaurant_id, v.name, v.price,
       case when v.price is null then null
            else (now() at time zone 'Asia/Taipei')::date - v.age end,
       'main', 'yes', 'no', array['飯類'], r.source_id
from (values
  ('T001-M04', 'T001', 'TEST-過期價格套餐',      90,   200),
  ('T002-M03', 'T002', 'TEST-價格未確認餐點B', null, null)
) as v(code, rcode, name, price, age)
join private.restaurants r on r.code = v.rcode
on conflict (code) do nothing;

-- ===== 1. 切換為 api_owner，之後建立的 views 擁有者就是 api_owner =====
set local role api_owner;

-- v_restaurants：可見性與新鮮度判斷都在這裡
create or replace view api.v_restaurants as
with cfg as (
  select (select value::int from private.app_config where key = 'stale_days') as stale_days,
         (now() at time zone 'Asia/Taipei')::date as today
)
select r.restaurant_id, r.code, r.name, r.address, r.phone,
       r.store_types, r.cuisines,
       r.operation_confirmed_at, r.hours_confirmed_at,
       (r.hours_confirmed_at is null or c.today - r.hours_confirmed_at > c.stale_days) as hours_is_stale,
       (h.known_days = 7) as hours_all_days_known,
       r.schedule_alert, r.hours_note, r.source_id,
       case when h.known_days = 7
                 and r.hours_confirmed_at is not null
                 and c.today - r.hours_confirmed_at <= c.stale_days
            then 'complete' else 'basic_valid' end as completeness,
       r.updated_at as data_updated_at
from private.restaurants r
cross join cfg c
left join lateral (
  select count(distinct bh.weekday) filter (where bh.day_status in ('open', 'closed')) as known_days
  from private.business_hours bh
  where bh.restaurant_id = r.restaurant_id
) h on true
where r.lifecycle = 'active'
  and nullif(btrim(r.name), '') is not null
  and nullif(btrim(r.address), '') is not null
  and cardinality(r.store_types) > 0
  and r.source_id is not null
  and r.operation_confirmed_at is not null
  and c.today - r.operation_confirmed_at <= c.stale_days
  and exists (
    select 1 from private.menu_items m
    where m.restaurant_id = r.restaurant_id
      and m.is_active
      and m.price_twd is not null
      and m.price_confirmed_at is not null
      and c.today - m.price_confirmed_at <= c.stale_days
  );

-- v_menu_items：只含公開店家的上架餐點；過期價格仍顯示並標示
create or replace view api.v_menu_items as
with cfg as (
  select (select value::int from private.app_config where key = 'stale_days') as stale_days,
         (now() at time zone 'Asia/Taipei')::date as today
)
select m.item_id, m.code, m.restaurant_id, m.name, m.description,
       m.price_twd, m.price_confirmed_at,
       (m.price_twd is not null
        and (m.price_confirmed_at is null or c.today - m.price_confirmed_at > c.stale_days)) as price_is_stale,
       m.role, m.is_meal, m.vegetarian, m.dish_kinds, m.source_id
from private.menu_items m
join api.v_restaurants r on r.restaurant_id = m.restaurant_id
cross join cfg c
where m.is_active;

-- v_business_hours：只含公開店家
create or replace view api.v_business_hours as
select b.restaurant_id, b.weekday, b.day_status, b.open_time, b.close_time, b.is_24h
from private.business_hours b
join api.v_restaurants r on r.restaurant_id = b.restaurant_id;

-- v_sources_public：只含被「公開店家」或其「公開餐點」引用的來源，且只有 4 個欄位
create or replace view api.v_sources_public as
select s.source_id, s.source_type, s.public_label, s.retrieved_on
from private.data_sources s
where exists (select 1 from api.v_restaurants r where r.source_id = s.source_id)
   or exists (select 1 from api.v_menu_items  m where m.source_id = s.source_id);

-- v_site_meta
create or replace view api.v_site_meta as
select (select max(data_updated_at) from api.v_restaurants) as data_updated_at,
       (select value::int from private.app_config where key = 'stale_days') as stale_days;

-- ===== 2. 授權：由擁有者（api_owner）授予 anon 唯讀 =====
grant select on api.v_restaurants, api.v_menu_items, api.v_business_hours,
               api.v_sources_public, api.v_site_meta to anon;

-- ===== 3. 切回管理者，授予 anon 使用 api schema =====
reset role;
grant usage on schema api to anon;

commit;

