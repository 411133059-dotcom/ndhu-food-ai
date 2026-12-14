import type { BusinessDay, MenuItem, OpenState, Restaurant } from '../types'

export const WEEKDAY_NAMES = ['週一', '週二', '週三', '週四', '週五', '週六', '週日']

export interface TaipeiTime { weekday: number; minutes: number; date: string; label: string }

/** 以 Asia/Taipei 取得當地星期（ISO 1～7）與分鐘數，與執行環境時區無關。 */
export function taipeiTime(d: Date = new Date()): TaipeiTime {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Taipei', weekday: 'short', hour: '2-digit', minute: '2-digit',
    year: 'numeric', month: '2-digit', day: '2-digit', hourCycle: 'h23',
  }).formatToParts(d)
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? ''
  const map: Record<string, number> = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 }
  const hh = Number(get('hour')) % 24
  const mm = Number(get('minute'))
  return {
    weekday: map[get('weekday')] ?? 1,
    minutes: hh * 60 + mm,
    date: `${get('year')}-${get('month')}-${get('day')}`,
    label: `${WEEKDAY_NAMES[(map[get('weekday')] ?? 1) - 1]} ${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`,
  }
}

export function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number)
  return h * 60 + (m || 0)
}

/** 指定時間點（預設為當下）的營業狀態；規則見 architecture 9.2。 */
export function getOpenState(r: Restaurant, days: BusinessDay[], at: { weekday: number; minutes: number }): OpenState {
  if (r.hoursIsStale || r.scheduleAlert) return 'UNCONFIRMED'
  const byDay = new Map(days.filter((d) => d.restaurantId === r.id).map((d) => [d.weekday, d]))
  if (byDay.size === 0) return 'UNCONFIRMED'
  const today = byDay.get(at.weekday)
  const prev = byDay.get(at.weekday === 1 ? 7 : at.weekday - 1)
  if (!today || !prev || today.dayStatus === 'unknown' || prev.dayStatus === 'unknown') return 'UNCONFIRMED'
  if (today.dayStatus === 'open') {
    if (today.is24h) return 'OPEN_SCHEDULED'
    for (const p of today.periods) {
      const s = toMinutes(p.open)
      const e = toMinutes(p.close)
      if (e > s ? at.minutes >= s && at.minutes < e : at.minutes >= s) return 'OPEN_SCHEDULED'
    }
  }
  // 前一天跨午夜延伸到今天的部分（結束時間不含）
  if (prev.dayStatus === 'open' && !prev.is24h) {
    for (const p of prev.periods) {
      const s = toMinutes(p.open)
      const e = toMinutes(p.close)
      if (e <= s && at.minutes < e) return 'OPEN_SCHEDULED'
    }
  }
  return 'CLOSED_SCHEDULED'
}

export const OPEN_STATE_LABEL: Record<OpenState, string> = {
  OPEN_SCHEDULED: '依表定時間營業中',
  CLOSED_SCHEDULED: '非營業時段',
  UNCONFIRMED: '營業時間待確認',
}

export const OPEN_STATE_RANK: Record<OpenState, number> = { OPEN_SCHEDULED: 2, UNCONFIRMED: 1, CLOSED_SCHEDULED: 0 }

export function describeDay(d: BusinessDay | undefined): string {
  if (!d || d.dayStatus === 'unknown') return '待確認'
  if (d.dayStatus === 'closed') return '公休'
  if (d.is24h) return '24 小時營業'
  return d.periods.map((p) => `${p.open}–${p.close}`).join('、') || '待確認'
}

/** 「HH:MM」或「晚上 11 點」解析後的分鐘數；供宵夜等指定用餐時間使用。 */
export function minutesLabel(m: number): string {
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
}

/**
 * 餐點在指定時間點是否在「限定供應時段」內。沒有任何限定（星期、開始、結束都空）一律視為供應。
 * 星期以「開始供應的那一天」計；跨午夜的時段（例如 22:00–02:00）過了午夜的部分算前一天。
 * 只有開始時間、沒有結束時間時，視為供應到當天打烊（不處理打烊跨午夜的延伸）。
 */
export function isAvailableAt(
  m: Pick<MenuItem, 'availWeekdays' | 'availFrom' | 'availUntil'>,
  at: { weekday: number; minutes: number },
): boolean {
  const days = m.availWeekdays && m.availWeekdays.length ? m.availWeekdays : null
  const from = m.availFrom ? toMinutes(m.availFrom) : null
  const until = m.availUntil ? toMinutes(m.availUntil) : null
  const dayOk = (d: number) => days === null || days.includes(d)
  if (from === null && until === null) return dayOk(at.weekday)
  if (from !== null && until !== null && until <= from) {
    // 跨午夜
    if (at.minutes >= from) return dayOk(at.weekday)
    if (at.minutes < until) return dayOk(at.weekday === 1 ? 7 : at.weekday - 1)
    return false
  }
  if (!dayOk(at.weekday)) return false
  if (from !== null && at.minutes < from) return false
  if (until !== null && at.minutes >= until) return false
  return true
}

/** 有限定供應時段（不論有沒有文字說明）。 */
export const hasAvailabilityLimit = (m: Pick<MenuItem, 'availWeekdays' | 'availFrom' | 'availUntil' | 'availNote'>): boolean =>
  Boolean((m.availWeekdays && m.availWeekdays.length) || m.availFrom || m.availUntil || m.availNote)

/** 公開顯示用的供應時段說明：優先用店家說明文字，沒有就由結構化欄位組成。 */
export function availabilityText(m: Pick<MenuItem, 'availWeekdays' | 'availFrom' | 'availUntil' | 'availNote'>): string | null {
  if (m.availNote) return m.availNote
  const parts: string[] = []
  if (m.availWeekdays && m.availWeekdays.length) parts.push(m.availWeekdays.map((d) => WEEKDAY_NAMES[d - 1]).join('、'))
  if (m.availFrom && m.availUntil) parts.push(`${m.availFrom}–${m.availUntil}`)
  else if (m.availFrom) parts.push(`${m.availFrom} 後`)
  else if (m.availUntil) parts.push(`${m.availUntil} 前`)
  return parts.length ? `限定供應：${parts.join(' ')}` : null
}
