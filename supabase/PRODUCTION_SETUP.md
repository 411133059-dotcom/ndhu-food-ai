# 正式 Supabase 專案：最短必要操作流程

> 這份流程由你在 Supabase Dashboard 與自己的 PowerShell 操作；我沒有也不會操作真實專案。Dashboard 的選單名稱可能微調，以畫面實際顯示為準；找不到時請截圖給我。
> **全程不升級方案、不啟用任何付費項目**（遇到「Upgrade」「Add-on」「PITR」「Compute」一律不要點）。

## 0. 免費額度確認（建立前）
- Free 組織可同時有 **2 個啟用中的 Free 專案**；你已有 PoC 一個，再建正式專案剛好 2 個。若 Dashboard 顯示要付費才能建立，就停止並告訴我（可先暫停 PoC 專案再建）。
- 資料庫 500 MB 上限（60～70 間店的文字資料遠低於此）。
- **風險：Free 專案閒置約一週會被自動暫停**，暫停期間網站讀不到資料。上線前要決定防暫停方式（例如每週用免費的排程對公開 view 發一個讀取請求）；這項已列入 `work/pre_launch_todo.md`，現在不處理。
- 以上額度來源為 Supabase 官方計費說明與定價頁，數字可能更新，請以 Dashboard 的 Billing／Usage 頁面為準。

## 1. 建立專案（約 2 分鐘）
1. New project → 組織選你的個人組織；名稱 `ndhu-food-ai-prod`；Region 選與 PoC 相同；Plan 維持 **Free**。
2. Database password：用密碼管理器產生強密碼並存好（**不要貼到對話、不要存進專案資料夾**）。
3. 建立完成後記下：Project URL（`https://<ref>.supabase.co`）與 **publishable key**（Project Settings → API Keys，`sb_publishable_…`）。**不要使用或複製 secret key。**

## 2. 必要安全設定（建立後先做，匯入資料前）
1. **Data API → Exposed schemas：只留 `api`**（移除 `public`、不要加入 `private`／`quota`）。Extra search path 留預設。
2. Authentication → 本站沒有登入功能：**關閉新使用者註冊**，**關閉 Anonymous sign-ins**。
3. SQL Editor 若看到「新資料表預設啟用 RLS」類選項請保持開啟（本專案所有表由 migration 明確啟用 RLS，不依賴它）。
4. 之後所有操作都不要在 Table Editor 手動建立資料表。

