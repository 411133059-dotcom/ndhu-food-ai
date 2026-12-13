"""把模擬店家資料經由「正式的 ETL 匯入流程」匯入本機資料庫（供網站 supabase 模式的本機端對端驗證）。
用法：uv run python tests/sim_import_local.py <pg-port>    （須先啟動 supabase/tests/local_stack.mjs）"""
import sys
from datetime import date
from pathlib import Path

import psycopg

from ndhu_food_etl import importer as I
from ndhu_food_etl.reader import read_workbook
from ndhu_food_etl.template import build_workbook
from ndhu_food_etl.validate import validate
from sim_data import sim_rows

port = int(sys.argv[1]); today = date.today()
f = build_workbook(Path("out") / "sim_stores.xlsx", sim_rows(today))
wb = read_workbook(f); res = validate(wb, today)
print("驗證：錯誤", len(res.errors), "警告", len(res.warnings), "預計公開", res.stats["public_stores"], "/", res.stats["stores"])
assert not res.errors, [i.message for i in res.errors][:5]
c = psycopg.connect(f"postgresql://postgres@127.0.0.1:{port}/postgres", prepare_threshold=None)
c.execute("reset role"); c.commit(); c.execute("set role etl"); c.commit()
plan = I.make_plan(c, res, f.name, wb.file_hash, today, "local-sim", allow_example=True)
out = I.execute_import(c, res, plan, plan.plan_id, allow_example=True)
print("匯入完成：", out["applied"])
p2 = I.make_plan(c, res, f.name, wb.file_hash, today, "local-sim", allow_example=True)
print("第二次計畫：", {k: sum(1 for a in p2.actions if a.kind == k) for k in ("insert", "update", "unchanged", "conflict")})
c.close()
