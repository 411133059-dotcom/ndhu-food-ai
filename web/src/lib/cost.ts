// 完整用餐成本：把「最低消費」「必要附加費」算進預算比較。純函式，規則見 docs/architecture.md「計價與預算」。
//
//  固定價格餐點：
//    每人實付 ＝ max(餐點價格, 每人最低消費) ＋ 每人必要附加費
//    （附加費是菜單以外的固定費用，不計入最低消費金額；這是較保守的算法，不會低估花費）
//  每桌最低消費：整桌總額 ＝ max(人數 × 餐點價格, 每桌最低消費) ＋ 人數 × 附加費；每人實付＝總額 ÷ 人數（無條件進位）
//  最低消費計算方式「未確認」、或店家標示 costComplete=false：算不出完整成本 → 不得參與固定預算推薦。
import type { Budget, MenuItem, Restaurant } from '../types'

export interface Cost {
  perPerson: number // 每人實付（整數，無條件進位）
  total: number // 這個人數下的總額
  dish: number // 餐點標價
  surcharge: number // 每人必要附加費
  minSpendApplied: boolean // 標價低於最低消費，已改以最低消費計
  minSpend: number | null
  minBasis: 'per_person' | 'per_table' | null
}

/** 這道餐點能否以「固定價格」參與比較：計價方式必須是固定價格、價格存在且未過期。 */
export const hasFixedPrice = (m: MenuItem): boolean => m.priceMode === 'fixed' && m.priceTwd !== null && !m.priceIsStale

/** 是否可以參與固定預算：必須是有效固定價格，且所屬店家的完整用餐成本已確認。 */
export function budgetEligible(m: MenuItem, r: Restaurant): boolean {
  return hasFixedPrice(m) && r.costComplete && r.minSpendBasis !== 'unknown'
}

export function costOf(m: MenuItem, r: Restaurant, partySize: number): Cost | null {
  if (m.priceMode !== 'fixed' || m.priceTwd === null) return null
  const n = Math.max(1, Math.floor(partySize) || 1)
  const dish = m.priceTwd
  const surcharge = r.surchargePerPersonTwd ?? 0
  const min = r.minSpendTwd
  const basis = r.minSpendBasis === 'per_person' || r.minSpendBasis === 'per_table' ? r.minSpendBasis : null
  if (min !== null && basis === 'per_table') {
    const food = Math.max(dish * n, min)
    const total = food + surcharge * n
    return { perPerson: Math.ceil(total / n), total, dish, surcharge, minSpendApplied: dish * n < min, minSpend: min, minBasis: basis }
  }
  const food = min !== null && basis === 'per_person' ? Math.max(dish, min) : dish
  const perPerson = food + surcharge
  return { perPerson, total: perPerson * n, dish, surcharge, minSpendApplied: food > dish, minSpend: min, minBasis: basis }
}

/** 成本是否在預算內（等於預算者符合）。每人預算比每人實付；總預算比整桌總額。 */
export function costFits(cost: Cost, budget: Budget | null): boolean {
  if (!budget) return true
  return budget.mode === 'per_person' ? cost.perPerson <= budget.amount : cost.total <= budget.amount
}
