// 價格與用餐規則的顯示文字（純函式，網頁與推薦理由共用）。
import type { MenuItem, PriceEvidence, PriceMode, Restaurant } from '../types'

export const PRICE_MODE_LABEL: Record<PriceMode, string> = { fixed: '固定價格', by_weight: '秤重計價', on_site: '現場標價', not_provided: '價格未提供' }
export const PRICE_EVIDENCE_LABEL: Record<PriceEvidence, string> = {
  menu_photo: '菜單照片', online_menu: '線上菜單', onsite_copy: '現場抄錄', shop_provided: '店家提供', other: '其他',
}

/** 參考價格：只依菜單照片等來源整理、尚未確認現行售價。顯示時必須標示，不得說成店家最新售價。 */
export const isReferencePrice = (m: MenuItem): boolean =>
  m.priceStatus === 'reference' && m.priceTwd !== null && (m.priceMode === 'fixed' || m.priceMode === 'by_weight')
export const REFERENCE_PRICE_NOTE = '參考價格：依菜單照片等來源整理，尚未向店家確認現行售價，實際價格以店家為準'

/** 餐點價格的主要顯示文字；沒有可比較的價格時說明原因（不估價）。 */
export function priceText(m: MenuItem): { main: string; sub: string | null; comparable: boolean } {
  switch (m.priceMode) {
    case 'on_site': return { main: '現場標價', sub: '以店內標示為準', comparable: false }
    case 'not_provided': return { main: '價格未提供', sub: null, comparable: false }
    case 'by_weight':
      return m.priceTwd === null
        ? { main: '秤重計價', sub: '單價未確認', comparable: false }
        : { main: `每 ${m.weightUnitG ?? 100} 克 NT$ ${m.priceTwd}`, sub: '秤重計價，總價依重量而定', comparable: false }
    default:
      return m.priceTwd === null ? { main: '價格未確認', sub: null, comparable: false } : { main: `NT$ ${m.priceTwd}`, sub: isReferencePrice(m) ? '參考價格' : null, comparable: true }
  }
}

const BASIS_TEXT = { per_person: '每人', per_table: '每桌', unknown: '' } as const

/** 店家層級的消費規則條列（最低消費、必要附加費、成本不完整提醒），不含自由文字的用餐規則。 */
export function diningRuleLines(r: Restaurant): string[] {
  const out: string[] = []
  if (r.minSpendTwd !== null) {
    out.push(r.minSpendBasis === 'unknown' || r.minSpendBasis === null
      ? `最低消費 ${r.minSpendTwd} 元（計算方式未確認，請向店家確認）`
      : `最低消費：${BASIS_TEXT[r.minSpendBasis]} ${r.minSpendTwd} 元`)
  }
  if (r.surchargePerPersonTwd !== null) out.push(`必要附加費：每人 ${r.surchargePerPersonTwd} 元（菜單標價之外另付）`)
  if (!r.costComplete) out.push('消費規則不完整，無法確認完整用餐成本；不參與固定預算推薦，實際花費可能高於標價')
  return out
}

export const hasDiningRules = (r: Restaurant): boolean => diningRuleLines(r).length > 0 || Boolean(r.diningNote)

/** 店家卡片上的簡短標示：最低消費、附加費、非固定價格。 */
export function storeFlags(r: Restaurant, items: MenuItem[]): string[] {
  const out: string[] = []
  if (r.minSpendTwd !== null) out.push(r.minSpendBasis === 'per_person' ? `最低消費 ${r.minSpendTwd} 元／人` : r.minSpendBasis === 'per_table' ? `最低消費 ${r.minSpendTwd} 元／桌` : `最低消費 ${r.minSpendTwd} 元`)
  if (r.surchargePerPersonTwd !== null) out.push(`另加附加費 ${r.surchargePerPersonTwd} 元／人`)
  if (items.some(isReferencePrice)) out.push('參考價格')
  if (items.some((m) => m.priceMode === 'by_weight')) out.push('秤重計價')
  if (items.some((m) => m.priceMode === 'on_site')) out.push('現場標價')
  if (items.length > 0 && items.every((m) => m.priceMode === 'not_provided')) out.push('價格未提供')
  return out
}
