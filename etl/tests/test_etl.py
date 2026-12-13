from __future__ import annotations

import copy
from datetime import date, time, timedelta
from pathlib import Path

import pytest
from openpyxl import load_workbook

from ndhu_food_etl import schema as S
from ndhu_food_etl.cli import main
from ndhu_food_etl.example_data import example_rows
from ndhu_food_etl.reader import read_workbook
from ndhu_food_etl.template import build_workbook
from ndhu_food_etl.validate import validate

TODAY = date(2026, 12, 11)
D = lambda n: TODAY - timedelta(days=n)  # noqa: E731


def real_rows():
    """把範例改成「像真實資料」的乾淨基準：移除範例標記，供各測試在此基礎上製造單一錯誤。"""
    rows = copy.deepcopy(example_rows(TODAY))
    for s in rows[S.SHEET_STORE]:
        s["code"] = s["code"].replace("X", "R")
        s["name"] = s["name"].replace("範例．", "")
    for sh in (S.SHEET_MENU, S.SHEET_HOURS, S.SHEET_CHANGE):
        for r in rows[sh]:
            for k in ("code", "store_code"):
                if r.get(k): r[k] = r[k].replace("X", "R")
    for src in rows[S.SHEET_SOURCE]:
        src["public_label"] = src["public_label"].replace("（範例）", "")
    rows[S.SHEET_STORE] = [s for s in rows[S.SHEET_STORE] if s["code"] != "R004"]
    rows[S.SHEET_MENU] = [m for m in rows[S.SHEET_MENU] if m["store_code"] != "R004"]
    return rows


def run(tmp_path: Path, rows, today=TODAY):
    p = build_workbook(tmp_path / "t.xlsx", rows)
    return validate(read_workbook(p), today)


def codes(res, level=None):
    return sorted({i.code for i in res.issues if level is None or i.level == level})


def test_blank_template_is_valid_and_has_all_sheets(tmp_path):
    p = build_workbook(tmp_path / "blank.xlsx")
    wb = load_workbook(p)
    assert wb.sheetnames == [S.SHEET_README, *S.DATA_SHEETS, S.SHEET_REF]
    for name, cols in S.SHEET_COLS.items():
        assert [c.value for c in wb[name][1]][: len(cols)] == [c.header for c in cols]
        assert wb[name].freeze_panes
        assert len(wb[name].data_validations.dataValidation) >= 1
    res = validate(read_workbook(p), TODAY)
    assert res.issues == [] and res.stats["stores"] == 0


def test_template_has_dropdowns_and_date_rules(tmp_path):
    ws = load_workbook(build_workbook(tmp_path / "b.xlsx"))[S.SHEET_MENU]
    dvs = {tuple(str(r) for r in dv.sqref.ranges)[0].split(":")[0]: dv for dv in ws.data_validations.dataValidation}
    role = next(dv for dv in ws.data_validations.dataValidation if dv.type == "list" and "主餐" in (dv.formula1 or ""))
    assert "套餐" in role.formula1
    assert any(dv.type == "date" and dv.formula1 == "TODAY()" for dv in ws.data_validations.dataValidation)
    assert any(dv.type == "whole" for dv in ws.data_validations.dataValidation)
    assert any(dv.type == "list" and "店家基本資料" in (dv.formula1 or "") for dv in ws.data_validations.dataValidation)
    assert ws.conditional_formatting  # 150/180 天預警
    assert dvs


def test_example_workbook_passes_with_expected_warnings(tmp_path):
    p = build_workbook(tmp_path / "ex.xlsx", example_rows(TODAY), example=True)
    res = validate(read_workbook(p), TODAY)
    assert res.errors == []
    assert {"W900", "W001", "W002", "W003"} <= set(codes(res, "警告"))
    vis = {v["code"]: v for v in res.visibility}
    assert vis["X001"]["visible"] and vis["X001"]["completeness"] == "complete"
    assert vis["X003"]["visible"] and vis["X003"]["completeness"] == "complete"
    assert vis["X002"]["visible"] and vis["X002"]["completeness"] == "basic_valid"   # 週日缺、時間確認 160 天
    assert not vis["X004"]["visible"]


def test_clean_real_like_data_has_no_errors_or_example_flags(tmp_path):
    res = run(tmp_path, real_rows())
    assert res.errors == [], res.errors
    assert "W900" not in codes(res)


