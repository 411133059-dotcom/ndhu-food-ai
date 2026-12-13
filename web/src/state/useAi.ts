import { useEffect, useState } from 'react'
import { aiEndpoint, fetchAiStatus } from '../lib/aiClient'

/** AI 是否可用：未設定 VITE_AI_ENABLED=true 時完全不發出請求；設定後須後端 status 回報 ai_available=true（fail-closed）。 */
export function useAiAvailable(): { endpoint: string | null; available: boolean } {
  const endpoint = aiEndpoint()
  const [available, setAvailable] = useState(false)
  useEffect(() => {
    if (!endpoint) { setAvailable(false); return }
    let alive = true
    fetchAiStatus(endpoint).then((ok) => { if (alive) setAvailable(ok) })
    return () => { alive = false }
  }, [endpoint])
  return { endpoint, available: !!endpoint && available }
}
