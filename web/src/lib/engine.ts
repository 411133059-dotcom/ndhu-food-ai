// 搜尋與推薦引擎（規則式；不呼叫任何外部 AI）。規則依 architecture 9.1～9.6。
import type { Budget, Dataset, MenuItem, MenuRole, OpenState, Restaurant, StoreType } from '../types'
import { affordable, perPersonLimit } from './budget'
import { getOpenState, OPEN_STATE_RANK } from './hours'

export interface At { weekday: number; minutes: number }

export interface Index {
  ds: Dataset
  byId: Map<string, Restaurant>
  itemsByStore: Map<string, MenuItem[]>
  stateOf: (r: Restaurant, at: At) => OpenState
}

export function buildIndex(ds: Dataset): Index {
  const byId = new Map(ds.restaurants.map((r) => [r.id, r]))
  const itemsByStore = new Map<string, MenuItem[]>()
  for (const m of ds.menuItems) {
    const list = itemsByStore.get(m.restaurantId) ?? []
    list.push(m)
    itemsByStore.set(m.restaurantId, list)
  }
  return { ds, byId, itemsByStore, stateOf: (r, at) => getOpenState(r, ds.hours, at) }
}

const has = (text: string | null | undefined, kw: string) => (text ?? '').toLowerCase().includes(kw.toLowerCase())

// ---------------------------------------------------------------- 一般搜尋（店家列表）
export interface SearchFilters {
  q: string
  budget: Budget | null
  dishKinds: string[]
  storeTypes: StoreType[]
  vegetarianOnly: boolean
  openOnly: boolean
}
export const emptyFilters = (): SearchFilters => ({ q: '', budget: null, dishKinds: [], storeTypes: [], vegetarianOnly: false, openOnly: false })

export interface StoreResult { restaurant: Restaurant; state: OpenState; matched: MenuItem[]; total: number }

export function searchStores(idx: Index, f: SearchFilters, at: At): StoreResult[] {
  const tokens = f.q.trim().split(/\s+/).filter(Boolean)
  const out: StoreResult[] = []
  for (const r of idx.ds.restaurants) {
    if (f.storeTypes.length && !r.storeTypes.some((t) => f.storeTypes.includes(t))) continue
    const state = idx.stateOf(r, at)
    if (f.openOnly && state !== 'OPEN_SCHEDULED') continue
    const items = idx.itemsByStore.get(r.id) ?? []
    const storeText = [r.name, r.address, ...r.cuisines, ...r.storeTypes]
    const matched = items.filter((m) => {
      if (f.budget) {
        // 有預算限制：價格未確認或已過期者排除（9.1 步驟 2）
        if (m.priceTwd === null || m.priceIsStale || !affordable(m.priceTwd, f.budget, 1)) return false
      }
      if (f.dishKinds.length && !m.dishKinds.some((k) => f.dishKinds.includes(k))) return false
      if (f.vegetarianOnly && m.vegetarian !== 'yes') return false
      return tokens.every((t) => storeText.some((s) => has(s, t)) || has(m.name, t) || has(m.description, t) || m.dishKinds.some((k) => has(k, t)))
    })
    if (matched.length === 0) continue
    out.push({ restaurant: r, state, matched, total: items.length })
  }
  out.sort((a, b) => OPEN_STATE_RANK[b.state] - OPEN_STATE_RANK[a.state] || a.restaurant.code.localeCompare(b.restaurant.code))
  return out
}

// ---------------------------------------------------------------- 推薦
export type Scope = 'default_meal' | 'specific' | 'all'
export interface Conditions {
  budget: Budget | null
  partySize: number
  scope: Scope
  dishKinds: string[]
  cuisines: string[]
  storeTypes: StoreType[]
  roles: MenuRole[]
  vegetarianOnly: boolean
  keywords: string[]
  excludeKeywords: string[]
  openOnly: boolean
  occasion: 'afternoon_tea' | 'late_night' | null
  diningMinutes: number | null // 宵夜：指定用餐時間（分鐘）
}
export const defaultConditions = (): Conditions => ({
  budget: null, partySize: 1, scope: 'default_meal', dishKinds: [], cuisines: [], storeTypes: [], roles: [],
  vegetarianOnly: false, keywords: [], excludeKeywords: [], openOnly: false, occasion: null, diningMinutes: null,
})

export interface Candidate { item: MenuItem; restaurant: Restaurant; state: OpenState; score: number; tie: number }

/** 確定性的雜湊（FNV-1a），用於「同分隨機」；同一個種子下結果固定，換一批才不會重複。 */
export function hash(s: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0 }
  return h >>> 0
}

export function effectiveAt(c: Conditions, now: At): At {
  return c.occasion === 'late_night' && c.diningMinutes !== null ? { weekday: now.weekday, minutes: c.diningMinutes } : now
}

