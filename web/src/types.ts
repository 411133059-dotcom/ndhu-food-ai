// 前端資料型別。欄位對應 Supabase 的 5 個公開 views（見 architecture 5.4）；第一版使用本機測試資料。
export type StoreType = '早餐' | '正餐' | '飲料' | '甜點' | '小吃'
export type MenuRole = '主餐' | '飲料' | '配菜' | '甜點' | '套餐' | '其他'
export type Tri = 'yes' | 'no' | 'unknown'
export type DayStatus = 'open' | 'closed' | 'unknown'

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
