"""Excel 範本的唯一定義：工作表、欄位、允許值。範本產生器與驗證器共用，避免兩邊不一致。"""
from __future__ import annotations

from dataclasses import dataclass

STALE_DAYS = 180          # 與資料庫 app_config.stale_days 一致
WARN_DAYS = 150           # W003 預警起點
MAX_PERIODS = 6           # 與 business_hours.period_no 範圍一致

SHEET_README = "填寫說明"
SHEET_STORE = "店家基本資料"
SHEET_MENU = "菜單與價格"
SHEET_HOURS = "每週營業時間"
SHEET_CHANGE = "臨時異動"
SHEET_SOURCE = "資料來源與確認日期"
SHEET_REF = "分類清單"
DATA_SHEETS = (SHEET_STORE, SHEET_MENU, SHEET_HOURS, SHEET_CHANGE, SHEET_SOURCE)

HEADER_ROW = 1
HINT_ROW = 2
FIRST_DATA_ROW = 3
MAX_ROWS = 600            # 下拉與驗證涵蓋到的列數（約可填 600 列）

# 中文 → 資料庫代碼
LIFECYCLE = {"營運中": "active", "待確認": "pending", "已停用": "disabled"}
ROLE = {"主餐": "main", "飲料": "drink", "配菜": "side", "甜點": "dessert", "套餐": "set_meal", "其他": "other"}
TRI = {"是": "yes", "否": "no", "未確認": "unknown"}
YESNO = {"是": True, "否": False}
DAY_STATUS = {"營業": "open", "固定公休": "closed", "未確認": "unknown"}
WEEKDAY = {"週一": 1, "週二": 2, "週三": 3, "週四": 4, "週五": 5, "週六": 6, "週日": 7}

# 預設分類（與 supabase/migrations/…_tables.sql 的 tag_ref 種子一致）
DEFAULT_TAGS = {
    "店家類型": ["早餐", "正餐", "飲料", "甜點", "小吃"],
    "料理風格": ["台式", "中式", "日式", "韓式", "泰式", "越式", "西式", "其他"],
    "餐點種類": ["飯類", "麵類", "水餃", "火鍋", "漢堡", "吐司", "炸物", "滷味", "湯品", "飲料", "甜點", "其他"],
    "來源類型": ["現場抄錄", "店家提供", "官方網站", "社群平台", "電話確認", "其他"],
}
MULTI_SEP = "、"  # 多選欄位以頓號分隔（也接受逗號、斜線、空白）


@dataclass(frozen=True)
class Col:
    key: str
    header: str
    kind: str            # text|code|date|int|time|enum|multi|yesno
    required: bool = False
    hint: str = ""
    width: int = 16
    options: tuple[str, ...] = ()   # kind=enum 的固定選項
    ref: str = ""                   # 動態清單：分類清單欄名，或 "store_codes"／"source_codes"


