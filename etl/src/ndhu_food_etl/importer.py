"""ETL 匯入：先產生「匯入計畫」（唯讀），本人確認後以計畫碼執行（單一交易，失敗全部 rollback）。

安全設計
- 連線字串只從環境變數 NDHU_FOOD_ETL_DB_URL 讀取（專用 etl 角色）；不寫入檔案、報告或錯誤訊息。
- 驗證有錯誤、含範例資料（W900）一律拒絕；DB 的分類清單（tag_ref）必須涵蓋 Excel 用到的分類。
- 計畫碼＝（目標資料庫、檔案內容、驗證基準日、所有異動）的雜湊；--apply 必須帶與當下重算相同的計畫碼，
  確保本人看過的就是實際執行的內容；DB 在計畫與執行之間有變動則計畫碼不同而拒絕。
- 冪等：以店家／餐點／異動／來源代碼為自然鍵；內容相同不更新（不改 updated_at）。Excel 刪列不刪資料庫資料。
- 衝突偵測：DB 現況 ≠ 上次匯入的雜湊（有人在 Dashboard 手動改過）且 Excel 也改過 → 衝突，預設整批中止。
"""
from __future__ import annotations

import hashlib
import json
import os
import re
from dataclasses import dataclass, field
from datetime import date, datetime, time
from typing import Any
from urllib.parse import urlsplit

from . import schema as S
from .validate import Result

ENV_DSN = "NDHU_FOOD_ETL_DB_URL"
ENTITY_ORDER = ("data_sources", "restaurants", "menu_items", "business_hours", "schedule_changes")


class ImportRefused(Exception):
    pass


# ------------------------------------------------------------------ 正規化（Excel 與 DB 兩邊用同一種形式比對）
def _s(v: Any) -> Any:
    if isinstance(v, str):
        v = v.strip()
        return v or None
    return v


def _d(v: Any) -> str | None:
    return v.isoformat() if isinstance(v, date) else None


def _t(v: Any) -> str | None:
    return v.strftime("%H:%M") if isinstance(v, time) else None


def canon(entity: str, r: dict) -> dict:
    if entity == "data_sources":
        return dict(code=r["code"], source_type=_s(r["source_type"]), public_label=_s(r["public_label"]), retrieved_on=_d(r["retrieved_on"]),
                    reference=_s(r["reference"]), internal_note=_s(r["internal_note"]))
    if entity == "restaurants":
        return dict(code=r["code"], name=_s(r["name"]), address=_s(r["address"]), phone=_s(r["phone"]), lifecycle=r["lifecycle"],
                    store_types=list(r["store_types"] or []), cuisines=list(r["cuisines"] or []),
                    operation_confirmed_at=_d(r["operation_confirmed_at"]), hours_confirmed_at=_d(r["hours_confirmed_at"]),
                    source_code=r["source_code"], hours_note=_s(r["hours_note"]), schedule_alert=_s(r["schedule_alert"]), internal_note=_s(r["internal_note"]),
                    hours_source_code=r.get("hours_source_code"), min_spend_twd=r.get("min_spend_twd"), min_spend_basis=r.get("min_spend_basis"),
                    surcharge_per_person_twd=r.get("surcharge_per_person_twd"), cost_complete=bool(r.get("cost_complete", True)), dining_note=_s(r.get("dining_note")))
    if entity == "menu_items":
        return dict(code=r["code"], store_code=r["store_code"], name=_s(r["name"]), description=_s(r["description"]), price_twd=r["price_twd"],
                    price_confirmed_at=_d(r["price_confirmed_at"]), role=r["role"], is_meal=r["is_meal"], vegetarian=r["vegetarian"],
                    dish_kinds=list(r["dish_kinds"] or []), spicy_level=r["spicy_level"], main_ingredients=_s(r["main_ingredients"]),
                    is_active=bool(r["is_active"]), source_code=r["source_code"],
                    price_mode=r.get("price_mode") or "fixed", weight_unit_g=r.get("weight_unit_g"), price_evidence=r.get("price_evidence"), price_status=r.get("price_status") or "confirmed",
                    avail_weekdays=sorted(r["avail_weekdays"]) if r.get("avail_weekdays") else None, avail_from=_t(r.get("avail_from")),
                    avail_until=_t(r.get("avail_until")), avail_note=_s(r.get("avail_note")))
    if entity == "schedule_changes":
        return dict(code=r["code"], store_code=r["store_code"], start_date=_d(r["start_date"]), end_date=_d(r["end_date"]), note=_s(r["note"]))
    if entity == "business_hours":   # 單位＝一家店一天（可含多個時段）
        return dict(periods=[dict(period_no=p["period_no"], day_status=p["day_status"], open_time=_t(p["open_time"]), close_time=_t(p["close_time"]),
                                  is_24h=bool(p["is_24h"])) for p in sorted(r["periods"], key=lambda x: x["period_no"])])
    raise ValueError(entity)


