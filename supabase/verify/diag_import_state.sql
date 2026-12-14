-- READ-ONLY diagnostic (ASCII only). Paste into the Supabase SQL Editor of the PRODUCTION project and run.
-- Changes nothing. Compare the first row with the output of etl\tools\diag_target.py (same instance = same values).
select 'instance' as part, current_database() as a, pg_postmaster_start_time()::text as b, current_user::text as c, null::text as d
union all select 'rows restaurants / menu_items / business_hours / data_sources / public stores',
       (select count(*) from private.restaurants)::text, (select count(*) from private.menu_items)::text,
       (select count(*) from private.business_hours)::text || ' / ' || (select count(*) from private.data_sources)::text,
       (select count(*) from api.v_restaurants)::text
union all select 'etl_runs total / latest start / latest status', (select count(*) from private.etl_runs)::text,
       (select max(started_at)::text from private.etl_runs),
       (select status from private.etl_runs order by started_at desc limit 1), null
union all select 'etl_runs #' || row_number() over (order by started_at desc), left(file_name, 40), started_at::text, status, counts::text
  from (select * from private.etl_runs order by started_at desc limit 5) r
union all select 'change_log last 6 hours (rows / latest)', (select count(*) from private.change_log where changed_at > now() - interval '6 hours')::text,
       (select max(changed_at)::text from private.change_log), (select string_agg(distinct via, ',') from private.change_log where changed_at > now() - interval '6 hours'), null
union all select 'new source codes S013+ present (expected 61 after import)', (select count(*) from private.data_sources where code >= 'S013')::text, null, null, null
union all select 'db now', now()::text, null, null, null;
