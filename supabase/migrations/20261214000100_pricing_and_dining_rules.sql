-- ============================================================================
-- NDHU Food | P11 migration 6: price modes, minimum spend / required surcharge, limited availability, dining rules, hours source
--
-- Only ADDS columns and relaxes the public rule; no existing column is changed, no data is deleted; safe to re-run.
--   menu items: price_mode (fixed / by_weight / on_site / not_provided), weight_unit_g, price_evidence, price_status,
--               avail_weekdays / avail_from / avail_until / avail_note (limited availability)
--   restaurants: min_spend_twd / min_spend_basis, surcharge_per_person_twd, cost_complete,
--               dining_note (public dining rules), hours_source_id (source of opening hours)
--   public rule: operating stores whose items are 'on_site' or 'not_provided' (or have a valid price) can be public;
--               stores whose full cost cannot be confirmed (cost_complete = false) are excluded from fixed-budget picks by the web app.
--   api views: new columns are only appended at the end; existing names, order and types are unchanged.
-- ============================================================================
begin;

-- ===== menu items: price mode and availability =====
alter table private.menu_items
  add column if not exists price_mode      text not null default 'fixed',
  add column if not exists weight_unit_g   integer,
  add column if not exists price_evidence  text,
  add column if not exists price_status    text not null default 'confirmed',
  add column if not exists avail_weekdays  smallint[],
  add column if not exists avail_from      time,
  add column if not exists avail_until     time,
  add column if not exists avail_note      text;

alter table private.menu_items drop constraint if exists mi_price_mode_values;
alter table private.menu_items add constraint mi_price_mode_values
  check (price_mode in ('fixed', 'by_weight', 'on_site', 'not_provided'));

-- fixed: no weight unit; by_weight: unit required (price may be missing); on_site / not_provided: no price, no unit
alter table private.menu_items drop constraint if exists mi_price_mode_fields;
alter table private.menu_items add constraint mi_price_mode_fields check (
     (price_mode = 'fixed'        and weight_unit_g is null)
  or (price_mode = 'by_weight'    and weight_unit_g is not null and weight_unit_g > 0)
  or (price_mode in ('on_site', 'not_provided') and price_twd is null and weight_unit_g is null)
);

-- price_status: confirmed = current price confirmed; reference = reference price from a menu photo etc. (the site must label it as a reference price)
alter table private.menu_items drop constraint if exists mi_price_status_values;
alter table private.menu_items add constraint mi_price_status_values check (price_status in ('confirmed', 'reference'));
alter table private.menu_items drop constraint if exists mi_reference_price_rules;
alter table private.menu_items add constraint mi_reference_price_rules check (
  price_status = 'confirmed'
  or (price_mode in ('fixed', 'by_weight') and price_twd is not null and price_evidence is not null)
);

alter table private.menu_items drop constraint if exists mi_price_evidence_values;
alter table private.menu_items add constraint mi_price_evidence_values
  check (price_evidence is null or price_evidence in ('menu_photo', 'online_menu', 'onsite_copy', 'shop_provided', 'other'));

alter table private.menu_items drop constraint if exists mi_avail_weekdays_range;
alter table private.menu_items add constraint mi_avail_weekdays_range
  check (avail_weekdays is null or (cardinality(avail_weekdays) between 1 and 7 and avail_weekdays <@ array[1,2,3,4,5,6,7]::smallint[]));

alter table private.menu_items drop constraint if exists mi_avail_time_differ;
alter table private.menu_items add constraint mi_avail_time_differ
  check (avail_from is null or avail_until is null or avail_from <> avail_until);

-- ===== restaurants: minimum spend, surcharge, dining rules, hours source =====
alter table private.restaurants
  add column if not exists min_spend_twd            integer,
  add column if not exists min_spend_basis          text,
  add column if not exists surcharge_per_person_twd integer,
  add column if not exists cost_complete            boolean not null default true,
  add column if not exists dining_note              text,
  add column if not exists hours_source_id          uuid references private.data_sources(source_id);

alter table private.restaurants drop constraint if exists r_min_spend_positive;
alter table private.restaurants add constraint r_min_spend_positive check (min_spend_twd is null or min_spend_twd > 0);

