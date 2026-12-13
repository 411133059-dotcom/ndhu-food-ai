import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { Bot, RotateCcw, SendHorizontal, User, WalletCards } from 'lucide-react'
import { DishCard } from '../components/DishCard'
import { useData } from '../state/DataContext'
import { ASSISTANT_NAME, conditionSummary, handleAction, send, sendAi, type ChatState, type Chip } from '../state/chat'
import { useAiAvailable } from '../state/useAi'
import { requestAiParse } from '../lib/aiClient'

export function Chat({ chat, setChat }: { chat: ChatState; setChat: (s: ChatState) => void }) {
  const { idx, loading } = useData()
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const { endpoint, available: aiOn } = useAiAvailable()
  const scrollRef = useRef<HTMLDivElement>(null)
  const areaRef = useRef<HTMLTextAreaElement>(null)
  const first = useRef(true)
  const lastId = chat.msgs[chat.msgs.length - 1]?.id

  // 新訊息出現時：短訊息捲到底；很高的推薦結果則捲到該則訊息的開頭，讓使用者從第一張卡片開始看。
  useLayoutEffect(() => {
    const box = scrollRef.current
    if (!box) return
    const el = box.querySelector<HTMLElement>(`[data-mid="${lastId}"]`)
    const smooth = first.current ? 'auto' : 'smooth'
    first.current = false
    if (el && el.offsetHeight > box.clientHeight * 0.7) box.scrollTo({ top: Math.max(0, el.offsetTop - 8), behavior: smooth })
    else box.scrollTo({ top: box.scrollHeight, behavior: smooth })
  }, [lastId, loading])

  // 輸入框依內容增高（最多約 4 行）
  useEffect(() => {
    const a = areaRef.current
    if (!a) return
    a.style.height = 'auto'
    a.style.height = `${Math.min(a.scrollHeight, 112)}px`
    a.style.overflowY = a.scrollHeight > 112 ? 'auto' : 'hidden'
  }, [text])

  if (loading || !idx) return <p className="notice">載入中…</p>

  const last = chat.msgs[chat.msgs.length - 1]
  const chips = last?.chips

  async function submit(e?: FormEvent) {
    e?.preventDefault()
    const t = text.trim()
    if (!t || !idx || busy) return
    setText('')
    if (aiOn && endpoint) {
      // AI 只解析條件；失敗（逾時、額度、無效輸出…）不重試，sendAi 會改用規則式解析同一句話並說明原因
      setBusy(true)
      const r = await requestAiParse(endpoint, t, chat.cond)
      setBusy(false)
      setChat(sendAi(chat, t, r, idx))
    } else setChat(send(chat, t, idx))
  }
  // Enter 送出、Shift+Enter 換行；注音／拼音輸入法選字時的 Enter 不送出
  function onKey(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) { e.preventDefault(); submit() }
  }
  function pick(chip: Chip) { if (idx) setChat(handleAction(chat, chip, idx)) }
  function switchMode() {
    if (!idx || !chat.cond.budget) return
    setChat(send(chat, chat.cond.budget.mode === 'per_person' ? '改成總預算' : '改成每人預算', idx))
  }

  return (
    <div className="chat-page">
      <header className="chat-head">
        <span className="avatar bot lg" aria-hidden="true"><Bot size={22} /></span>
        <div className="chat-title">
          <h1>{ASSISTANT_NAME}</h1>
          <p>{aiOn ? 'AI 協助理解條件・推薦由規則引擎依資料產生' : '規則式推薦・不是生成式 AI'}{chat.isMock ? '・測試資料' : ''}</p>
        </div>
        <div className="chat-actions">
          {chat.cond.budget && (
            <button className="btn small ghost" onClick={switchMode} title="切換預算計算方式" aria-label={`改用${chat.cond.budget.mode === 'per_person' ? '總預算' : '每人預算'}計算`}>
              <WalletCards size={15} aria-hidden="true" /><span className="lbl">改用{chat.cond.budget.mode === 'per_person' ? '總預算' : '每人預算'}</span>
            </button>
          )}
          <button className="btn small ghost" aria-label="重新開始" onClick={() => setChat(send(chat, '重新開始', idx))}><RotateCcw size={15} aria-hidden="true" /><span className="lbl">重新開始</span></button>
        </div>
      </header>

      <div className="cond-strip" aria-label="目前條件">
        {conditionSummary(chat).map((t, i) => <span className="tag" key={i}>{t}</span>)}
      </div>

      <div className="chat-scroll" ref={scrollRef} role="log" aria-live="polite" aria-label="對話內容">
        {chat.msgs.map((m) => (
          <div key={m.id} data-mid={m.id} className={`msg ${m.from}`}>
            <span className={`avatar ${m.from}`} aria-hidden="true">{m.from === 'bot' ? <Bot size={16} /> : <User size={16} />}</span>
            <div className={`bubble${m.cards ? ' wide' : ''}`}>
              <span className="who">{m.from === 'bot' ? ASSISTANT_NAME : '你'}</span>
              <p>{m.text}</p>
              {m.note && <p className="note">{m.note}</p>}
              {m.cards && <div className="dish-list">{m.cards.map((c, i) => <DishCard key={c.c.item.id} card={c} rank={i + 1} />)}</div>}
            </div>
          </div>
        ))}
      </div>

      <div className="chat-dock">
        {chips && (
          <div className="quick" role="group" aria-label="快捷選項">
            {chips.map((c) => (
              <button key={c.label} className={`chip${c.action === 'reroll' ? ' primary' : ''}`} onClick={() => pick(c)} disabled={busy}>{c.label}</button>
            ))}
          </div>
        )}
        <form className="chat-input" onSubmit={submit}>
          <textarea ref={areaRef} rows={1} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={onKey} placeholder={busy ? '解析中…' : '例如：4 人總預算 600，想吃日式'} aria-label="輸入訊息" />
          <button className="btn primary send" type="submit" disabled={!text.trim() || busy} aria-label="送出"><SendHorizontal size={18} aria-hidden="true" /></button>
        </form>
        <p className="dock-note"><span className="kbd-hint">Enter 送出・Shift+Enter 換行｜</span>價格與營業狀態僅依已確認資料判斷，不保證飲食安全，過敏請向店家確認。{aiOn && '　AI 已啟用：請勿輸入個人資料；輸入內容可能被 Google 用於改善產品，並可能由人員審閱。'}</p>
      </div>
    </div>
  )
}
