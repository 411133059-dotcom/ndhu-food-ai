import type { MenuItem } from '../types'
import { hasFixedPrice } from './cost'
import type { StoreResult } from './engine'

export const isMain = (m: MenuItem) => m.role === '主餐' || m.role === '套餐'
/** 有效主餐：角色為主餐或套餐，且價格已確認、未過期。 */
export const isValidMain = (m: MenuItem) => isMain(m) && hasFixedPrice(m)
const hasPrice = (m: MenuItem) => hasFixedPrice(m)

export interface StoreSummary {
  featured: MenuItem[] // 卡片上展示的餐點（最多 2 道）
  featuredAreMains: boolean // false＝沒有符合的有效主餐，改展示其他已確認價格的餐點
  range: { min: number; max: number } | null // 符合條件的有效主餐價格區間
  hint: string | null // 沒有有效主餐價格時的提示
}

/**
 * 店家卡片的餐點摘要：優先展示「符合目前篩選條件」的有效主餐（可作為一餐者優先，其餘依菜單順序），
 * 不再單純以最低價排序，避免卡片只出現紅茶、青菜或湯品。價格未確認或已過期的餐點不計入區間。
 */
export function summarizeStore(res: StoreResult, allItems: MenuItem[]): StoreSummary {
  const mains = res.matched.filter(isValidMain)
  if (mains.length > 0) {
    const sorted = [...mains].sort((a, b) => Number(b.isMeal === 'yes') - Number(a.isMeal === 'yes'))
    const prices = mains.map((m) => m.priceTwd as number)
    return { featured: sorted.slice(0, 2), featuredAreMains: true, range: { min: Math.min(...prices), max: Math.max(...prices) }, hint: null }
  }
  const others = res.matched.filter(hasPrice)
  const storeHasMains = allItems.some(isMain)
  const nonFixed = allItems.filter((m) => m.priceMode !== 'fixed')
  const nonFixedHint = nonFixed.some((m) => m.priceMode === 'by_weight') ? '秤重計價，價格依重量而定'
    : nonFixed.some((m) => m.priceMode === 'on_site') ? '價格依現場標價'
    : nonFixed.some((m) => m.priceMode === 'not_provided') ? '店家未提供價格' : null
  const hint = others.length === 0 && nonFixedHint ? nonFixedHint
    : storeHasMains
    ? res.matched.some(isMain) ? '主餐價格未確認或已逾期，請向店家確認' : '符合條件的餐點不是主餐'
    : '本店以飲品、甜點或配菜為主，無主餐'
  return { featured: others.slice(0, 2), featuredAreMains: false, range: null, hint }
}