## 3. 依序套用 migration（SQL Editor；每支各貼上、按 Run、看到 Success 再下一支）
| 順序 | 檔案（`C:\Users\user\ndhu-food-ai\supabase\migrations\`） |
|---|---|
| 1 | `20261212000100_schemas_roles_defaults.sql` |
| 2 | `20261212000200_tables.sql` |
| 3 | `20261212000300_validation_triggers.sql` |
| 4 | `20261212000400_privileges_rls.sql` |
| 5 | `20261212000500_api_views.sql` |
| 6（P11 新增） | `20261214000100_pricing_and_dining_rules.sql`（計價方式、最低消費、附加費、供應時段；詳見步驟 11） |

任何一支出現紅色錯誤：**停止，把錯誤文字貼給我**，不要跳過或重跑後面的檔案（每支都是單一交易，失敗不會留下半套結構）。

## 4. 結構與權限驗證（唯讀）
SQL Editor 貼上並執行 `supabase\verify\verify_formal_schema.sql` → 結果表的 `result` 欄必須**全部是 OK**（有 MISMATCH 的排在最上面，貼給我）。

## 5. 匿名 REST 驗證（含寫入被拒、敏感資料、180 天規則；36 項）
```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "C:\Users\user\ndhu-food-ai\supabase\verify\rest_anon_check.ps1"
```
依提示輸入 Project URL 與 publishable key（輸入時不顯示、不儲存）。**匯入資料前先跑一次**（空資料庫：5 個 view 應為 HTTP 200、0 筆、其餘全 PASS），**第一次匯入後再跑一次**。
- 全部 PASS 才算通過；**HTTP 5xx 一律算失敗**，不當成通過。
- 這支腳本會送出幾個「預期被拒絕」的寫入請求（POST／PATCH／DELETE，指向不存在的資料）；若出現 2xx 就是權限有洞，立即停止並告訴我。
- 輸出的「人工確認」清單是看起來像手機號碼的公開電話，請逐一確認是店家公開的營業聯絡方式。

其他必要檢查（Dashboard，不用重做 PoC 全套）：
1. Advisors → Security：**預期有 5 個 ERROR，全是「Security Definer View」（`api.v_site_meta`、`v_restaurants`、`v_menu_items`、`v_business_hours`、`v_sources_public`）**，這是刻意設計下的已知例外，依據見下方「5-1」；另有 6 個 INFO（`RLS enabled, no policy`：admin_notes、change_log、etl_runs、tag_ref、quota 兩張，也是預期）。**除此之外的任何 ERROR／WARN 都要貼給我。**
2. Data API 設定頁再確認 Exposed schemas 只有 `api`。
3. 確認專案內沒有真實金鑰（專案尚未 commit，所以要加 `--no-index`；應沒有輸出，若只命中 `etl/tests`、`work/`、`web/src` 測試檔裡的假字串如 `sb_secret_abcdef…`、`secretpw` 可忽略，其他任何命中請立刻告訴我）：`cd C:\Users\user\ndhu-food-ai; git grep --no-index -n -I -E "sb_secret_[A-Za-z0-9]{12,}|eyJ[A-Za-z0-9_-]{20,}|postgres(ql)?://[^ ]*:[^ ]*@" -- web/src web/index.html .env.example data supabase etl work ":!**/node_modules/**"`。

### 5-1. 已知安全例外：5 個 Security Definer View（Supabase 規則 0010）

**結論：這 5 個 ERROR 是「views 由受限角色 `api_owner` 擁有並以擁有者身分執行」這個刻意設計的必然結果，列為有依據的例外，不改成 `security_invoker`。**

| 項目 | 說明與證據 |
|---|---|
| 為何刻意如此 | 匿名角色 `anon` 對 `private` schema **完全沒有權限**，公開資料只能經由 `api` 的 5 個 view 取得；view 要讀得到 private 資料就必須以擁有者身分執行。改成 `security_invoker` 就得讓 `anon` 直接擁有基礎表的讀取權限與 RLS 政策，反而擴大匿名可碰觸的範圍（設計依據：`docs/architecture.md` 的 Supabase 官方文件對照表與 PoC-2 結論）。 |
| 擁有者不是 `postgres` | `api_owner`：`nologin`、`noinherit`、`nobypassrls`、非超級使用者，不是任何角色的成員，`anon`／`authenticated`／`service_role` 也都不是它的成員（`verify_data_isolation.sql` 逐項檢查）。只有管理者（`postgres`）能 `set role api_owner`。 |
| 擁有者只讀得到公開所需欄位 | `api_owner` 只有欄位層級 SELECT：不含 `admin_notes`（內部備註、私人聯絡）、`data_sources.reference／internal_note`、`updated_via`、`etl_row_hash`、`spicy_level`、`main_ingredients`，對 `change_log`、`etl_runs`、`tag_ref`、`quota.*` 完全沒有權限，對任何 private 資料表都沒有寫入權限（`verify_formal_schema.sql` 第 40～46 行對應檢查 ＋ `verify_data_isolation.sql`）。 |
| RLS 仍然有效 | private 資料表全部啟用 RLS；`api_owner` 不是資料表擁有者也不繞過 RLS，只有 `api_owner_read`（僅 SELECT）一條政策；`anon`／`authenticated` 沒有任何政策、也沒有表權限（REST 驗證 X1～X6、W_* 實測被拒）。 |
| 公開條件在 view 內強制 | `v_restaurants` 的 WHERE 只放行：營運中、營運確認 180 天內、至少一道有效價格的店家；其餘 4 個 view 都以 join `v_restaurants` 為前提，所以待確認、停用、過期、無價格的店家，其餘資料（餐點、營業時間、來源）一律不會出現。 |
| 不需要 `security_barrier` | `security_barrier` 防的是「呼叫者自訂的洩漏型函式／運算子在 view 條件之前被評估而洩漏隱藏列」。這裡沒有這個攻擊面：匿名者只能經 PostgREST 使用內建比較運算子，無法呼叫任何函式（`api` 內沒有函式）、也沒有任何 schema 的 CREATE 權限，因此無法建立洩漏型函式。這三項都由 `verify_data_isolation.sql` 檢查，若日後有人在 `api` 加函式或給 `anon` CREATE 權限，檢查會立刻 MISMATCH，屆時再加 `security_barrier`。 |
| 已評估並否決的作法 | 改 `security_invoker`（會擴大 `anon` 權限）、開放 `private` 給 `anon`、放寬權限、停用 RLS，都**不採用**。 |
| 殘餘風險（已接受） | ① `api_owner` 在 `api` schema 有 CREATE（為了建立／更新 view），僅管理者可 `set role` 使用；② 管理者帳號本身（Dashboard 登入）仍是最高權限，需以 MFA 保護（上線前待辦）。 |

**之後的維護規則**：不得在 `api` schema 新增函式或資料表；新增 view 必須明確列欄位、由 `api_owner` 建立、只授予 `anon` SELECT；每次改動後重跑 `verify_formal_schema.sql`、`verify_data_isolation.sql` 與 `rest_anon_check.ps1`。Advisor 若出現「這 5 個 view 以外」的 ERROR，不屬於本例外。

### 5-2. 匯入後資料隔離測試（每次匯入後都跑；唯讀）
1. 開啟 `supabase\verify\verify_data_isolation.sql`，把最上方 `expected_public` 清單確認成「這一批預期公開」的店家代碼（目前是 R007、R009、R015、R045、R050、R051、R052）。
2. 在 SQL Editor 貼上整段執行：`result` 欄必須**全部 OK**，不符的列排在最上面。它會逐項確認：
   - 公開店家的代碼集合＝預期清單；待確認、停用、營運過期、沒有有效價格的店家沒有出現在任何公開 view。
   - 公開餐點都屬於公開店家；停售餐點不公開；過期價格旗標與日期一致（**已過期的價格會公開但標示過期**；整間店都沒有有效價格才會整間隱藏）。
   - 公開營業時間與來源只屬於公開店家。
   - `admin_notes` 的內部備註與私人聯絡、來源的參考連結與內部備註，沒有出現在任何公開 view 的文字裡。
   - `api_owner`、`etl` 角色的成員關係與權限沒有變寬；`anon`／`authenticated` 沒有 CREATE 權限；`api` 內沒有函式。
   - 若「內部備註…出現在公開 view」這項 MISMATCH：執行 `supabase\verify\diagnose_data_isolation.sql`（唯讀），它會列出來源表、代碼、公開 view、欄位與判定，且不輸出完整內容（私人聯絡只顯示長度）。判定「外洩」＝先修 Excel 主檔再用 ETL 增量更新；判定「名稱相同（不算）」＝自由備註剛好等於公開的店家／餐點名稱，沒有洩漏新資訊（驗證 SQL 對這種情況已排除，其餘比對仍會抓到）。
3. 再跑一次 `rest_anon_check.ps1`（真正走 REST、以匿名身分），確認 36 項全部 PASS，且公開店家數與預期清單一致。
4. 人工抽查：在網站或 REST 回應中搜尋 1～2 間「不公開」店家的名稱，應該找不到。

## 6. 建立匯入專用角色（要匯入資料前才做）
1. SQL Editor 執行 `supabase\optional\etl_role.sql`（建立不能登入的 `etl` 角色與最小權限）。
2. 設定登入密碼：用密碼管理器產生另一組強密碼，在 SQL Editor 執行 `alter role etl login password '<該密碼>';`，**執行後刪除這個查詢紀錄**（SQL Editor 會保存查詢內容）。
3. 取得連線字串：Dashboard → Connect → **Session pooler**，使用者名稱為 `etl.<project-ref>`，密碼換成上一步的，網址尾端加 `?sslmode=require`。
4. 只在要匯入的那個 PowerShell 視窗裡設定（不顯示、不存檔、關閉視窗即消失）：
```powershell
$sec = Read-Host "ETL 連線字串" -AsSecureString
$env:NDHU_FOOD_ETL_DB_URL = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec))
```

## 7. 匯入真實資料（每次都由你確認）
```powershell
cd C:\Users\user\ndhu-food-ai\etl
uv run food-etl dry-run "..\data\real\店家資料.xlsx" --out out          # ① 錯誤必須為 0
uv run food-etl import  "..\data\real\店家資料.xlsx" --out out          # ② 只產生計畫（唯讀），印出計畫碼
# 檢視 out\import_*.md（新增／更新／衝突、預計公開店家數）。確認無誤後：
uv run food-etl import  "..\data\real\店家資料.xlsx" --out out --apply --plan-id <計畫碼>   # ③ 才會寫入
```
- 有衝突（Excel 與 Dashboard 都改過）預設中止；處理方式見 `etl/README.md`。
- 匯入完成後再跑一次 `rest_anon_check.ps1`，並看公開店家數是否符合預期。

## 8. 網站切換到正式資料
建立 `C:\Users\user\ndhu-food-ai\web\.env.local`（已被 .gitignore 排除）：
```
VITE_DATA_SOURCE=supabase
VITE_SUPABASE_URL=https://<ref>.supabase.co
VITE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_...
```
`cd web; npm run dev` 後檢查：沒有「測試資料」字樣、店家都是真實資料、搜尋／篩選／營業時間／聊天推薦正常。設定缺漏或讀取失敗會顯示錯誤畫面，**不會退回測試資料**。部署到 GitHub Pages 時改用 Actions 的變數注入（尚未做，也不會自動部署）。

## 9. 擴充到 50 家
先匯入 3～5 家已確認的真實店家，完整走一次 步驟 7～8；通過後再擴充。`dry-run` 報告的「預計公開店家」≥ 50 才達標（店家必須是營運中、營運確認日 180 天內、至少一道價格確認日 180 天內的餐點）。


## 10. 啟用 Gemini AI 智慧推薦（選用；條款確認前請勿做）
> **目前狀態：整合已完成並以模擬供應商測試，但從未呼叫真實 Gemini，也未部署 Edge Function。預設關閉，什麼都不設定就不會有任何 AI 請求。** 下列步驟由你操作；我不會操作真實專案或呼叫 Gemini。
1. **先確認條款（你自己決定）**：Gemini API 條款要求年滿 18 歲、不得用於以未成年人為對象或可能由其使用的應用程式；免費服務的輸入可能用於改善 Google 產品並由人員審閱；官方未明確寫教育專題是否適用。確認可以使用後才繼續。額度請以 AI Studio 實際顯示為準。
2. **建立額度專用角色**：SQL Editor 執行 `supabase/optional/ai_quota_role.sql`；再另外執行 `alter role ai_quota_worker login password '<強密碼>';`（密碼不要寫進檔案或 Git）。接著重跑 `verify/verify_formal_schema.sql`（quota 政策數應為 2）與 `verify/verify_data_isolation.sql`（應全部 OK）。
3. **設定 Secrets**（Dashboard → Edge Functions → Secrets，任何一項缺漏＝AI 關閉）：`GEMINI_API_KEY`、`AI_MODEL`（明確指定，程式沒有預設）、`QUOTA_DB_URL`（`ai_quota_worker` 的 Session pooler 連線字串）、`AI_HASH_SALT`（隨機字串）、`AI_DAILY_LIMIT`（建議低於 AI Studio 實際每日額度約 20%）、`ALLOWED_ORIGINS`（你的 GitHub Pages 網址，逗號分隔）、`AI_ENABLED=true`、`AI_TERMS_CONFIRMED=true`（最後這兩項最後才設）。
4. **部署**：`supabase functions deploy ai-chat --no-verify-jwt`（網站不登入，所以不驗證 JWT；保護靠來源限制、輸入驗證與額度）。
5. **先用測試輸入驗證**：用成年開發者自己的測試句子（不含個資）驗證 GET status 與一次 POST，確認 Gemini 請求格式、`npm:postgres` 連線與額度計數都正常；這些部分尚未實測，可能需要修正。
6. **網站端**：`web/.env.local` 加入 `VITE_AI_ENABLED=true`（端點預設由 `VITE_SUPABASE_URL` 推導）。未設定時網站完全不發出 AI 請求。
7. **關閉方式**：把 `AI_ENABLED` 改成 `false` 或刪除即可；前端會自動回到規則式聊天。

## 11. P11 更新：價格與用餐規則（已有正式專案時的升級步驟）
> 狀態：本機已完成並用「舊版資料庫 → 升級 → 增量匯入 → 網站」完整演練過；**尚未套用到正式 Supabase、尚未 commit／push**。由你操作；順序不能顛倒：**先 migration → 再匯入 → 最後才部署網站**。

**這支 migration 做了什麼**（`20261214000100_pricing_and_dining_rules.sql`，單一交易、可重複執行、只新增不刪除）
- 餐點新增：`price_mode`（固定／秤重／現場標價／價格未提供）、`weight_unit_g`、`price_evidence`、`price_status`（確認價格／參考價格）、`avail_*`（限定供應時段）。
- 店家新增：`min_spend_*`（最低消費）、`surcharge_per_person_twd`、`cost_complete`、`dining_note`、`hours_source_id`。
- **參考價格**：只依菜單照片等來源、尚未確認現行售價的價格。網站一律標示「參考價格」，並說明依據與資料取得日期；不會寫成店家最新售價。
- 重建 `api.v_restaurants`／`v_menu_items`／`v_sources_public`：新欄位只追加在最後，舊欄位與順序不變（部署中的舊版網站不受影響）；anon 權限與 RLS 不變。
- **公開條件**：營運中、營運確認 ≤ 180 天、**至少一道明確計價的餐點**（180 天內的價格、現場標價或價格未提供）。
- 不刪除、不改寫既有資料；既有餐點自動視為「固定價格、確認價格」。

**升級順序**（2026-12-14：步驟 1～2 已在正式專案完成，步驟 2 的 migration 不要重跑）
1. **（建議先備份）** Supabase Dashboard → Database → Backups 確認有近期備份；免費方案沒有的話，先在 SQL Editor 匯出 `private.restaurants`、`private.menu_items` 為 CSV 存到本機。
2. **先確認狀態（唯讀）**：SQL Editor 貼上並執行 `supabase\verify\check_migration6_status.sql`。尚未套用＝每列 NOT_APPLIED；有 OK 又有 NOT_APPLIED／PARTIAL＝部分套用，貼給我。
   再複製 migration（**請用下面的指令，不要用 `Get-Content`**：Windows PowerShell 5.1 預設不是 UTF-8，會把中文轉壞）：
   ```powershell
   cd C:\Users\user\ndhu-food-ai
   $f = Resolve-Path "supabase\migrations\20261214000100_pricing_and_dining_rules.sql"
   ([IO.File]::ReadAllBytes($f) | Where-Object { $_ -gt 127 }).Count        # 必須是 0（純 ASCII）
   (Get-FileHash $f -Algorithm SHA256).Hash                                  # 與我提供的雜湊相同
   [IO.File]::ReadAllText($f, [Text.Encoding]::UTF8) | Set-Clipboard         # 以 UTF-8 讀入並複製
   ```
   到 SQL Editor 貼上、按 Run → Success。再跑一次 `check_migration6_status.sql` → 全部 OK。紅色錯誤就停止、貼給我。
3. 執行 `supabase\verify\verify_formal_schema.sql` → `result` 欄全部 OK。
4. 執行 `supabase\verify\rest_anon_check.ps1`（與步驟 5 相同）→ 全部通過；**HTTP 500 不算通過**。此時網站仍是舊版、公開店家仍是 7 家，內容完全相同。
5. 階段一匯入（資料就緒、公開店家仍是 7 家）：
   ```powershell
   cd C:\Users\user\ndhu-food-ai\etl
   uv run food-etl dry-run "..\data\real\志學店家資料_52家_P11_正式匯入準備版.xlsx" --out out      # 錯誤必須為 0
   uv run food-etl import  "..\data\real\志學店家資料_52家_P11_正式匯入準備版.xlsx" --out out      # 只產生計畫
   # 檢視 out\import_*.md：衝突必須是 0；新增／更新／adopt 筆數符合預期
   uv run food-etl import  "..\data\real\志學店家資料_52家_P11_正式匯入準備版.xlsx" --out out --apply --plan-id <計畫碼>
   ```
   還沒做步驟 2 就匯入，ETL 會拒絕並提示 migration 檔名。
6. 再跑 `verify_data_isolation.sql` 與 `rest_anon_check.ps1`。
7. 填 `data\real\P11_批次核對清單_v3_2026-12-14.xlsx`（只勾「確認營運」、填一個日期），交給我產生確認版 → 階段二匯入（同步驟 5 的指令，換檔名）。
8. 再跑一次步驟 6。
9. 部署網站（GitHub Pages）：合併／推送到 `main` 後，GitHub Actions 會自動建置部署；先確認 Repository variables 沒變（見 `.github/workflows/deploy.yml`）。部署後檢查：公開店家數、參考價格標示、秤重／現場標價／低消顯示、預算推薦。

**回復**：新欄位都有預設值且不影響舊程式。需要退回時，重新執行 `20261212000500_api_views.sql` 即可把公開 views 還原為舊版；不需要刪欄位（刪除前請先告訴我）。若匯入結果不如預期，把要公開的店家改回「待確認」重新匯入即可（ETL 不會刪除資料）。
