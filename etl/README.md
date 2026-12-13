# Excel 店家資料驗證與匯入準備（P8）

`dry-run`／`validate` 只讀 Excel、檢查、輸出報告，不連線資料庫；`import` 先產生計畫、經你確認計畫碼才寫入。

## 使用
```
cd etl
uv sync
uv run food-etl template --out ../data/real/店家資料.xlsx     # 產生空白範本（或直接複製 data/templates 內的檔案）
uv run food-etl dry-run ../data/real/店家資料.xlsx --out out    # 驗證並輸出報告
uv run food-etl dry-run 檔案.xlsx --strict                     # 警告也視為失敗
uv run food-etl dry-run 檔案.xlsx --today 2026-12-11           # 指定基準日（測試用）
uv run pytest -q                                               # 37 項測試
```
結束碼：0 通過、1 有錯誤（或 `--strict` 且有警告）、2 檔案問題、3 匯入被拒。

報告在 `--out`（預設 `etl/out/`，已被 git 忽略）：`validation_*.csv`（所有問題，可用 Excel 開）、`validation_*.md`（摘要）、`*_visibility.csv`（每間店匯入後是否公開與原因）。

## 檢查規則
| 代碼 | 等級 | 內容 |
|---|---|---|
| E000 | 錯誤 | 缺工作表或欄位標題（請用官方範本） |
| E001 | 錯誤 | 代碼重複；店家名稱＋地址正規化後相同；同店同日同時段序號重複 |
| E002 | 錯誤 | 必填缺漏（營運中的店家須有類型、營運確認日、來源；有營業時間須有確認日） |
| E003 / E004 | 錯誤 | 價格非正整數／價格與確認日期未成對（價格空白＝未確認，不是錯誤） |
| E005 | 錯誤 | 營運狀態、角色、是否一餐、素食、分類不在清單 |
| E006 | 錯誤 | 營業時間格式、營業卻無時間、公休帶時間、時段重疊（含跨午夜與週日接週一）、序號 1–6 |
| E007 | 錯誤 | 日期格式錯誤或晚於今天（臨時異動的起迄日可為未來；結束不可早於開始） |
| E008 / E009 | 錯誤 | 外鍵不存在／代碼格式（店家 `R001`、餐點 `R001-M001`、異動 `R001-C001`、來源 `S001`） |
| E010 | 警告 | 公開電話疑似行動電話 |
| W001–W004 | 警告 | 一餐未確認；營業時間缺漏或未滿 7 天；確認日期 ≥150 天預警／>180 天過期；店家無有效價格（會被隱藏） |
| W005 | 警告 | 分類清單新增了項目，匯入前須同步資料庫 `tag_ref` |
| W900 | 警告 | 範例資料（代碼 X 開頭，或名稱含範例／虛構／測試／模擬／示範）——匯入閘門一律拒絕 |

## 匯入（已實作，須本人確認）
完整流程見 `supabase/PRODUCTION_SETUP.md` 第 6～7 節。重點：
```
food-etl import 檔案.xlsx                                   # 只產生匯入計畫（資料庫唯讀）與計畫碼
food-etl import 檔案.xlsx --apply --plan-id <計畫碼>         # 你確認計畫後才寫入（單一交易，失敗全部 rollback）
food-etl import 檔案.xlsx --on-conflict skip|overwrite      # Excel 與 Dashboard 都改過時的處理（預設 abort＝整批中止）
```
- 連線字串只從環境變數 `NDHU_FOOD_ETL_DB_URL` 讀取（專用 `etl` 角色；見 `supabase/optional/etl_role.sql`），不會出現在輸出、報告或錯誤訊息。
- 拒絕條件：驗證有錯誤、含範例／測試／模擬資料（W900）、資料庫分類清單缺少 Excel 用到的分類、計畫碼不符（檔案或資料庫在確認後變動）、有衝突（預設）。
- 冪等：代碼為自然鍵；內容相同不更新；Excel 刪列不刪資料庫資料。營業時間以「店家＋星期」整天重寫。
- Dashboard 手動修改偵測：資料庫現況雜湊與上次匯入記錄不同＝被改過；Excel 沒改→保留 Dashboard 版本；Excel 也改→衝突。
- 報告：`out/import_*.md` 與 `.csv`。
- 測試：`uv run pytest -q`（37 項；含需要 node 的資料庫整合測試，找不到 node 會自動略過）。
