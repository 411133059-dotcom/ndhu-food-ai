import type { BusinessDay, OpenState, Restaurant } from '../types'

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
  UNCONFIRMED: '營業時間未確認',
}

export const OPEN_STATE_RANK: Record<OpenState, number> = { OPEN_SCHEDULED: 2, UNCONFIRMED: 1, CLOSED_SCHEDULED: 0 }

export function describeDay(d: BusinessDay | undefined): string {
  if (!d || d.dayStatus === 'unknown') return '未確認'
  if (d.dayStatus === 'closed') return '公休'
  if (d.is24h) return '24 小時營業'
  return d.periods.map((p) => `${p.open}–${p.close}`).join('、') || '未確認'
}

/** 「HH:MM」或「晚上 11 點」解析後的分鐘數；供宵夜等指定用餐時間使用。 */
export function minutesLabel(m: number): string {
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
}
