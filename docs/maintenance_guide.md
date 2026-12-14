# 志學食光｜專案操作與日後維護說明

> 本檔不含任何金鑰或連線字串。真實店家主檔、連線字串、密碼、店家照片與內部工作檔永遠不進版控（`.gitignore` 已排除 `data/real/`、`work/`、`etl/out/`、`.env*`、`*.xlsx`）。

## 1. 專案結構

| 路徑 | 內容 |
|---|---|
| `web/` | React 網站（`src/lib` 推薦與計價邏輯、`src/pages`、`src/components`） |
| `etl/` | Python ETL（`food-etl dry-run｜validate｜import｜template`）、`tools/diag_target.py` 診斷 |
| `supabase/migrations/` | 6 支資料庫 migration（已套用到正式專案；**不要重跑**） |
| `supabase/verify/` | 正式環境驗證：結構、資料隔離、匿名 REST、狀態檢查、診斷 |
| `supabase/tests/` | 資料庫測試（PGlite 本機模擬） |
| `supabase/optional/etl_role.sql` | ETL 專用角色（已建立） |
| `supabase/functions/` | Gemini Edge Function（預設關閉，未部署） |
| `docs/` | requirements、architecture、最終驗收報告、成果整理、本檔 |
| `.github/workflows/deploy.yml` | GitHub Pages 自動部署 |

## 2. 本機開發與測試

```powershell
# 網站
cd C:\Users\user\ndhu-food-ai\web
npm ci
npx tsc --noEmit        # 型別檢查
npx vitest run          # 測試（約 191 項）
npm run dev             # 本機預覽（讀 .env.local 的正式資料；.env.local 不進版控）
npm run build

# 資料庫測試（不連任何真實服務）
cd C:\Users\user\ndhu-food-ai\supabase\tests
npm ci
npm test                # 約 96 項

# ETL
cd C:\Users\user\ndhu-food-ai\etl
uv sync
uv run pytest -q        # 約 49 項
```

`web/.env.local`（自行建立，不進版控）：
```
VITE_DATA_SOURCE=supabase
VITE_SUPABASE_URL=https://<project-ref>.supabase.co
VITE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_...
```
只能放 publishable key；程式偵測到 secret／service_role key 會拒絕執行。不要設定 `VITE_AI_ENABLED`（Gemini 保持關閉）。

### 真實瀏覽器輸入測試（手動；需要 Chrome）
文字輸入（中文注音 IME 組字、貼上、刪除、游標、Enter 送出）改動後，請在真實瀏覽器驗證：
```powershell
cd C:\Users\user\ndhu-food-ai\web
npm run build
npx vite preview --port 4173        # 另開一個視窗執行；測完用 Ctrl+C 停止
node e2e\ime-input.mjs              # 桌面；手機版加參數 mobile；預期 30/30 PASS
```

## 3. 日常維護：更新店家資料

> **目前最新主檔：`data\real\志學店家資料_52家_P12_營業時間與電話更新版.xlsx`**（2026-12-15，已完整匯入正式資料庫；它取代第一、二階段的舊檔，日後請複製它再修改，不要用舊檔）。主檔與資料庫不一致時，以 dry-run 與匯入計畫的差異為準。

資料只經 Excel → ETL → Supabase，**不要在 Supabase Dashboard 直接改資料表**（會與 Excel 產生衝突）。

1. 在 Excel 主檔修改：
   - 新店：新增店家、菜單、營業時間、資料來源。
   - 價格：向店家或現場確認的填「確認價格」並寫確認日期；來自菜單照片的填「參考價格」、價格依據與資料取得日。**不確定就留空，不要估價。**
   - 營業時間：填時段與營業時間確認日。同一天午餐、晚餐分段就填兩列（時段序號 1、2）。確認日填「向店家確認的日期」；若只是 Google Maps 查到，來源要用「Google Maps 營業時間（…查閱，未向店家確認）」之類的來源，網站才會標示參考營業時間。來源衝突或查不到就填「未確認」，需要公開說明時填「營業時間備註」，不要猜。
   - 公開電話：只填店家對外公開的營業電話；行動號碼須有菜單／店家頁面佐證或店家確認，否則留空（號碼可記在內部備註）。已確認公開的行動電話：R008、R013、R043、R047（2026-12-15 使用者確認）。
   - 歇業：營運狀態改「停業」，不要刪列。
2. 驗證（不連資料庫）：
   ```powershell
   cd C:\Users\user\ndhu-food-ai\etl
   uv run food-etl dry-run "..\data\real\<檔名>.xlsx" --out out
   ```
   錯誤必須為 0；`out\validation_*_visibility.csv` 會說明每家店是否公開、為何不公開。
3. 產生匯入計畫（讀資料庫、不寫入）：
   ```powershell
   $env:NDHU_FOOD_ETL_DB_URL = Read-Host "etl 連線字串"
   uv run food-etl import "..\data\real\<檔名>.xlsx" --out out
   ```
   核對新增／更新／不變／衝突數量；有衝突先停下來處理。記下計畫碼。
4. 確認後寫入：
   ```powershell
   uv run food-etl import "..\data\real\<檔名>.xlsx" --out out --apply --plan-id <計畫碼>
   ```
   單一交易，失敗全部回復；計畫碼與檔案、資料庫現況綁定，任一變動就拒絕。
5. 驗證（見第 4 節）。
6. 網站不必重新部署：資料即時讀取，重新整理頁面即可。

連線字串只放在當下的 PowerShell 視窗環境變數，不要寫入任何檔案、報告或訊息。

## 4. 驗證指令（唯讀，可隨時執行）

