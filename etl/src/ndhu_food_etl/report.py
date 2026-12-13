"""驗證結果輸出：CSV（可用 Excel 開啟）與 Markdown 摘要。"""
from __future__ import annotations

import csv
from datetime import date
from pathlib import Path

from .reader import Workbook
from .validate import Result

LEVEL_ORDER = {"錯誤": 0, "警告": 1}


def _sorted(res: Result):
    return sorted(res.issues, key=lambda i: (LEVEL_ORDER[i.level], i.code, i.sheet, i.row or 0))


def write_reports(wb: Workbook, res: Result, out_dir: Path, today: date, mode: str = "dry-run") -> dict[str, Path]:
    out_dir.mkdir(parents=True, exist_ok=True)
    stem = f"validation_{wb.path.stem}_{today.isoformat()}"
    csv_path, md_path, vis_path = out_dir / f"{stem}.csv", out_dir / f"{stem}.md", out_dir / f"{stem}_visibility.csv"
    with csv_path.open("w", newline="", encoding="utf-8-sig") as f:
        w = csv.writer(f)
        w.writerow(["等級", "代碼", "工作表", "列號", "欄位", "說明", "相關代碼"])
        for i in _sorted(res):
            w.writerow([i.level, i.code, i.sheet, i.row or "", i.column, i.message, i.key])
    with vis_path.open("w", newline="", encoding="utf-8-sig") as f:
        w = csv.writer(f)
        w.writerow(["店家代碼", "店家名稱", "匯入後是否公開", "資料完整度", "未公開原因"])
        for v in res.visibility:
            w.writerow([v["code"], v["name"], "是" if v["visible"] else "否", v["completeness"], v["reasons"]])
    st = res.stats
    lines = [f"# 資料驗證報告（{mode}）", "",
             f"- 檔案：`{wb.path.name}`（SHA-256 前 12 碼 `{wb.file_hash[:12]}`）", f"- 驗證基準日：{today.isoformat()}（Asia/Taipei）",
             f"- 結果：**{'未通過' if res.errors else '通過'}**（錯誤 {len(res.errors)}、警告 {len(res.warnings)}）",
             "- 本次為 dry-run：**沒有連線也沒有寫入任何資料庫**。", ""]
    if not st.get("fatal"):
        lines += ["## 資料量", "", "| 項目 | 筆數 |", "|---|---|",
                  f"| 店家 | {st['stores']} |", f"| 餐點 | {st['menu_items']} |", f"| 營業時間列 | {st['hours_rows']} |",
                  f"| 臨時異動 | {st['changes']} |", f"| 資料來源 | {st['sources']} |", "",
                  "## 匯入後預估（依資料庫公開規則推算，實際以資料庫為準）", "",
                  f"- 預計公開店家：**{st['public_stores']}** 間（其中資料完整 {st['complete_stores']} 間）",
                  f"- 預計不公開：{st['stores'] - st['public_stores']} 間", ""]
        hidden = [v for v in res.visibility if not v["visible"]]
        if hidden:
            lines += ["| 店家 | 原因 |", "|---|---|", *[f"| {v['code']} {v['name']} | {v['reasons']} |" for v in hidden], ""]
    for level, title in (("錯誤", "錯誤（必須修正才能匯入）"), ("警告", "警告（建議處理）")):
        items = [i for i in _sorted(res) if i.level == level]
        lines += [f"## {title}", ""]
        if not items:
            lines += ["無。", ""]; continue
        lines += ["| 代碼 | 工作表 | 列 | 欄位 | 說明 |", "|---|---|---|---|---|",
                  *[f"| {i.code} | {i.sheet} | {i.row or ''} | {i.column} | {i.message.replace('|', '／')} |" for i in items], ""]
    md_path.write_text("\n".join(lines), encoding="utf-8")
    return {"csv": csv_path, "markdown": md_path, "visibility": vis_path}