def mutate(tmp_path, fn):
    rows = real_rows(); fn(rows)
    return run(tmp_path, rows)


def test_E001_duplicates(tmp_path):
    res = mutate(tmp_path, lambda r: r[S.SHEET_STORE].append(dict(r[S.SHEET_STORE][0])))
    assert "E001" in codes(res, "錯誤")
    def same_name(r):
        s = dict(r[S.SHEET_STORE][0]); s["code"] = "R777"; s["name"] = s["name"].replace("．", " ")
        r[S.SHEET_STORE].append(s)
    assert "E001" in codes(mutate(tmp_path, same_name), "錯誤")
    res = mutate(tmp_path, lambda r: r[S.SHEET_MENU].append(dict(r[S.SHEET_MENU][0])))
    assert "E001" in codes(res, "錯誤")


def test_E002_required(tmp_path):
    res = mutate(tmp_path, lambda r: r[S.SHEET_STORE][0].update(name=None))
    assert any(i.code == "E002" and i.column == "店家名稱" for i in res.issues)
    res = mutate(tmp_path, lambda r: r[S.SHEET_STORE][0].update(source_code=None))
    assert any(i.code == "E002" and i.column == "資料來源代碼" for i in res.issues)
    res = mutate(tmp_path, lambda r: r[S.SHEET_STORE][0].update(operation_confirmed_at=None))
    assert any(i.code == "E002" and i.column == "營運確認日期" for i in res.issues)
    res = mutate(tmp_path, lambda r: r[S.SHEET_STORE][0].update(store_types=[]))
    assert any(i.code == "E002" and i.column == "店家類型" for i in res.issues)


@pytest.mark.parametrize("price", [0, -5, 12.5, "abc"])
def test_E003_bad_price(tmp_path, price):
    res = mutate(tmp_path, lambda r: r[S.SHEET_MENU][0].update(price=price))
    assert "E003" in codes(res, "錯誤")


def test_E004_price_date_pairing(tmp_path):
    assert "E004" in codes(mutate(tmp_path, lambda r: r[S.SHEET_MENU][0].update(price_confirmed_at=None)), "錯誤")
    assert "E004" in codes(mutate(tmp_path, lambda r: r[S.SHEET_MENU][0].update(price=None)), "錯誤")
    res = mutate(tmp_path, lambda r: r[S.SHEET_MENU][0].update(price=None, price_confirmed_at=None))
    assert "E003" not in codes(res) and "E004" not in codes(res)    # 價格留空＝未確認，不是錯誤


def test_E005_enums_and_tags(tmp_path):
    for field, value in (("role", "主菜"), ("is_meal", "也許"), ("vegetarian", "素"), ("dish_kinds", ["魔法料理"])):
        assert "E005" in codes(mutate(tmp_path, lambda r, f=field, v=value: r[S.SHEET_MENU][0].update({f: v})), "錯誤"), field
    assert "E005" in codes(mutate(tmp_path, lambda r: r[S.SHEET_STORE][0].update(store_types=["不存在"])), "錯誤")
    assert "E005" in codes(mutate(tmp_path, lambda r: r[S.SHEET_STORE][0].update(lifecycle="開店中")), "錯誤")


def test_multi_value_separators_and_new_tag_in_ref_sheet(tmp_path):
    rows = real_rows(); rows[S.SHEET_STORE][0]["store_types"] = "正餐, 小吃／早餐"
    res = run(tmp_path, rows)
    assert res.errors == []
    assert res.data.stores[0]["store_types"] == ["正餐", "小吃", "早餐"]


