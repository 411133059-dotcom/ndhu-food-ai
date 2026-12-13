// AI 解析的前端用戶端：只把「這一句話＋目前結構化條件」送到 Edge Function，取回已驗證的結構化條件。
// 沒有 API 金鑰、不碰餐飲資料、不產生推薦；任何失敗都回傳原因，由聊天流程改用規則式解析（不重試）。
import { CUISINES, DISH_KINDS, STORE_TYPES, validateAiOutput, type AiConditions, type AiPatch, type ClearKey } from '../../../supabase/functions/_shared/ai/contract.ts'
import type { Conditions } from './engine'
import type { ParseResult } from './chatParser'
import type { StoreType } from '../types'

export interface AiEnv { VITE_AI_ENABLED?: string; VITE_AI_ENDPOINT?: string; VITE_SUPABASE_URL?: string }
export type AiFailure = 'disabled' | 'quota' | 'rate' | 'timeout' | 'upstream' | 'parse_failed' | 'invalid' | 'network'
export type AiResult = { ok: true; patch: AiPatch } | { ok: false; reason: AiFailure }
export interface AiApply { clear: ClearKey[]; reroll: boolean; spicy: 'avoid' | 'want' | null }

export const AI_CLIENT_TIMEOUT_MS = 15000   // 後端 10 秒逾時＋傳輸；超過就改用規則式解析

/** AI 端點：必須明確設定 VITE_AI_ENABLED=true（預設關閉），且網址為 https 或本機。未設定＝回傳 null＝完全不發出任何 AI 請求。 */
export function aiEndpoint(env: AiEnv = import.meta.env as AiEnv): string | null {
  if (env.VITE_AI_ENABLED?.trim() !== 'true') return null
  const explicit = env.VITE_AI_ENDPOINT?.trim()
  const base = env.VITE_SUPABASE_URL?.trim().replace(/\/+$/, '')
  const url = explicit || (base ? `${base}/functions/v1/ai-chat` : '')
  if (!url) return null
  if (!/^https:\/\//i.test(url) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//i.test(url)) return null
  return url
}

const only = (xs: readonly string[], allowed: readonly string[]) => xs.filter((x) => allowed.includes(x))
/** 目前條件 → 送給 AI 的白名單欄位（沒有店家、餐點或對話歷史）。 */
export function conditionsForAi(c: Conditions): AiConditions {
  return {
    budget: c.budget ? { mode: c.budget.mode, amount: Math.min(10000, Math.max(1, Math.round(c.budget.amount))) } : null,
    partySize: Math.min(20, Math.max(1, c.partySize)),
    dishKinds: only(c.dishKinds, DISH_KINDS), cuisines: only(c.cuisines, CUISINES), storeTypes: only(c.storeTypes, STORE_TYPES),
    vegetarianOnly: c.vegetarianOnly,
    keywords: c.keywords.filter((k) => k.length <= 20).slice(0, 5), excludeKeywords: c.excludeKeywords.filter((k) => k.length <= 20).slice(0, 5),
    openOnly: c.openOnly, occasion: c.occasion, diningMinutes: c.diningMinutes,
  }
}

let sid: string | null = null
/** 只存在記憶體；重新整理就換新（不寫入 localStorage／Cookie）。 */
const sessionId = () => (sid ??= (globalThis.crypto?.randomUUID?.() ?? `s-${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`))

type Fetcher = typeof fetch
const fromReason = (r: unknown): AiFailure => (r === 'quota' || r === 'timeout' || r === 'upstream' || r === 'disabled' ? r : r === 'quota_check_failed' ? 'upstream' : 'upstream')

export async function requestAiParse(endpoint: string, text: string, cond: Conditions, f: Fetcher = fetch, timeoutMs = AI_CLIENT_TIMEOUT_MS): Promise<AiResult> {
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), timeoutMs)
  try {
    const res = await f(endpoint, {
      method: 'POST', signal: ctl.signal, headers: { 'content-type': 'application/json', 'x-session-id': sessionId() },
      body: JSON.stringify({ text, conditions: conditionsForAi(cond) }),
    })
    let body: { patch?: unknown; error?: { code?: string; reason?: string } } = {}
    try { body = await res.json() } catch { /* 非 JSON */ }
    if (res.ok) {
      const v = validateAiOutput(body.patch)                       // 前端再驗一次（縱深防禦）
      return v.ok ? { ok: true, patch: v.value } : { ok: false, reason: 'parse_failed' }
    }
    const code = body.error?.code
    if (res.status === 429 || code === 'rate_limited') return { ok: false, reason: 'rate' }
    if (code === 'parse_failed') return { ok: false, reason: 'parse_failed' }
    if (code === 'ai_unavailable') return { ok: false, reason: fromReason(body.error?.reason) }
    if (res.status === 400 || res.status === 413) return { ok: false, reason: 'invalid' }
    return { ok: false, reason: 'upstream' }
  } catch (e) {
    return { ok: false, reason: (e as Error)?.name === 'AbortError' ? 'timeout' : 'network' }
  } finally { clearTimeout(timer) }
}

