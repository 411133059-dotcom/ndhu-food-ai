import type { MenuItem, Restaurant } from '../types'

// 分類示意插圖：以簡單幾何圖形繪製，用來辨識店家的餐飲類型。
// 它不是店家或餐點的實景照片，所有出現處都以「示意圖」標示。
export type IllusKind = 'rice' | 'noodle' | 'pot' | 'dumpling' | 'drink' | 'dessert' | 'snack' | 'breakfast'

const TINT: Record<IllusKind, [string, string]> = {
  rice: ['#E4EFE8', '#CFE3D6'], noodle: ['#FBEFD5', '#F4DFAE'], pot: ['#F8E3DC', '#EFC7BA'], dumpling: ['#EEF1E4', '#DAE2C2'],
  drink: ['#E1F0F0', '#C3E1E3'], dessert: ['#F6E4EC', '#EAC6D6'], snack: ['#FBE9D0', '#F2CFA0'], breakfast: ['#FFF1CF', '#F7DD93'],
}
export const ILLUS_LABEL: Record<IllusKind, string> = {
  rice: '飯類', noodle: '麵食', pot: '鍋物', dumpling: '水餃', drink: '飲品', dessert: '甜點', snack: '小吃炸物', breakfast: '早餐',
}

/** 依店家類型與主餐種類選擇示意插圖。 */
export function illusKindFor(r: Restaurant, items: MenuItem[]): IllusKind {
  const mains = items.filter((m) => m.role === '主餐' || m.role === '套餐')
  const count = (k: string) => mains.filter((m) => m.dishKinds.includes(k)).length
  if (mains.length === 0) {
    const hasDrink = items.some((m) => m.role === '飲料')
    const hasDessert = items.some((m) => m.role === '甜點')
    if (hasDessert && (!hasDrink || r.storeTypes[0] === '甜點')) return 'dessert'
    return 'drink'
  }
  if (r.storeTypes.includes('早餐')) return 'breakfast'
  if (!r.storeTypes.some((t) => t === '正餐' || t === '小吃')) return r.storeTypes.includes('甜點') ? 'dessert' : 'drink'
  const order: Array<[IllusKind, string]> = [['pot', '火鍋'], ['dumpling', '水餃'], ['noodle', '麵類'], ['rice', '飯類'], ['snack', '炸物']]
  let best: IllusKind | null = null
  let bestN = 0
  for (const [k, kind] of order) { const n = count(kind); if (n > bestN) { best = k; bestN = n } }
  if (best) return best
  return r.storeTypes.includes('小吃') ? 'snack' : 'rice'
}