def test_E006_hours(tmp_path):
    base = lambda **kw: dict(store_code="R001", weekday="週三", **kw)  # noqa: E731
    def only(rows, extra):
        rows[S.SHEET_HOURS] = [h for h in rows[S.SHEET_HOURS] if not (h["store_code"] == "R001" and h["weekday"] == "週三")] + extra
    cases = {
        "營業缺時間": [base(day_status="營業")],
        "開始等於結束": [base(day_status="營業", open_time=time(10), close_time=time(10))],
        "時段重疊": [base(period_no=1, day_status="營業", open_time=time(11), close_time=time(14)), base(period_no=2, day_status="營業", open_time=time(13), close_time=time(15))],
        "公休卻有時間": [base(day_status="固定公休", open_time=time(10), close_time=time(12))],
        "公休多列": [base(period_no=1, day_status="固定公休"), base(period_no=2, day_status="固定公休")],
        "混合狀態": [base(period_no=1, day_status="營業", open_time=time(11), close_time=time(14)), base(period_no=2, day_status="固定公休")],
        "24小時又有時間": [base(day_status="營業", is_24h="是", open_time=time(1), close_time=time(2))],
        "序號重複": [base(day_status="營業", open_time=time(11), close_time=time(12)), base(day_status="營業", open_time=time(13), close_time=time(14))],
        "序號超出": [base(period_no=7, day_status="營業", open_time=time(11), close_time=time(12))],
        "時間格式": [base(day_status="營業", open_time="下午", close_time=time(12))],
    }
    for label, extra in cases.items():
        rows = real_rows(); only(rows, extra)
        expect = "E001" if label == "序號重複" else "E006"   # 同一天同序號＝重複鍵
        assert expect in codes(run(tmp_path, rows), "錯誤"), label


def test_E006_overnight_cross_day_overlap_and_valid_variants(tmp_path):
    def setup(rows, extra):
        rows[S.SHEET_HOURS] = [h for h in rows[S.SHEET_HOURS] if h["store_code"] != "R001"] + extra
    # 週二 22:00–03:00 延伸到週三凌晨；週三 02:00 開始 → 重疊
    rows = real_rows(); setup(rows, [dict(store_code="R001", weekday="週二", day_status="營業", open_time=time(22), close_time=time(3)),
                                     dict(store_code="R001", weekday="週三", day_status="營業", open_time=time(2), close_time=time(9))])
    assert "E006" in codes(run(tmp_path, rows), "錯誤")
    # 週日跨午夜延伸到週一（週循環）
    rows = real_rows(); setup(rows, [dict(store_code="R001", weekday="週日", day_status="營業", open_time=time(22), close_time=time(3)),
                                     dict(store_code="R001", weekday="週一", day_status="營業", open_time=time(1), close_time=time(5))])
    assert "E006" in codes(run(tmp_path, rows), "錯誤")
    # 合法：緊鄰、跨午夜接隔天正常時段、24 小時、公休
    rows = real_rows(); setup(rows, [
        dict(store_code="R001", weekday="週一", period_no=1, day_status="營業", open_time=time(11), close_time=time(14)),
        dict(store_code="R001", weekday="週一", period_no=2, day_status="營業", open_time=time(14), close_time=time(17)),
        dict(store_code="R001", weekday="週二", day_status="營業", open_time=time(18), close_time=time(2)),
        dict(store_code="R001", weekday="週三", day_status="營業", open_time=time(2), close_time=time(9)),
        dict(store_code="R001", weekday="週四", day_status="營業", is_24h="是"),
        dict(store_code="R001", weekday="週五", day_status="固定公休"), dict(store_code="R001", weekday="週六", day_status="未確認"),
    ])
    assert run(tmp_path, rows).errors == []


def test_E007_dates(tmp_path):
    fut = TODAY + timedelta(days=1)
    for sheet, field in ((S.SHEET_STORE, "operation_confirmed_at"), (S.SHEET_STORE, "hours_confirmed_at"), (S.SHEET_MENU, "price_confirmed_at"), (S.SHEET_SOURCE, "retrieved_on")):
        res = mutate(tmp_path, lambda r, s=sheet, f=field: r[s][0].update({f: fut}))
        assert any(i.code == "E007" for i in res.errors), field
    assert "E007" in codes(mutate(tmp_path, lambda r: r[S.SHEET_STORE][0].update(operation_confirmed_at="2026-13-45")), "錯誤")
    assert "E007" in codes(mutate(tmp_path, lambda r: r[S.SHEET_STORE][0].update(operation_confirmed_at="昨天")), "錯誤")
    assert mutate(tmp_path, lambda r: r[S.SHEET_STORE][0].update(operation_confirmed_at=TODAY)).errors == []   # 今天可以
    assert mutate(tmp_path, lambda r: r[S.SHEET_STORE][0].update(operation_confirmed_at="2026/12/01")).errors == []
    ch = lambda r: r[S.SHEET_CHANGE][0].update(end_date=r[S.SHEET_CHANGE][0]["start_date"] - timedelta(days=1))  # noqa: E731
    assert "E007" in codes(mutate(tmp_path, ch), "錯誤")


