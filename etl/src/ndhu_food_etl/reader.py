"""讀取 Excel：檢查工作表與欄位標題，輸出每列資料（含原始列號）。"""
from __future__ import annotations

import hashlib
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from openpyxl import load_workbook

from . import schema as S


@dataclass
class Issue:
    level: str      # 錯誤｜警告
    code: str       # E001…／W001…
    sheet: str
    row: int | None
    column: str
    message: str
    key: str = ""   # 相關代碼，便於定位


@dataclass
class Workbook:
    path: Path
    file_hash: str
    rows: dict[str, list[dict[str, Any]]] = field(default_factory=dict)
    ref_lists: dict[str, list[str]] = field(default_factory=dict)
    issues: list[Issue] = field(default_factory=list)


def _clean(v: Any) -> Any:
    if isinstance(v, str):
        v = v.strip().replace("\u3000", " ").strip()
        return v or None
    return v


def read_workbook(path: Path) -> Workbook:
    data = path.read_bytes()
    wb = Workbook(path=path, file_hash=hashlib.sha256(data).hexdigest())
    try:
        book = load_workbook(path, data_only=True, read_only=False)
    except Exception as e:  # noqa: BLE001
        wb.issues.append(Issue("錯誤", "E000", "", None, "", f"無法開啟 Excel 檔：{e}"))
        return wb
    for name, cols in S.SHEET_COLS.items():
        if name not in book.sheetnames:
            wb.issues.append(Issue("錯誤", "E000", name, None, "", f"缺少工作表「{name}」"))
            continue
        ws = book[name]
        header = {str(_clean(c.value)): i for i, c in enumerate(ws[S.HEADER_ROW], start=0) if _clean(c.value) is not None}
        missing = [c.header for c in cols if c.header not in header and not c.optional]
        for m in missing:
            wb.issues.append(Issue("錯誤", "E000", name, S.HEADER_ROW, m, f"缺少欄位「{m}」（請使用官方範本，勿改動第 1 列標題）"))
        if missing:
            continue
        rows: list[dict[str, Any]] = []
        for r_idx, row in enumerate(ws.iter_rows(min_row=S.HINT_ROW, values_only=True), start=S.HINT_ROW):
            if r_idx == S.HINT_ROW:
                first = _clean(row[0]) if row else None
                if isinstance(first, str) and first.startswith("【"):
                    continue  # 填寫提示列
            rec = {c.key: _clean(row[header[c.header]]) if c.header in header and header[c.header] < len(row) else None for c in cols}
            if all(v is None for v in rec.values()):
                continue
            rec["_row"] = r_idx
            rows.append(rec)
        wb.rows[name] = rows
    if S.SHEET_REF in book.sheetnames:
        ws = book[S.SHEET_REF]
        for c in ws[1]:
            title = _clean(c.value)
            if title in S.DEFAULT_TAGS:
                vals = [_clean(x[c.column - 1]) for x in ws.iter_rows(min_row=2, max_row=S.MAX_ROWS, values_only=True)]
                wb.ref_lists[title] = [v for v in vals if isinstance(v, str)]
    return wb
