// 設定與閘門：Fail-closed。任何必要設定缺漏、或條款未確認，AI 一律視為關閉，且不會發出任何外部請求。
export interface AiConfig {
  enabled: boolean            // AI_ENABLED === 'true'
  termsConfirmed: boolean     // AI_TERMS_CONFIRMED === 'true'：由專題負責人在確認 Gemini 條款適用後才設定（預設否）
  model: string | null        // AI_MODEL（不內建預設值，避免未經確認就指向某個模型）
  allowedOrigins: string[]    // ALLOWED_ORIGINS，逗號分隔
  timeoutMs: number           // AI_TIMEOUT_MS，預設 10000（整體需在前端 15 秒前降級）
  dailyLimit: number          // AI_DAILY_LIMIT：全站每日上限（太平洋時間日期），預設 0＝等於關閉
  perMinuteIp: number         // AI_PER_MIN_IP，預設 20
  perMinuteSession: number    // AI_PER_MIN_SESSION，預設 5
  hashSalt: string | null     // AI_HASH_SALT：計數桶雜湊用，不存原始 IP
}

const intOf = (v: string | undefined, d: number, lo: number, hi: number) => {
  const n = v === undefined || v.trim() === '' ? NaN : Number(v)
  return Number.isInteger(n) && n >= lo && n <= hi ? n : d
}

export function loadConfig(get: (key: string) => string | undefined): AiConfig {
  return {
    enabled: get('AI_ENABLED')?.trim() === 'true',
    termsConfirmed: get('AI_TERMS_CONFIRMED')?.trim() === 'true',
    model: get('AI_MODEL')?.trim() || null,
    allowedOrigins: (get('ALLOWED_ORIGINS') ?? '').split(',').map((s) => s.trim()).filter(Boolean),
    timeoutMs: intOf(get('AI_TIMEOUT_MS'), 10000, 1000, 12000),
    dailyLimit: intOf(get('AI_DAILY_LIMIT'), 0, 0, 100000),
    perMinuteIp: intOf(get('AI_PER_MIN_IP'), 20, 1, 1000),
    perMinuteSession: intOf(get('AI_PER_MIN_SESSION'), 5, 1, 1000),
    hashSalt: get('AI_HASH_SALT')?.trim() || null,
  }
}

/** AI 是否可用：全部條件同時成立才為 true。 */
export function aiGate(cfg: AiConfig, has: { provider: boolean; quota: boolean }): { available: boolean; reason: 'disabled' | null } {
  const ok = cfg.enabled && cfg.termsConfirmed && !!cfg.model && cfg.dailyLimit > 0 && !!cfg.hashSalt && has.provider && has.quota
  return { available: ok, reason: ok ? null : 'disabled' }
}