def chash(c: dict) -> str:
    return hashlib.sha256(json.dumps(c, ensure_ascii=False, sort_keys=True).encode()).hexdigest()


# P11 新增的欄位。P11 之前匯入的列，資料庫存的雜湊是「沒有這些欄位」時算的；比對時也要認得舊格式，
# 否則每一筆舊資料都會被誤判成「Excel 與 Dashboard 都改過」的衝突。
P11_KEYS = {
    "restaurants": {"hours_source_code", "min_spend_twd", "min_spend_basis", "surcharge_per_person_twd", "cost_complete", "dining_note"},
    "menu_items": {"price_mode", "weight_unit_g", "price_evidence", "price_status", "avail_weekdays", "avail_from", "avail_until", "avail_note"},
}


def legacy_hash(entity: str, c: dict) -> str:
    return chash({k: v for k, v in c.items() if k not in P11_KEYS.get(entity, ())})


def excel_units(res: Result) -> dict[str, dict[str, dict]]:
    d = res.data
    out: dict[str, dict[str, dict]] = {e: {} for e in ENTITY_ORDER}
    for e, rows in (("data_sources", d.sources), ("restaurants", d.stores), ("menu_items", d.menu), ("schedule_changes", d.changes)):
        for r in rows:
            out[e][r["code"]] = {"c": canon(e, r), "row": r["_row"]}
    days: dict[tuple[str, int], list[dict]] = {}
    for h in d.hours:
        days.setdefault((h["store_code"], h["weekday"]), []).append(h)
    for (sc, wd), ps in days.items():
        out["business_hours"][f"{sc}#{wd}"] = {"c": canon("business_hours", {"periods": ps}), "row": min(p["_row"] for p in ps), "store_code": sc, "weekday": wd}
    for u in out.values():
        for v in u.values():
            v["hash"] = chash(v["c"])
    return out


# ------------------------------------------------------------------ 讀取資料庫現況（唯讀）
def _row_dict(cur) -> list[dict]:
    cols = [c.name for c in cur.description]
    return [dict(zip(cols, r)) for r in cur.fetchall()]


def _iso(v: Any) -> str | None:
    return v.isoformat() if isinstance(v, date) else None


