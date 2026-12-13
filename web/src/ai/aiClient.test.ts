import { describe, expect, it } from 'vitest'
import { AI_CLIENT_TIMEOUT_MS, aiEndpoint, aiReasonText, conditionsForAi, fetchAiStatus, patchToParse, requestAiParse } from '../lib/aiClient'
import { defaultConditions } from '../lib/engine'

const URL_OK = 'https://abc.supabase.co/functions/v1/ai-chat'
const json = (status: number, body: unknown) => async () => new Response(JSON.stringify(body), { status })

describe('AI 端點閘門（預設關閉）', () => {
  it('未設定或不是 true → null（完全不發出請求）', () => {
    expect(aiEndpoint({})).toBeNull()
    expect(aiEndpoint({ VITE_SUPABASE_URL: 'https://abc.supabase.co' })).toBeNull()
    expect(aiEndpoint({ VITE_AI_ENABLED: 'false', VITE_SUPABASE_URL: 'https://abc.supabase.co' })).toBeNull()
    expect(aiEndpoint({ VITE_AI_ENABLED: 'true' })).toBeNull()
  })
  it('啟用時由 Supabase 網址推導；只接受 https 或本機', () => {
    expect(aiEndpoint({ VITE_AI_ENABLED: 'true', VITE_SUPABASE_URL: 'https://abc.supabase.co/' })).toBe(URL_OK)
    expect(aiEndpoint({ VITE_AI_ENABLED: 'true', VITE_AI_ENDPOINT: 'http://localhost:54321/functions/v1/ai-chat' })).toBe('http://localhost:54321/functions/v1/ai-chat')
    expect(aiEndpoint({ VITE_AI_ENABLED: 'true', VITE_AI_ENDPOINT: 'http://evil.example/x' })).toBeNull()
  })
})

describe('requestAiParse', () => {
  const c = defaultConditions()
  it('成功：回傳已驗證的條件；請求只含文字與白名單條件，沒有金鑰、對話歷史或店家資料', async () => {
    let sent: RequestInit | undefined
    const f = (async (_u: string, i: RequestInit) => { sent = i; return new Response(JSON.stringify({ patch: { intent: 'update', set: { budgetAmount: 150 }, clear: [] } }), { status: 200 }) }) as never
    const r = await requestAiParse(URL_OK, '預算 150', { ...c, budget: { mode: 'per_person', amount: 100 }, dishKinds: ['麵類', '不存在的種類'] }, f)
    expect(r).toEqual({ ok: true, patch: { intent: 'update', set: { budgetAmount: 150 }, clear: [] } })
    const body = JSON.parse(sent!.body as string)
    expect(Object.keys(body).sort()).toEqual(['conditions', 'text'])
    expect(body.conditions.dishKinds).toEqual(['麵類'])
    expect(JSON.stringify(sent!.headers)).not.toMatch(/apikey|authorization|sb_|key/i)
  })
  it('伺服器回傳被竄改或未通過驗證的條件 → parse_failed（前端再驗一次）', async () => {
    expect(await requestAiParse(URL_OK, 'x', c, json(200, { patch: { set: { dishKinds: ['米其林'] } } }) as never)).toEqual({ ok: false, reason: 'parse_failed' })
    expect(await requestAiParse(URL_OK, 'x', c, json(200, {}) as never)).toEqual({ ok: false, reason: 'parse_failed' })   // 沒有 patch 欄位
    expect(await requestAiParse(URL_OK, 'x', c, json(200, { patch: {} }) as never)).toMatchObject({ ok: true })            // 空 patch＝沒有任何條件
  })
  it.each([
    [503, { error: { code: 'ai_unavailable', reason: 'disabled' } }, 'disabled'], [503, { error: { code: 'ai_unavailable', reason: 'quota' } }, 'quota'],
    [503, { error: { code: 'ai_unavailable', reason: 'timeout' } }, 'timeout'], [503, { error: { code: 'ai_unavailable', reason: 'quota_check_failed' } }, 'upstream'],
    [429, { error: { code: 'rate_limited' } }, 'rate'], [422, { error: { code: 'parse_failed' } }, 'parse_failed'], [400, { error: { code: 'invalid_input' } }, 'invalid'], [500, {}, 'upstream'],
  ])('HTTP %i %j → %s', async (status, body, reason) => {
    expect(await requestAiParse(URL_OK, 'x', c, json(status, body) as never)).toEqual({ ok: false, reason })
  })
  it('網路錯誤 → network；超過時間 → timeout（不重試，只呼叫一次）', async () => {
    let n = 0
    expect(await requestAiParse(URL_OK, 'x', c, (async () => { n++; throw new TypeError('fail') }) as never)).toEqual({ ok: false, reason: 'network' })
    const hang = ((_u: string, i: RequestInit) => new Promise((_, rej) => i.signal!.addEventListener('abort', () => rej(Object.assign(new Error('a'), { name: 'AbortError' }))))) as never
    expect(await requestAiParse(URL_OK, 'x', c, hang, 20)).toEqual({ ok: false, reason: 'timeout' })
    expect(n).toBe(1)
    expect(AI_CLIENT_TIMEOUT_MS).toBe(15000)
  })
  it('所有失敗原因都有固定說明文字', () => {
    for (const r of ['quota', 'rate', 'timeout', 'parse_failed', 'invalid', 'disabled', 'upstream', 'network'] as const) expect(aiReasonText(r)).toMatch(/。$/)
  })
})

describe('status', () => {
  it('只有 ai_available === true 才算可用；錯誤、非 2xx、其他值一律 false', async () => {
    expect(await fetchAiStatus(URL_OK, json(200, { ai_available: true }) as never)).toBe(true)
    expect(await fetchAiStatus(URL_OK, json(200, { ai_available: 'true' }) as never)).toBe(false)
    expect(await fetchAiStatus(URL_OK, json(503, { ai_available: true }) as never)).toBe(false)
    expect(await fetchAiStatus(URL_OK, (async () => { throw new Error('x') }) as never)).toBe(false)
  })
})

describe('patchToParse', () => {
  it('預算金額＋模式、只改模式、辣度與素食的轉換', () => {
    expect(patchToParse({ intent: 'update', set: { budgetAmount: 100, budgetMode: 'total' }, clear: [] }).p).toMatchObject({ budgetAmount: 100, budgetMode: 'total', switchMode: null })
    expect(patchToParse({ intent: 'update', set: { budgetMode: 'total' }, clear: [] }).p).toMatchObject({ budgetAmount: null, switchMode: 'total' })
    const sp = patchToParse({ intent: 'update', set: { spicy: 'avoid' }, clear: [] })
    expect(sp.p.excludeKeywords).toEqual(['辣']); expect(sp.ai.spicy).toBe('avoid')
    const v = patchToParse({ intent: 'update', set: { vegetarian: false }, clear: [] })
    expect(v.ai.clear).toContain('vegetarian'); expect(v.p.vegetarian).toBe(false)
    expect(patchToParse({ intent: 'none', set: {}, clear: [] }).p.recognized).toBe(false)
  })
  it('conditionsForAi 把目前條件轉成白名單欄位', () => {
    const x = conditionsForAi({ ...defaultConditions(), keywords: ['a'.repeat(30), '牛肉'], budget: { mode: 'total', amount: 600 }, partySize: 4 })
    expect(x.keywords).toEqual(['牛肉']); expect(x.budget).toEqual({ mode: 'total', amount: 600 }); expect(x.partySize).toBe(4)
  })
})
