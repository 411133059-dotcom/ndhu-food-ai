-- ============================================================================
-- 志學食光｜正式資料庫 migration 5/5：五個公開 views（api schema）
-- 欄位清單與 PoC-2 已驗證的版本完全相同（不新增、不改名、不改型別），前端資料模型不需改動。
-- 與 PoC 版的差異只在「計算邏輯」：
--   * 未來日期防護：確認日期晚於今天一律視為不可信（店家不公開／營業時間視為過期／價格視為過期）
--   * schedule_alert＝店家的即時提醒 ＋ 目前生效中的臨時異動（schedule_changes，依 Asia/Taipei 今天判斷）
--   * data_updated_at＝店家、餐點、營業時間三者中最新的更新時間
--   * 營業時間可同一天多列（多段營業）；已知天數以「不同星期」計算
-- views 由 api_owner 擁有（不使用 security_invoker）；明確列欄位，不使用 SELECT *。
-- ============================================================================
begin;

set local role api_owner;

-- 後續 migration（例如 6）會在這些 view 的最後追加欄位；若重跑本檔，create or replace 無法減少欄位，
-- 所以先刪除再建立（view 沒有被其他物件依賴；權限在下方重新授予）。
drop view if exists api.v_site_meta, api.v_sources_public, api.v_business_hours, api.v_menu_items, api.v_restaurants;

create or replace view api.v_restaurants as
with cfg as (
  select (select value::int from private.app_config where key = 'stale_days') as stale_days,
         (now() at time zone 'Asia/Taipei')::date as today
)
select r.restaurant_id, r.code, r.name, r.address, r.phone,
       r.store_types, r.cuisines,
       r.operation_confirmed_at, r.hours_confirmed_at,
       (r.hours_confirmed_at is null or r.hours_confirmed_at > c.today or c.today - r.hours_confirmed_at > c.stale_days) as hours_is_stale,
       (h.known_days = 7) as hours_all_days_known,
       nullif(concat_ws('；', nullif(btrim(r.schedule_alert), ''), sc.notes), '') as schedule_alert,
       r.hours_note, r.source_id,
       case when h.known_days = 7
                 and r.hours_confirmed_at is not null
                 and r.hours_confirmed_at <= c.today
                 and c.today - r.hours_confirmed_at <= c.stale_days
            then 'complete' else 'basic_valid' end as completeness,
       greatest(r.updated_at, mu.last_at, h.last_at) as data_updated_at
from private.restaurants r
cross join cfg c
left join lateral (
  select count(distinct bh.weekday) filter (where bh.day_status in ('open', 'closed')) as known_days,
         max(bh.updated_at) as last_at
  from private.business_hours bh
  where bh.restaurant_id = r.restaurant_id
) h on true
left join lateral (
  select string_agg(s.note, '；' order by s.start_date, s.note) as notes
  from private.schedule_changes s
  where s.restaurant_id = r.restaurant_id
    and s.start_date <= c.today
    and (s.end_date is null or s.end_date >= c.today)
) sc on true
left join lateral (
  select max(m.updated_at) as last_at
  from private.menu_items m
  where m.restaurant_id = r.restaurant_id and m.is_active
) mu on true
where r.lifecycle = 'active'
  and nullif(btrim(r.name), '') is not null
  and nullif(btrim(r.address), '') is not null
  and cardinality(r.store_types) > 0
  and r.source_id is not null
  and r.operation_confirmed_at is not null
  and r.operation_confirmed_at <= c.today
  and c.today - r.operation_confirmed_at <= c.stale_days
  and exists (
    select 1 from private.menu_items m
    where m.restaurant_id = r.restaurant_id
      and m.is_active
      and m.price_twd is not null
      and m.price_confirmed_at is not null
      and m.price_confirmed_at <= c.today
      and c.today - m.price_confirmed_at <= c.stale_days
  );

create or replace view api.v_menu_items as
with cfg as (
  select (select value::int from private.app_config where key = 'stale_days') as stale_days,
         (now() at time zone 'Asia/Taipei')::date as today
)
select m.item_id, m.code, m.restaurant_id, m.name, m.description,
       m.price_twd, m.price_confirmed_at,
       (m.price_twd is not null
        and (m.price_confirmed_at is null or m.price_confirmed_at > c.today or c.today - m.price_confirmed_at > c.stale_days)) as price_is_stale,
       m.role, m.is_meal, m.vegetarian, m.dish_kinds, m.source_id
from private.menu_items m
join api.v_restaurants r on r.restaurant_id = m.restaurant_id
cross join cfg c
where m.is_active;

create or replace view api.v_business_hours as
select b.restaurant_id, b.weekday, b.day_status, b.open_time, b.close_time, b.is_24h
from private.business_hours b
join api.v_restaurants r on r.restaurant_id = b.restaurant_id;

create or replace view api.v_sources_public as
select s.source_id, s.source_type, s.public_label, s.retrieved_on
from private.data_sources s
where exists (select 1 from api.v_restaurants r where r.source_id = s.source_id)
   or exists (select 1 from api.v_menu_items  m where m.source_id = s.source_id);

create or replace view api.v_site_meta as
select (select max(data_updated_at) from api.v_restaurants) as data_updated_at,
       (select value::int from private.app_config where key = 'stale_days') as stale_days;

grant select on api.v_restaurants, api.v_menu_items, api.v_business_hours,
               api.v_sources_public, api.v_site_meta to anon;
revoke all on api.v_restaurants, api.v_menu_items, api.v_business_hours,
              api.v_sources_public, api.v_site_meta from public, authenticated;

reset role;
grant usage on schema api to anon;

commit;