def fetch_db(conn) -> dict[str, dict[str, dict]]:
    out: dict[str, dict[str, dict]] = {e: {} for e in ENTITY_ORDER}
    q = lambda sql: _row_dict(conn.execute(sql))  # noqa: E731
    for r in q("select code, source_type, public_label, retrieved_on, reference, internal_note, etl_row_hash from private.data_sources"):
        out["data_sources"][r["code"]] = {"c": canon("data_sources", {**r, "retrieved_on": r["retrieved_on"]}), "stored": r["etl_row_hash"]}
    for r in q("""select r.code, r.name, r.address, r.phone, r.lifecycle, r.store_types, r.cuisines, r.operation_confirmed_at, r.hours_confirmed_at,
                         s.code as source_code, r.hours_note, r.schedule_alert, n.note as internal_note, r.etl_row_hash,
                         hs.code as hours_source_code, r.min_spend_twd, r.min_spend_basis, r.surcharge_per_person_twd, r.cost_complete, r.dining_note
                  from private.restaurants r left join private.data_sources s on s.source_id = r.source_id
                  left join private.data_sources hs on hs.source_id = r.hours_source_id
                  left join private.admin_notes n on n.restaurant_id = r.restaurant_id"""):
        out["restaurants"][r["code"]] = {"c": canon("restaurants", r), "stored": r["etl_row_hash"]}
    for r in q("""select m.code, r.code as store_code, m.name, m.description, m.price_twd, m.price_confirmed_at, m.role, m.is_meal, m.vegetarian, m.dish_kinds,
                         m.spicy_level, m.main_ingredients, m.is_active, s.code as source_code, m.etl_row_hash,
                         m.price_mode, m.weight_unit_g, m.price_evidence, m.price_status, m.avail_weekdays, m.avail_from, m.avail_until, m.avail_note
                  from private.menu_items m join private.restaurants r on r.restaurant_id = m.restaurant_id
                  left join private.data_sources s on s.source_id = m.source_id"""):
        out["menu_items"][r["code"]] = {"c": canon("menu_items", r), "stored": r["etl_row_hash"]}
    for r in q("""select c.code, r.code as store_code, c.start_date, c.end_date, c.note, c.etl_row_hash
                  from private.schedule_changes c join private.restaurants r on r.restaurant_id = c.restaurant_id"""):
        out["schedule_changes"][r["code"]] = {"c": canon("schedule_changes", r), "stored": r["etl_row_hash"]}
    days: dict[str, list[dict]] = {}
    for r in q("""select r.code as store_code, b.weekday, b.period_no, b.day_status, b.open_time, b.close_time, b.is_24h, b.etl_row_hash
                  from private.business_hours b join private.restaurants r on r.restaurant_id = b.restaurant_id"""):
        days.setdefault(f"{r['store_code']}#{r['weekday']}", []).append(r)
    for k, rows in days.items():
        out["business_hours"][k] = {"c": canon("business_hours", {"periods": rows}),
                                    "stored": rows[0]["etl_row_hash"] if len({x["etl_row_hash"] for x in rows}) == 1 else None}
    return out


def fetch_db_meta(conn) -> dict[str, Any]:
    tags: dict[str, set[str]] = {}
    for kind, name in conn.execute("select kind, name from private.tag_ref").fetchall():
        tags.setdefault(kind, set()).add(name)
    stale = conn.execute("select value from private.app_config where key = 'stale_days'").fetchone()
    has_p11 = conn.execute("""select count(*) from information_schema.columns where table_schema = 'private' and table_name = 'menu_items' and column_name = 'price_mode'""").fetchone()[0] > 0
    return {"tags": tags, "stale_days": int(stale[0]) if stale else None, "p11": has_p11}


# ------------------------------------------------------------------ 匯入計畫
@dataclass
class Action:
    entity: str
    code: str
    kind: str                    # insert｜update｜unchanged｜adopt｜keep｜conflict
    row: int | None = None
    fields: list[str] = field(default_factory=list)
    note: str = ""
    hash: str = ""


@dataclass
class Plan:
    target: str
    file_name: str
    file_hash: str
    today: date
    actions: list[Action]
    problems: list[str]
    policy: str

    def count(self, entity: str, kind: str) -> int:
        return sum(1 for a in self.actions if a.entity == entity and a.kind == kind)

    @property
    def conflicts(self) -> list[Action]:
        return [a for a in self.actions if a.kind == "conflict"]

    @property
    def plan_id(self) -> str:
        body = json.dumps([self.target, self.file_hash, self.today.isoformat(), self.policy,
                           [(a.entity, a.code, a.kind, a.hash) for a in self.actions]], ensure_ascii=False)
        return hashlib.sha256(body.encode()).hexdigest()[:10]


