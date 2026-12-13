// AI 供應商介面與 Gemini 實作。注意：Gemini 實作在「條款確認」之前不會被任何程式路徑建立或呼叫
// （index.ts 在 aiGate 不通過時不建立 provider；handler 也會先檢查閘門）。本機測試一律使用注入的假 fetch／模擬供應商。
import { OUTPUT_SCHEMA } from './contract.ts'

export class ProviderError extends Error {
  kind: 'quota' | 'upstream' | 'timeout'
  constructor(kind: 'quota' | 'upstream' | 'timeout', msg?: string) { super(msg ?? kind); this.kind = kind }
}
export interface AiProvider { parse(prompt: { system: string; user: string }, signal: AbortSignal): Promise<unknown> }

export const GEMINI_HOST = 'generativelanguage.googleapis.com'
type Fetch = (input: string, init: RequestInit) => Promise<Response>

/** 未實測的請求格式（依官方 REST 文件撰寫）：條款確認後第一次真實呼叫前，須先以成年開發者的測試輸入驗證。 */
export function geminiProvider(opts: { apiKey: string; model: string; fetch: Fetch }): AiProvider {
  if (!/^[A-Za-z0-9._-]+$/.test(opts.model)) throw new Error('model 名稱不合法')
  const url = `https://${GEMINI_HOST}/v1beta/models/${opts.model}:generateContent`
  return {
    async parse(prompt, signal) {
      let res: Response
      try {
        res = await opts.fetch(url, {
          method: 'POST', signal,
          headers: { 'content-type': 'application/json', 'x-goog-api-key': opts.apiKey },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: prompt.system }] },
            contents: [{ role: 'user', parts: [{ text: prompt.user }] }],
            generationConfig: { temperature: 0, maxOutputTokens: 256, responseMimeType: 'application/json', responseSchema: OUTPUT_SCHEMA },
          }),
        })
      } catch (e) {
        if ((e as Error)?.name === 'AbortError') throw new ProviderError('timeout')
        throw new ProviderError('upstream')
      }
      if (res.status === 429) throw new ProviderError('quota')
      if (!res.ok) throw new ProviderError('upstream', `HTTP ${res.status}`)   // 不回傳上游內容，避免洩漏細節
      let j: unknown
      try { j = await res.json() } catch { throw new ProviderError('upstream') }
      const text = (j as { candidates?: Array<{ content?: { parts?: Array<{ text?: unknown }> } }> })?.candidates?.[0]?.content?.parts?.[0]?.text
      if (typeof text !== 'string') throw new ProviderError('upstream', 'empty')
      return text
    },
  }
}
