"""匯入功能整合測試：使用本機嵌入式 PostgreSQL（套用正式 migration），以 etl 角色連線。需要 node 與 supabase/tests/node_modules。"""
from __future__ import annotations

import os
import shutil
import socket
import subprocess
import time as _time
from pathlib import Path

import psycopg
import pytest

from ndhu_food_etl import importer as I
from ndhu_food_etl import schema as S
from ndhu_food_etl.cli import main
from ndhu_food_etl.reader import read_workbook
from ndhu_food_etl.template import build_workbook
from ndhu_food_etl.validate import validate
from test_etl import TODAY, D, real_rows

ROOT = Path(__file__).resolve().parents[2]
STACK = ROOT / "supabase" / "tests" / "local_stack.mjs"
pytestmark = pytest.mark.skipif(not shutil.which("node") or not (ROOT / "supabase/tests/node_modules").exists(), reason="需要 node 與 supabase/tests/node_modules")


def _free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0)); return s.getsockname()[1]


@pytest.fixture(scope="module")
def stack():
    pg, rest = _free_port(), _free_port()
    p = subprocess.Popen(["node", str(STACK), str(pg), str(rest)], cwd=STACK.parent, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    try:
        t0 = _time.time()
        while _time.time() - t0 < 90:
            if "READY" in (p.stdout.readline() or ""): break
        else: pytest.fail("本機資料庫伺服器啟動逾時")
        yield {"pg": pg, "rest": rest, "dsn": f"postgresql://postgres:secretpw@127.0.0.1:{pg}/postgres"}
    finally:
        p.terminate()


TRUNCATE = "truncate private.admin_notes, private.business_hours, private.schedule_changes, private.menu_items, private.restaurants, private.data_sources, private.change_log, private.etl_runs restart identity cascade"


class _Rows:
    def __init__(self, rows): self.rows = rows or []
    def fetchone(self): return self.rows[0] if self.rows else None
    def fetchall(self): return self.rows


class Admin:
    """與 etl 共用同一條連線（本機資料庫是單一連線）：每次以管理者身分執行後再切回 etl，模擬 Dashboard 或管理者操作。"""
    def __init__(self, c, back="etl"): self.c, self.back = c, back

    def execute(self, sql, params=None, role=None):
        self.c.rollback(); self.c.execute("reset role")
        if role: self.c.execute(f"set role {role}")
        try:
            cur = self.c.execute(sql, params)
            rows = cur.fetchall() if cur.description else None
            self.c.commit()
        finally:
            self.c.rollback(); self.c.execute("reset role")
            if self.back: self.c.execute(f"set role {self.back}")
            self.c.commit()
        return _Rows(rows)


def _conn(dsn):
    return psycopg.connect(dsn, prepare_threshold=None, autocommit=False)


@pytest.fixture()
def db(stack):
    c = _conn(stack["dsn"])
    admin = Admin(c); admin.execute(TRUNCATE)
    admin.execute("insert into private.tag_ref (kind, name, sort_order) values ('store_type', '小吃', 5) on conflict do nothing")
    yield admin, c, stack
    c.rollback(); c.execute("reset role"); c.commit(); c.close()


def load(tmp_path, rows):
    p = build_workbook(tmp_path / "data.xlsx", rows)
    wb = read_workbook(p)
    return wb, validate(wb, TODAY)


def plan_of(etl, wb, res, policy="abort"):
    return I.make_plan(etl, res, "data.xlsx", wb.file_hash, TODAY, "local-test", policy)


def counts(admin, table): return admin.execute(f"select count(*) from private.{table}").fetchone()[0]


def test_first_import_then_idempotent_rerun(db, tmp_path):
    admin, etl, _ = db
    wb, res = load(tmp_path, real_rows())
    plan = plan_of(etl, wb, res)
    assert plan.count("restaurants", "insert") == 3 and not plan.conflicts and not plan.problems
    assert counts(admin, "restaurants") == 0          # 計畫階段不寫入
    out = I.execute_import(etl, res, plan, plan.plan_id)
    assert out["applied"]["restaurants"]["insert"] == 3 and out["applied"]["data_sources"]["insert"] == 2
    assert (counts(admin, "restaurants"), counts(admin, "menu_items"), counts(admin, "schedule_changes"), counts(admin, "data_sources")) == (3, 7, 1, 2)
    assert admin.execute("select count(*) from private.business_hours").fetchone()[0] == len(res.data.hours)
    assert admin.execute("select count(distinct updated_via) from private.restaurants where updated_via = 'etl'").fetchone()[0] == 1
    assert admin.execute("select status from private.etl_runs").fetchall() == [("succeeded",)]
    # 第二次：全部未變動、不產生重複、不更新 updated_at
    before = admin.execute("select code, updated_at from private.restaurants order by code").fetchall()
    logs = counts(admin, "change_log")
    plan2 = plan_of(etl, wb, res)
    assert all(a.kind == "unchanged" for a in plan2.actions)
    I.execute_import(etl, res, plan2, plan2.plan_id)
    assert admin.execute("select code, updated_at from private.restaurants order by code").fetchall() == before
    assert counts(admin, "restaurants") == 3 and counts(admin, "menu_items") == 7 and counts(admin, "change_log") == logs


def test_update_only_changed_rows_and_hours_rewrite(db, tmp_path):
    admin, etl, _ = db
    rows = real_rows(); wb, res = load(tmp_path, rows)
    p = plan_of(etl, wb, res); I.execute_import(etl, res, p, p.plan_id)
    rows[S.SHEET_MENU][0]["price"] = 90; rows[S.SHEET_MENU][0]["price_confirmed_at"] = D(1)
    rows[S.SHEET_HOURS] = [h for h in rows[S.SHEET_HOURS] if not (h["store_code"] == "R001" and h["weekday"] == "週一" and h.get("period_no") == 2)]
    wb, res = load(tmp_path, rows)
    p = plan_of(etl, wb, res)
    changed = {(a.entity, a.code) for a in p.actions if a.kind != "unchanged"}
    assert changed == {("menu_items", "R001-M001"), ("business_hours", "R001#1")}
    I.execute_import(etl, res, p, p.plan_id)
    assert admin.execute("select price_twd from private.menu_items where code = 'R001-M001'").fetchone()[0] == 90
    assert admin.execute("select count(*) from private.business_hours b join private.restaurants r using (restaurant_id) where r.code = 'R001' and b.weekday = 1").fetchone()[0] == 1
    assert counts(admin, "menu_items") == 7


def test_dashboard_edit_detection_and_policies(db, tmp_path):
    admin, etl, _ = db
    rows = real_rows(); wb, res = load(tmp_path, rows)
    p = plan_of(etl, wb, res); I.execute_import(etl, res, p, p.plan_id)
    admin.execute("update private.restaurants set phone = '03-9999999' where code = 'R001'")      # Dashboard 手動修改
    # Excel 沒動 → 保留 Dashboard 的版本，不覆蓋
    p = plan_of(etl, wb, res)
    assert [(a.code, a.kind) for a in p.actions if a.kind != "unchanged"] == [("R001", "keep")]
    I.execute_import(etl, res, p, p.plan_id)
    assert admin.execute("select phone from private.restaurants where code = 'R001'").fetchone()[0] == "03-9999999"
    # Excel 也改了同一家 → 衝突：預設整批中止
    rows[S.SHEET_STORE][0]["phone"] = "03-1111111"; rows[S.SHEET_STORE][1]["name"] = "改名的店"
    wb, res = load(tmp_path, rows)
    p = plan_of(etl, wb, res)
    assert [a.code for a in p.conflicts] == ["R001"]
    with pytest.raises(I.ImportRefused, match="衝突"): I.execute_import(etl, res, p, p.plan_id)
    assert admin.execute("select name from private.restaurants where code = 'R002'").fetchone()[0] != "改名的店"   # 整批沒套用
    # skip：略過衝突列，其餘照常
    p = plan_of(etl, wb, res, "skip"); I.execute_import(etl, res, p, p.plan_id)
    assert admin.execute("select phone from private.restaurants where code = 'R001'").fetchone()[0] == "03-9999999"
    assert admin.execute("select name from private.restaurants where code = 'R002'").fetchone()[0] == "改名的店"
    # overwrite：Excel 為準
    p = plan_of(etl, wb, res, "overwrite"); I.execute_import(etl, res, p, p.plan_id)
    assert admin.execute("select phone from private.restaurants where code = 'R001'").fetchone()[0] == "03-1111111"


def test_existing_dashboard_row_without_hash_is_conflict_unless_identical(db, tmp_path):
    admin, etl, _ = db
    wb, res = load(tmp_path, real_rows())
    p = plan_of(etl, wb, res); I.execute_import(etl, res, p, p.plan_id)
    admin.execute("update private.restaurants set etl_row_hash = null where code = 'R001'")
    assert [a.kind for a in plan_of(etl, wb, res).actions if a.code == "R001" and a.entity == "restaurants"] == ["adopt"]       # 內容相同 → 只補雜湊
    admin.execute("update private.restaurants set phone = '03-0000000', etl_row_hash = null where code = 'R001'")
    assert [a.kind for a in plan_of(etl, wb, res).actions if a.code == "R001" and a.entity == "restaurants"] == ["conflict"]


def test_failure_rolls_back_everything_and_is_logged(db, tmp_path, monkeypatch):
    admin, etl, _ = db
    wb, res = load(tmp_path, real_rows())
    p = plan_of(etl, wb, res)
    real = I._write
    def boom(conn, e, a, *args):
        if e == "menu_items" and a.code == "R001-M002": raise RuntimeError("模擬中途失敗")
        return real(conn, e, a, *args)
    monkeypatch.setattr(I, "_write", boom)
    with pytest.raises(I.ImportRefused, match="完整 rollback.*R001-M002"): I.execute_import(etl, res, p, p.plan_id)
    assert all(counts(admin, t) == 0 for t in ("data_sources", "restaurants", "menu_items", "business_hours", "schedule_changes", "admin_notes"))
    assert admin.execute("select status from private.etl_runs").fetchall() == [("failed",)]


def test_database_rejection_rolls_back(db, tmp_path):
    """通過 Excel 驗證，但資料庫端規則（例如 DB 內已有重疊時段的殘留資料）拒絕 → 整批 rollback。"""
    admin, etl, _ = db
    wb, res = load(tmp_path, real_rows())
    p = plan_of(etl, wb, res)
    admin.execute("insert into private.restaurants (code, name, address) values ('R001', '先存在', 'x')")   # 同代碼、非 ETL 建立 → 衝突
    p = plan_of(etl, wb, res)
    assert any(a.kind == "conflict" for a in p.actions)
    with pytest.raises(I.ImportRefused): I.execute_import(etl, res, p, p.plan_id)
    assert counts(admin, "menu_items") == 0


def test_gates(db, tmp_path):
    admin, etl, _ = db
    wb, res = load(tmp_path, real_rows())
    with pytest.raises(I.ImportRefused, match="計畫碼不符"): I.execute_import(etl, res, plan_of(etl, wb, res), "deadbeef00")
    p = plan_of(etl, wb, res)
    admin.execute("insert into private.restaurants (code, name, address) values ('R001', '計畫後才出現', 'x')")   # DB 在計畫後、執行前被改動
    with pytest.raises(I.ImportRefused, match="計畫碼不符"): I.execute_import(etl, res, p, p.plan_id)
    assert counts(admin, "restaurants") == 1 and counts(admin, "menu_items") == 0   # 只有我們自己塞的那一列
    bad_rows = real_rows(); bad_rows[S.SHEET_MENU][0]["price"] = -1
    wb2, bad = load(tmp_path, bad_rows)
    with pytest.raises(I.ImportRefused, match="錯誤"): plan_of(etl, wb2, bad)
    ex_rows = real_rows(); ex_rows[S.SHEET_STORE][0]["name"] = "模擬小廚"
    wb3, ex = load(tmp_path, ex_rows)
    with pytest.raises(I.ImportRefused, match="W900"): plan_of(etl, wb3, ex)
    new_tag = real_rows(); new_tag[S.SHEET_STORE][0]["store_types"] = ["正餐", "宵夜"]
    wb4, nt = load(tmp_path, new_tag)    # Excel 分類清單沒新增 → E005 擋下
    with pytest.raises(I.ImportRefused): plan_of(etl, wb4, nt)
    admin.execute("delete from private.tag_ref where kind = 'store_type' and name = '小吃'")
    p = plan_of(etl, wb, res)
    assert any("小吃" in x for x in p.problems)
    with pytest.raises(I.ImportRefused, match="小吃"): I.execute_import(etl, res, p, p.plan_id)


def test_etl_role_is_least_privilege(db):
    admin, etl, _ = db
    for sql in ("select count(*) from private.change_log", "delete from private.restaurants", "delete from private.menu_items", "select * from quota.ai_quota_daily",
                "create table private.x(i int)", "select count(*) from api.v_restaurants", "update private.app_config set value = '1'", "drop table private.tag_ref"):
        with pytest.raises(psycopg.errors.Error): etl.execute(sql)
        etl.rollback()
    assert etl.execute("select count(*) from private.tag_ref").fetchone()[0] > 0
    assert not admin.execute("select rolcanlogin or rolbypassrls or rolsuper from pg_roles where rolname = 'etl'").fetchone()[0]


def test_public_views_after_import_show_only_whitelisted_data(db, tmp_path):
    admin, etl, _ = db
    rows = real_rows(); rows[S.SHEET_STORE][0]["internal_note"] = "內部備註：老闆私下說的 SECRETNOTE"; rows[S.SHEET_SOURCE][0]["reference"] = "https://internal.example/SECRETREF"
    wb, res = load(tmp_path, rows)
    p = plan_of(etl, wb, res); I.execute_import(etl, res, p, p.plan_id)
    stores = admin.execute("select code, completeness from api.v_restaurants order by code", role="anon").fetchall()
    dump = " ".join(str(x) for v in ("v_restaurants", "v_menu_items", "v_business_hours", "v_sources_public", "v_site_meta") for x in admin.execute(f"select * from api.{v}", role="anon").fetchall())
    assert [c for c, _ in stores] == ["R001", "R002", "R003"]
    assert "SECRETNOTE" not in dump and "SECRETREF" not in dump and "etl_row_hash" not in dump
    assert admin.execute("select count(*) from private.change_log where via = 'etl'").fetchone()[0] > 0


def test_cli_plan_apply_flow_never_leaks_dsn(stack, tmp_path, monkeypatch, capsys):
    def sql(q):
        c = _conn(stack["dsn"])
        try:
            c.execute("reset role"); cur = c.execute(q); r = cur.fetchall() if cur.description else None; c.commit(); return r
        finally: c.close()
    sql(TRUNCATE)
    f = build_workbook(tmp_path / "cli.xlsx", real_rows())
    out = tmp_path / "out"
    monkeypatch.setenv(I.ENV_DSN, stack["dsn"])
    base = ["import", str(f), "--out", str(out), "--today", TODAY.isoformat()]
    assert main(base + ["--apply"]) == 3                                  # 沒有計畫碼
    assert sql("select count(*) from private.restaurants")[0][0] == 0
    assert main(base) == 0                                                # 只產生計畫
    text = capsys.readouterr().out
    assert sql("select count(*) from private.restaurants")[0][0] == 0
    pid = next(l.split("：")[1].strip() for l in text.splitlines() if l.startswith("計畫碼"))
    assert main(base + ["--apply", "--plan-id", "0000000000"]) == 3
    assert main(base + ["--apply", "--plan-id", pid]) == 0
    assert sql("select count(*) from private.restaurants")[0][0] == 3
    everything = capsys.readouterr().out + "".join(p.read_text(encoding="utf-8-sig") for p in out.iterdir())
    assert "secretpw" not in everything and "postgres:secret" not in everything
    monkeypatch.setenv(I.ENV_DSN, "postgresql://u:topsecret@127.0.0.1:1/x")
    assert main(base) == 3
    assert "topsecret" not in capsys.readouterr().err


def test_apply_really_commits_before_the_connection_closes(stack, tmp_path, monkeypatch, capsys):
    """Regression guard for 'ETL said imported but the dashboard shows nothing'.
    Closing a psycopg connection that still has an open transaction silently ROLLS BACK it. The embedded test database
    shares one session between connections, so uncommitted data would still look visible; therefore this test checks the
    protocol-level transaction status at close time: it must be IDLE (nothing pending) after plan, failed apply and good apply."""
    import psycopg.pq
    closed: list[tuple[str, object]] = []
    real_connect = I.connect

    def spying_connect(dsn=None):
        conn, target = real_connect(dsn)
        orig_close = conn.close
        def close():
            closed.append(("status", conn.info.transaction_status))
            orig_close()
        conn.close = close
        return conn, target
    monkeypatch.setattr(I, "connect", spying_connect)
    c = _conn(stack["dsn"]); c.execute("reset role"); c.execute(TRUNCATE); c.commit(); c.close()
    f = build_workbook(tmp_path / "cli.xlsx", real_rows())
    monkeypatch.setenv(I.ENV_DSN, stack["dsn"])
    base = ["import", str(f), "--out", str(tmp_path / "out"), "--today", TODAY.isoformat()]
    assert main(base) == 0
    pid = next(l.split("：")[1].strip() for l in capsys.readouterr().out.splitlines() if l.startswith("計畫碼"))
    assert main(base + ["--apply", "--plan-id", "0000000000"]) == 3        # refused: plan id mismatch
    assert main(base + ["--apply", "--plan-id", pid]) == 0
    out = capsys.readouterr().out
    assert "已匯入" in out
    assert len(closed) == 3, closed
    idle = psycopg.pq.TransactionStatus.IDLE
    assert all(st == idle for _, st in closed), f"connection closed with a pending transaction (would be rolled back): {closed}"
