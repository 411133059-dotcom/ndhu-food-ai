// 搜尋與推薦引擎（規則式；不呼叫任何外部 AI）。規則依 architecture 9.1～9.6。
import type { Budget, Dataset, MenuItem, MenuRole, OpenState, Restaurant, StoreType } from '../types'
import { perPersonLimit } from './budget'
import { budgetEligible, costFits, costOf, hasFixedPrice, type Cost } from './cost'
import { availabilityText, getOpenState, hasAvailabilityLimit, isAvailableAt, OPEN_STATE_RANK } from './hours'
import { hoursInfoFor, NO_HOURS_TEXT, PENDING_HOURS_TEXT, REFERENCE_HOURS_NOTE, type HoursKind } from './hoursInfo'
import { isReferencePrice, PRICE_EVIDENCE_LABEL, REFERENCE_PRICE_NOTE } from './pricing'

export interface At { weekday: number; minutes: number }

export interface Index {
  ds: Dataset
  byId: Map<string, Restaurant>
  itemsByStore: Map<string, MenuItem[]>
  stateOf: (r: Restaurant, at: At) => OpenState
  /** 營業時間資料的狀態（無資料／待確認／參考／已確認） */
  hoursKindOf: (r: Restaurant) => HoursKind
}

export function buildIndex(ds: Dataset): Index {
  const byId = new Map(ds.restaurants.map((r) => [r.id, r]))
  const itemsByStore = new Map<string, MenuItem[]>()
  for (const m of ds.menuItems) {
    const list = itemsByStore.get(m.restaurantId) ?? []
    list.push(m)
    itemsByStore.set(m.restaurantId, list)
  }
  return { ds, byId, itemsByStore, stateOf: (r, at) => getOpenState(r, ds.hours, at), hoursKindOf: (r) => hoursInfoFor(r, ds.hours, ds.sources).kind }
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
        // 有預算限制：價格未確認、已過期、非固定價格（秤重、現場標價、未提供），或店家的完整用餐成本無法確認者排除（9.1 步驟 2）
        if (!budgetEligible(m, r)) return false
        const cost = costOf(m, r, 1)
        if (!cost || !costFits(cost, f.budget)) return false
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

export interface Candidate { item: MenuItem; restaurant: Restaurant; state: OpenState; score: number; tie: number; cost: Cost; hoursKind?: HoursKind }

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
    // 推薦一律不得使用價格未確認、已過期，或不是固定價格（秤重、現場標價、價格未提供）的餐點（9.1 步驟 2、3）
    if (!hasFixedPrice(m)) continue
    // 有固定預算時，完整用餐成本無法確認的店家（最低消費或附加費規則不完整）不得參與
    if (c.budget && !budgetEligible(m, r)) continue
    // 預算以「完整用餐成本」比較：餐點價格、最低消費、必要附加費
    const cost = costOf(m, r, c.partySize)
    if (!cost || !costFits(cost, c.budget)) continue
    // 限定供應時段（星期、時間）：在指定的用餐時間點買不到的餐點不推薦
    if (!isAvailableAt(m, at)) continue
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
    out.push({ item: m, restaurant: r, state, score, tie: hash(`${seed}|${m.code}`), cost, hoursKind: idx.hoursKindOf(r) })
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
  const cost = c.cost
  const price = cost.dish
  const extra = cost.surcharge > 0 || cost.minSpendApplied
  const ref = isReferencePrice(c.item)
  const base = extra
    ? `每人實付 ${cost.perPerson} 元（餐點 ${price} 元${cost.minSpendApplied ? `，未達最低消費，改以 ${cost.minSpend} 元計` : ''}${cost.surcharge > 0 ? `＋必要附加費 ${cost.surcharge} 元` : ''}）`
    : `${ref ? '參考價格' : '價格'} ${price} 元`
  if (cond.budget) {
    if (cond.budget.mode === 'per_person') rs.push(`${base}，在每人 ${cond.budget.amount} 元預算內`)
    else rs.push(`${base}，${cond.partySize} 人合計 ${cost.total} 元，在總預算 ${cond.budget.amount} 元內（每人上限約 ${perPersonLimit(cond.budget, cond.partySize)} 元）`)
  } else rs.push(extra ? `${base}（預算不限）` : `${ref ? '參考價格' : '價格'} ${price} 元（預算不限）`)
  const r = c.restaurant
  if (r.minSpendTwd !== null && !cost.minSpendApplied && cost.minBasis) rs.push(`此店${cost.minBasis === 'per_person' ? '每人' : '每桌'}最低消費 ${r.minSpendTwd} 元，本次已達標`)
  if (r.minSpendTwd !== null && !cost.minBasis) rs.push(`此店最低消費 ${r.minSpendTwd} 元，計算方式未確認，實際花費可能更高`)
  if (!r.costComplete && !cond.budget) rs.push('此店的消費規則不完整，實際花費可能高於標價')
  if (r.diningNote) rs.push(`用餐提醒：${r.diningNote}`)
  if (hasAvailabilityLimit(c.item)) { const t = availabilityText(c.item); if (t) rs.push(`供應時段：${t.replace(/^限定供應：/, '')}`) }
  if (ref) rs.push(`${REFERENCE_PRICE_NOTE}${c.item.priceEvidence ? `（依${PRICE_EVIDENCE_LABEL[c.item.priceEvidence]}` : '（'}${c.item.priceConfirmedAt ? `，資料取得於 ${c.item.priceConfirmedAt}` : ''}）`)
  else if (c.item.priceEvidence) rs.push(`價格依據：${PRICE_EVIDENCE_LABEL[c.item.priceEvidence]}${c.item.priceConfirmedAt ? `，確認於 ${c.item.priceConfirmedAt}` : ''}`)
  const refHours = c.hoursKind === 'reference'
  if (c.state === 'OPEN_SCHEDULED') rs.push(refHours ? `依參考營業時間判斷為營業時段（${REFERENCE_HOURS_NOTE}，非即時資訊）` : '依表定時間營業中（非即時資訊）')
  else if (c.state === 'UNCONFIRMED') rs.push(c.hoursKind === 'none' ? `${NO_HOURS_TEXT}，出發前建議先向店家確認` : `${PENDING_HOURS_TEXT}，出發前建議先向店家確認`)
  else rs.push(refHours ? `依參考營業時間判斷目前為非營業時段（${REFERENCE_HOURS_NOTE}）` : '目前為非營業時段')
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
