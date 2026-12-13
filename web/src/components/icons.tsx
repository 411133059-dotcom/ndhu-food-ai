import type { ComponentType, SVGProps } from 'react'
import { Cake, Coffee, Croissant, CupSoda, Drumstick, Leaf, Salad, Soup, Utensils, Wheat, CookingPot } from 'lucide-react'

export interface IconProps { size?: number; strokeWidth?: number; className?: string }
export type IconType = ComponentType<IconProps>

/** 水餃：Lucide 沒有此圖示，依相同的線條風格（24px、2px 線寬、圓角端點）自訂。 */
export function DumplingIcon({ size = 24, strokeWidth = 2, className }: IconProps) {
  const p: SVGProps<SVGSVGElement> = { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth, strokeLinecap: 'round', strokeLinejoin: 'round', className }
  return (
    <svg {...p} aria-hidden="true">
      <path d="M3 15c0-4.5 4-8 9-8s9 3.5 9 8c0 2-1.6 3-3.5 3h-11C4.6 18 3 17 3 15z" />
      <path d="M8 9.5l.6 2M12 8.5v2.5M16 9.5l-.6 2" />
    </svg>
  )
}

/** 首頁與篩選共用的分類圖示，key 對應 lib/categories。 */
export const CATEGORY_ICON: Record<string, IconType> = {
  breakfast: Croissant, meal: Utensils, rice: Wheat, noodle: Soup, dumpling: DumplingIcon, hotpot: CookingPot,
  snack: Drumstick, fried: Drumstick, drink: CupSoda, dessert: Cake, veg: Leaf,
}
export { Coffee, Salad }
