import type { Budget } from '../types'

/** 價格為整數；總預算用整數乘法精確比較，不向上取整（architecture 9.1、9.5）。等於預算者符合。 */
export function affordable(price: number, budget: Budget | null, partySize: number): boolean {
  if (!budget) return true
  return budget.mode === 'per_person' ? price <= budget.amount : price * partySize <= budget.amount
}

/** 每人價格上限（顯示用）；總預算除不盡時無條件捨去，與精確比較的結果相同。 */
export function perPersonLimit(budget: Budget | null, partySize: number): number | null {
  if (!budget) return null
  return budget.mode === 'per_person' ? budget.amount : Math.floor(budget.amount / Math.max(1, partySize))
}

export function budgetText(budget: Budget | null, partySize: number): string {
  if (!budget) return '預算不限'
  if (budget.mode === 'per_person') return `每人 ${budget.amount} 元以內`
  return `總預算 ${budget.amount} 元（${partySize} 人，每人約 ${perPersonLimit(budget, partySize)} 元以內）`
}
