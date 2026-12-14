"""READ-ONLY diagnostic: shows which database the ETL connection really reaches. Prints no password / no DSN.
Run:  uv run python tools\diag_target.py      (needs NDHU_FOOD_ETL_DB_URL in the current PowerShell window)"""
import os, sys
from urllib.parse import urlsplit
import psycopg

sys.stdout.reconfigure(encoding="utf-8")
dsn = os.environ.get("NDHU_FOOD_ETL_DB_URL")
if not dsn:
    sys.exit("NDHU_FOOD_ETL_DB_URL is not set in this window.")
u = urlsplit(dsn)
user = u.username or "?"
ref = user.split(".", 1)[1] if "." in user else "(none: direct connection, project ref is in the host name)"
print(f"host={u.hostname}  port={u.port}  db={(u.path or '/').lstrip('/')}  role={user.split('.')[0]}  project_ref_in_user={ref}")
c = psycopg.connect(dsn, connect_timeout=15, prepare_threshold=None, autocommit=True)
c.execute("set default_transaction_read_only = on")      # this diagnostic session can not write
q = lambda s: c.execute(s).fetchall()
print("instance:", q("select current_database(), pg_postmaster_start_time()::text, current_user")[0])
print("session read-only:", q("show transaction_read_only")[0][0], " in_recovery:", q("select pg_is_in_recovery()")[0][0])
print("rows restaurants/menu_items/business_hours/data_sources:",
      q("select (select count(*) from private.restaurants), (select count(*) from private.menu_items), (select count(*) from private.business_hours), (select count(*) from private.data_sources)")[0])
print("new source codes S013+ (61 expected after import):", q("select count(*) from private.data_sources where code >= 'S013'")[0][0])
print("etl_runs total:", q("select count(*) from private.etl_runs")[0][0])
for r in q("select started_at::text, finished_at::text, status, left(file_name,40), counts::text from private.etl_runs order by started_at desc limit 5"):
    print("  ", r)
print("change_log last 6h:", q("select count(*), max(changed_at)::text from private.change_log where changed_at > now() - interval '6 hours'")[0])
