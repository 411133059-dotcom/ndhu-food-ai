"""命令列：food-etl validate|dry-run|template|import"""
from __future__ import annotations

import argparse
import sys
from datetime import date, datetime
from pathlib import Path
from zoneinfo import ZoneInfo

from .example_data import example_rows
from .importer import ImportRefused
from .reader import read_workbook
from .report import write_reports
from .template import build_workbook
from .validate import validate


def _today(s: str | None) -> date:
    if s:
        return date.fromisoformat(s)
    return datetime.now(ZoneInfo("Asia/Taipei")).date()


def _import(a, wb, res, today) -> int:
    from .importer import connect, execute_import, make_plan, write_import_report
    if a.apply and not a.plan_id:
        print("拒絕：--apply 必須同時提供 --plan-id（請先不加 --apply 執行一次，檢視計畫後取得計畫碼）。", file=sys.stderr)
        return 3
    try:
        conn, target = connect()
        try:
            plan = make_plan(conn, res, a.file.name, wb.file_hash, today, target, a.on_conflict)
            md, _ = write_import_report(plan, a.out)
            print(f"目標資料庫：{target}\n計畫碼：{plan.plan_id}\n報告：{md}")
            for e in ("data_sources", "restaurants", "menu_items", "business_hours", "schedule_changes"):
                print(f"  {e}: 新增 {plan.count(e,'insert')}／更新 {plan.count(e,'update')}／未變動 {plan.count(e,'unchanged')+plan.count(e,'adopt')}／保留 {plan.count(e,'keep')}／衝突 {plan.count(e,'conflict')}")
            for p in plan.problems: print(f"  [需先處理] {p}")
            if not a.apply:
                print("（僅計畫，未寫入。確認無誤後加上：--apply --plan-id " + plan.plan_id + "）")
                return 1 if plan.problems or (plan.conflicts and a.on_conflict == "abort") else 0
            out = execute_import(conn, res, plan, a.plan_id)
            write_import_report(plan, a.out, applied=out["applied"])
            print(f"已匯入（run_id {out['run_id']}）：{out['applied']}")
            return 0
        finally:
            conn.close()
    except ImportRefused as e:
        print(f"拒絕／失敗：{e}", file=sys.stderr)
        return 3


def main(argv: list[str] | None = None) -> int:
    for stream in (sys.stdout, sys.stderr):
        try: stream.reconfigure(encoding="utf-8")
        except Exception: pass  # noqa: BLE001
    p = argparse.ArgumentParser(prog="food-etl", description="志學食光 Excel 店家資料驗證工具（dry-run 不寫入任何資料庫）")
    sub = p.add_subparsers(dest="cmd", required=True)
    for name in ("validate", "dry-run"):
        v = sub.add_parser(name, help="驗證 Excel 並輸出報告（不連線資料庫）")
        v.add_argument("file", type=Path)
        v.add_argument("--out", type=Path, default=Path("out"), help="報告輸出資料夾（預設 ./out）")
        v.add_argument("--today", help="驗證基準日 YYYY-MM-DD（預設今天，Asia/Taipei）")
        v.add_argument("--strict", action="store_true", help="警告也視為失敗")
    t = sub.add_parser("template", help="產生空白範本或虛構範例檔")
    t.add_argument("--out", type=Path, required=True)
    t.add_argument("--example", action="store_true", help="產生含虛構資料的範例檔")
    t.add_argument("--today", help="範例資料的基準日")
    i = sub.add_parser("import", help="匯入資料庫：預設只產生計畫（唯讀）；加 --apply --plan-id 才寫入")
    i.add_argument("file", type=Path)
    i.add_argument("--out", type=Path, default=Path("out"))
    i.add_argument("--today")
    i.add_argument("--on-conflict", choices=("abort", "skip", "overwrite"), default="abort", help="Excel 與 Dashboard 都改過時的處理（預設中止）")
    i.add_argument("--apply", action="store_true", help="實際寫入（必須同時提供 --plan-id）")
    i.add_argument("--plan-id", help="先前產生的計畫碼；代表你已檢視該計畫")
    a = p.parse_args(argv)

    if a.cmd == "template":
        today = _today(a.today)
        path = build_workbook(a.out, example_rows(today) if a.example else None, example=a.example)
        print(f"已產生：{path}")
        return 0
    if not a.file.exists():
        print(f"找不到檔案：{a.file}", file=sys.stderr)
        return 2
    today = _today(a.today)
    wb = read_workbook(a.file)
    res = validate(wb, today)
    if a.cmd == "import":
        return _import(a, wb, res, today)
    paths = write_reports(wb, res, a.out, today, mode="dry-run")
    st = res.stats
    print(f"驗證完成（dry-run，未連線資料庫）：錯誤 {len(res.errors)}、警告 {len(res.warnings)}")
    if not st.get("fatal"):
        print(f"店家 {st['stores']}、餐點 {st['menu_items']}；預計公開 {st['public_stores']} 間（完整 {st['complete_stores']}）")
    for k, v in paths.items():
        print(f"  {k}: {v}")
    for i in [x for x in res.issues if x.level == "錯誤"][:10]:
        print(f"  [錯誤 {i.code}] {i.sheet} 第{i.row or '-'}列 {i.column}：{i.message}")
    if res.errors: return 1
    if a.strict and res.warnings: return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