複製 SQL 請用 UTF-8（不要用 `Get-Content`）：
```powershell
cd C:\Users\user\ndhu-food-ai
[IO.File]::ReadAllText((Resolve-Path "supabase\verify\verify_formal_schema.sql"), [Text.Encoding]::UTF8) | Set-Clipboard
```
貼到 Supabase SQL Editor 執行，結果欄必須全部 OK。

| 檔案 | 用途 | 預期 |
|---|---|---|
| `supabase/verify/verify_formal_schema.sql` | 結構、權限、RLS 政策、ETL 最小權限 | 45 項全部 OK |
| `supabase/verify/verify_data_isolation.sql` | 公開資料與私有資料隔離（含預期公開店家清單） | 27 項全部 OK |
| `supabase/verify/verify_p12_update.sql` | P12（2026-12-15）營業時間與電話更新後的狀態（含公開 49 店／2763 餐點）；日後資料再變動時需同步更新其期望值，或僅作為 P12 當次驗證 | 15 項全部 OK |
| `supabase/verify/check_migration6_status.sql` | migration 6 是否套用 | 全部 OK |
| `supabase/verify/diag_import_state.sql` | 匯入後資料與 etl_runs 狀態 | 與 ETL 端數字一致 |
| `supabase/verify/rest_anon_check.ps1` | 以匿名 key 實際呼叫 REST | 全部 PASS（W2、W5 的 HTTP 500／55000 是預期的） |

匿名 REST 驗證：
```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "C:\Users\user\ndhu-food-ai\supabase\verify\rest_anon_check.ps1"
```
只輸入 publishable key（`sb_publishable_` 開頭）。

**公開店家清單變動後**，依 dry-run 的 visibility 報告同步更新 `verify_data_isolation.sql` 開頭的 `expected_public`；不要為了通過而刪除或放寬檢查。

診斷「匯入說成功但資料庫沒變」：在 ETL 視窗執行 `uv run python tools\diag_target.py`，在 SQL Editor 執行 `diag_import_state.sql`，比對兩邊的「實例啟動時間」與筆數（不同＝連到不同專案）。

## 5. 程式更新與部署

```powershell
cd C:\Users\user\ndhu-food-ai
git status                    # 確認沒有 .env、Excel、work/、etl/out
git add <檔案>
git commit -m "說明"
git push origin main          # 觸發 GitHub Actions 自動建置與部署
```
Actions 會依序：檢查 Repository variables（`VITE_SUPABASE_URL`、`VITE_SUPABASE_PUBLISHABLE_KEY`，Settings → Secrets and variables → Actions → Variables）→ 型別檢查與測試 → 強制使用正式資料建置 → 檢查產物（無 secret key、無 Gemini 字串）→ 部署。任何一步失敗都不會發布，舊版網站維持原狀。不要設定 `VITE_AI_ENABLED`。

## 6. 資料庫變更（只有結構要改時）

- 新增一支編號更大的 migration，內容只用 ASCII 字元、可重複執行、不刪資料；先在本機測試（`supabase/tests`）與升級演練。
- 套用到正式專案前先備份；在 SQL Editor 以 UTF-8 方式複製貼上（見第 4 節），執行後跑結構驗證與資料隔離驗證。
- **已套用的 migration（1～6）不要重跑。** 套用到正式專案的步驟見 `supabase/PRODUCTION_SETUP.md`。

## 7. 定期維護清單

| 頻率 | 事項 |
|---|---|
| 每次期末展示前 | 登入 Supabase Dashboard 確認專案未被暫停（免費專案長時間無活動可能被暫停，被暫停時網站讀不到資料，需 Restore）；開網站確認店家數正常 |
| 每學期 | 向店家重新確認價格與營業時間，更新 Excel 後走第 3 節流程 |
| **約 2027-06-12 前** | 營運確認日與參考價格日（2026-12-14）滿 180 天，之後店家自動下架、價格標示過期。需重新確認並增量匯入 |
| 發現店家歇業 | Excel 改「停業」後匯入 |
| 金鑰輪替或外洩疑慮 | 在 Supabase 重新產生 key／重設 etl 角色密碼；更新 GitHub Repository variables；絕不提交金鑰 |

## 8. 常見問題

| 現象 | 處理 |
|---|---|
| 網站顯示「使用測試資料」或讀不到資料 | 檢查 Supabase 專案是否被暫停；檢查 GitHub variables；看瀏覽器主控台錯誤 |
| ETL 拒絕匯入「尚未套用 migration」 | 資料庫結構版本不符，先確認 migration 狀態（`check_migration6_status.sql`） |
| ETL 報「計畫碼不符」 | Excel 或資料庫在確認後變動，重新產生計畫並確認 |
| 計畫出現衝突 | Dashboard 與 Excel 都改過同一欄；先決定以哪邊為準，不要貿然加 `--on-conflict overwrite` |
| 驗證 SQL 顯示 MISMATCH | 先判斷是資料真的異常，還是驗證清單未同步（例如公開店家清單變了）；不要直接改 expected |
| 公開店家比預期少 | 看 `visibility.csv` 的「未公開原因」：營運非營運中、缺營運確認日、超過 180 天、無明確計價餐點 |

## 9. 安全守則

- 前端只能有 publishable key；secret／service_role key、資料庫密碼、連線字串不得出現在程式、文件、報告、聊天或 commit。
- 真實 Excel 主檔、店家照片、`work/`、`etl/out/` 不公開。
- 不要在 Dashboard 手動改資料或放寬 RLS／權限；權限變更必須經 migration 與驗證 SQL。
- Gemini 啟用前須確認使用條款；未啟用期間網站持續標示「規則式推薦」。
