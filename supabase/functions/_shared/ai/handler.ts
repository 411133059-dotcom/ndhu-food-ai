// POST／GET 處理流程（純邏輯，注入依賴，可在本機以假供應商與記憶體額度完整測試）。
// 順序固定：CORS → 方法 → 大小 → JSON → 輸入驗證 → 閘門（預設關閉）→ 個資過濾 → 額度（fail-closed）→ AI（逾時）→ 輸出驗證。
// 任何一步失敗都不會呼叫後面的步驟；不自動重試；不記錄使用者文字。
import { LIMITS, buildPrompt, validateAiOutput, validateChatRequest } from './contract.ts'
import { aiGate, type AiConfig } from './config.ts'
import { ProviderError, type AiProvider } from './provider.ts'
import type { QuotaStore } from './quota.ts'

export interface Deps {
  config: AiConfig
  provider: AiProvider | null
  quota: QuotaStore | null
  now?: () => Date
  /** 計數桶雜湊：不保存原始 IP。預設為 SHA-256。 */
  hash?: (s: string) => Promise<string>
}

const J = (status: number, body: unknown, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra } })
const err = (status: number, code: string, message: string, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}) =>
  J(status, { error: { code, message, ...extra } }, headers)

async function sha256(s: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))
  return Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, '0')).join('')
}
const ptDate = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(d)

function corsHeaders(req: Request, cfg: AiConfig): { headers: Record<string, string>; allowed: boolean } {
  const origin = req.headers.get('origin')
  if (!origin) return { headers: {}, allowed: true }                       // 非瀏覽器請求；來源檢查只擋瀏覽器，不是安全邊界
  const allowed = cfg.allowedOrigins.includes(origin)
  return { allowed, headers: allowed ? { 'access-control-allow-origin': origin, vary: 'Origin' } : {} }
}

export async function handleRequest(req: Request, deps: Deps): Promise<Response> {
  const cfg = deps.config
  const cors = corsHeaders(req, cfg)
  const out = (r: Response) => { for (const [k, v] of Object.entries(cors.headers)) r.headers.set(k, v); return r }
  if (!cors.allowed) return err(403, 'forbidden_origin', '不允許的來源')

  if (req.method === 'OPTIONS')
    return out(new Response(null, { status: 204, headers: { 'access-control-allow-methods': 'GET, POST, OPTIONS', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '600' } }))

  const gate = aiGate(cfg, { provider: !!deps.provider, quota: !!deps.quota })
  const now = (deps.now ?? (() => new Date()))()
  if (req.method === 'GET') return out(J(200, { ai_available: gate.available, as_of: now.toISOString() }))   // 只回布林，不洩漏剩餘額度
  if (req.method !== 'POST') return out(err(405, 'method_not_allowed', '不支援的方法'))

  // 閘門先於一切內容處理：AI 關閉（含條款未確認）時，不讀取、不解析使用者內容，也不碰額度與供應商。
  if (!gate.available) return out(err(503, 'ai_unavailable', 'AI 功能目前未開放', { reason: 'disabled' }))

  const len = Number(req.headers.get('content-length') ?? '0')
  if (len > LIMITS.bodyMaxBytes) return out(err(413, 'invalid_input', '請求過大'))
  let bodyText: string
  try { bodyText = await req.text() } catch { return out(err(400, 'invalid_input', '無法讀取請求')) }
  if (new TextEncoder().encode(bodyText).length > LIMITS.bodyMaxBytes) return out(err(413, 'invalid_input', '請求過大'))
  let raw: unknown
  try { raw = JSON.parse(bodyText) } catch { return out(err(400, 'invalid_input', '不是合法的 JSON')) }
  const parsed = validateChatRequest(raw)
  if (!parsed.ok) return out(err(400, 'invalid_input', parsed.reason))

  // 額度：以雜湊桶計數（每日輪替鹽值，不存原始 IP）；任何錯誤都視為額度檢查失敗 → 不呼叫 AI
  const hash = deps.hash ?? sha256
  const ip = (req.headers.get('cf-connecting-ip') ?? req.headers.get('x-forwarded-for')?.split(',')[0] ?? 'unknown').trim()
  const salt = `${cfg.hashSalt}|${ptDate(now)}`
  const buckets = [{ key: 'ip:' + (await hash(`${salt}|ip|${ip}`)).slice(0, 32), limit: cfg.perMinuteIp }]
  const sid = req.headers.get('x-session-id')
  if (sid && /^[A-Za-z0-9-]{8,64}$/.test(sid)) buckets.push({ key: 'sid:' + (await hash(`${salt}|sid|${sid}`)).slice(0, 32), limit: cfg.perMinuteSession })
  let q
  try { q = await deps.quota!.consume(buckets, cfg.dailyLimit) } catch { return out(err(503, 'ai_unavailable', 'AI 功能暫時無法使用', { reason: 'quota_check_failed' })) }
  if (q === 'rate') return out(err(429, 'rate_limited', '請求太頻繁，請稍後再試', { retry_after_seconds: 60 }, { 'retry-after': '60' }))
  if (q === 'quota') return out(err(503, 'ai_unavailable', '今日 AI 額度已用完', { reason: 'quota' }))

  // AI（已扣額度；失敗不自動重試）
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), cfg.timeoutMs)
  let rawOut: unknown
  try {
    rawOut = await deps.provider!.parse(buildPrompt(parsed.value), ctl.signal)
  } catch (e) {
    const kind = ctl.signal.aborted ? 'timeout' : e instanceof ProviderError ? e.kind : 'upstream'
    return out(err(503, 'ai_unavailable', kind === 'quota' ? '今日 AI 額度已用完' : 'AI 暫時無法使用', { reason: kind }))
  } finally { clearTimeout(timer) }

  const v = validateAiOutput(rawOut)
  if (!v.ok) return out(err(422, 'parse_failed', 'AI 輸出未通過驗證'))        // 不回傳原始輸出
  return out(J(200, { patch: v.value, ai: { used: true }, masked: parsed.value.masked, as_of: now.toISOString() }))
}
