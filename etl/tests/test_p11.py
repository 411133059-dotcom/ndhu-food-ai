"""P11：計價方式、最低消費／附加費、供應時段、營業時間來源的 ETL 驗證與匯入測試。"""
from __future__ import annotations

import copy

from openpyxl import load_workbook

from ndhu_food_etl import importer as I
from ndhu_food_etl import schema as S
from ndhu_food_etl.reader import read_workbook
from ndhu_food_etl.template import build_workbook
from ndhu_food_etl.validate import validate
from test_etl import TODAY, D, codes, real_rows, run
from test_import import counts, db, load, plan_of, stack  # noqa: F401  (fixtures)

M, ST = S.SHEET_MENU, S.SHEET_STORE


def with_item(rows, **kw):
    rows = copy.deepcopy(rows)
    rows[M][0].update(kw)
    return rows


def with_store(rows, **kw):
    rows = copy.deepcopy(rows)
    rows[ST][0].update(kw)
    return rows


# ------------------------------------------------------------------ 驗證規則
def test_price_mode_rules(tmp_path):
    base = real_rows()
    assert codes(run(tmp_path, base), "錯誤") == []
    # 秤重：必須有單位；有單位與價格即合法
    assert "E011" in codes(run(tmp_path, with_item(base, price_mode="秤重計價")), "錯誤")
    ok = run(tmp_path, with_item(base, price_mode="秤重計價", weight_unit_g=100, price=90, price_confirmed_at=D(1)))
    assert codes(ok, "錯誤") == []
    item = ok.data.menu[0]
    assert (item["price_mode"], item["weight_unit_g"], item["price_twd"]) == ("by_weight", 100, 90)
    # 固定價格不得有秤重單位
    assert "E011" in codes(run(tmp_path, with_item(base, weight_unit_g=100)), "錯誤")
    # 現場標價／價格未提供：不得有價格（不得自行估價）
    assert "E011" in codes(run(tmp_path, with_item(base, price_mode="現場標價")), "錯誤")
    assert "E011" in codes(run(tmp_path, with_item(base, price_mode="價格未提供")), "錯誤")
    clean = run(tmp_path, with_item(base, price_mode="現場標價", price=None, price_confirmed_at=None))
    assert codes(clean, "錯誤") == [] and clean.data.menu[0]["price_mode"] == "on_site"
    # 不在允許清單
    assert "E005" in codes(run(tmp_path, with_item(base, price_mode="面議")), "錯誤")
    assert "E005" in codes(run(tmp_path, with_item(base, price_evidence="聽說")), "錯誤")
    assert run(tmp_path, with_item(base, price_evidence="菜單照片")).data.menu[0]["price_evidence"] == "menu_photo"


def test_availability_rules(tmp_path):
    base = real_rows()
    r = run(tmp_path, with_item(base, avail_weekdays="週四、週三、週三", avail_from=__import__("datetime").time(10, 0), avail_note="週三週四 10:00 後供應"))
    assert codes(r, "錯誤") == []
    m = r.data.menu[0]
    assert m["avail_weekdays"] == [3, 4] and m["avail_from"].hour == 10 and m["avail_until"] is None
    assert "E005" in codes(run(tmp_path, with_item(base, avail_weekdays="週八")), "錯誤")
    t = __import__("datetime").time(10, 0)
    assert "E006" in codes(run(tmp_path, with_item(base, avail_from=t, avail_until=t)), "錯誤")


def test_min_spend_and_surcharge_rules(tmp_path):
    base = real_rows()
    assert "E012" in codes(run(tmp_path, with_store(base, min_spend=80)), "錯誤")                        # 缺計算方式
    assert "E012" in codes(run(tmp_path, with_store(base, min_spend_basis="每人")), "錯誤")               # 缺金額
    assert "E012" in codes(run(tmp_path, with_store(base, min_spend=70, min_spend_basis="未確認")), "錯誤")   # 方式不明卻標示成本完整
    ok = run(tmp_path, with_store(base, min_spend=70, min_spend_basis="未確認", cost_complete="否", dining_note="黑板低消 70 元"))
    assert codes(ok, "錯誤") == [] and ok.data.stores[0]["cost_complete"] is False
    full = run(tmp_path, with_store(base, min_spend=80, min_spend_basis="每人", surcharge=90, dining_note="店內個人低消 80 元；共鍋每人加收 90 元"))
    s = full.data.stores[0]
    assert codes(full, "錯誤") == [] and (s["min_spend_twd"], s["min_spend_basis"], s["surcharge_per_person_twd"], s["cost_complete"]) == (80, "per_person", 90, True)
    assert "W006" in codes(run(tmp_path, with_store(base, surcharge=90)), "警告")                          # 有附加費卻沒有公開說明
    assert "E003" in codes(run(tmp_path, with_store(base, surcharge=0)), "錯誤")


