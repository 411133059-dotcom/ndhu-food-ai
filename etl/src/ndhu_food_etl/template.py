"""產生可填寫的 Excel 範本（空白版與虛構範例版）。"""
from __future__ import annotations

from datetime import date, time
from pathlib import Path

from openpyxl import Workbook
from openpyxl.formatting.rule import FormulaRule
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.datavalidation import DataValidation

from . import schema as S

GREEN = "245C43"
FILL_REQ = PatternFill("solid", fgColor="245C43")
FILL_OPT = PatternFill("solid", fgColor="6B8F7B")
FILL_HINT = PatternFill("solid", fgColor="F3F0E4")
FILL_SAMPLE = PatternFill("solid", fgColor="FFF4D6")
THIN = Side(style="thin", color="D8D4C4")
BORDER = Border(left=THIN, right=THIN, top=THIN, bottom=THIN)

README_LINES = [
    ("志學食光 店家資料填寫說明", "title"),
    ("本檔是網站店家資料的主要來源。填好後以 etl 工具先「驗證」（不寫入資料庫），確認沒有錯誤再匯入。", "p"),
    ("", "p"),
    ("一、基本規則", "h"),
    ("1. 每個工作表第 1 列是欄位名稱（深綠色＝必填，淺綠色＝選填），第 2 列是填寫提示，請從第 3 列開始填，不要改動第 1、2 列。", "p"),
    ("2. 有下拉選單的欄位請用選單選取；「可複選」欄位用「、」分隔，例如：正餐、小吃。", "p"),
    ("3. 店家代碼、餐點代碼一旦使用就不要更改（匯入靠代碼判斷是更新還是新增）。", "p"),
    ("4. 要下架店家請把「營運狀態」改為「已停用」，要停售餐點請把「供應中」改為「否」，不要直接刪列（刪列不會讓資料庫刪除資料）。", "p"),
    ("5. 價格不確定就留空，並把價格確認日期也留空；網站會顯示「價格未確認」，不會當成錯誤。", "p"),
    ("", "p"),
    ("二、確認日期與 180 天", "h"),
    ("營運確認日期、營業時間確認日期、價格確認日期各自獨立計算，距今超過 180 天就視為過期：", "p"),
    ("．營運確認過期：整間店不公開。 ．營業時間確認過期：顯示「營業時間未確認」。 ．價格確認過期：價格標示過期；店家若沒有任何有效價格的餐點，整間店不公開。", "p"),
    ("確認日期不得晚於今天。距今 150 天起儲存格會變橘色（快到期），超過 180 天變紅色，請重新確認後更新日期。", "p"),
    ("", "p"),
    ("三、每週營業時間怎麼填", "h"),
    ("每天至少一列。公休填「固定公休」，不知道填「未確認」（這兩種不要填時間）。一天有午餐與晚餐兩段，就填兩列，時段序號分別為 1、2。", "p"),
    ("跨午夜（例如 18:00～02:00）直接在同一列填結束時間 02:00，不要拆成兩天。24 小時營業請勾「24 小時營業＝是」，不填時間。", "p"),
    ("同一天的時段不可重疊；有填營業時間的店家請填營業時間確認日期。", "p"),
    ("", "p"),
    ("四、臨時異動", "h"),
    ("有明確日期區間的狀況（期中考週提早打烊、寒假休息）填在「臨時異動」表，網站在該期間內自動顯示提醒，期間結束自動消失；結束日期不確定可留空。", "p"),
    ("", "p"),
    ("五、不要填的東西", "h"),
    ("．不要填私人手機、住家地址、身分證件等個人資料；公開電話只填店家對外電話。 ．不要填密碼、金鑰。 ．「內部備註」「參考連結」不會公開，但仍請避免寫入敏感內容。", "p"),
    ("", "p"),
    ("六、計價方式、最低消費與供應時段（P11 新增，欄位可留空）", "h"),
    ("．計價方式：固定價格（預設）／秤重計價（必填「秤重單位（克）」，例如 100＝每 100 克）／現場標價／價格未提供。現場標價與價格未提供的餐點價格必須留空，不得自行估價。", "p"),
    ("．價格依據：說明價格是從菜單照片、線上菜單、現場抄錄或店家提供取得，會公開顯示；照片拍攝日不是價格確認日期，確認日期必須是你實際核對的日期。", "p"),
    ("．最低消費、必要附加費（例如共鍋每人加收）：填金額與計算方式；網站推薦預算時會自動計入。規則不完整、無法算出完整用餐成本時，「完整用餐成本已確認」填「否」，該店不會參與固定預算推薦。", "p"),
    ("．供應星期／供應開始／供應結束：只用在限定供應時段的餐點（例如上午 10:00 後供應、週三週四限定）；留空代表營業時間內都供應。", "p"),
    ("．營業時間資料來源代碼：標明營業時間的來源（例如 Google Maps 查閱），網站會公開顯示；來源是地圖表定時間時不得寫成已向店家確認。", "p"),
    ("", "p"),
    ("七、檔案保管", "h"),
    ("含真實店家資料的 Excel 不要放進 GitHub（.gitignore 已排除 data/ 底下的 .xlsx，只有 data/templates 的空白範本與範例可提交）。", "p"),
]


