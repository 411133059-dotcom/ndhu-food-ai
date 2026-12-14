// 真實瀏覽器（Chrome DevTools Protocol）測試工具：啟動無頭 Chrome，可送出真實的鍵盤、IME 組字（imeSetComposition）與貼上事件。
// 只供本機手動執行，不屬於 CI。需要 Chrome（可用環境變數 CHROME_PATH 指定路徑）與 Node 22+。
import { spawn } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
export async function launch(port = 9333, mobile = false) {
  const dir = mkdtempSync(join(tmpdir(), 'cdp-'))
  const args = [`--remote-debugging-port=${port}`, `--user-data-dir=${dir}`, '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--lang=zh-TW', mobile ? '--window-size=390,844' : '--window-size=1280,900', 'about:blank']
  const p = spawn(process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', args, { stdio: 'ignore' })
  for (let i = 0; i < 50; i++) { try { const r = await fetch(`http://127.0.0.1:${port}/json/version`); if (r.ok) break } catch {} await sleep(200) }
  writeFileSync(join(dir, 'pid.txt'), String(p.pid))
  const tabs = await (await fetch(`http://127.0.0.1:${port}/json`)).json()
  const page = tabs.find((t) => t.type === 'page')
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((r) => (ws.onopen = r))
  let id = 0; const pending = new Map(); const events = []
  ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id) } else events.push(d) }
  const send = (method, params = {}) => new Promise((res, rej) => { const i = ++id; pending.set(i, (d) => (d.error ? rej(new Error(method + ': ' + JSON.stringify(d.error))) : res(d.result))); ws.send(JSON.stringify({ id: i, method, params })) })
  await send('Page.enable'); await send('Runtime.enable')
  if (mobile) await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true })
  const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails.exception?.description ?? r.exceptionDetails)); return r.result.value }
  const goto = async (url) => { await send('Page.navigate', { url }); await sleep(1500) }
  const waitFor = async (expr, ms = 15000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await ev(expr).catch(() => false)) return true; await sleep(200) } throw new Error('timeout: ' + expr) }
  const key = async (k, code, vk, text) => { await send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk, text }); await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk }) }
  const typeAscii = async (s) => { for (const ch of s) { const vk = ch.toUpperCase().charCodeAt(0); await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch, unmodifiedText: ch, windowsVirtualKeyCode: vk }); await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch, windowsVirtualKeyCode: vk }); await sleep(40) } }
  // IME: composition updates then commit (insertText ends the composition with the committed text)
  const ime = async (steps, commit) => { for (const s of steps) { await send('Input.imeSetComposition', { text: s, selectionStart: s.length, selectionEnd: s.length }); await sleep(120) } await send('Input.insertText', { text: commit }); await sleep(250) }
  const close = async () => { try { await send('Browser.close') } catch {} try { ws.close() } catch {}; try { process.kill(p.pid) } catch {} }
  return { send, ev, goto, waitFor, key, typeAscii, ime, close, events, pid: p.pid }
}
