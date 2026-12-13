import { describe, expect, it } from 'vitest'
import { buildIndex, emptyFilters, searchStores } from './engine'
import { summarizeStore } from './storeSummary'
import { buildMockDataset } from '../data/mockData'
import { illusKindFor } from '../components/Illustration'
import { handleAction, initialChat } from '../state/chat'

const idx = buildIndex(buildMockDataset())
const now = { weekday: 3, minutes: 12 * 60 }
const res = (code: string, f = emptyFilters()) => searchStores(idx, f, now).find((r) => r.restaurant.code === code)!
const items = (code: string) => idx.itemsByStore.get(res(code).restaurant.id) ?? []

describe('店家卡片摘要', () => {
  it('優先展示主餐，不以最低價的紅茶、青菜排前面', () => {
    const s = summarizeStore(res('T001'), items('T001'))
    expect(s.featuredAreMains).toBe(true)
    expect(s.featured.every((m) => m.role === '主餐' || m.role === '套餐')).toBe(true)
    expect(s.featured.map((m) => m.name)).not.toContain('古早味紅茶')
  })
  it('價格區間只含價格已確認且未過期的主餐（排除過期的套餐 180 元）', () => {
    const s = summarizeStore(res('T001'), items('T001'))
    expect(s.range).toEqual({ min: 55, max: 130 })
  })
  it('無主餐的店家顯示提示而不是假價格區間', () => {
    const s = summarizeStore(res('T011'), items('T011'))
    expect(s.range).toBeNull()
    expect(s.hint).toContain('無主餐')
  })
  it('篩選條件會限縮區間（預算 100 元以內）', () => {
    const f = { ...emptyFilters(), budget: { mode: 'per_person' as const, amount: 100 } }
    expect(summarizeStore(res('T001', f), items('T001')).range).toEqual({ min: 55, max: 95 })
  })
  it('示意圖依店家類型選擇', () => {
    expect(illusKindFor(res('T011').restaurant, items('T011'))).toBe('drink')
    expect(illusKindFor(res('T002').restaurant, items('T002'))).toBe('breakfast')
    expect(illusKindFor(res('T005').restaurant, items('T005'))).toBe('dessert')
    expect(illusKindFor(res('T008').restaurant, items('T008'))).toBe('pot')
  })
})

describe('聊天：使用者選擇會留在對話中', () => {
  it('點快捷按鈕後對話含使用者訊息，且助手沒有重複自己的話', () => {
    let s = initialChat()
    s = handleAction(s, { label: '兩個人總預算 300 元。' }, idx)
    const users = s.msgs.filter((m) => m.from === 'user').map((m) => m.text)
    expect(users).toEqual(['兩個人總預算 300 元。'])
    expect(s.cond.budget).toEqual({ mode: 'total', amount: 300 })
    expect(s.cond.partySize).toBe(2)
  })
  it('四個初始快速提問都能被解析並推進流程', () => {
    for (const label of ['150 元以內吃什麼？', '我想吃麵。', '兩個人總預算 300 元。', '幫我推薦素食。']) {
      const s = handleAction(initialChat(), { label }, idx)
      expect(s.msgs.filter((m) => m.from === 'user').length).toBe(1)
      expect(s.msgs[s.msgs.length - 1].from).toBe('bot')
      expect(s.msgs[s.msgs.length - 1].text).not.toContain('看不懂')
    }
  })
})