def target_label(dsn: str) -> str:
    u = urlsplit(dsn)
    return f"{u.hostname or '?'}:{u.port or 5432}/{(u.path or '/').lstrip('/') or '?'}"


def _diff(old: dict, new: dict) -> list[str]:
    if "periods" in new:
        return ["營業時段"]
    return [k for k in new if new[k] != old.get(k)]


def gate(res: Result, allow_example: bool = False) -> None:
    if res.errors:
        raise ImportRefused(f"驗證有 {len(res.errors)} 個錯誤，拒絕匯入（請先修正並重新 dry-run）。")
    if not allow_example and any(i.code == "W900" for i in res.issues):
        raise ImportRefused("偵測到範例／測試／模擬資料（W900），禁止匯入正式資料庫。")


def build_plan(conn, res: Result, file_name: str, file_hash: str, today: date, target: str, policy: str = "abort", allow_example: bool = False) -> Plan:
    gate(res, allow_example)
    if policy not in ("abort", "skip", "overwrite"):
        raise ImportRefused("--on-conflict 只能是 abort、skip 或 overwrite")
    problems: list[str] = []
    meta = fetch_db_meta(conn)
    if not meta["p11"]:
        raise ImportRefused("資料庫尚未套用 migration 20261214000100_pricing_and_dining_rules.sql（計價方式與用餐規則欄位不存在），請先套用後再匯入。")
    if meta["stale_days"] != S.STALE_DAYS:
        problems.append(f"資料庫 stale_days={meta['stale_days']}，與 ETL 預期的 {S.STALE_DAYS} 不一致")
    used = {"store_type": {t for s in res.data.stores for t in s["store_types"]}, "cuisine": {t for s in res.data.stores for t in s["cuisines"]},
            "dish_kind": {t for m in res.data.menu for t in m["dish_kinds"]}, "source_type": {s["source_type"] for s in res.data.sources if s["source_type"]}}
    for kind, vals in used.items():
        miss = sorted(vals - meta["tags"].get(kind, set()))
        if miss:
            problems.append(f"資料庫分類清單（tag_ref／{kind}）缺少：{'、'.join(miss)}（請先在資料庫新增）")
    db, ex = fetch_db(conn), excel_units(res)
    actions: list[Action] = []
    for e in ENTITY_ORDER:
        for code, u in ex[e].items():
            cur = db[e].get(code)
            if cur is None:
                actions.append(Action(e, code, "insert", u["row"], hash=u["hash"])); continue
            dbh = chash(cur["c"])
            if dbh == u["hash"]:
                actions.append(Action(e, code, "unchanged" if cur["stored"] == u["hash"] else "adopt", u["row"], hash=u["hash"],
                                      note="" if cur["stored"] == u["hash"] else "內容相同，僅補記雜湊")); continue
            fields = _diff(cur["c"], u["c"])
            if cur["stored"] is not None and cur["stored"] in (dbh, legacy_hash(e, cur["c"])):
                actions.append(Action(e, code, "update", u["row"], fields, hash=u["hash"])); continue          # DB 沒被手動改過
            if cur["stored"] is not None and cur["stored"] in (u["hash"], legacy_hash(e, u["c"])):
                actions.append(Action(e, code, "keep", u["row"], fields, "Excel 自上次匯入未改，保留 Dashboard 的修改", u["hash"])); continue
            why = "資料庫已有此代碼但非由 ETL 建立，且內容不同" if cur["stored"] is None else "Excel 與資料庫（Dashboard）都在上次匯入後被修改"
            actions.append(Action(e, code, "conflict", u["row"], fields, why, u["hash"]))
    return Plan(target, file_name, file_hash, today, actions, problems, policy)