def test_E008_foreign_keys(tmp_path):
    assert "E008" in codes(mutate(tmp_path, lambda r: r[S.SHEET_MENU][0].update(store_code="R999")), "錯誤")
    assert "E008" in codes(mutate(tmp_path, lambda r: r[S.SHEET_HOURS][0].update(store_code="R999")), "錯誤")
    assert "E008" in codes(mutate(tmp_path, lambda r: r[S.SHEET_CHANGE][0].update(store_code="R999")), "錯誤")
    assert "E008" in codes(mutate(tmp_path, lambda r: r[S.SHEET_STORE][0].update(source_code="S999")), "錯誤")
    assert "E008" in codes(mutate(tmp_path, lambda r: r[S.SHEET_MENU][0].update(source_code="S999")), "錯誤")


def test_E009_code_format(tmp_path):
    assert "E009" in codes(mutate(tmp_path, lambda r: r[S.SHEET_STORE][0].update(code="r1")), "錯誤")
    assert "E009" in codes(mutate(tmp_path, lambda r: r[S.SHEET_MENU][0].update(code="R001-X1")), "錯誤")
    assert "E009" in codes(mutate(tmp_path, lambda r: r[S.SHEET_MENU][0].update(code="R002-M001")), "錯誤")   # 前綴與店家不一致
    assert "E009" in codes(mutate(tmp_path, lambda r: r[S.SHEET_SOURCE][0].update(code="SRC1")), "錯誤")
    assert "E009" in codes(mutate(tmp_path, lambda r: r[S.SHEET_CHANGE][0].update(code="C1")), "錯誤")


def test_E010_mobile_phone_warning_only(tmp_path):
    res = mutate(tmp_path, lambda r: r[S.SHEET_STORE][0].update(phone="0912-345-678"))
    assert res.errors == [] and "E010" in codes(res, "警告")
    assert "E010" not in codes(mutate(tmp_path, lambda r: r[S.SHEET_STORE][0].update(phone="03-8123456")))


def test_W001_W002_W003_W004(tmp_path):
    assert "W001" in codes(mutate(tmp_path, lambda r: r[S.SHEET_MENU][0].update(is_meal="未確認")), "警告")
    res = mutate(tmp_path, lambda r: r[S.SHEET_HOURS].__setitem__(slice(None), [h for h in r[S.SHEET_HOURS] if h["store_code"] != "R001"]))
    assert "W002" in codes(res, "警告")
    res = mutate(tmp_path, lambda r: r[S.SHEET_STORE][0].update(operation_confirmed_at=D(160)))
    assert any(i.code == "W003" and "天後過期" in i.message for i in res.issues)
    res = mutate(tmp_path, lambda r: r[S.SHEET_MENU][0].update(price_confirmed_at=D(200)))
    assert any(i.code == "W003" and "過期" in i.message for i in res.issues)
    def no_price(r):
        for m in r[S.SHEET_MENU]:
            if m["store_code"] == "R001": m.update(price=None, price_confirmed_at=None)
    res = mutate(tmp_path, no_price)
    assert "W004" in codes(res, "警告") and not {v["code"]: v for v in res.visibility}["R001"]["visible"]


def test_visibility_matches_180_day_boundary(tmp_path):
    vis = lambda res: {v["code"]: v["visible"] for v in res.visibility}  # noqa: E731
    assert vis(mutate(tmp_path, lambda r: r[S.SHEET_STORE][0].update(operation_confirmed_at=D(180))))["R001"] is True
    assert vis(mutate(tmp_path, lambda r: r[S.SHEET_STORE][0].update(operation_confirmed_at=D(181))))["R001"] is False
    def price(n):
        def f(r):
            for m in r[S.SHEET_MENU]:
                if m["store_code"] == "R001": m["price_confirmed_at"] = D(n)
        return f
    assert vis(mutate(tmp_path, price(180)))["R001"] is True
    assert vis(mutate(tmp_path, price(181)))["R001"] is False
    def stale_hours(r): r[S.SHEET_STORE][0]["hours_confirmed_at"] = D(181)
    res = mutate(tmp_path, stale_hours)
    assert {v["code"]: v for v in res.visibility}["R001"]["completeness"] == "basic_valid"