/** GET status：只回布林。任何錯誤都視為不可用（fail-closed）。 */
export async function fetchAiStatus(endpoint: string, f: Fetcher = fetch, timeoutMs = 5000): Promise<boolean> {
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), timeoutMs)
  try {
    const res = await f(endpoint, { method: 'GET', signal: ctl.signal })
    if (!res.ok) return false
    return ((await res.json()) as { ai_available?: unknown }).ai_available === true
  } catch { return false } finally { clearTimeout(timer) }
}

/** 固定模板的失敗說明（不顯示任何上游原始訊息）。 */
export function aiReasonText(r: AiFailure): string {
  switch (r) {
    case 'quota': return '今日 AI 額度已用完。'
    case 'rate': return '你送出得太頻繁了，請稍後再試。'
    case 'timeout': return 'AI 回應逾時。'
    case 'parse_failed': return 'AI 的解析結果無法使用。'
    case 'invalid': return '這句話無法交給 AI 解析（可能太長或含疑似個資）。'
    case 'disabled': return 'AI 功能目前未開放。'
    default: return 'AI 暫時無法使用。'
  }
}

/** AI 的結構化條件 → 既有規則引擎使用的解析結果（只有「資料欄位」，沒有任何店家或價格）。 */
export function patchToParse(patch: AiPatch): { p: ParseResult; ai: AiApply } {
  const s = patch.set
  const clear = [...patch.clear]
  if (s.vegetarian === false && !clear.includes('vegetarian')) clear.push('vegetarian')
  const keywords = [...(s.keywords ?? [])]
  const exclude = [...(s.excludeKeywords ?? [])]
  if (s.spicy === 'want' && !keywords.includes('辣')) keywords.push('辣')
  if (s.spicy === 'avoid' && !exclude.includes('辣')) exclude.push('辣')
  const hasAmount = s.budgetAmount !== undefined
  const p: ParseResult = {
    reset: patch.intent === 'reset', budgetNone: !!s.budgetNone,
    budgetAmount: s.budgetAmount ?? null, budgetMode: hasAmount ? (s.budgetMode ?? null) : null, switchMode: !hasAmount ? (s.budgetMode ?? null) : null,
    partySize: s.partySize ?? null, typeAnyMeal: !!s.typeAnyMeal, typeAll: false,
    dishKinds: s.dishKinds ?? [], cuisines: s.cuisines ?? [], storeTypes: (s.storeTypes ?? []) as StoreType[],
    vegetarian: s.vegetarian === true, keywords, excludeKeywords: exclude, openOnly: s.openOnly ?? null,
    occasion: s.occasion ?? null, diningMinutes: s.diningMinutes ?? null, multiCue: false, recognized: false,
  }
  p.recognized = p.reset || p.budgetNone || hasAmount || p.switchMode !== null || p.partySize !== null || p.typeAnyMeal || p.dishKinds.length > 0 || p.cuisines.length > 0
    || p.storeTypes.length > 0 || p.vegetarian || keywords.length > 0 || exclude.length > 0 || p.openOnly !== null || p.occasion !== null || p.diningMinutes !== null
  return { p, ai: { clear, reroll: patch.intent === 'reroll', spicy: s.spicy ?? null } }
}