# ------------------------------------------------------------------ 執行（單一交易）
def _ids(conn, table: str, key: str) -> dict[str, Any]:
    return {c: i for c, i in conn.execute(f"select code, {key} from private.{table}").fetchall()}


def apply_plan(conn, plan: Plan, res: Result) -> dict[str, dict[str, int]]:
    """假設 conn 非 autocommit。成功 commit；任何錯誤 rollback 並以 ImportRefused 回報（含出錯的代碼）。"""
    ex = excel_units(res)
    todo = [a for a in plan.actions if a.kind in ("insert", "update", "adopt") or (a.kind == "conflict" and plan.policy == "overwrite")]
    counts: dict[str, dict[str, int]] = {}
    where = "（尚未開始）"
    try:
        conn.execute("select set_config('app.via', 'etl', true)")
        src, sto = _ids(conn, "data_sources", "source_id"), _ids(conn, "restaurants", "restaurant_id")
        for e in ENTITY_ORDER:
            for a in (x for x in todo if x.entity == e):
                where = f"{e} {a.code}（Excel 第 {a.row} 列）"
                c = ex[e][a.code]["c"]
                if a.kind == "adopt":
                    _set_hash(conn, e, a, ex)
                else:
                    _write(conn, e, a, c, ex, src, sto)
                    if e == "data_sources": src = _ids(conn, "data_sources", "source_id")
                    if e == "restaurants": sto = _ids(conn, "restaurants", "restaurant_id")
                k = "insert" if a.kind == "insert" else "update" if a.kind != "adopt" else "adopt"
                counts.setdefault(e, {}).setdefault(k, 0); counts[e][k] += 1
        conn.commit()
    except Exception as err:  # noqa: BLE001
        conn.rollback()
        msg = getattr(getattr(err, "diag", None), "message_primary", None) or str(err).splitlines()[0]
        raise ImportRefused(f"匯入失敗，已完整 rollback，資料庫沒有任何變更。出錯位置：{where}；原因：{msg}") from None
    return counts


def _set_hash(conn, e: str, a: Action, ex) -> None:
    if e == "restaurants": conn.execute("update private.restaurants set etl_row_hash = %s where code = %s", (a.hash, a.code))
    elif e == "menu_items": conn.execute("update private.menu_items set etl_row_hash = %s where code = %s", (a.hash, a.code))
    elif e == "data_sources": conn.execute("update private.data_sources set etl_row_hash = %s where code = %s", (a.hash, a.code))
    elif e == "schedule_changes": conn.execute("update private.schedule_changes set etl_row_hash = %s where code = %s", (a.hash, a.code))
    else:
        u = ex[e][a.code]
        conn.execute("update private.business_hours set etl_row_hash = %s where weekday = %s and restaurant_id = (select restaurant_id from private.restaurants where code = %s)",
                     (a.hash, u["weekday"], u["store_code"]))


