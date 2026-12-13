import type { Restaurant } from '../types'

/** Google Maps URLs 搜尋格式（不使用付費 Maps API）。architecture 10.6 要求實作前查證官方文件格式，列為待查證項目。 */
export function mapsUrl(r: Pick<Restaurant, 'name' | 'address'>): string {
  const clean = r.name.replace(/^測試・/, '')
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${clean} ${r.address}`)}`
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return '未確認'
  const d = iso.slice(0, 10)
  return d.replace(/-/g, '／')
}

export function formatDateTime(iso: string): string {
  const t = new Date(iso)
  if (Number.isNaN(t.getTime())) return iso
  return new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', dateStyle: 'medium', timeStyle: 'short', hourCycle: 'h23' }).format(t)
}