alter table private.restaurants drop constraint if exists r_surcharge_positive;
alter table private.restaurants add constraint r_surcharge_positive check (surcharge_per_person_twd is null or surcharge_per_person_twd > 0);

alter table private.restaurants drop constraint if exists r_min_spend_basis_values;
alter table private.restaurants add constraint r_min_spend_basis_values
  check ((min_spend_twd is null and min_spend_basis is null)
      or (min_spend_twd is not null and coalesce(min_spend_basis in ('per_person', 'per_table', 'unknown'), false)));

-- when the minimum-spend basis is unknown, the full cost can never be marked as confirmed
alter table private.restaurants drop constraint if exists r_cost_complete_rules;
alter table private.restaurants add constraint r_cost_complete_rules
  check (min_spend_basis is distinct from 'unknown' or not cost_complete);

-- ===== read privileges for the new columns (api_owner only; internal notes stay private) =====
grant select (price_mode, weight_unit_g, price_evidence, price_status, avail_weekdays, avail_from, avail_until, avail_note)
  on private.menu_items to api_owner;
grant select (min_spend_twd, min_spend_basis, surcharge_per_person_twd, cost_complete, dining_note, hours_source_id)
  on private.restaurants to api_owner;

-- ===== public views: append columns only; relaxed public rule =====
set local role api_owner;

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
       nullif(concat_ws(chr(65307), nullif(btrim(r.schedule_alert), ''), sc.notes), '') as schedule_alert,
       r.hours_note, r.source_id,
       case when h.known_days = 7
                 and r.hours_confirmed_at is not null
                 and r.hours_confirmed_at <= c.today
                 and c.today - r.hours_confirmed_at <= c.stale_days
            then 'complete' else 'basic_valid' end as completeness,
       greatest(r.updated_at, mu.last_at, h.last_at) as data_updated_at,
       -- P11 appended columns
       r.min_spend_twd, r.min_spend_basis, r.surcharge_per_person_twd, r.cost_complete,
       nullif(btrim(r.dining_note), '') as dining_note, r.hours_source_id
from private.restaurants r
cross join cfg c
left join lateral (
  select count(distinct bh.weekday) filter (where bh.day_status in ('open', 'closed')) as known_days,
         max(bh.updated_at) as last_at
  from private.business_hours bh
  where bh.restaurant_id = r.restaurant_id
) h on true
left join lateral (
  select string_agg(s.note, chr(65307) order by s.start_date, s.note) as notes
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
  -- public rule (P11, relaxed): at least one active item with explicit pricing:
  --   a valid fixed/weighed price, or the store states 'on_site' / 'not_provided'. A merely blank price does not count.
  and exists (
    select 1 from private.menu_items m
    where m.restaurant_id = r.restaurant_id
      and m.is_active
      and (
        m.price_mode in ('on_site', 'not_provided')
        or (m.price_twd is not null
            and m.price_confirmed_at is not null
            and m.price_confirmed_at <= c.today
            and c.today - m.price_confirmed_at <= c.stale_days)
      )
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
       m.role, m.is_meal, m.vegetarian, m.dish_kinds, m.source_id,
       -- P11 appended columns
       m.price_mode, m.weight_unit_g, m.price_evidence, m.price_status,
       m.avail_weekdays, m.avail_from, m.avail_until, nullif(btrim(m.avail_note), '') as avail_note
from private.menu_items m
join api.v_restaurants r on r.restaurant_id = m.restaurant_id
cross join cfg c
where m.is_active;

-- opening-hours source must also be publicly visible (v_business_hours itself is unchanged)
create or replace view api.v_sources_public as
select s.source_id, s.source_type, s.public_label, s.retrieved_on
from private.data_sources s
where exists (select 1 from api.v_restaurants r where r.source_id = s.source_id or r.hours_source_id = s.source_id)
   or exists (select 1 from api.v_menu_items  m where m.source_id = s.source_id);

grant select on api.v_restaurants, api.v_menu_items, api.v_sources_public to anon;
revoke all on api.v_restaurants, api.v_menu_items, api.v_sources_public from public, authenticated;

reset role;

commit;