def _write(conn, e: str, a: Action, c: dict, ex, src: dict, sto: dict) -> None:
    h = a.hash
    if e == "data_sources":
        conn.execute("""insert into private.data_sources (code, source_type, public_label, retrieved_on, reference, internal_note, etl_row_hash)
                        values (%(code)s, %(source_type)s, %(public_label)s, %(retrieved_on)s, %(reference)s, %(internal_note)s, %(h)s)
                        on conflict (code) do update set source_type = excluded.source_type, public_label = excluded.public_label, retrieved_on = excluded.retrieved_on,
                        reference = excluded.reference, internal_note = excluded.internal_note, etl_row_hash = excluded.etl_row_hash""", {**c, "h": h})
    elif e == "restaurants":
        p = {**c, "h": h, "sid": src.get(c["source_code"]), "hsid": src.get(c["hours_source_code"]) if c["hours_source_code"] else None}
        conn.execute("""insert into private.restaurants (code, name, address, phone, lifecycle, store_types, cuisines, operation_confirmed_at, hours_confirmed_at,
                          hours_note, schedule_alert, source_id, etl_row_hash, hours_source_id, min_spend_twd, min_spend_basis, surcharge_per_person_twd,
                          cost_complete, dining_note)
                        values (%(code)s, %(name)s, %(address)s, %(phone)s, %(lifecycle)s, %(store_types)s, %(cuisines)s, %(operation_confirmed_at)s, %(hours_confirmed_at)s,
                          %(hours_note)s, %(schedule_alert)s, %(sid)s, %(h)s, %(hsid)s, %(min_spend_twd)s, %(min_spend_basis)s, %(surcharge_per_person_twd)s,
                          %(cost_complete)s, %(dining_note)s)
                        on conflict (code) do update set name = excluded.name, address = excluded.address, phone = excluded.phone, lifecycle = excluded.lifecycle,
                          store_types = excluded.store_types, cuisines = excluded.cuisines, operation_confirmed_at = excluded.operation_confirmed_at,
                          hours_confirmed_at = excluded.hours_confirmed_at, hours_note = excluded.hours_note, schedule_alert = excluded.schedule_alert,
                          source_id = excluded.source_id, etl_row_hash = excluded.etl_row_hash, hours_source_id = excluded.hours_source_id,
                          min_spend_twd = excluded.min_spend_twd, min_spend_basis = excluded.min_spend_basis,
                          surcharge_per_person_twd = excluded.surcharge_per_person_twd, cost_complete = excluded.cost_complete,
                          dining_note = excluded.dining_note""", p)
        rid = conn.execute("select restaurant_id from private.restaurants where code = %s", (c["code"],)).fetchone()[0]
        conn.execute("""insert into private.admin_notes (restaurant_id, note) values (%s, %s)
                        on conflict (restaurant_id) do update set note = excluded.note""", (rid, c["internal_note"]))
    elif e == "menu_items":
        p = {**c, "h": h, "rid": sto[c["store_code"]], "sid": src.get(c["source_code"]) if c["source_code"] else None}
        conn.execute("""insert into private.menu_items (code, restaurant_id, name, description, price_twd, price_confirmed_at, role, is_meal, vegetarian, dish_kinds,
                          spicy_level, main_ingredients, is_active, source_id, etl_row_hash, price_mode, weight_unit_g, price_evidence, price_status,
                          avail_weekdays, avail_from, avail_until, avail_note)
                        values (%(code)s, %(rid)s, %(name)s, %(description)s, %(price_twd)s, %(price_confirmed_at)s, %(role)s, %(is_meal)s, %(vegetarian)s, %(dish_kinds)s,
                          %(spicy_level)s, %(main_ingredients)s, %(is_active)s, %(sid)s, %(h)s, %(price_mode)s, %(weight_unit_g)s, %(price_evidence)s, %(price_status)s,
                          %(avail_weekdays)s, %(avail_from)s, %(avail_until)s, %(avail_note)s)
                        on conflict (code) do update set restaurant_id = excluded.restaurant_id, name = excluded.name, description = excluded.description,
                          price_twd = excluded.price_twd, price_confirmed_at = excluded.price_confirmed_at, role = excluded.role, is_meal = excluded.is_meal,
                          vegetarian = excluded.vegetarian, dish_kinds = excluded.dish_kinds, spicy_level = excluded.spicy_level,
                          main_ingredients = excluded.main_ingredients, is_active = excluded.is_active, source_id = excluded.source_id,
                          etl_row_hash = excluded.etl_row_hash, price_mode = excluded.price_mode, weight_unit_g = excluded.weight_unit_g,
                          price_evidence = excluded.price_evidence, price_status = excluded.price_status, avail_weekdays = excluded.avail_weekdays, avail_from = excluded.avail_from,
                          avail_until = excluded.avail_until, avail_note = excluded.avail_note""", p)
    elif e == "schedule_changes":
        p = {**c, "h": h, "rid": sto[c["store_code"]]}
        conn.execute("""insert into private.schedule_changes (code, restaurant_id, start_date, end_date, note, etl_row_hash)
                        values (%(code)s, %(rid)s, %(start_date)s, %(end_date)s, %(note)s, %(h)s)
                        on conflict (code) do update set restaurant_id = excluded.restaurant_id, start_date = excluded.start_date, end_date = excluded.end_date,
                          note = excluded.note, etl_row_hash = excluded.etl_row_hash""", p)
    else:   # business_hours：整天重寫（先刪後建；同一交易內由 trigger 驗證重疊與一致性）
        u = ex[e][a.code]
        rid = sto[u["store_code"]]
        conn.execute("delete from private.business_hours where restaurant_id = %s and weekday = %s", (rid, u["weekday"]))
        for p in c["periods"]:
            conn.execute("""insert into private.business_hours (restaurant_id, weekday, period_no, day_status, open_time, close_time, is_24h, etl_row_hash)
                            values (%s, %s, %s, %s, %s, %s, %s, %s)""", (rid, u["weekday"], p["period_no"], p["day_status"], p["open_time"], p["close_time"], p["is_24h"], h))


