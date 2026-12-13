// 本機「AI 模擬供應商」：不連外，依腳本回傳固定輸出，用來驗證整合流程與各種失敗情境（逾時、亂格式、惡意輸出）。
import { ProviderError, type AiProvider } from './provider.ts'

export type SimStep = unknown | ((prompt: { system: string; user: string }) => unknown)
export interface SimProvider extends AiProvider { calls: Array<{ system: string; user: string }> }

/** script：依序回傳；超過步數則重複最後一步。值若為 Error 會被丟出；'hang' 代表永不回應（直到被中止）。 */
export function simProvider(script: SimStep[]): SimProvider {
  const calls: SimProvider['calls'] = []
  let i = 0
  return {
    calls,
    async parse(prompt, signal) {
      calls.push(prompt)
      const step = script[Math.min(i++, script.length - 1)]
      if (step === 'hang') await new Promise((_, rej) => signal.addEventListener('abort', () => rej(new ProviderError('timeout'))))
      const v = typeof step === 'function' ? (step as (p: typeof prompt) => unknown)(prompt) : step
      if (v instanceof Error) throw v
      return v
    },
  }
}
