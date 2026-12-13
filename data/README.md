# data/

- `templates/志學食光_店家資料範本.xlsx`：**空白範本**（可提交）。複製一份到 `data/real/` 再填寫。
- `templates/志學食光_店家資料_範例（虛構）.xlsx`：虛構範例，示範各種填法；**不得匯入正式資料庫**（驗證會標示 W900）。
- `data/real/`、`data/raw/` 與其他 `.xlsx`：含真實店家資料，已被 `.gitignore` 排除，**不要提交**。

範本由 `etl` 工具產生（欄位定義的唯一來源是 `etl/src/ndhu_food_etl/schema.py`）；改欄位後重新產生：
`cd etl && uv run food-etl template --out ../data/templates/志學食光_店家資料範本.xlsx`
