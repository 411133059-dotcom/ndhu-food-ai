# 志學食光｜AI 校園餐飲智慧推薦與知識管理系統

東華大學志學街周邊的校園餐飲查詢與推薦網站。學生不需要註冊或登入，就能依預算、人數、餐點種類與營業狀態找到適合的店家與餐點。

**網站：** https://411133059-dotcom.github.io/ndhu-food-ai/ （實際網址以 GitHub Pages 部署結果為準）

> **目前的推薦方式：規則式比對，沒有使用 Gemini 或任何生成式 AI。**
> 聊天推薦（食光小助手）是用程式規則解析輸入文字，再從網站資料中挑選；介面上也會明確標示「規則式推薦・不是生成式 AI」。
> Gemini 智慧解析功能已完成離線整合與測試，但**預設關閉、尚未部署、不會呼叫任何外部 AI 服務**，須待專題負責人確認 Gemini 服務條款後才可能啟用（見〈AI 功能狀態〉）。

## 功能

| 功能 | 說明 |
| --- | --- |
| 店家與餐點搜尋 | 以店名、餐點、料理風格等關鍵字搜尋；可依店家類型、餐點種類、素食、營業中等條件篩選 |
| 食光小助手（聊天推薦） | 用自然語言或快捷選項告知預算、人數與偏好；缺資料時由程式固定模板追問；可修改條件、換一批、重新開始 |
| 今天吃什麼 | 一鍵抽出 3 間不同的店，每間一道符合條件的餐點 |
| 營業狀態 | 依表定營業時間判斷營業中、休息中或未確認；支援跨午夜、一天多時段、臨時公休或營業時間異動提醒 |
| 資料新鮮度 | 價格與營業時間各自記錄確認日期，超過 180 天視為過期，過期價格不納入推薦與預算計算 |
| 地圖與電話 | 提供 Google 地圖連結與已確認的公開電話 |
| 手機優先 | 版面以手機為主要使用情境，同時支援電腦 |

資料原則：**未確認的資料不推測、不編造**。素食與辣度未確認者不會被當成符合條件；網站不提供過敏原判斷或飲食安全保證。

## 系統架構

```mermaid
flowchart LR
  X[Excel 店家資料<br/>專題負責人維護] -->|dry-run 驗證| E[Python ETL<br/>etl/]
  E -->|匯入計畫＋人工確認<br/>專用 etl 角色| D[(Supabase PostgreSQL<br/>private / api / quota)]
  D -->|5 個唯讀 views<br/>anon + publishable key| W[網站<br/>React + Vite<br/>GitHub Pages]
  W --> S[學生<br/>免註冊]
  W -.->|預設關閉| F[Edge Function ai-chat<br/>Gemini 條件解析]
```

- **前端**：React 19、TypeScript、Vite、HashRouter（GitHub Pages 不需要伺服器改寫）。搜尋、營業狀態判斷與推薦排序都在瀏覽器內由規則引擎完成。
- **資料庫**：Supabase（Free 方案）PostgreSQL。原始資料表在不對外的 `private` schema，網站只能讀取 `api` schema 的 5 個唯讀 views（欄位白名單）；匿名角色沒有寫入權限，也讀不到內部備註與非公開店家。
- **ETL**：Python（uv、openpyxl、psycopg）。驗證 Excel、產生匯入計畫、經人工確認後才寫入。
- **AI（選用、預設關閉）**：Supabase Edge Function 只負責把一句話解析成結構化條件；推薦仍由規則引擎與真實資料產生。

詳細設計見 [`docs/architecture.md`](docs/architecture.md) 與 [`docs/requirements.md`](docs/requirements.md)。

## 資料更新方式

資料由專題負責人維護，流程是 Excel → 驗證 → 人工確認 → 匯入：

1. 在 Excel 範本（[`data/templates/`](data/templates/)）填寫店家基本資料、菜單與價格、每週營業時間、臨時異動與資料來源。**真實資料檔放在 `data/real/`，已被 `.gitignore` 排除，不會上傳。**
2. 驗證（不連資料庫）：`cd etl && uv run food-etl dry-run ../data/real/店家資料.xlsx --out out`
3. 產生匯入計畫（資料庫唯讀）：`uv run food-etl import 店家資料.xlsx`
4. 確認計畫後才寫入：`uv run food-etl import 店家資料.xlsx --apply --plan-id <計畫碼>`
5. 網站直接讀取資料庫，不需要重新部署。

匯入連線字串只從環境變數 `NDHU_FOOD_ETL_DB_URL` 讀取，不寫入任何檔案。完整規則見 [`etl/README.md`](etl/README.md)，正式專案設定見 [`supabase/PRODUCTION_SETUP.md`](supabase/PRODUCTION_SETUP.md)。