export function candidates(idx: Index, c: Conditions, now: At, seed: number): Candidate[] {
  const at = effectiveAt(c, now)
  const out: Candidate[] = []
  for (const m of idx.ds.menuItems) {
    const r = idx.byId.get(m.restaurantId)
    if (!r) continue
    // 推薦一律不得使用價格未確認或已過期的餐點（9.1 步驟 2、3）
    if (m.priceTwd === null || m.priceIsStale) continue
    if (!affordable(m.priceTwd, c.budget, c.partySize)) continue
    // 類型範圍（步驟 4）
    if (c.occasion === 'afternoon_tea') {
      if (!(m.role === '飲料' || m.role === '甜點' || r.storeTypes.includes('飲料') || r.storeTypes.includes('甜點'))) continue
    } else if (c.scope === 'default_meal') {
      if (m.isMeal !== 'yes') continue
    } else if (c.scope === 'specific') {
      if (c.roles.length && !c.roles.includes(m.role)) continue
    }
    if (c.storeTypes.length && !r.storeTypes.some((t) => c.storeTypes.includes(t))) continue
    if (c.dishKinds.length && !m.dishKinds.some((k) => c.dishKinds.includes(k))) continue
    if (c.cuisines.length && !r.cuisines.some((k) => c.cuisines.includes(k))) continue
    if (c.vegetarianOnly && m.vegetarian !== 'yes') continue // 只有確認為素食者（步驟 5）
    const kwHits = c.keywords.filter((k) => has(m.name, k) || has(m.description, k))
    if (c.keywords.length && kwHits.length === 0) continue
    if (c.excludeKeywords.some((k) => has(m.name, k) || has(m.description, k))) continue
    const state = idx.stateOf(r, at)
    if (c.openOnly && state !== 'OPEN_SCHEDULED') continue // 嚴格排除未確認與非營業（步驟 7）
    const score = Math.min(kwHits.length, 2) * 3 + (c.dishKinds.length ? 2 : 0) + (c.cuisines.length ? 2 : 0) + (c.storeTypes.length ? 1 : 0)
    out.push({ item: m, restaurant: r, state, score, tie: hash(`${seed}|${m.code}`) })
  }
  out.sort((a, b) => OPEN_STATE_RANK[b.state] - OPEN_STATE_RANK[a.state] || b.score - a.score || a.tie - b.tie)
  return out
}

/** 取一批：每間店最多一道、最多 3 筆、排除已推薦過的餐點；不足 3 間時只回實際數量，不放寬條件。 */
export function pickBatch(sorted: Candidate[], shown: ReadonlySet<string>, size = 3): Candidate[] {
  const stores = new Set<string>()
  const picks: Candidate[] = []
  for (const c of sorted) {
    if (shown.has(c.item.id) || stores.has(c.restaurant.id)) continue
    stores.add(c.restaurant.id)
    picks.push(c)
    if (picks.length >= size) break
  }
  return picks
}

/** 固定模板的推薦理由：只引用資料庫已確認的欄位，不加入口味、人氣等未經確認的評語。 */
export function reasonsFor(c: Candidate, cond: Conditions): string[] {
  const rs: string[] = []
  const price = c.item.priceTwd as number
  if (cond.budget) {
    if (cond.budget.mode === 'per_person') rs.push(`價格 ${price} 元，在每人 ${cond.budget.amount} 元預算內`)
    else rs.push(`價格 ${price} 元，${cond.partySize} 人合計 ${price * cond.partySize} 元，在總預算 ${cond.budget.amount} 元內（每人上限約 ${perPersonLimit(cond.budget, cond.partySize)} 元）`)
  } else rs.push(`價格 ${price} 元（預算不限）`)
  if (c.state === 'OPEN_SCHEDULED') rs.push('依表定時間營業中（非即時資訊）')
  else if (c.state === 'UNCONFIRMED') rs.push('營業時間未確認，出發前建議先向店家確認')
  else rs.push('目前為非營業時段')
  if (cond.vegetarianOnly) rs.push('此餐點已確認為素食')
  const kinds = c.item.dishKinds.filter((k) => cond.dishKinds.includes(k))
  if (kinds.length) rs.push(`符合你指定的餐點種類：${kinds.join('、')}`)
  const cuis = c.restaurant.cuisines.filter((k) => cond.cuisines.includes(k))
  if (cuis.length) rs.push(`料理風格：${cuis.join('、')}`)
  const kws = cond.keywords.filter((k) => has(c.item.name, k) || has(c.item.description, k))
  if (kws.length) rs.push(`餐點名稱或說明包含「${kws.join('」「')}」`)
  if (cond.occasion === 'afternoon_tea') rs.push('符合下午茶範圍（飲料、甜點）；不代表店家一定有提供下午茶')
  if (cond.occasion === 'late_night' && cond.diningMinutes !== null) rs.push('依你指定的用餐時間判斷營業狀態；不代表店家一定有提供宵夜')
  return rs
}
