"""驗證 Excel 內容（E001–E010、W001–W004、W005、W900）；不連線任何資料庫。"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import date, datetime, time, timedelta
from typing import Any

from . import schema as S
from .reader import Issue, Workbook

_MOBILE = re.compile(r"^(\+?886)?-?0?9\d{2}[- ]?\d{3}[- ]?\d{3}$")
_MULTI_SPLIT = re.compile(r"[、,，/／;；\s]+")
EXAMPLE_WORDS = ("範例", "虛構", "測試", "模擬", "示範")


def looks_example(*texts) -> bool:
    return any(w in str(t or "") for t in texts for w in EXAMPLE_WORDS)


def norm_name(s: str) -> str:
    return re.sub(r"[\s\-－—_()（）·．.，,、]", "", s).lower()


@dataclass
class Checked:
    stores: list[dict] = field(default_factory=list)
    menu: list[dict] = field(default_factory=list)
    hours: list[dict] = field(default_factory=list)
    changes: list[dict] = field(default_factory=list)
    sources: list[dict] = field(default_factory=list)


@dataclass
class Result:
    issues: list[Issue]
    data: Checked
    stats: dict[str, Any]
    visibility: list[dict]

    @property
    def errors(self) -> list[Issue]:
        return [i for i in self.issues if i.level == "錯誤"]

    @property
    def warnings(self) -> list[Issue]:
        return [i for i in self.issues if i.level == "警告"]


class _Ctx:
    def __init__(self, today: date, issues: list[Issue]):
        self.today, self.issues = today, issues

    def err(self, code: str, sheet: str, row: int | None, col: str, msg: str, key: str = "") -> None:
        self.issues.append(Issue("錯誤", code, sheet, row, col, msg, key))

    def warn(self, code: str, sheet: str, row: int | None, col: str, msg: str, key: str = "") -> None:
        self.issues.append(Issue("警告", code, sheet, row, col, msg, key))

    # ---- 欄位解析 ----
    def date(self, v: Any, sheet: str, row: int, col: str, key: str = "", future_ok: bool = False) -> date | None:
        if v is None:
            return None
        d: date | None = None
        if isinstance(v, datetime): d = v.date()
        elif isinstance(v, date): d = v
        elif isinstance(v, str):
            m = re.fullmatch(r"(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})", v)
            if m:
                try: d = date(int(m[1]), int(m[2]), int(m[3]))
                except ValueError: d = None
        if d is None:
            self.err("E007", sheet, row, col, f"日期格式錯誤：{v!r}（請用 YYYY-MM-DD）", key)
            return None
        if not future_ok and d > self.today:
            self.err("E007", sheet, row, col, f"日期不得晚於今天（{d.isoformat()}）", key)
            return None
        return d

    def time(self, v: Any, sheet: str, row: int, col: str, key: str = "") -> time | None:
        if v is None:
            return None
        if isinstance(v, datetime): return v.time().replace(second=0, microsecond=0)
        if isinstance(v, time): return v.replace(second=0, microsecond=0)
        if isinstance(v, (int, float)) and 0 <= v < 1:
            mins = round(v * 1440)
            return time(mins // 60 % 24, mins % 60)
        if isinstance(v, str):
            m = re.fullmatch(r"(\d{1,2}):(\d{2})(?::\d{2})?", v)
            if m and int(m[1]) < 24 and int(m[2]) < 60:
                return time(int(m[1]), int(m[2]))
        self.err("E006", sheet, row, col, f"時間格式錯誤：{v!r}（請用 24 小時制 HH:MM）", key)
        return None

    def integer(self, v: Any, sheet: str, row: int, col: str, code: str, lo: int, hi: int | None = None, key: str = "") -> int | None:
        if v is None:
            return None
        n: int | None = None
        if isinstance(v, bool): n = None
        elif isinstance(v, int): n = v
        elif isinstance(v, float) and v.is_integer(): n = int(v)
        elif isinstance(v, str) and re.fullmatch(r"\d+", v): n = int(v)
        if n is None or n < lo or (hi is not None and n > hi):
            rng = f"{lo}～{hi}" if hi is not None else f"≥ {lo}"
            self.err(code, sheet, row, col, f"必須是整數（{rng}）：{v!r}", key)
            return None
        return n

    def enum(self, v: Any, mapping: dict, sheet: str, row: int, col: str, key: str = "") -> Any:
        if v is None:
            return None
        if v in mapping:
            return mapping[v]
        self.err("E005", sheet, row, col, f"「{v}」不在允許清單（{'、'.join(mapping)}）", key)
        return None

    def multi(self, v: Any, allowed: set[str], kind: str, sheet: str, row: int, col: str, key: str = "") -> list[str]:
        if v is None:
            return []
        out: list[str] = []
        for part in _MULTI_SPLIT.split(str(v)):
            if not part: continue
            if part not in allowed:
                self.err("E005", sheet, row, col, f"{kind}「{part}」不在分類清單（可用：{'、'.join(sorted(allowed))}）", key)
            elif part not in out:
                out.append(part)
        return out


def _dups(ctx: _Ctx, sheet: str, rows: list[dict], key: str, label: str) -> None:
    seen: dict[str, int] = {}
    for r in rows:
        k = r.get(key)
        if not k: continue
        if k in seen:
            ctx.err("E001", sheet, r["_row"], label, f"{label}重複：{k}（與第 {seen[k]} 列相同）", str(k))
        else:
            seen[k] = r["_row"]


def _overlap(periods: list[tuple[int, int, int, int]]) -> tuple[int, int] | None:
    """periods：(星期1-7, 開始分鐘, 結束分鐘, 序號)；以一週為環（10080 分鐘）檢查重疊，回傳重疊的兩個序號。"""
    ivs: list[tuple[int, int, int]] = []
    for w, s, e, n in periods:
        a = (w - 1) * 1440 + s
        b = (w - 1) * 1440 + (e if e > s else e + 1440)
        if b > 10080:
            ivs += [(a, 10080, n), (0, b - 10080, n)]
        else:
            ivs.append((a, b, n))
    ivs.sort()
    for i in range(len(ivs) - 1):
        for j in range(i + 1, len(ivs)):
            if ivs[j][0] >= ivs[i][1]: break
            return ivs[i][2], ivs[j][2]
    return None


def validate(wb: Workbook, today: date) -> Result:
    issues = list(wb.issues)
    ctx = _Ctx(today, issues)
    out = Checked()
    if any(i.code == "E000" for i in issues):
        return Result(issues, out, {"fatal": True}, [])

    tags = {k: set(wb.ref_lists.get(k) or S.DEFAULT_TAGS[k]) for k in S.DEFAULT_TAGS}
    for k, vals in tags.items():
        extra = sorted(vals - set(S.DEFAULT_TAGS[k]))
        if extra:
            ctx.warn("W005", S.SHEET_REF, None, k, f"分類清單新增了「{'、'.join(extra)}」：匯入前須先在資料庫 private.tag_ref 新增，否則會被拒絕")

    R = wb.rows
    sources, stores, menu, hours, changes = (R.get(S.SHEET_SOURCE, []), R.get(S.SHEET_STORE, []), R.get(S.SHEET_MENU, []),
                                             R.get(S.SHEET_HOURS, []), R.get(S.SHEET_CHANGE, []))
    def required(sheet: str, cols: tuple[S.Col, ...], rows: list[dict]) -> None:
        for r in rows:
            for c in cols:
                if c.required and r.get(c.key) is None:
                    ctx.err("E002", sheet, r["_row"], c.header, f"必填欄位「{c.header}」未填", str(r.get("code") or r.get("store_code") or ""))
    for sheet, rows in ((S.SHEET_SOURCE, sources), (S.SHEET_STORE, stores), (S.SHEET_MENU, menu), (S.SHEET_HOURS, hours), (S.SHEET_CHANGE, changes)):
        required(sheet, S.SHEET_COLS[sheet], rows)
    for sheet, rows in ((S.SHEET_SOURCE, sources), (S.SHEET_STORE, stores), (S.SHEET_MENU, menu), (S.SHEET_CHANGE, changes)):
        _dups(ctx, sheet, rows, "code", S.SHEET_COLS[sheet][0].header)

    # ---------- 資料來源 ----------
    source_codes: set[str] = set()
    for r in sources:
        n, c = r["_row"], r.get("code")
        if c and not S.RE_SOURCE.match(c): ctx.err("E009", S.SHEET_SOURCE, n, "資料來源代碼", f"格式不符（應為 S001 這類）：{c}", c)
        if c: source_codes.add(c)
        if r.get("source_type") and r["source_type"] not in tags["來源類型"]:
            ctx.err("E005", S.SHEET_SOURCE, n, "來源類型", f"「{r['source_type']}」不在分類清單", c or "")
        rd = ctx.date(r.get("retrieved_on"), S.SHEET_SOURCE, n, "取得日期", c or "")
        if looks_example(r.get("public_label")):
            ctx.warn("W900", S.SHEET_SOURCE, n, "公開顯示名稱", "範例資料：這份檔案不得匯入正式資料庫", c or "")
        out.sources.append(dict(code=c, source_type=r.get("source_type"), public_label=r.get("public_label"), retrieved_on=rd,
                                reference=r.get("reference"), internal_note=r.get("internal_note"), _row=n))

    # ---------- 店家 ----------
    store_codes: set[str] = set()
    seen_name_addr: dict[str, tuple[int, str]] = {}
    store_by_code: dict[str, dict] = {}
    for r in stores:
        n, c = r["_row"], r.get("code")
        sh = S.SHEET_STORE
        if c and not S.RE_STORE.match(c): ctx.err("E009", sh, n, "店家代碼", f"格式不符（應為 R001 這類：大寫英文＋3～4 位數字）：{c}", c)
        if c: store_codes.add(c)
        life = ctx.enum(r.get("lifecycle"), S.LIFECYCLE, sh, n, "營運狀態", c or "")
        types = ctx.multi(r.get("store_types"), tags["店家類型"], "店家類型", sh, n, "店家類型", c or "")
        cuis = ctx.multi(r.get("cuisines"), tags["料理風格"], "料理風格", sh, n, "料理風格", c or "")
        op = ctx.date(r.get("operation_confirmed_at"), sh, n, "營運確認日期", c or "")
        hc = ctx.date(r.get("hours_confirmed_at"), sh, n, "營業時間確認日期", c or "")
        src = r.get("source_code")
        if src and src not in source_codes and src not in {x.get("code") for x in sources}:
            ctx.err("E008", sh, n, "資料來源代碼", f"資料來源代碼不存在：{src}", c or "")
        hsrc = r.get("hours_source_code")
        if hsrc and hsrc not in {x.get("code") for x in sources}:
            ctx.err("E008", sh, n, "營業時間資料來源代碼", f"資料來源代碼不存在：{hsrc}", c or "")
        min_spend = ctx.integer(r.get("min_spend"), sh, n, "最低消費（元）", "E003", 1, key=c or "")
        basis = ctx.enum(r.get("min_spend_basis"), S.MIN_SPEND_BASIS, sh, n, "最低消費計算方式", c or "")
        surcharge = ctx.integer(r.get("surcharge"), sh, n, "必要附加費（元／人）", "E003", 1, key=c or "")
        cc_raw = r.get("cost_complete")
        if cc_raw is not None and cc_raw not in S.YESNO:
            ctx.err("E005", sh, n, "完整用餐成本已確認", f"「{cc_raw}」只能填是或否", c or "")
        cost_complete = S.YESNO.get(cc_raw, True)
        if min_spend is not None and basis is None and r.get("min_spend_basis") is None:
            ctx.err("E012", sh, n, "最低消費計算方式", "有最低消費金額就必須填計算方式（每人／每桌／未確認）", c or "")
        if min_spend is None and basis is not None:
            ctx.err("E012", sh, n, "最低消費（元）", "填了最低消費計算方式就必須填最低消費金額", c or "")
        if basis == "unknown" and cost_complete:
            ctx.err("E012", sh, n, "完整用餐成本已確認", "最低消費計算方式未確認時，「完整用餐成本已確認」必須填「否」（該店不會參與固定預算推薦）", c or "")
        if (min_spend or surcharge) and not r.get("dining_note"):
            ctx.warn("W006", sh, n, "用餐規則（公開）", "有最低消費或必要附加費，建議在「用餐規則（公開）」寫一句說明，學生才看得到原因與條件", c or "")
        if life == "active":
            for col, ok in (("店家類型", bool(types)), ("營運確認日期", op is not None or r.get("operation_confirmed_at") is not None), ("資料來源代碼", bool(src))):
                if not ok: ctx.err("E002", sh, n, col, f"營運中的店家必須填「{col}」", c or "")
        phone = r.get("phone")
        if phone and _MOBILE.match(re.sub(r"\s", "", str(phone))):
            ctx.warn("E010", sh, n, "公開電話", "疑似行動電話號碼，請確認是店家對外公開的營業電話，不是私人號碼", c or "")
        if r.get("name") and r.get("address"):
            k = norm_name(str(r["name"])) + "|" + norm_name(str(r["address"]))
            if k in seen_name_addr and seen_name_addr[k][1] != c:
                ctx.err("E001", sh, n, "店家名稱", f"名稱與地址和第 {seen_name_addr[k][0]} 列（{seen_name_addr[k][1]}）相同，疑似重複店家", c or "")
            else:
                seen_name_addr[k] = (n, c or "")
        if str(c or "").startswith("X") or looks_example(r.get("name")):
            ctx.warn("W900", sh, n, "店家代碼", "代碼以 X 開頭或名稱含範例／測試／模擬字樣，視為範例店家，不得匯入正式資料庫", c or "")
        rec = dict(code=c, name=r.get("name"), address=r.get("address"), phone=phone, lifecycle=life, store_types=types, cuisines=cuis,
                   operation_confirmed_at=op, hours_confirmed_at=hc, source_code=src, hours_note=r.get("hours_note"),
                   schedule_alert=r.get("schedule_alert"), internal_note=r.get("internal_note"),
                   hours_source_code=hsrc, min_spend_twd=min_spend, min_spend_basis=basis, surcharge_per_person_twd=surcharge,
                   cost_complete=cost_complete, dining_note=r.get("dining_note"), _row=n)
        out.stores.append(rec)
        if c: store_by_code.setdefault(c, rec)

    # ---------- 菜單 ----------
    item_codes: set[str] = set()
    for r in menu:
        n, c, sh = r["_row"], r.get("code"), S.SHEET_MENU
        sc = r.get("store_code")
        m = S.RE_ITEM.match(c or "") if c else None
        if c and not m: ctx.err("E009", sh, n, "餐點代碼", f"格式不符（應為 R001-M001 這類）：{c}", c)
        elif m and sc and m.group(1) != sc: ctx.err("E009", sh, n, "餐點代碼", f"餐點代碼前綴 {m.group(1)} 與店家代碼 {sc} 不一致", c or "")
        if c: item_codes.add(c)
        if sc and sc not in store_codes: ctx.err("E008", sh, n, "店家代碼", f"店家代碼不存在於「店家基本資料」：{sc}", c or "")
        src = r.get("source_code")
        if src and src not in {x.get("code") for x in sources}: ctx.err("E008", sh, n, "資料來源代碼", f"資料來源代碼不存在：{src}", c or "")
        role = ctx.enum(r.get("role"), S.ROLE, sh, n, "餐點角色", c or "")
        is_meal = ctx.enum(r.get("is_meal"), S.TRI, sh, n, "是否可作為一餐", c or "")
        veg = ctx.enum(r.get("vegetarian"), S.TRI, sh, n, "是否素食", c or "") or "unknown"
        kinds = ctx.multi(r.get("dish_kinds"), tags["餐點種類"], "餐點種類", sh, n, "餐點種類", c or "")
        price = ctx.integer(r.get("price"), sh, n, "價格（元）", "E003", 1, key=c or "")
        pdt = ctx.date(r.get("price_confirmed_at"), sh, n, "價格確認日期", c or "")
        if r.get("price") is not None and r.get("price_confirmed_at") is None:
            ctx.err("E004", sh, n, "價格確認日期", "有填價格就必須填價格確認日期", c or "")
        if r.get("price") is None and r.get("price_confirmed_at") is not None:
            ctx.err("E004", sh, n, "價格確認日期", "沒有價格時價格確認日期必須留空", c or "")
        spicy = ctx.integer(r.get("spicy_level"), sh, n, "辣度（0-5）", "E005", 0, 5, c or "")
        act_raw = r.get("is_active")
        if act_raw is not None and act_raw not in S.YESNO:
            ctx.err("E005", sh, n, "供應中", f"「{act_raw}」只能填是或否", c or "")
        pmode = ctx.enum(r.get("price_mode"), S.PRICE_MODE, sh, n, "計價方式", c or "") or "fixed"
        wunit = ctx.integer(r.get("weight_unit_g"), sh, n, "秤重單位（克）", "E003", 1, key=c or "")
        pev = ctx.enum(r.get("price_evidence"), S.PRICE_EVIDENCE, sh, n, "價格依據", c or "")
        pstat = ctx.enum(r.get("price_status"), S.PRICE_STATUS, sh, n, "價格狀態", c or "") or "confirmed"
        if pstat == "reference" and (price is None or pev is None or pmode in ("on_site", "not_provided")):
            ctx.err("E011", sh, n, "價格狀態", "參考價格必須有價格與價格依據（例如菜單照片），且不能是現場標價或價格未提供", c or "")
        if pmode == "fixed" and wunit is not None:
            ctx.err("E011", sh, n, "秤重單位（克）", "固定價格不應填秤重單位；若是秤重計價請把計價方式改為「秤重計價」", c or "")
        if pmode == "by_weight" and wunit is None:
            ctx.err("E011", sh, n, "秤重單位（克）", "秤重計價必須填秤重單位（例如 100 代表每 100 克）", c or "")
        if pmode in ("on_site", "not_provided") and (r.get("price") is not None or wunit is not None):
            ctx.err("E011", sh, n, "價格（元）", f"計價方式為「{r.get('price_mode')}」時，價格與秤重單位必須留空（不得自行估價）", c or "")
        wdays: list[int] = []
        if r.get("avail_weekdays") is not None:
            for part in _MULTI_SPLIT.split(str(r["avail_weekdays"])):
                if not part: continue
                if part not in S.WEEKDAY: ctx.err("E005", sh, n, "供應星期", f"「{part}」不是星期（可用：{'、'.join(S.WEEKDAY)}）", c or "")
                elif S.WEEKDAY[part] not in wdays: wdays.append(S.WEEKDAY[part])
            wdays.sort()
        a_from = ctx.time(r.get("avail_from"), sh, n, "供應開始", c or "")
        a_until = ctx.time(r.get("avail_until"), sh, n, "供應結束", c or "")
        if a_from is not None and a_until is not None and a_from == a_until:
            ctx.err("E006", sh, n, "供應結束", "供應開始與結束時間不可相同", c or "")
        if looks_example(r.get("name")):
            ctx.warn("W900", sh, n, "餐點名稱", "名稱含範例／測試／模擬字樣，視為範例資料，不得匯入正式資料庫", c or "")
        if is_meal == "unknown":
            ctx.warn("W001", sh, n, "是否可作為一餐", "未確認：不會進入預設的一餐推薦", c or "")
        out.menu.append(dict(code=c, store_code=sc, name=r.get("name"), description=r.get("description"), price_twd=price,
                             price_confirmed_at=pdt, role=role, is_meal=is_meal or "unknown", vegetarian=veg, dish_kinds=kinds,
                             spicy_level=spicy, main_ingredients=r.get("main_ingredients"),
                             is_active=S.YESNO.get(act_raw, True), source_code=src,
                             price_mode=pmode, weight_unit_g=wunit, price_evidence=pev, price_status=pstat, avail_weekdays=wdays or None,
                             avail_from=a_from, avail_until=a_until, avail_note=r.get("avail_note"), _row=n))

    # ---------- 每週營業時間 ----------
    by_day: dict[tuple[str, int], list[dict]] = {}
    seen_period: dict[tuple, int] = {}
    for r in hours:
        n, sc, sh = r["_row"], r.get("store_code"), S.SHEET_HOURS
        if sc and sc not in store_codes: ctx.err("E008", sh, n, "店家代碼", f"店家代碼不存在於「店家基本資料」：{sc}", sc)
        wd = ctx.enum(r.get("weekday"), S.WEEKDAY, sh, n, "星期", sc or "")
        st = ctx.enum(r.get("day_status"), S.DAY_STATUS, sh, n, "營業狀態", sc or "")
        pno = ctx.integer(r.get("period_no") if r.get("period_no") is not None else 1, sh, n, "時段序號", "E006", 1, S.MAX_PERIODS, sc or "") or 1
        ot, ct = ctx.time(r.get("open_time"), sh, n, "開始時間", sc or ""), ctx.time(r.get("close_time"), sh, n, "結束時間", sc or "")
        h24_raw = r.get("is_24h")
        if h24_raw is not None and h24_raw not in S.YESNO: ctx.err("E005", sh, n, "24 小時營業", f"「{h24_raw}」只能填是或否", sc or "")
        h24 = bool(S.YESNO.get(h24_raw, False))
        if sc and wd:
            k = (sc, wd, pno)
            if k in seen_period: ctx.err("E001", sh, n, "時段序號", f"同一店家同一天的時段序號重複（與第 {seen_period[k]} 列）", sc)
            else: seen_period[k] = n
        if st == "open":
            if h24 and (ot or ct): ctx.err("E006", sh, n, "24 小時營業", "24 小時營業不需填開始／結束時間", sc or "")
            elif not h24:
                if r.get("open_time") is None or r.get("close_time") is None: ctx.err("E006", sh, n, "開始時間", "營業狀態為「營業」時必須填開始與結束時間（或標示 24 小時）", sc or "")
                elif ot and ct and ot == ct: ctx.err("E006", sh, n, "結束時間", "開始時間不可等於結束時間（24 小時營業請勾選 24 小時）", sc or "")
        elif st in ("closed", "unknown"):
            if ot or ct or h24: ctx.err("E006", sh, n, "營業狀態", "固定公休／未確認的日子不可填時間或 24 小時", sc or "")
            if pno != 1: ctx.err("E006", sh, n, "時段序號", "固定公休／未確認的日子只能有一列（序號 1）", sc or "")
        rec = dict(store_code=sc, weekday=wd, period_no=pno, day_status=st, open_time=ot, close_time=ct, is_24h=h24, _row=n)
        out.hours.append(rec)
        if sc and wd: by_day.setdefault((sc, wd), []).append(rec)
    for (sc, wd), recs in by_day.items():
        if len(recs) > 1 and any(x["day_status"] != "open" or x["is_24h"] for x in recs):
            ctx.err("E006", S.SHEET_HOURS, recs[0]["_row"], "營業狀態", f"同一天若有多列，必須全部是一般營業時段（不可混入公休、未確認或 24 小時）", sc)
    per_store: dict[str, list[tuple[int, int, int, int]]] = {}
    for rec in out.hours:
        if rec["day_status"] == "open" and not rec["is_24h"] and rec["open_time"] and rec["close_time"] and rec["store_code"] and rec["weekday"]:
            per_store.setdefault(rec["store_code"], []).append((rec["weekday"], rec["open_time"].hour * 60 + rec["open_time"].minute,
                                                                rec["close_time"].hour * 60 + rec["close_time"].minute, rec["_row"]))
    for sc, ps in per_store.items():
        hit = _overlap(ps)
        if hit: ctx.err("E006", S.SHEET_HOURS, hit[1], "開始時間", f"營業時段重疊（與第 {hit[0]} 列；含跨午夜延伸到隔天的部分）", sc)

    # ---------- 臨時異動 ----------
    for r in changes:
        n, c, sh, sc = r["_row"], r.get("code"), S.SHEET_CHANGE, r.get("store_code")
        m = S.RE_CHANGE.match(c or "") if c else None
        if c and not m: ctx.err("E009", sh, n, "異動代碼", f"格式不符（應為 R001-C001 這類）：{c}", c)
        elif m and sc and m.group(1) != sc: ctx.err("E009", sh, n, "異動代碼", f"異動代碼前綴 {m.group(1)} 與店家代碼 {sc} 不一致", c or "")
        if sc and sc not in store_codes: ctx.err("E008", sh, n, "店家代碼", f"店家代碼不存在於「店家基本資料」：{sc}", c or "")
        sd = ctx.date(r.get("start_date"), sh, n, "開始日期", c or "", future_ok=True)
        ed = ctx.date(r.get("end_date"), sh, n, "結束日期", c or "", future_ok=True)
        if sd and ed and ed < sd: ctx.err("E007", sh, n, "結束日期", "結束日期不可早於開始日期", c or "")
        out.changes.append(dict(code=c, store_code=sc, start_date=sd, end_date=ed, note=r.get("note"), _row=n))

    # ---------- 跨表：日期預警與可見度估算 ----------
    visibility = _visibility(ctx, out, today)
    stats = {
        "stores": len(out.stores), "menu_items": len(out.menu), "hours_rows": len(out.hours), "changes": len(out.changes), "sources": len(out.sources),
        "errors": sum(1 for i in issues if i.level == "錯誤"), "warnings": sum(1 for i in issues if i.level == "警告"),
        "public_stores": sum(1 for v in visibility if v["visible"]), "complete_stores": sum(1 for v in visibility if v["completeness"] == "complete"),
    }
    return Result(issues, out, stats, visibility)


def _age(d: date | None, today: date) -> int | None:
    return None if d is None else (today - d).days


def _visibility(ctx: _Ctx, out: Checked, today: date) -> list[dict]:
    """依資料庫 api.v_restaurants 的規則估算每間店匯入後是否公開（僅供預覽，實際以資料庫計算為準）。"""
    items_by: dict[str, list[dict]] = {}
    for m in out.menu:
        if m["store_code"]: items_by.setdefault(m["store_code"], []).append(m)
    hours_by: dict[str, dict[int, str]] = {}
    for h in out.hours:
        if h["store_code"] and h["weekday"] and h["day_status"]: hours_by.setdefault(h["store_code"], {})[h["weekday"]] = h["day_status"]
    res: list[dict] = []
    for s in out.stores:
        c = s["code"] or "?"
        reasons: list[str] = []
        op_age = _age(s["operation_confirmed_at"], today)
        if s["lifecycle"] != "active": reasons.append("營運狀態不是「營運中」")
        if not (s["name"] and s["address"]): reasons.append("缺名稱或地址")
        if not s["store_types"]: reasons.append("缺店家類型")
        if not s["source_code"]: reasons.append("缺資料來源")
        if op_age is None or op_age < 0: reasons.append("缺營運確認日期")
        elif op_age > S.STALE_DAYS: reasons.append(f"營運確認已過期（{op_age} 天）")
        # 與資料庫 v_restaurants 相同：有效固定價格／有效秤重單價，或明示「現場標價」「價格未提供」
        valid_items = [m for m in items_by.get(c, []) if m["is_active"] and (
            m["price_mode"] in ("on_site", "not_provided")
            or (m["price_twd"] and m["price_confirmed_at"] and 0 <= _age(m["price_confirmed_at"], today) <= S.STALE_DAYS))]
        if not valid_items:
            reasons.append("沒有任何明確計價的餐點（有效價格、現場標價或價格未提供）")
            if s["lifecycle"] == "active":
                ctx.warn("W004", S.SHEET_STORE, s["_row"], "店家代碼", "沒有任何明確計價的餐點（價格確認日期在 180 天內，或標示現場標價／價格未提供），匯入後會被隱藏", c)
        days = hours_by.get(c, {})
        known = sum(1 for d in range(1, 8) if days.get(d) in ("open", "closed"))
        h_age = _age(s["hours_confirmed_at"], today)
        if not days:
            if s["lifecycle"] == "active": ctx.warn("W002", S.SHEET_STORE, s["_row"], "店家代碼", "沒有任何營業時間資料（店家只能是「基本有效」，營業狀態顯示未確認）", c)
        elif known < 7:
            ctx.warn("W002", S.SHEET_HOURS, None, "星期", f"只有 {known} 天有明確營業或公休資料（需 7 天才算資料完整）", c)
        if known > 0 and s["hours_confirmed_at"] is None:   # 整週都是「未確認」＝沒有填營業時間，不需確認日期
            ctx.err("E002", S.SHEET_STORE, s["_row"], "營業時間確認日期", "有填營業時間就必須填營業時間確認日期", c)
        if known > 0 and not s.get("hours_source_code"):
            ctx.warn("W007", S.SHEET_STORE, s["_row"], "營業時間資料來源代碼", "有營業時間但沒有標明營業時間的資料來源（網站無法顯示時間是怎麼來的）", c)
        hours_fresh = h_age is not None and 0 <= h_age <= S.STALE_DAYS
        for label, a in (("營運確認", op_age), ("營業時間確認", h_age if days else None)):
            if a is not None and S.WARN_DAYS <= a <= S.STALE_DAYS:
                ctx.warn("W003", S.SHEET_STORE, s["_row"], label + "日期", f"{label}已 {a} 天，{S.STALE_DAYS - a} 天後過期，請儘快重新確認", c)
            elif a is not None and a > S.STALE_DAYS:
                ctx.warn("W003", S.SHEET_STORE, s["_row"], label + "日期", f"{label}已 {a} 天，超過 {S.STALE_DAYS} 天期限", c)
        for m in items_by.get(c, []):
            a = _age(m["price_confirmed_at"], today)
            if a is not None and S.WARN_DAYS <= a <= S.STALE_DAYS:
                ctx.warn("W003", S.SHEET_MENU, m["_row"], "價格確認日期", f"價格確認已 {a} 天，{S.STALE_DAYS - a} 天後過期", m["code"] or "")
            elif a is not None and a > S.STALE_DAYS:
                ctx.warn("W003", S.SHEET_MENU, m["_row"], "價格確認日期", f"價格確認已 {a} 天，價格標示為過期", m["code"] or "")
        visible = not reasons
        res.append(dict(code=c, name=s["name"], visible=visible, completeness=("complete" if visible and known == 7 and hours_fresh else "basic_valid" if visible else "—"),
                        reasons="；".join(reasons)))
    return res