def _ref_ranges() -> dict[str, str]:
    """分類清單各欄的下拉範圍（欄位名稱 → 範圍字串）。"""
    out: dict[str, str] = {}
    names = [*S.DEFAULT_TAGS.keys(), *S.REF_ENUMS.keys()]
    for i, n in enumerate(names, start=1):
        col = get_column_letter(i)
        out[n] = f"'{S.SHEET_REF}'!${col}$2:${col}${S.MAX_ROWS}"
    return out


def _write_ref(wb: Workbook) -> None:
    ws = wb.create_sheet(S.SHEET_REF)
    lists = {**S.DEFAULT_TAGS, **{k: list(v) for k, v in S.REF_ENUMS.items()}}
    editable = set(S.DEFAULT_TAGS)
    for i, (name, vals) in enumerate(lists.items(), start=1):
        c = ws.cell(row=1, column=i, value=name)
        c.font = Font(bold=True, color="FFFFFF"); c.fill = FILL_REQ if name in editable else FILL_OPT
        c.alignment = Alignment(horizontal="center"); c.border = BORDER
        ws.column_dimensions[get_column_letter(i)].width = 22
        for r, v in enumerate(vals, start=2):
            ws.cell(row=r, column=i, value=v).border = BORDER
    ws.freeze_panes = "A2"
    note = ws.cell(row=S.MAX_ROWS + 2, column=1, value="深綠色欄位（店家類型、料理風格、餐點種類、來源類型）可在清單末端新增分類；新增後須同步在資料庫 tag_ref 新增，否則匯入會被拒絕。淺綠色欄位為系統固定值，請勿修改。")
    note.font = Font(italic=True, color="666666")


def _dv_list(ws, formula: str, rng: str, title: str, msg: str, strict: bool = True) -> None:
    dv = DataValidation(type="list", formula1=f"={formula}", allow_blank=True, showErrorMessage=strict, showInputMessage=True)
    dv.errorTitle = "請從清單選取"; dv.error = "此欄位只接受下拉選單內的值。"
    dv.promptTitle = title; dv.prompt = msg[:250]
    ws.add_data_validation(dv); dv.add(rng)