# ------------------------------------------------------------------ 高階流程（CLI 使用）
def connect(dsn: str | None = None):
    import psycopg
    dsn = dsn or os.environ.get(ENV_DSN)
    if not dsn:
        raise ImportRefused(f"未設定環境變數 {ENV_DSN}（專用 etl 角色的連線字串；不要寫進檔案）。")
    try:
        # prepare_threshold=None：相容 Supabase 連線池（transaction mode）
        return psycopg.connect(dsn, connect_timeout=15, prepare_threshold=None), target_label(dsn)
    except Exception as e:  # noqa: BLE001
        raise ImportRefused(f"無法連線到資料庫（{type(e).__name__}）。請檢查 {ENV_DSN}、網路與 SSL 設定。") from None


def make_plan(conn, res: Result, file_name: str, file_hash: str, today: date, target: str, policy: str = "abort", allow_example: bool = False) -> Plan:
    conn.rollback()
    conn.execute("set transaction read only")     # 計畫階段：資料庫唯讀
    try:
        return build_plan(conn, res, file_name, file_hash, today, target, policy, allow_example)
    finally:
        conn.rollback()


def execute_import(conn, res: Result, plan: Plan, expected_id: str, allow_example: bool = False) -> dict:
    """重算計畫並比對計畫碼；通過才寫入。etl_runs 以獨立交易記錄（失敗也留紀錄）。"""
    fresh = make_plan(conn, res, plan.file_name, plan.file_hash, plan.today, plan.target, plan.policy, allow_example)
    if fresh.plan_id != expected_id:
        raise ImportRefused(f"計畫碼不符（你確認的是 {expected_id}，目前重算為 {fresh.plan_id}）：檔案或資料庫已變動，請重新檢視計畫。")
    if fresh.problems:
        raise ImportRefused("；".join(fresh.problems))
    if fresh.conflicts and fresh.policy == "abort":
        raise ImportRefused(f"有 {len(fresh.conflicts)} 筆衝突（Excel 與 Dashboard 都改過），已中止。請處理後重跑，或明確指定 --on-conflict skip／overwrite。")
    run_id = conn.execute("insert into private.etl_runs (file_name, file_hash, mode) values (%s, %s, 'import') returning run_id", (fresh.file_name, fresh.file_hash)).fetchone()[0]
    conn.commit()
    try:
        counts = apply_plan(conn, fresh, res)
    except ImportRefused as e:
        conn.execute("update private.etl_runs set status = 'failed', finished_at = now(), counts = %s::jsonb where run_id = %s",
                     (json.dumps({"error": str(e)[:500]}, ensure_ascii=False), run_id))
        conn.commit()
        raise
    conn.execute("update private.etl_runs set status = 'succeeded', finished_at = now(), counts = %s::jsonb where run_id = %s",
                 (json.dumps({"plan_id": fresh.plan_id, "applied": counts, "skipped_conflicts": len(fresh.conflicts) if fresh.policy == "skip" else 0}), run_id))
    conn.commit()
    return {"run_id": str(run_id), "applied": counts}


