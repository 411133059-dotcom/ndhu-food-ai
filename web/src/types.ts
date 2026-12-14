// 前端資料型別。欄位對應 Supabase 的 5 個公開 views（見 architecture 5.4）；第一版使用本機測試資料。
export type StoreType = '早餐' | '正餐' | '飲料' | '甜點' | '小吃'
export type MenuRole = '主餐' | '飲料' | '配菜' | '甜點' | '套餐' | '其他'
export type Tri = 'yes' | 'no' | 'unknown'
export type DayStatus = 'open' | 'closed' | 'unknown'
/** 計價方式：固定價格、秤重計價、現場標價、價格未提供（後兩者沒有可比較的價格，不參與預算推薦）。 */
export type PriceMode = 'fixed' | 'by_weight' | 'on_site' | 'not_provided'
export type PriceStatus = 'confirmed' | 'reference'
export type PriceEvidence = 'menu_photo' | 'online_menu' | 'onsite_copy' | 'shop_provided' | 'other'
export type MinSpendBasis = 'per_person' | 'per_table' | 'unknown'

export interface Restaurant {
  id: string
  code: string
  name: string
  address: string
  phone: string | null
  storeTypes: StoreType[]
  cuisines: string[] // 料理風格：台式、日式…
  operationConfirmedAt: string // YYYY-MM-DD
  hoursConfirmedAt: string | null
  hoursIsStale: boolean
  scheduleAlert: string | null // 臨時異動提醒；有值則營業狀態一律為「未確認」
  hoursNote: string | null
  sourceId: string
  dataUpdatedAt: string // ISO
  isMock: boolean
  minSpendTwd: number | null // 最低消費
  minSpendBasis: MinSpendBasis | null
  surchargePerPersonTwd: number | null // 必要附加費（每人，例如共鍋加收）
  costComplete: boolean // false＝最低消費／附加費規則不完整，無法算出完整用餐成本，不參與固定預算推薦
  diningNote: string | null // 用餐規則與特殊消費提醒（公開文字）
  hoursSourceId: string | null // 營業時間資料來源
}

export interface MenuItem {
  id: string
  code: string
  restaurantId: string
  name: string
  description: string | null
  priceTwd: number | null
  priceConfirmedAt: string | null
  priceIsStale: boolean
  role: MenuRole
  isMeal: Tri
  vegetarian: Tri
  dishKinds: string[] // 餐點種類：飯類、麵類…
  priceMode: PriceMode
  weightUnitG: number | null // 秤重計價：價格對應的克數（100＝每 100 克）
  priceEvidence: PriceEvidence | null // 價格依據（菜單照片…）
  /** confirmed＝已確認的現行價格；reference＝只依菜單照片等來源的參考價格（不得宣稱是最新售價） */
  priceStatus: PriceStatus
  availWeekdays: number[] | null // 限定供應星期（ISO 1～7）；null＝每天
  availFrom: string | null // 限定供應開始 HH:MM
  availUntil: string | null // 限定供應結束 HH:MM；null＝供應到打烊
  availNote: string | null // 供應時段說明（公開文字）
}

export interface Period { open: string; close: string } // HH:MM
export interface BusinessDay {
  restaurantId: string
  weekday: number // ISO 1（一）～7（日）
  dayStatus: DayStatus
  periods: Period[]
  is24h: boolean
}

export interface Source { id: string; type: string; publicLabel: string; retrievedOn: string }

export interface Dataset {
  restaurants: Restaurant[]
  menuItems: MenuItem[]
  hours: BusinessDay[]
  sources: Source[]
  staleDays: number
  dataUpdatedAt: string
  isMock: boolean
}

export type OpenState = 'OPEN_SCHEDULED' | 'CLOSED_SCHEDULED' | 'UNCONFIRMED'

export type BudgetMode = 'per_person' | 'total'
export interface Budget { mode: BudgetMode; amount: number }