function Art({ kind }: { kind: IllusKind }) {
  const g = '#245C43'
  switch (kind) {
    case 'rice': return (<g><ellipse cx="60" cy="62" rx="30" ry="6" fill="#00000012" /><path d="M32 44h56a28 22 0 0 1-56 0z" fill={g} /><path d="M38 44c2-12 12-18 22-18s20 6 22 18z" fill="#fff" /><circle cx="52" cy="36" r="2.2" fill="#E9E2CF" /><circle cx="64" cy="32" r="2.2" fill="#E9E2CF" /><circle cx="72" cy="38" r="2.2" fill="#E9E2CF" /><path d="M80 18l-18 22M88 22L68 42" stroke="#B88A55" strokeWidth="2.5" strokeLinecap="round" /></g>)
    case 'noodle': return (<g><ellipse cx="60" cy="63" rx="30" ry="6" fill="#00000012" /><path d="M30 42h60a30 24 0 0 1-60 0z" fill={g} /><path d="M36 42c4-8 12-6 16-1s10 5 14 0 12-7 18 1" stroke="#F1C65B" strokeWidth="4" fill="none" strokeLinecap="round" /><path d="M42 36c4-6 10-4 14 0s10 4 14-1" stroke="#E7B23F" strokeWidth="3" fill="none" strokeLinecap="round" /><path d="M48 24c-3-4 3-6 0-10M62 26c-3-4 3-6 0-10M76 24c-3-4 3-6 0-10" stroke="#9CA59F" strokeWidth="2" fill="none" strokeLinecap="round" /></g>)
    case 'pot': return (<g><ellipse cx="60" cy="64" rx="32" ry="6" fill="#00000012" /><path d="M28 38h64v10a26 20 0 0 1-26 20H54a26 20 0 0 1-26-20z" fill={g} /><rect x="24" y="34" width="72" height="7" rx="3.5" fill="#1a4632" /><path d="M40 38c2-8 8-10 12-6s10 4 14-1 10-2 12 7z" fill="#D8573F" /><circle cx="56" cy="30" r="3.2" fill="#9CCB8B" /><circle cx="72" cy="31" r="3" fill="#F3E7B5" /><path d="M46 22c-3-4 3-6 0-10M74 22c-3-4 3-6 0-10" stroke="#9CA59F" strokeWidth="2" fill="none" strokeLinecap="round" /></g>)
    case 'dumpling': return (<g><ellipse cx="60" cy="64" rx="34" ry="6" fill="#00000012" /><path d="M24 54c0-16 16-28 36-28s36 12 36 28c0 6-6 10-14 10H38c-8 0-14-4-14-10z" fill="#fff" stroke={g} strokeWidth="3" /><path d="M42 34l3 10M54 30l1 12M66 30l-1 12M78 34l-3 10" stroke={g} strokeWidth="2.6" strokeLinecap="round" /></g>)
    case 'drink': return (<g><ellipse cx="60" cy="66" rx="20" ry="5" fill="#00000012" /><path d="M42 30h36l-4 36H46z" fill="#fff" stroke={g} strokeWidth="3" strokeLinejoin="round" /><path d="M44 42h32l-2.4 24H46.4z" fill="#C9A97C" /><circle cx="52" cy="60" r="3" fill="#4A3426" /><circle cx="61" cy="62" r="3" fill="#4A3426" /><circle cx="68" cy="58" r="3" fill="#4A3426" /><rect x="38" y="25" width="44" height="7" rx="3.5" fill={g} /><path d="M64 26l8-14" stroke="#D8573F" strokeWidth="3.5" strokeLinecap="round" /></g>)
    case 'dessert': return (<g><ellipse cx="60" cy="66" rx="30" ry="5" fill="#00000012" /><path d="M30 52h60v10a6 6 0 0 1-6 6H36a6 6 0 0 1-6-6z" fill="#fff" stroke={g} strokeWidth="3" /><path d="M34 52c0-14 12-24 26-24s26 10 26 24z" fill="#F3C5D4" /><path d="M34 52h52" stroke={g} strokeWidth="3" /><circle cx="60" cy="24" r="5" fill="#D8573F" /><path d="M60 19c1-4 4-6 7-6" stroke={g} strokeWidth="2.4" fill="none" strokeLinecap="round" /></g>)
    case 'snack': return (<g><ellipse cx="60" cy="66" rx="28" ry="5" fill="#00000012" /><path d="M36 30l12 32M64 24l10 38M84 34l-6 28" stroke="#B88A55" strokeWidth="3" strokeLinecap="round" /><circle cx="44" cy="42" r="9" fill="#E0A04A" /><circle cx="52" cy="54" r="8" fill="#D08A33" /><circle cx="68" cy="36" r="9" fill="#E0A04A" /><circle cx="72" cy="52" r="9" fill="#D08A33" /><circle cx="84" cy="42" r="7" fill="#E0A04A" /></g>)
    case 'breakfast': return (<g><ellipse cx="60" cy="66" rx="30" ry="5" fill="#00000012" /><path d="M30 34h60v10H30z" fill="#E7B76A" /><path d="M32 44h56v18a4 4 0 0 1-4 4H36a4 4 0 0 1-4-4z" fill="#F7E3B3" /><path d="M32 44h56" stroke="#D69B3C" strokeWidth="3" /><circle cx="84" cy="30" r="12" fill="#fff" /><circle cx="84" cy="30" r="5.5" fill="#F4B63F" /></g>)
  }
}

export function Illustration({ kind, className = '' }: { kind: IllusKind; className?: string }) {
  const [a, b] = TINT[kind]
  return (
    <figure className={`illus ${className}`} style={{ background: `linear-gradient(135deg, ${a}, ${b})` }}>
      <svg viewBox="0 0 120 80" preserveAspectRatio="xMidYMid meet" role="img" aria-label={`${ILLUS_LABEL[kind]}示意圖`}>
        <Art kind={kind} />
      </svg>
      <figcaption>示意圖</figcaption>
    </figure>
  )
}
