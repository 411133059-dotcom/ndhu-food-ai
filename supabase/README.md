# 正式資料庫 migration（P5）

> 本資料夾的 SQL 已由專案負責人在正式 Supabase 專案（Free 方案）依 `PRODUCTION_SETUP.md` 執行並通過結構、匿名 REST 與資料隔離驗證。另在本機嵌入式 PostgreSQL（PGlite）驗證：全新建置、重複套用、PoC-2 資料庫升級三條路徑、額度計數 SQL、驗證 SQL 本身（`tests/`，55 項），以及 ETL 匯入整合測試（`etl/tests/test_import.py`）。**操作步驟見 `PRODUCTION_SETUP.md`。**

## 執行順序

| 順序 | 檔案 | 作用 | 可重複執行 |
|---|---|---|---|
| 1 | `migrations/20261212000100_schemas_roles_defaults.sql` | schemas（private／api／quota）、`api_owner` 角色、預設權限修補 | 是 |
| 2 | `migrations/20261212000200_tables.sql` | 資料表（PoC 結構＋新欄位與新表）、`stale_days=180`、分類清單種子 | 是 |
| 3 | `migrations/20261212000300_validation_triggers.sql` | 日期／價格／分類／營業時間驗證與更新紀錄 trigger | 是 |
| 4 | `migrations/20261212000400_privileges_rls.sql` | RLS、欄位級 SELECT、`api_owner` 政策 | 是 |
| 5 | `migrations/20261212000500_api_views.sql` | 五個公開 views（欄位白名單不變）、授權 anon | 是 |
| 驗證 | `verify/verify_formal_schema.sql` | 唯讀；`result` 欄應全為 OK | — |
| 驗證（REST） | `verify/rest_anon_check.ps1` | 匿名 REST：5 view 可讀、private 不可讀寫、敏感資料、180 天規則（36 項） | — |
| 選用 | `optional/etl_role.sql` | 匯入專用最小權限角色（密碼自行設定，不寫入檔案） | 是 |
| 選用 | `optional/cleanup_poc_test_data.sql` | 清掉 PoC 假資料（預設最後 `rollback`，確認筆數後才改 `commit`） | 否 |

每支檔案獨立成交易（begin…commit），中途失敗不會留下半套結構。

## 變更摘要（相對 PoC-2）

**沿用不變**：三個 schema 分離、`api_owner`（nologin／noinherit／nobypassrls）、`private`／`quota` 全面 RLS 且 anon／authenticated 無權、欄位級 SELECT、五個 view 的欄位清單與名稱（前端 `select` 白名單完全相同）、180 天規則、完整度（complete／basic_valid）。

**新增／修改**
- 營業時間：同一天可多段（`period_no` 1–6）、跨午夜（結束 ≤ 開始即延伸到隔天，週日接週一）、公休／未確認各只能一列、時段重疊（含跨日）由 trigger 拒絕。
- 臨時異動：新表 `schedule_changes`（有起迄日；生效期間自動合併進 `v_restaurants.schedule_alert`，過期自動消失）。**與需求 D7-11 的差異，請確認**：原只有 `schedule_alert` 文字欄，現保留該欄（無日期的即時提醒）並新增日期型異動。
- 確認日期：營運／營業時間／價格三個日期各自獨立；trigger 拒絕未來日期，價格與價格確認日期必須成對；views 對已寫入的未來日期也不採信（視為過期，第二層防護）。
- 分類：`tag_ref` 清單表；店家類型、料理風格、餐點種類必須在清單內（新增分類＝新增一列）。
- 餐點：新增選填 `spicy_level`、`main_ingredients`（不公開）。`is_meal`、`vegetarian`、`dish_kinds`、`role` 規則不變。
- 管理：`updated_at`／`updated_via`（Dashboard 或 etl）、`change_log` 異動紀錄（內容沒變不會更新時間，支援 Dashboard 修改與 Excel 匯入的差異偵測）、`etl_runs`。
- `v_site_meta.data_updated_at` 改為店家、餐點、營業時間三者最新更新時間。

## 建議：正式專案是否沿用 PoC 專案？
建議**另建一個全新 Supabase 專案**作正式環境：乾淨、沒有 PoC 假資料與測試殘留，五支 migration 直接從零建置；再把 PoC 專案保留為測試環境。若沿用 PoC 專案，升級路徑已驗證可用，但需先執行 `optional/cleanup_poc_test_data.sql`，且 PoC 的 REST 測試腳本（`work/poc2_step10d_*`）內寫死的筆數（3／8／21／1／1）只適用 PoC 資料，換成正式資料後需調整或只看權限項目。無論哪種，Exposed schemas 都只能含 `api`。

## 本機測試
```
cd supabase/tests
npm install
npm test        # 55 項：結構、權限、views、trigger、180 天邊界、升級路徑、驗證 SQL、REST 驗證腳本、AI 額度計數
```

## 本機端對端（網站 supabase 模式）
```
cd supabase/tests && node local_stack.mjs 5544 5545          # 本機資料庫＋REST 模擬（背景執行）
cd etl && PYTHONPATH=tests uv run python tests/sim_import_local.py 5544   # 以正式 ETL 流程匯入 56 家「模擬店家」
cd web && E2E_REST_URL=http://127.0.0.1:5545 npx vitest run         # 網站以 supabase 模式讀取、搜尋、營業時間、推薦
```
模擬店家的名稱含「模擬」，ETL 的 W900 閘門會擋住它們進入正式匯入（只有測試以內部參數繞過）。