## 使用說明（學生）

1. 首頁可直接搜尋店家或餐點，或點選餐飲分類。
2. 想請小助手推薦，進入「小助手」，輸入例如「4 人總預算 600，想吃日式」，或點快捷選項。
3. 小助手缺少預算或人數時會追問；推薦後可按「換一批」，或改預算、人數、偏好。
4. 「營業中」是依已蒐集的表定時間判斷，不是即時資訊；價格與菜單以店家現場為準。有食物過敏或特殊飲食需求，請直接向店家確認。

## 本機開發

需求：Node.js 22 以上、（資料工具另需）Python 3.11 以上與 [uv](https://docs.astral.sh/uv/)。

```bash
cd web
npm ci
cp .env.example .env.local     # 預設 VITE_DATA_SOURCE=mock（虛構測試資料，畫面會標示）
npm run dev                    # http://localhost:5173
npm test                       # 單元與整合測試
npm run build && npm run preview   # 以正式部署路徑預覽：http://localhost:4173/ndhu-food-ai/
```

要在本機連接 Supabase 正式資料：在 `web/.env.local` 設定 `VITE_DATA_SOURCE=supabase`、`VITE_SUPABASE_URL`、`VITE_SUPABASE_PUBLISHABLE_KEY`（**只能使用 publishable key**；程式偵測到 secret 或 service_role 金鑰會拒絕執行）。`.env.local` 已被 `.gitignore` 排除。檔案請用無 BOM 的 UTF-8 儲存。

其他測試：

```bash
cd supabase/tests && npm ci && npm test      # 資料庫結構、權限、驗證 SQL、AI 額度計數（本機嵌入式 PostgreSQL）
cd etl && uv sync && uv run pytest -q        # ETL 驗證與匯入
```

## 部署（GitHub Pages，免費）

由 [`.github/workflows/deploy.yml`](.github/workflows/deploy.yml) 在推送到 `main` 時自動執行：型別檢查與測試 → 以 Supabase 模式建置 → 檢查建置產物 → 發佈。

1. Settings → Pages → Source 選 **GitHub Actions**。
2. Settings → Secrets and variables → Actions → **Variables** 新增 `VITE_SUPABASE_URL` 與 `VITE_SUPABASE_PUBLISHABLE_KEY`（兩者都是公開值；**不要放 secret 或 service_role 金鑰**）。
3. **不要**設定 `VITE_AI_ENABLED`（AI 維持關閉）。

建置流程在缺少設定、金鑰格式不符、產物未帶入 Supabase 網址、含疑似祕密金鑰或 Gemini 相關字串時會失敗，不會退回測試資料。網站採 HashRouter，base 路徑為 `/ndhu-food-ai/`。

## AI 功能狀態

- Gemini 只用來把輸入的一句話解析成結構化條件（預算、人數、餐點種類、飲食偏好），**不產生店家、餐點、價格或營業時間，也不寫推薦理由**；AI 輸出若不符合固定格式會整筆拒絕。
- 預設關閉：後端須同時設定啟用旗標、條款確認旗標、模型、每日上限與額度資料庫連線；前端須另外設定 `VITE_AI_ENABLED=true`。缺任何一項都不會有 AI 請求。
- 啟用前須由專題負責人確認 Gemini API 條款（年滿 18 歲、不得用於以未成年人為對象或可能由其使用的應用程式、免費服務的輸入可能被用於改善產品並由人員審閱）。步驟見 [`supabase/PRODUCTION_SETUP.md`](supabase/PRODUCTION_SETUP.md) 第 10 章。
- 整合已用模擬供應商完整測試；**尚未以真實 Gemini 與 Supabase Edge Function 實際執行過**。

## 專案結構

```
web/        前端網站（React + Vite + TypeScript）
etl/        Excel 驗證與匯入工具（Python）
supabase/   資料庫 migration、驗證 SQL、Edge Function（預設不部署）、測試
data/       Excel 範本與虛構範例（真實資料不上傳）
docs/       需求文件與系統架構設計文件
.github/    GitHub Pages 部署流程
```

## 安全與隱私

- 前端只使用 publishable key；secret key、資料庫密碼與連線字串不在前端、不在程式碼、不在 repository。
- 不蒐集個人資料，不需要註冊或登入。
- 真實店家 Excel、內部備註、ETL 報告與 `.env` 檔都被 `.gitignore` 排除。

## 免責聲明

本專案為課程期末專題。營業時間與價格依專題團隊蒐集並人工確認的資料呈現，可能與現況不同，請以店家現場為準；店家插圖為分類示意圖，非實景照片。
