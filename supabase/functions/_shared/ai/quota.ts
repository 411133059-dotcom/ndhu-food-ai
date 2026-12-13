// 額度與頻率計數：原子、可回滾、fail-closed。對應 docs/architecture.md 12.3。
// 計數表在不對外的 quota schema，只由專用角色 ai_quota_worker 存取（supabase/optional/ai_quota_role.sql）；不使用 service_role。
export type QuotaResult = 'ok' | 'rate' | 'quota'
export interface Bucket { key: string; limit: number }
export interface QuotaStore { consume(buckets: Bucket[], dailyLimit: number): Promise<QuotaResult> }

export interface SqlTx { query(sql: string, params: unknown[]): Promise<{ rows: Record<string, unknown>[] }> }
export interface SqlRunner { transaction<T>(fn: (tx: SqlTx) => Promise<T>): Promise<T> }

class Denied extends Error { kind: 'rate' | 'quota'; constructor(kind: 'rate' | 'quota') { super(kind); this.kind = kind } }

export const SQL = {
  cleanRate: `delete from quota.ai_rate_window where window_start < now() - interval '2 hours'`,
  cleanDaily: `delete from quota.ai_quota_daily where day < ((now() at time zone 'America/Los_Angeles')::date - 7)`,
  rate: `insert into quota.ai_rate_window (bucket, window_start, calls) values ($1, date_trunc('minute', now()), 1)
         on conflict (bucket, window_start) do update set calls = quota.ai_rate_window.calls + 1
         where quota.ai_rate_window.calls < $2 returning calls`,
  daily: `insert into quota.ai_quota_daily (day, calls) values ((now() at time zone 'America/Los_Angeles')::date, 1)
          on conflict (day) do update set calls = quota.ai_quota_daily.calls + 1
          where quota.ai_quota_daily.calls < $1 returning calls`,
}

/** 條件式 upsert 在單一交易內完成：任一超限即整筆回滾（不會白白扣除另一項）；日期以太平洋時間計（與 Google 每日重置對齊）。 */
export class PgQuotaStore implements QuotaStore {
  private db: SqlRunner
  constructor(db: SqlRunner) { this.db = db }
  async consume(buckets: Bucket[], dailyLimit: number): Promise<QuotaResult> {
    try {
      return await this.db.transaction(async (tx) => {
        await tx.query(SQL.cleanRate, [])      // 寫入時順手清理：頻率窗只保留 2 小時、日額度保留 7 天
        await tx.query(SQL.cleanDaily, [])
        for (const b of buckets) {
          const r = await tx.query(SQL.rate, [b.key, b.limit])
          if (r.rows.length === 0) throw new Denied('rate')
        }
        const d = await tx.query(SQL.daily, [dailyLimit])
        if (d.rows.length === 0) throw new Denied('quota')
        return 'ok' as const
      })
    } catch (e) {
      if (e instanceof Denied) return e.kind
      throw e                                   // 連線或 SQL 失敗：由呼叫端視為額度檢查失敗（fail-closed）
    }
  }
}

/** 測試與本機模擬用的記憶體實作（行為與 SQL 版一致：任一超限即不扣任何一項）。 */
export class MemoryQuotaStore implements QuotaStore {
  rate = new Map<string, number>(); daily = 0; fail = false
  async consume(buckets: Bucket[], dailyLimit: number): Promise<QuotaResult> {
    if (this.fail) throw new Error('quota store down')
    for (const b of buckets) if ((this.rate.get(b.key) ?? 0) >= b.limit) return 'rate'
    if (this.daily >= dailyLimit) return 'quota'
    for (const b of buckets) this.rate.set(b.key, (this.rate.get(b.key) ?? 0) + 1)
    this.daily++
    return 'ok'
  }
}
