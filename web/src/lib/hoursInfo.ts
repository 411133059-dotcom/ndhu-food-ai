import type { BusinessDay, OpenState, Restaurant, Source } from '../types'
import { describeDay } from './hours'

/**
 * 營業時間資料的狀態（公開網站一律誠實標示來源與確認程度，不猜測）：
 *  - none：完全沒有營業時間資料 → 「營業時間尚未取得」
 *  - pending：有資料但各來源互相衝突、沒有任何可用的星期 → 「營業時間待確認」（由店家的營業時間說明 hours_note 標示）
 *  - reference：有具體時段，但來源是 Google Maps 等第三方資料，尚未向店家確認 → 「參考營業時間，尚未向店家確認」
 *  - confirmed：來源是店家提供、現場抄錄或官方網站 → 正常顯示
 */
export type HoursKind = 'none' | 'pending' | 'reference' | 'confirmed'

/** 營業時間來源類型屬於這些者，視為「已向店家／現場確認」；其他（例如 Google Maps 截圖）一律是參考營業時間。 */
export const CONFIRMED_HOURS_SOURCE_TYPES = ['店家提供', '現場抄錄', '官方網站']

export const REFERENCE_HOURS_NOTE = '參考營業時間，尚未向店家確認'
export const NO_HOURS_TEXT = '營業時間尚未取得'
export const PENDING_HOURS_TEXT = '營業時間待確認'

export interface HoursInfo {
  kind: HoursKind
  /** 已知（營業或公休）的星期數 */
  knownDays: number
  /** 有部分星期待確認（來源衝突或缺資料） */
  partial: boolean
}

export function hoursInfoFor(r: Restaurant, days: BusinessDay[], sources: Source[]): HoursInfo {
  const mine = days.filter((d) => d.restaurantId === r.id)
  const knownDays = mine.filter((d) => d.dayStatus !== 'unknown').length
  const partial = knownDays > 0 && knownDays < 7
  if (knownDays === 0) return { kind: r.hoursNote ? 'pending' : 'none', knownDays, partial: false }
  const src = sources.find((s) => s.id === (r.hoursSourceId ?? r.sourceId))
  const confirmed = Boolean(src && CONFIRMED_HOURS_SOURCE_TYPES.includes(src.type))
  return { kind: confirmed ? 'confirmed' : 'reference', knownDays, partial }
}

/** 營業狀態徽章文字：未向店家確認的時間不說「一定營業中／休息中」，只說「依參考時間」。 */
export function openStateLabel(state: OpenState, kind: HoursKind | undefined): string {
  if (state === 'UNCONFIRMED') return kind === 'none' ? NO_HOURS_TEXT : PENDING_HOURS_TEXT
  if (kind === 'reference') return state === 'OPEN_SCHEDULED' ? '依參考時間營業中' : '依參考時間非營業'
  return state === 'OPEN_SCHEDULED' ? '依表定時間營業中' : '非營業時段'
}

/** 店家卡片／推薦卡片上的營業時間一行字（與詳細頁一致）。 */
export function hoursLineText(info: HoursInfo, today: BusinessDay | undefined): string {
  if (info.kind === 'none') return NO_HOURS_TEXT
  if (info.kind === 'pending') return PENDING_HOURS_TEXT
  const t = !today || today.dayStatus === 'unknown' ? '今天營業時間待確認' : `今天 ${describeDay(today)}`
  return info.kind === 'reference' ? `${t}（${REFERENCE_HOURS_NOTE}）` : t
}