def test_hours_source_must_exist_and_missing_source_is_warned(tmp_path):
    base = real_rows()
    assert "E008" in codes(run(tmp_path, with_store(base, hours_source_code="S999")), "錯誤")
    assert "W007" in codes(run(tmp_path, base), "警告")                                                   # 有營業時間但未標明來源
    ok = run(tmp_path, with_store(base, hours_source_code="S901"))
    assert "W007" not in [i.code for i in ok.issues if i.key == base[ST][0]["code"]]


# ------------------------------------------------------------------ 公開條件預覽（與資料庫 view 一致）
def vis(res):
    return {v["code"]: v["visible"] for v in res.visibility}


def test_visibility_preview_matches_new_rule(tmp_path):
    base = real_rows()
    for m in base[M]:
        if m["store_code"] == "R002":
            m["price"] = None; m["price_confirmed_at"] = None
    assert vis(run(tmp_path, base))["R002"] is False                       # 價格只是空白（尚未確認）→ 不公開
    for m in base[M]:
        if m["store_code"] == "R002":
            m["price_mode"] = "現場標價"
    assert vis(run(tmp_path, base))["R002"] is True                        # 明示現場標價 → 可公開
    base2 = copy.deepcopy(base)
    for m in base2[M]:
        if m["store_code"] == "R002":
            m["price_mode"] = "價格未提供"
    assert vis(run(tmp_path, base2))["R002"] is True
    for s in base2[ST]:
        if s["code"] == "R002":
            s["lifecycle"] = "待確認"
    assert vis(run(tmp_path, base2))["R002"] is False                      # 營運沒確認就不公開


def test_old_workbook_without_new_columns_still_reads(tmp_path):
    p = build_workbook(tmp_path / "old.xlsx", real_rows())
    wb = load_workbook(p)
    new_headers = {c.header for c in S.STORE_COLS if c.optional} | {c.header for c in S.MENU_COLS if c.optional}
    for name in (S.SHEET_STORE, S.SHEET_MENU):
        ws = wb[name]
        for col in sorted([c.column for c in ws[1] if c.value in new_headers], reverse=True):
            ws.delete_cols(col)
    wb.save(p)
    res = validate(read_workbook(p), TODAY)
    assert [i for i in res.issues if i.code == "E000"] == [] and codes(res, "錯誤") == []
    assert res.data.menu[0]["price_mode"] == "fixed" and res.data.stores[0]["cost_complete"] is True


# ------------------------------------------------------------------ 匯入（本機資料庫，套用全部 migration）
def test_import_writes_new_columns_and_public_views(db, tmp_path):
    admin, etl, _ = db
    rows = real_rows()
    rows[S.SHEET_SOURCE].append(dict(code="S950", source_type="其他", public_label="Google Maps 營業時間（查閱，未向店家確認）", retrieved_on=D(1)))
    rows[ST][0].update(min_spend=80, min_spend_basis="每人", surcharge=90, dining_note="店內個人低消 80 元；共鍋每人加收 90 元", hours_source_code="S950")
    rows[M][0].update(price_evidence="菜單照片", avail_weekdays="週三、週四", avail_note="週三、週四限定")
    rows[M][1].update(price_mode="秤重計價", weight_unit_g=100, price=90, price_confirmed_at=D(1))
    rows[M][2].update(price_mode="現場標價", price=None, price_confirmed_at=None)
    wb, res = load(tmp_path, rows)
    assert codes(res, "錯誤") == []
    plan = plan_of(etl, wb, res)
    I.execute_import(etl, res, plan, plan.plan_id)
    r = admin.execute("select min_spend_twd, min_spend_basis, surcharge_per_person_twd, cost_complete, dining_note from private.restaurants where code = %s",
                      (rows[ST][0]["code"],)).fetchone()
    assert r == (80, "per_person", 90, True, "店內個人低消 80 元；共鍋每人加收 90 元")
    m = admin.execute("select code, price_mode, weight_unit_g, price_evidence, avail_weekdays, avail_note from private.menu_items order by code limit 3").fetchall()
    assert m[0][1:] == ("fixed", None, "menu_photo", [3, 4], "週三、週四限定") and m[1][1:3] == ("by_weight", 100) and m[2][1] == "on_site"
    pub = admin.execute("select dining_note, hours_source_id is not null from api.v_restaurants where code = %s", (rows[ST][0]["code"],), role="anon").fetchone()
    assert pub == ("店內個人低消 80 元；共鍋每人加收 90 元", True)
    assert admin.execute("select count(*) from api.v_sources_public where public_label like 'Google Maps 營業時間%'", role="anon").fetchone()[0] == 1
    # 冪等：第二次全部未變動
    plan2 = plan_of(etl, wb, res)
    assert all(a.kind == "unchanged" for a in plan2.actions)


