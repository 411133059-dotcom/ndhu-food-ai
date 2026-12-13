// Supabase Edge Function：ai-chat（Deno）。只做「自然語言 → 結構化條件」，不讀取餐飲資料、不產生推薦。
// 部署（條款確認前不要部署／啟用）：supabase functions deploy ai-chat --no-verify-jwt
// 必要 Secrets（缺任何一項＝AI 關閉）：AI_ENABLED=true、AI_TERMS_CONFIRMED=true、AI_MODEL、GEMINI_API_KEY、
//   QUOTA_DB_URL（ai_quota_worker 的 Session pooler 連線字串）、AI_HASH_SALT、AI_DAILY_LIMIT、ALLOWED_ORIGINS。
// 本檔只負責接線；邏輯與測試在 ../_shared/ai/。注意：本檔未在 Deno 環境實際執行過（本機沒有 Deno／Supabase），部署前需先在測試專案驗證。
import { aiGate, loadConfig } from '../_shared/ai/config.ts'
import { handleRequest } from '../_shared/ai/handler.ts'
import { geminiProvider } from '../_shared/ai/provider.ts'
import { PgQuotaStore, type SqlRunner } from '../_shared/ai/quota.ts'

// deno-lint-ignore no-explicit-any
declare const Deno: any

const config = loadConfig((k) => Deno.env.get(k))
const apiKey: string | undefined = Deno.env.get('GEMINI_API_KEY')
const quotaUrl: string | undefined = Deno.env.get('QUOTA_DB_URL')

// 只有「AI_ENABLED、條款確認、模型、每日上限、鹽值」全部到位才會建立供應商與資料庫連線；否則兩者皆為 null，不會有任何外部連線。
const open = aiGate(config, { provider: true, quota: true }).available
let provider = null
let quota = null
if (open && apiKey && quotaUrl) {
  provider = geminiProvider({ apiKey, model: config.model as string, fetch: (u, i) => fetch(u, i) })
  const { default: postgres } = await import('npm:postgres@3')
  const sql = postgres(quotaUrl, { max: 1, prepare: false, idle_timeout: 20, connect_timeout: 5 })   // pooler 相容；連線失敗＝額度檢查失敗＝不呼叫 AI
  const runner: SqlRunner = {
    transaction: (fn) => sql.begin((tx: { unsafe: (q: string, p: unknown[]) => Promise<unknown[]> }) => fn({ query: async (q, p) => ({ rows: (await tx.unsafe(q, p)) as Record<string, unknown>[] }) })),
  }
  quota = new PgQuotaStore(runner)
}

Deno.serve((req: Request) => handleRequest(req, { config, provider, quota }))