STORE_COLS = (
    Col("code", "店家代碼", "code", True, "【必填】例：R001。一旦使用不可更改", 12),
    Col("name", "店家名稱", "text", True, "【必填】", 22),
    Col("address", "地址", "text", True, "【必填】", 30),
    Col("phone", "公開電話", "text", False, "【選填】只填店家對外營業電話，勿填私人手機", 16),
    Col("lifecycle", "營運狀態", "enum", True, "【必填】營運中／待確認／已停用", 12, tuple(LIFECYCLE)),
    Col("store_types", "店家類型", "multi", False, "【營運中必填】可複選，用「、」分隔", 18, ref="店家類型"),
    Col("cuisines", "料理風格", "multi", False, "【選填】可複選，用「、」分隔", 18, ref="料理風格"),
    Col("operation_confirmed_at", "營運確認日期", "date", False, "【營運中必填】確認此店仍營業的日期，不得晚於今天", 16),
    Col("hours_confirmed_at", "營業時間確認日期", "date", False, "【有填營業時間必填】不得晚於今天", 18),
    Col("source_code", "資料來源代碼", "code", False, "【營運中必填】對應「資料來源與確認日期」表", 14, ref="source_codes"),
    Col("hours_note", "營業時間備註", "text", False, "【選填】寒暑假、國定假日等文字說明（會公開）", 26),
    Col("schedule_alert", "即時提醒", "text", False, "【選填】不含日期的臨時狀況（會公開）。有日期的請填「臨時異動」表", 26),
    Col("internal_note", "內部備註", "text", False, "【選填】僅管理者可見，不會公開", 24),
)
MENU_COLS = (
    Col("code", "餐點代碼", "code", True, "【必填】例：R001-M001", 14),
    Col("store_code", "店家代碼", "code", True, "【必填】須存在於「店家基本資料」", 12, ref="store_codes"),
    Col("name", "餐點名稱", "text", True, "【必填】", 22),
    Col("description", "餐點說明", "text", False, "【選填】", 24),
    Col("price", "價格（元）", "int", False, "【選填】正整數；價格未確認請留空", 12),
    Col("price_confirmed_at", "價格確認日期", "date", False, "【有價格必填】無價格則留空；不得晚於今天", 16),
    Col("role", "餐點角色", "enum", True, "【必填】主餐／飲料／配菜／甜點／套餐／其他", 12, tuple(ROLE)),
    Col("is_meal", "是否可作為一餐", "enum", True, "【必填】人工確認；不確定請填「未確認」", 16, tuple(TRI)),
    Col("vegetarian", "是否素食", "enum", False, "【選填】預設未確認", 12, tuple(TRI)),
    Col("dish_kinds", "餐點種類", "multi", False, "【選填】可複選，用「、」分隔", 18, ref="餐點種類"),
    Col("spicy_level", "辣度（0-5）", "int", False, "【選填】不公開", 12),
    Col("main_ingredients", "主要食材", "text", False, "【選填】不公開", 20),
    Col("is_active", "供應中", "yesno", False, "【選填】預設「是」；停售請填「否」（不要刪除列）", 10),
    Col("source_code", "資料來源代碼", "code", False, "【選填】", 14, ref="source_codes"),
)
HOURS_COLS = (
    Col("store_code", "店家代碼", "code", True, "【必填】", 12, ref="store_codes"),
    Col("weekday", "星期", "enum", True, "【必填】週一～週日", 10, tuple(WEEKDAY)),
    Col("period_no", "時段序號", "int", False, "【選填】同一天有多段時填 1、2、3…（預設 1）", 12),
    Col("day_status", "營業狀態", "enum", True, "【必填】營業／固定公休／未確認", 14, tuple(DAY_STATUS)),
    Col("open_time", "開始時間", "time", False, "【營業必填】24 小時制 HH:MM，例 11:00", 12),
    Col("close_time", "結束時間", "time", False, "【營業必填】跨午夜直接填隔日時間，例 開始 18:00 結束 02:00", 12),
    Col("is_24h", "24 小時營業", "yesno", False, "【選填】是＝全天營業，不需填時間", 14),
)
CHANGE_COLS = (
    Col("code", "異動代碼", "code", True, "【必填】例：R001-C001", 14),
    Col("store_code", "店家代碼", "code", True, "【必填】", 12, ref="store_codes"),
    Col("start_date", "開始日期", "date", True, "【必填】", 14),
    Col("end_date", "結束日期", "date", False, "【選填】尚未確定請留空", 14),
    Col("note", "異動說明", "text", True, "【必填】例：期中考週提早打烊（會公開）", 36),
)
SOURCE_COLS = (
    Col("code", "資料來源代碼", "code", True, "【必填】例：S001", 14),
    Col("source_type", "來源類型", "enum", True, "【必填】", 14, ref="來源類型"),
    Col("public_label", "公開顯示名稱", "text", True, "【必填】學生看得到，例：現場菜單抄錄", 26),
    Col("retrieved_on", "取得日期", "date", False, "【選填】資料取得日，不得晚於今天", 14),
    Col("reference", "參考連結或說明", "text", False, "【選填】不公開", 30),
    Col("internal_note", "內部備註", "text", False, "【選填】不公開", 24),
)
SHEET_COLS = {SHEET_STORE: STORE_COLS, SHEET_MENU: MENU_COLS, SHEET_HOURS: HOURS_COLS,
              SHEET_CHANGE: CHANGE_COLS, SHEET_SOURCE: SOURCE_COLS}

# 編號格式（E009）
import re  # noqa: E402
RE_STORE = re.compile(r"^[A-Z]{1,3}\d{3,4}$")
RE_SOURCE = re.compile(r"^S\d{3,4}$")
RE_ITEM = re.compile(r"^([A-Z]{1,3}\d{3,4})-M\d{2,3}$")
RE_CHANGE = re.compile(r"^([A-Z]{1,3}\d{3,4})-C\d{2,3}$")

REF_ENUMS = {  # 分類清單中的固定欄（供下拉使用）
    "營運狀態": tuple(LIFECYCLE), "餐點角色": tuple(ROLE), "三態（是／否／未確認）": tuple(TRI),
    "星期": tuple(WEEKDAY), "營業狀態": tuple(DAY_STATUS), "是／否": ("是", "否"),
}
