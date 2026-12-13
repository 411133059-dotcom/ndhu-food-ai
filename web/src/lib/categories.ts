import type { StoreType } from '../types'

export interface Category { key: string; label: string; emoji: string; kind: 'storeType' | 'dishKind' | 'vegetarian'; value: string }

// 首頁分類；料理風格與餐點種類分開記錄（D9），這裡挑常用且資料中實際存在的項目。
export const CATEGORIES: Category[] = [
  { key: 'breakfast', label: '早餐', emoji: '🍳', kind: 'storeType', value: '早餐' },
  { key: 'meal', label: '正餐', emoji: '🍱', kind: 'storeType', value: '正餐' },
  { key: 'rice', label: '飯類', emoji: '🍚', kind: 'dishKind', value: '飯類' },
  { key: 'noodle', label: '麵類', emoji: '🍜', kind: 'dishKind', value: '麵類' },
  { key: 'dumpling', label: '水餃', emoji: '🥟', kind: 'dishKind', value: '水餃' },
  { key: 'hotpot', label: '火鍋', emoji: '🍲', kind: 'dishKind', value: '火鍋' },
  { key: 'snack', label: '小吃', emoji: '🍢', kind: 'storeType', value: '小吃' },
  { key: 'fried', label: '炸物', emoji: '🍗', kind: 'dishKind', value: '炸物' },
  { key: 'drink', label: '飲料', emoji: '🧋', kind: 'storeType', value: '飲料' },
  { key: 'dessert', label: '甜點', emoji: '🍰', kind: 'storeType', value: '甜點' },
  { key: 'veg', label: '素食', emoji: '🥬', kind: 'vegetarian', value: 'yes' },
]

export const STORE_TYPES: StoreType[] = ['早餐', '正餐', '飲料', '甜點', '小吃']
export const DISH_KINDS = ['飯類', '麵類', '水餃', '火鍋', '漢堡', '吐司', '炸物', '滷味', '湯品', '飲料', '甜點']

export function categoryHref(c: Category): string {
  if (c.kind === 'storeType') return `/stores?type=${encodeURIComponent(c.value)}`
  if (c.kind === 'dishKind') return `/stores?kind=${encodeURIComponent(c.value)}`
  return '/stores?veg=1'
}