def test_pre_p11_hashes_are_recognised_not_reported_as_conflict(db, tmp_path):
    """P11 之前匯入的列，資料庫存的是舊格式雜湊；Excel 之後修改時應是『更新』，內容沒變時是『補記雜湊』，不能變成衝突。"""
    admin, etl, _ = db
    rows = real_rows()
    wb, res = load(tmp_path, rows)
    plan = plan_of(etl, wb, res); I.execute_import(etl, res, plan, plan.plan_id)
    # 模擬舊版 ETL：把 stored hash 改成「沒有 P11 欄位」時算出的值
    units = I.excel_units(res)
    for ent, table in (("restaurants", "restaurants"), ("menu_items", "menu_items")):
        for code, u in units[ent].items():
            admin.execute(f"update private.{table} set etl_row_hash = %s where code = %s", (I.legacy_hash(ent, u["c"]), code))
    plan_same = plan_of(etl, wb, res)
    kinds = {(a.entity, a.kind) for a in plan_same.actions if a.entity in ("restaurants", "menu_items")}
    assert kinds == {("restaurants", "adopt"), ("menu_items", "adopt")} and not plan_same.conflicts
    rows[M][0]["description"] = "新的公開說明"
    wb2, res2 = load(tmp_path, rows)
    plan2 = plan_of(etl, wb2, res2)
    assert not plan2.conflicts
    assert [(a.entity, a.code, a.kind) for a in plan2.actions if a.kind == "update"] == [("menu_items", rows[M][0]["code"], "update")]
    I.execute_import(etl, res2, plan2, plan2.plan_id)
    assert admin.execute("select description from private.menu_items where code = %s", (rows[M][0]["code"],)).fetchone()[0] == "新的公開說明"


def test_import_refuses_when_database_has_no_p11_columns(db, tmp_path, monkeypatch):
    _, etl, _ = db
    monkeypatch.setattr(I, "fetch_db_meta", lambda conn: {"tags": {}, "stale_days": 180, "p11": False})
    wb, res = load(tmp_path, real_rows())
    try:
        plan_of(etl, wb, res)
    except I.ImportRefused as e:
        assert "20261214000100" in str(e)
    else:
        raise AssertionError("應拒絕尚未套用 migration 的資料庫")


# ------------------------------------------------------------------ 參考價格（價格狀態）
def test_reference_price_rules(tmp_path):
    base = real_rows()
    # 參考價格：必須有價格與價格依據
    assert "E011" in codes(run(tmp_path, with_item(base, price_status="參考價格")), "錯誤")
    ok = run(tmp_path, with_item(base, price_status="參考價格", price_evidence="菜單照片"))
    assert codes(ok, "錯誤") == [] and ok.data.menu[0]["price_status"] == "reference"
    # 現場標價不可能有參考價格
    assert "E011" in codes(run(tmp_path, with_item(base, price_status="參考價格", price_evidence="菜單照片", price_mode="現場標價", price=None, price_confirmed_at=None)), "錯誤")
    # 預設為確認價格；不在清單的值被拒絕
    assert run(tmp_path, base).data.menu[0]["price_status"] == "confirmed"
    assert "E005" in codes(run(tmp_path, with_item(base, price_status="大概")), "錯誤")


def test_reference_price_is_imported_and_published_as_reference(db, tmp_path):
    admin, etl, _ = db
    rows = real_rows()
    rows[M][0].update(price_status="參考價格", price_evidence="菜單照片")
    wb, res = load(tmp_path, rows)
    plan = plan_of(etl, wb, res)
    I.execute_import(etl, res, plan, plan.plan_id)
    code = rows[M][0]["code"]
    assert admin.execute("select price_status from private.menu_items where code = %s", (code,)).fetchone()[0] == "reference"
    assert admin.execute("select price_status, price_evidence from api.v_menu_items where code = %s", (code,), role="anon").fetchone() == ("reference", "menu_photo")
    assert all(a.kind == "unchanged" for a in plan_of(etl, wb, res).actions)