def _write_sheet(wb: Workbook, name: str, cols: tuple[S.Col, ...], refs: dict[str, str]) -> None:
    ws = wb.create_sheet(name)
    last = S.FIRST_DATA_ROW + S.MAX_ROWS - 1
    store_rng = f"'{S.SHEET_STORE}'!$A${S.FIRST_DATA_ROW}:$A${last}"
    source_rng = f"'{S.SHEET_SOURCE}'!$A${S.FIRST_DATA_ROW}:$A${last}"
    for i, c in enumerate(cols, start=1):
        L = get_column_letter(i)
        h = ws.cell(row=S.HEADER_ROW, column=i, value=c.header)
        h.font = Font(bold=True, color="FFFFFF"); h.fill = FILL_REQ if c.required else FILL_OPT
        h.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True); h.border = BORDER
        t = ws.cell(row=S.HINT_ROW, column=i, value=c.hint)
        t.font = Font(italic=True, size=9, color="555555"); t.fill = FILL_HINT
        t.alignment = Alignment(wrap_text=True, vertical="top"); t.border = BORDER
        ws.column_dimensions[L].width = max(c.width, 10)
        rng = f"{L}{S.FIRST_DATA_ROW}:{L}{last}"
        title = c.header
        if c.kind == "enum":
            _dv_list(ws, f'"{",".join(c.options)}"' if c.options else refs[c.ref], rng, title, c.hint)
        elif c.kind == "yesno":
            _dv_list(ws, '"是,否"', rng, title, c.hint)
        elif c.kind == "multi":
            for r in ws[rng]:
                for cell in r: cell.number_format = "@"
            dv = DataValidation(type="custom", formula1="TRUE", allow_blank=True, showInputMessage=True, showErrorMessage=False)
            dv.promptTitle = title; dv.prompt = f"可複選，用「、」分隔。可用值：{'、'.join(S.DEFAULT_TAGS[c.ref])}"[:250]
            ws.add_data_validation(dv); dv.add(rng)
        elif c.kind == "date":
            dv = DataValidation(type="date", operator="lessThanOrEqual", formula1="TODAY()", allow_blank=True, showErrorMessage=True, showInputMessage=True)
            if c.key == "start_date" or c.key == "end_date":
                dv = DataValidation(type="date", operator="greaterThan", formula1="DATE(2020,1,1)", allow_blank=True, showErrorMessage=True, showInputMessage=True)
                dv.error = "請輸入有效日期（YYYY-MM-DD）。"
            else:
                dv.error = "日期不得晚於今天，格式 YYYY-MM-DD。"
            dv.errorTitle = "日期不正確"; dv.promptTitle = title; dv.prompt = c.hint[:250]
            ws.add_data_validation(dv); dv.add(rng)
            for r in ws[rng]:
                for cell in r: cell.number_format = "yyyy-mm-dd"
            if c.key.endswith("confirmed_at"):
                red = PatternFill("solid", bgColor="F4C7C3"); orange = PatternFill("solid", bgColor="FCE5B6")
                first = f"{L}{S.FIRST_DATA_ROW}"
                ws.conditional_formatting.add(rng, FormulaRule(formula=[f"AND(ISNUMBER({first}),OR({first}>TODAY(),TODAY()-{first}>{S.STALE_DAYS}))"], fill=red, stopIfTrue=True))
                ws.conditional_formatting.add(rng, FormulaRule(formula=[f"AND(ISNUMBER({first}),TODAY()-{first}>={S.WARN_DAYS})"], fill=orange))
        elif c.kind == "int":
            lo, hi = (0, 5) if c.key == "spicy_level" else (1, 6) if c.key == "period_no" else (1, 100000)
            dv = DataValidation(type="whole", operator="between", formula1=str(lo), formula2=str(hi), allow_blank=True, showErrorMessage=True, showInputMessage=True)
            dv.errorTitle = "數值不正確"; dv.error = f"請輸入 {lo}～{hi} 的整數。"; dv.promptTitle = title; dv.prompt = c.hint[:250]
            ws.add_data_validation(dv); dv.add(rng)
        elif c.kind == "time":
            dv = DataValidation(type="time", operator="between", formula1="0", formula2="0.999988", allow_blank=True, showErrorMessage=True, showInputMessage=True)
            dv.errorTitle = "時間不正確"; dv.error = "請輸入 24 小時制時間，例如 11:00。"; dv.promptTitle = title; dv.prompt = c.hint[:250]
            ws.add_data_validation(dv); dv.add(rng)
            for r in ws[rng]:
                for cell in r: cell.number_format = "hh:mm"
        if c.ref == "store_codes":
            _dv_list(ws, store_rng, rng, title, c.hint)
        elif c.ref == "source_codes" and c.kind == "code":
            _dv_list(ws, source_rng, rng, title, c.hint)
    ws.row_dimensions[S.HEADER_ROW].height = 30
    ws.row_dimensions[S.HINT_ROW].height = 54
    ws.freeze_panes = ws.cell(row=S.FIRST_DATA_ROW, column=2 if name != S.SHEET_HOURS else 3)
    ws.auto_filter.ref = f"A{S.HEADER_ROW}:{get_column_letter(len(cols))}{S.HEADER_ROW}"


def _write_readme(wb: Workbook, example: bool) -> None:
    ws = wb.active; ws.title = S.SHEET_README
    ws.column_dimensions["A"].width = 120
    r = 1
    if example:
        c = ws.cell(row=r, column=1, value="⚠ 這是虛構的範例檔：所有店家、價格、日期都是假資料，只用來示範怎麼填。不得匯入正式資料庫。")
        c.font = Font(bold=True, color="B3261E", size=12); c.fill = FILL_SAMPLE; r += 2
    for text, kind in README_LINES:
        c = ws.cell(row=r, column=1, value=text)
        c.alignment = Alignment(wrap_text=True, vertical="top")
        if kind == "title": c.font = Font(bold=True, size=16, color=GREEN)
        elif kind == "h": c.font = Font(bold=True, size=12, color=GREEN)
        r += 1


def build_workbook(path: Path, rows: dict[str, list[dict]] | None = None, example: bool = False) -> Path:
    """rows：{工作表名稱: [ {欄位key: 值} ]}；None 表示空白範本。"""
    wb = Workbook()
    _write_readme(wb, example)
    refs = _ref_ranges()
    for name, cols in S.SHEET_COLS.items():
        _write_sheet(wb, name, cols, refs)
    _write_ref(wb)
    if rows:
        for name, items in rows.items():
            ws = wb[name]; cols = S.SHEET_COLS[name]
            for ri, item in enumerate(items, start=S.FIRST_DATA_ROW):
                for ci, c in enumerate(cols, start=1):
                    v = item.get(c.key)
                    if v is None: continue
                    if isinstance(v, (list, tuple)): v = S.MULTI_SEP.join(v)
                    cell = ws.cell(row=ri, column=ci, value=v)
                    if isinstance(v, date): cell.number_format = "yyyy-mm-dd"
                    if isinstance(v, time): cell.number_format = "hh:mm"
    if example:
        for ws in wb.worksheets:
            ws.sheet_properties.tabColor = "E0A800"
    path.parent.mkdir(parents=True, exist_ok=True)
    wb.save(path)
    return path