def test_hours_without_confirm_date_is_error(tmp_path):
    assert any(i.code == "E002" and i.column == "營業時間確認日期" for i in mutate(tmp_path, lambda r: r[S.SHEET_STORE][0].update(hours_confirmed_at=None)).issues)


def test_missing_sheet_and_column_are_fatal(tmp_path):
    p = build_workbook(tmp_path / "x.xlsx", real_rows())
    wb = load_workbook(p); del wb[S.SHEET_MENU]; wb.save(p)
    res = validate(read_workbook(p), TODAY)
    assert any(i.code == "E000" and "菜單與價格" in i.message for i in res.issues) and res.stats.get("fatal")
    p = build_workbook(tmp_path / "y.xlsx", real_rows())
    wb = load_workbook(p); wb[S.SHEET_STORE]["B1"] = "名稱"; wb.save(p)
    assert any(i.code == "E000" and "店家名稱" in i.message for i in validate(read_workbook(p), TODAY).issues)


def test_text_cells_and_whitespace_are_normalized(tmp_path):
    rows = real_rows()
    rows[S.SHEET_STORE][0].update(name="  志學小廚  ", operation_confirmed_at="2026-12-01")
    rows[S.SHEET_MENU][0].update(price="85")
    rows[S.SHEET_HOURS][0].update(open_time="11:00", close_time="14:00")
    res = run(tmp_path, rows)
    assert res.errors == [] and res.data.stores[0]["name"] == "志學小廚" and res.data.menu[0]["price_twd"] == 85


def test_example_data_is_detected_by_code_and_by_name(tmp_path):
    assert "W900" in codes(validate(read_workbook(build_workbook(tmp_path / "e.xlsx", example_rows(TODAY), example=True)), TODAY))
    assert "W900" in codes(mutate(tmp_path, lambda r: r[S.SHEET_STORE][0].update(name="測試小吃店")))
    assert "W900" in codes(mutate(tmp_path, lambda r: r[S.SHEET_STORE][0].update(code="X001")))
    assert "W900" in codes(mutate(tmp_path, lambda r: r[S.SHEET_MENU][0].update(name="模擬便當")))


def test_cli_exit_codes_and_reports(tmp_path, capsys):
    good = build_workbook(tmp_path / "good.xlsx", real_rows())
    out = tmp_path / "out"
    assert main(["dry-run", str(good), "--out", str(out), "--today", TODAY.isoformat()]) == 0
    names = sorted(p.name for p in out.iterdir())
    assert any(n.endswith(".csv") and "visibility" not in n for n in names) and any(n.endswith(".md") for n in names)
    md = next(out.glob("*.md")).read_text(encoding="utf-8")
    assert "沒有連線也沒有寫入任何資料庫" in md and "預計公開店家" in md
    assert main(["validate", str(good), "--out", str(out), "--today", TODAY.isoformat(), "--strict"]) == 1   # 有警告 + strict
    rows = real_rows(); rows[S.SHEET_MENU][0]["price"] = -1
    bad = build_workbook(tmp_path / "bad.xlsx", rows)
    assert main(["validate", str(bad), "--out", str(out), "--today", TODAY.isoformat()]) == 1
    assert main(["validate", str(tmp_path / "nope.xlsx")]) == 2
    assert main(["import", str(good), "--today", TODAY.isoformat()]) == 3   # 未設定資料庫連線
    capsys.readouterr()
    tpl = tmp_path / "tpl.xlsx"
    assert main(["template", "--out", str(tpl)]) == 0 and tpl.exists()


def test_committed_templates_are_current(tmp_path):
    """data/templates 內提交的範本必須能通過驗證（空白）與符合預期（範例）。"""
    root = Path(__file__).resolve().parents[2] / "data" / "templates"
    blank = root / "志學食光_店家資料範本.xlsx"
    example = root / "志學食光_店家資料_範例（虛構）.xlsx"
    if not blank.exists():
        pytest.skip("尚未產生範本")
    assert validate(read_workbook(blank), TODAY).issues == []
    res = validate(read_workbook(example), date.today())
    assert res.errors == []
