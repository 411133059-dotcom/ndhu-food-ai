// 文字輸入的真實瀏覽器測試（中文注音 IME 組字、英文、數字、貼上、刪除、游標、焦點、Enter 送出、今天吃什麼）。
// 用法：先 `npm run build && npx vite preview --port 4173`，再 `node e2e/ime-input.mjs`（手機版：加參數 mobile）。
// 全部 PASS 才算通過；有 FAIL 時結束碼為 1。需要 Chrome。不修改任何資料；只讀取網站載入的公開資料。
import { launch, sleep } from './lib.mjs'
const BASE = process.env.E2E_BASE || 'http://localhost:4173/ndhu-food-ai/'
const mobile = process.argv[2] === 'mobile'
const b = await launch(mobile ? 9336 : 9335, mobile)
const R = []; const ok = (name, cond, extra = '') => { R.push([cond ? 'PASS' : 'FAIL', name, extra]); }
const val = (sel) => b.ev(`(${sel}).value`)
const clear = async (sel) => { await b.ev(`(${sel}).focus(); (${sel}).select(); 1`); await b.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 }); await b.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 }); await sleep(250) }
const backspace = async (n) => { for (let i = 0; i < n; i++) { await b.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 }); await b.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 }); await sleep(60) } await sleep(200) }
try {
  await b.goto(BASE + '#/')
  await b.waitFor(`document.querySelectorAll('.cat-row, .store-card, a').length > 3`)
  ok('charset UTF-8', (await b.ev('document.characterSet')) === 'UTF-8')
  ok('html lang zh-Hant', (await b.ev('document.documentElement.lang')) === 'zh-Hant')
  // ---------- Home search
  const H = `document.querySelector('.searchbar input')`
  await b.ev(`(${H}).focus(); 1`)
  await b.ime(['ㄋ', 'ㄋㄧ', 'ㄋㄧˇ'], '你'); await b.ime(['ㄇ', 'ㄇㄧ', 'ㄇㄧㄢˋ'], '麵')
  await b.typeAscii('ab12')
  ok('Home: 中文＋英文＋數字', (await val(H)) === '你麵ab12', await val(H))
  await backspace(2); ok('Home: 刪除', (await val(H)) === '你麵ab', await val(H))
  await clear(H); await b.send('Input.insertText', { text: '牛肉麵 日式 abc 123' })
  ok('Home: 貼上混合文字', (await val(H)) === '牛肉麵 日式 abc 123', await val(H))
  ok('Home: 焦點保持', (await b.ev(`document.activeElement === (${H})`)))
  await b.key('Enter', 'Enter', 13, '\r'); await sleep(900)
  const hash = await b.ev('decodeURIComponent(location.hash)')
  ok('Home: Enter 送出到店家列表並帶入關鍵字', hash.startsWith('#/stores?q=') && hash.includes('牛肉麵 日式 abc 123'), hash)
  // ---------- Stores (arrived from home): input shows q, then edit
  const Q = `document.querySelector('#q')`
  await b.waitFor(`!!(${Q})`)
  ok('Stores: 由首頁帶入的關鍵字顯示在輸入框', (await val(Q)) === '牛肉麵 日式 abc 123', await val(Q))
  await clear(Q)
  ok('Stores: 清空後網址不再有 q', !(await b.ev('location.hash')).includes('q='), await b.ev('location.hash'))
  await b.ev(`(${Q}).focus(); 1`)
  await b.ime(['ㄋ', 'ㄋㄧ', 'ㄋㄧˇ'], '你')
  await b.ime(['ㄇ', 'ㄇㄧ', 'ㄇㄧㄢˋ'], '麵')
  ok('Stores: 注音輸入 你麵', (await val(Q)) === '你麵', await val(Q))
  // composition in progress must not push zombie text to URL
  await b.send('Input.imeSetComposition', { text: 'ㄏㄠ', selectionStart: 2, selectionEnd: 2 }); await sleep(400)
  ok('Stores: 組字中不會把注音寫進網址', !(await b.ev('decodeURIComponent(location.hash)')).includes('ㄏ'), await b.ev('decodeURIComponent(location.hash)'))
  await b.send('Input.insertText', { text: '好' }); await sleep(400)
  ok('Stores: 選字完成後網址同步', (await b.ev('decodeURIComponent(location.hash)')).includes('q=你麵好'), await b.ev('decodeURIComponent(location.hash)'))
  // caret stays where the user put it
  await b.ev(`(${Q}).setSelectionRange(1,1); 1`); await b.typeAscii('X'); await sleep(300)
  ok('Stores: 在中間插入，游標不跳到尾端', (await val(Q)) === '你X麵好' && (await b.ev(`(${Q}).selectionStart`)) === 2, `${await val(Q)} @${await b.ev(`(${Q}).selectionStart`)}`)
  await b.typeAscii('Y'); ok('Stores: 連續輸入游標正確', (await val(Q)) === '你XY麵好', await val(Q))
  ok('Stores: 焦點保持', await b.ev(`document.activeElement === (${Q})`))
  await clear(Q); await b.typeAscii('noodle'); await sleep(300)
  ok('Stores: 英文輸入', (await val(Q)) === 'noodle', await val(Q))
  await clear(Q); await b.send('Input.insertText', { text: '麵' }); await sleep(500)
  const nRes = await b.ev(`document.querySelectorAll('a[href*="#/store"], .store-card').length`)
  ok('Stores: 貼上「麵」後有搜尋結果', nRes > 0, 'results=' + nRes)
  // custom budget: typing a number equal to a preset must not vanish
  await b.ev(`(()=>{const e=document.querySelector('.filter-toggle'); if(e && !document.querySelector('.filter-body:not(.collapsed)')) e.click(); return 1})()`); await sleep(300)
  const B = `document.querySelector('.inline-input input')`
  await b.ev(`(${B}).focus(); 1`); await b.typeAscii('150'); await sleep(400)
  ok('Stores: 自訂預算輸入 150（等於快速按鈕金額）不會消失', (await val(B)) === '150', await val(B))
  await backspace(1); ok('Stores: 自訂預算刪除一碼', (await val(B)) === '15', await val(B))
  await backspace(2); ok('Stores: 自訂預算清空後預算解除', (await val(B)) === '' && !(await b.ev('location.hash')).includes('budget'), await b.ev('location.hash'))
  // external URL change updates the input
  await b.goto(BASE + '#/stores?q=%E6%B0%B4%E9%A4%83'); await sleep(500)
  await b.ev(`location.hash = '#/stores?q=' + encodeURIComponent('日式')`); await sleep(500)
  ok('Stores: 網址由外部改變（上一頁等）時輸入框同步', (await val(Q)) === '日式', await val(Q))
  // ---------- Chat
  await b.goto(BASE + '#/chat')
  const C = `document.querySelector('.chat-input textarea')`
  await b.waitFor(`!!(${C})`); await b.ev(`(${C}).focus(); 1`)
  const userMsgs = () => b.ev(`document.querySelectorAll('.msg.user').length`)
  const m0 = await userMsgs()
  await b.send('Input.imeSetComposition', { text: 'ㄅㄧˇ', selectionStart: 2, selectionEnd: 2 }); await sleep(200)
  await b.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 229 }); await b.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 229 }); await sleep(300)
  ok('Chat: 組字中按 Enter 不會送出', (await userMsgs()) === m0, 'user msgs ' + (await userMsgs()))
  await b.send('Input.insertText', { text: '比' }); await sleep(200)
  await b.ev(`(${C}).select(); 1`); await b.send('Input.insertText', { text: '4 人總預算 600，想吃日式' }); await sleep(200)
  ok('Chat: 貼上中文與數字', (await val(C)) === '4 人總預算 600，想吃日式', await val(C))
  await b.key('Enter', 'Enter', 13, '\r'); await sleep(900)
  ok('Chat: 選字完成後 Enter 送出且輸入框清空', (await userMsgs()) === m0 + 1 && (await val(C)) === '', `msgs ${await userMsgs()} val=${JSON.stringify(await val(C))}`)
  ok('Chat: 送出後焦點仍在輸入框', await b.ev(`document.activeElement === (${C})`))
  await b.send('Input.insertText', { text: '第一行' }); await b.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 8, text: '\r' }); await b.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 8 }); await b.send('Input.insertText', { text: '第二行' }); await sleep(300)
  ok('Chat: Shift+Enter 換行不送出', (await val(C)).includes('\n') && (await userMsgs()) === m0 + 1, JSON.stringify(await val(C)))
  await clear(C); await b.typeAscii('hello 123'); ok('Chat: 英文數字', (await val(C)) === 'hello 123', await val(C))
  // ---------- 今天吃什麼 -> 自己設條件
  await b.goto(BASE + '#/')
  await b.waitFor(`!!document.querySelector('.quickpick .btn.primary.big')`)
  await b.ev(`document.querySelector('.quickpick .btn.primary.big').click(); 1`); await sleep(800)
  const cards = await b.ev(`document.querySelectorAll('.quickpick .dish-list > *').length`)
  ok('今天吃什麼：抽出餐點卡片', cards > 0, 'cards=' + cards)
  await b.ev(`[...document.querySelectorAll('.quickpick a')].find(a=>a.textContent.includes('自己設條件')).click(); 1`); await sleep(900)
  ok('今天吃什麼：「自己設條件」進入聊天推薦', (await b.ev('location.hash')) === '#/chat' && (await b.ev(`!!document.querySelector('.chat-input textarea')`)), await b.ev('location.hash'))
  await b.goto(BASE + '#/')
  await b.waitFor(`!!document.querySelector('.entry-pick')`)
  await b.ev(`document.querySelector('.entry-pick').click(); 1`); await sleep(700)
  ok('首頁「今天吃什麼」入口開啟快速推薦區', (await b.ev('location.hash')).includes('pick=1') && (await b.ev(`!!document.querySelector('#pick')`)), await b.ev('location.hash'))
  // screenshot with Chinese text for font check
  await b.goto(BASE + '#/stores?q=' + encodeURIComponent('牛肉麵')); await sleep(1500)
} finally { await b.close() }
for (const r of R) console.log(r[0], r[1], r[0] === 'FAIL' ? '→ ' + r[2] : '')
console.log(`${mobile ? 'MOBILE' : 'DESKTOP'}: ${R.filter((r) => r[0] === 'PASS').length}/${R.length} PASS`)
process.exit(R.some((r) => r[0] === 'FAIL') ? 1 : 0)
