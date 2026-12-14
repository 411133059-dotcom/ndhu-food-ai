-- ============================================================================
-- READ-ONLY. Shows whether migration 6 (20261214000100_pricing_and_dining_rules.sql) is applied.
-- Paste into the Supabase SQL Editor and run. It changes nothing. ASCII only on purpose.
-- Expected BEFORE migration 6: every row NOT_APPLIED (or MISSING).
-- Expected AFTER  migration 6: every row OK.  A mix of OK and MISSING = partly applied: send me the result.
-- ============================================================================
select item, expected, actual,
       case when actual = expected then 'OK' when actual = 0 then 'NOT_APPLIED' else 'PARTIAL' end as status
from (
  select 'private.menu_items new columns (8)' as item, 8 as expected,
         (select count(*)::int from information_schema.columns
           where table_schema = 'private' and table_name = 'menu_items'
             and column_name in ('price_mode','weight_unit_g','price_evidence','price_status','avail_weekdays','avail_from','avail_until','avail_note')) as actual
  union all
  select 'private.restaurants new columns (6)', 6,
         (select count(*)::int from information_schema.columns
           where table_schema = 'private' and table_name = 'restaurants'
             and column_name in ('min_spend_twd','min_spend_basis','surcharge_per_person_twd','cost_complete','dining_note','hours_source_id'))
  union all
  select 'menu_items constraints mi_* (7)', 7,
         (select count(*)::int from pg_constraint
           where conrelid = 'private.menu_items'::regclass
             and conname in ('mi_price_mode_values','mi_price_mode_fields','mi_price_status_values','mi_reference_price_rules','mi_price_evidence_values','mi_avail_weekdays_range','mi_avail_time_differ'))
  union all
  select 'restaurants constraints r_* (4)', 4,
         (select count(*)::int from pg_constraint
           where conrelid = 'private.restaurants'::regclass
             and conname in ('r_min_spend_positive','r_surcharge_positive','r_min_spend_basis_values','r_cost_complete_rules'))
  union all
  select 'api.v_menu_items new columns (8)', 8,
         (select count(*)::int from information_schema.columns
           where table_schema = 'api' and table_name = 'v_menu_items'
             and column_name in ('price_mode','weight_unit_g','price_evidence','price_status','avail_weekdays','avail_from','avail_until','avail_note'))
  union all
  select 'api.v_restaurants new columns (6)', 6,
         (select count(*)::int from information_schema.columns
           where table_schema = 'api' and table_name = 'v_restaurants'
             and column_name in ('min_spend_twd','min_spend_basis','surcharge_per_person_twd','cost_complete','dining_note','hours_source_id'))
  union all
  -- data safety: the row counts must be the same before and after (migration 6 deletes nothing)
  select 'INFO private.restaurants rows (should not change)', (select count(*)::int from private.restaurants), (select count(*)::int from private.restaurants)
  union all
  select 'INFO private.menu_items rows (should not change)', (select count(*)::int from private.menu_items), (select count(*)::int from private.menu_items)
  union all
  select 'INFO public stores (api.v_restaurants; 7 before the import)', (select count(*)::int from api.v_restaurants), (select count(*)::int from api.v_restaurants)
) t
order by 1;