# ------------------------------------------------------------------ 報告
KIND_LABEL = {"insert": "新增", "update": "更新", "unchanged": "未變動", "adopt": "內容相同（補記雜湊）", "keep": "保留 Dashboard 修改", "conflict": "衝突"}
ENTITY_LABEL = {"data_sources": "資料來源", "restaurants": "店家", "menu_items": "餐點", "business_hours": "營業時間（以「店家×星期」計）", "schedule_changes": "臨時異動"}


def write_import_report(plan: Plan, out_dir, applied: dict | None = None, error: str | None = None):
    import csv
    from pathlib import Path
    out = Path(out_dir); out.mkdir(parents=True, exist_ok=True)
    stem = f"import_{Path(plan.file_name).stem}_{plan.today.isoformat()}"
    with (out / f"{stem}.csv").open("w", newline="", encoding="utf-8-sig") as f:
        w = csv.writer(f); w.writerow(["項目", "代碼", "動作", "Excel 列", "變動欄位", "說明"])
        for a in plan.actions:
            w.writerow([ENTITY_LABEL[a.entity], a.code, KIND_LABEL[a.kind], a.row or "", "、".join(a.fields), a.note])
    status = "已匯入" if applied is not None and not error else "匯入失敗（已完整 rollback）" if error else "僅計畫（尚未寫入）"
    L = [f"# 匯入{'報告' if applied is not None or error else '計畫'}", "", f"- 狀態：**{status}**", f"- 目標資料庫：`{plan.target}`", f"- 檔案：`{plan.file_name}`（SHA-256 `{plan.file_hash[:12]}`）",
         f"- 基準日：{plan.today.isoformat()}　衝突處理：`{plan.policy}`", f"- **計畫碼：`{plan.plan_id}`**（確認無誤後以 `--apply --plan-id {plan.plan_id}` 執行）", ""]
    if error: L += [f"> 失敗原因：{error}", ""]
    if plan.problems: L += ["## 必須先處理", "", *[f"- {p}" for p in plan.problems], ""]
    L += ["## 摘要", "", "| 項目 | 新增 | 更新 | 未變動 | 保留 Dashboard | 衝突 |", "|---|---|---|---|---|---|"]
    for e in ENTITY_ORDER:
        L.append(f"| {ENTITY_LABEL[e]} | {plan.count(e, 'insert')} | {plan.count(e, 'update')} | {plan.count(e, 'unchanged') + plan.count(e, 'adopt')} | {plan.count(e, 'keep')} | {plan.count(e, 'conflict')} |")
    L += ["", "> 營業時間以「店家×星期」為一個單位；同一天有多個營業時段（例如午餐、晚餐）仍算 1 個單位，所以資料庫 `business_hours` 的實際列數（每個時段 1 列）會大於上表數字。", ""]
    if plan.conflicts:
        L += ["## 衝突（Excel 與 Dashboard 都改過）", "", "| 項目 | 代碼 | 變動欄位 | 原因 |", "|---|---|---|---|",
              *[f"| {ENTITY_LABEL[a.entity]} | {a.code} | {'、'.join(a.fields)} | {a.note} |" for a in plan.conflicts], ""]
    changed = [a for a in plan.actions if a.kind in ("insert", "update")]
    if changed:
        L += ["## 將異動的項目", "", "| 項目 | 代碼 | 動作 | 欄位 |", "|---|---|---|---|", *[f"| {ENTITY_LABEL[a.entity]} | {a.code} | {KIND_LABEL[a.kind]} | {'、'.join(a.fields)} |" for a in changed[:300]], ""]
    (out / f"{stem}.md").write_text("\n".join(L), encoding="utf-8")
    return out / f"{stem}.md", out / f"{stem}.csv"
