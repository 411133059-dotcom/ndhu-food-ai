// rest_anon_check.ps1 的寫入判定測試：以本機模擬伺服器驗證「只有明確的 55000 view 不可更新才算預期拒絕」。
import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { startMock } from './rest_mock.mjs'

const script = join(dirname(fileURLToPath(import.meta.url)), '..', 'verify', 'rest_anon_check.ps1')
const hasPs = process.platform === 'win32'

async function run(scenario) {
  const mock = await startMock(scenario)
  try {
    const out = await new Promise((resolve) => {
      const p = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script], {
        env: { ...process.env, NDHU_VERIFY_URL: mock.url, NDHU_VERIFY_KEY: 'sb_publishable_mocktestkey0123456789' },
      })
      const chunks = []   // 繁中 Windows 主控台輸出為 cp950（Big5），以位元組收集後再解碼
      const text = () => new TextDecoder('big5').decode(Buffer.concat(chunks))
      p.stdout.on('data', (d) => chunks.push(d)); p.stderr.on('data', (d) => chunks.push(d))
      const timer = setTimeout(() => { p.kill(); resolve(text() + '\n[逾時]') }, 90000)
      p.on('close', () => { clearTimeout(timer); resolve(text()) })
    })
    const line = (id) => out.split(/\r?\n/).find((l) => new RegExp(`^\\s*${id}\\s+(PASS|FAIL)`).test(l)) ?? ''
    return { out, line }
  } finally { await mock.close() }
}

describe('rest_anon_check.ps1 寫入判定', { skip: !hasPs && '需要 Windows PowerShell' }, () => {
  test('good：兩個不可更新 view 的 500/55000 判為預期拒絕，其餘 401；全部通過並顯示 code／message', async () => {
    const { out, line } = await run('good')
    for (const id of ['W1', 'W2', 'W3', 'W4', 'W5']) assert.match(line(id), /PASS/, out)
    assert.match(out, /55000/)
    assert.match(out, /cannot insert into view "v_menu_items"/)
    assert.match(out, /預期：view 不可更新/)
    assert.match(out, /全部通過/)
  })
  const mustFail = [
    ['plain500', '一般 500（XX000）'], ['wrong_msg', '55000 但訊息不是 view 不可更新'], ['other_view', '訊息指向別的 view'],
    ['wrong_verb', 'PATCH／DELETE 收到 insert 訊息'], ['nojson500', '500 但不是 JSON'], ['other_code', '訊息對但 SQLSTATE 不是 55000'],
    ['status503', '503 即使 body 寫 55000'], ['write2xx', '匿名 POST 回 201'],
  ]
  for (const [sc, label] of mustFail) {
    test(`${sc}：${label} → FAIL`, async () => {
      const { out } = await run(sc)
      assert.match(out, /FAIL/, out)
      assert.doesNotMatch(out, /全部通過/)
      assert.match(out, /失敗 \d+ 項/)
    })
  }
  test('private 資料表回 500/55000 仍判失敗（例外只限 api view）', async () => {
    const { out, line } = await run('private500')
    assert.match(line('W_restaurants'), /FAIL/, out)
  })
  test('錯誤訊息中的金鑰、JWT、連線字串在輸出前被遮蔽', async () => {
    const { out } = await run('leak')
    assert.match(out, /FAIL/)
    assert.doesNotMatch(out, /sb_secret_abcdefghijklmnop/)
    assert.doesNotMatch(out, /postgresql:\/\/u:p@h/)
    assert.doesNotMatch(out, /eyJhbGciOiJIUzI1NiJ9/)
    assert.match(out, /已遮蔽/)
  })
})
