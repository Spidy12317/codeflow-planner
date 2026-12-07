import { useEffect, useRef, useState } from 'react'
import { Composer } from './Threads.jsx'
import { tip } from './tooltip.jsx'
import { Markdown } from './markdown.jsx'
import { Icon } from './shell.jsx'
import { AgentName, agentName, linkLabel, useLink, who } from './agent.js'

// Chat with the agent session that owns this canvas (Claude, Codex, Cursor…): a side bar on the
// right, next to every view. Messages are canvas threads (view "chat"). Where the agent can be
// woken (Claude Code's plugin hook) each one reaches it like a message typed in its terminal;
// elsewhere the panel says to tell the agent to "check the canvas". The agent answers here.

const chatMessages = (threads) =>
  threads
    .filter((t) => t.view === 'chat')
    .flatMap((t) => t.messages)
    .sort((a, b) => a.at.localeCompare(b.at))

// Shown while your last message waits for the agent: bouncing dots and how long it's been.
// Sending (the agent is idle, the message is on its way to wake it) → thinking (it is working)
// → still working (a long task). Not linked: waiting until you tell it to check the canvas.
// since: when you sent it.
const LONG_MS = 2 * 60 * 1000
export function Thinking({ since, link, compact = false }) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])
  const ms = Math.max(0, now - new Date(since).getTime())
  const clock = `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`
  const label = !link.linked
    ? `Waiting · tell ${agentName(link)} "check the canvas"`
    : link.listening
      ? `Sending to ${agentName(link)}…`
      : ms > LONG_MS
        ? 'Still working'
        : `${AgentName(link)} is thinking`
  return (
    <div className={`thinking ${compact ? 'compact' : ''}`} role="status" aria-live="polite" aria-label={label}>
      <span className="thinking-dots" aria-hidden="true">
        <i />
        <i />
        <i />
      </span>
      <span className="thinking-label">
        {label}
        {!link.listening && <span className="thinking-clock"> · {clock}</span>}
      </span>
    </div>
  )
}

function time(iso) {
  return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

export function ChatPanel({ threads, onSend, connection, onClose }) {
  const link = useLink()
  const end = useRef(null)
  const messages = chatMessages(threads)
  const latest = threads.filter((t) => t.view === 'chat').at(-1)
  const [tone, label, desc] = linkLabel(connection, link)
  const name = link.agent || 'your agent'
  // your last message, while the agent hasn't answered it
  const waiting = messages.at(-1)?.author === 'user' ? messages.at(-1) : null

  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' })
  }, [messages.length, !!waiting])

  return (
    <aside className="chat-side" aria-label={`Chat with ${name}`}>
      <header className="chat-head">
        <div className="chat-head-text">
          <span className="chat-title">Chat with {name}</span>
          <span className="chat-state" {...tip(label, { desc, side: 'bottom' })}>
            <span className={`chat-dot cd-${tone}`} />
            {label}
          </span>
        </div>
        <button className="ins-close chat-collapse" onClick={onClose} aria-label="Hide chat" {...tip('Hide chat', { keys: '⌥⌘B', side: 'bottom' })}>
          <Icon name="panel-right" size={17} />
        </button>
      </header>
      <div className="chat-body">
        {!messages.length && (
          <div className="chat-empty">
            <div className="chat-empty-title">Talk to {name} here</div>
            <p>Describe what you want to build or change. {AgentName(link)} works on it in this session and answers in this panel.</p>
            {!link.linked && <p>{AgentName(link)} can't see this chat by itself: after you send a message, tell it "check the canvas" where you talk to it.</p>}
          </div>
        )}
        {messages.map((m) => (
          <div key={m.id} className={`msg from-${m.author}`}>
            <div className="msg-meta">
              <span className="msg-who">{who(m.author, link)}</span>
              <span className="msg-at">{time(m.at)}</span>
            </div>
            <div className="msg-text">{m.author === 'claude' ? <Markdown text={m.text} /> : m.text}</div>
          </div>
        ))}
        {waiting && (connection === 'ended' ? <div className="chat-ended">The session ended before {agentName(link)} replied. Open Codeflow again from your agent to continue.</div> : <Thinking since={waiting.at} link={link} />)}
        <div ref={end} />
      </div>
      <div className="chat-foot">
        <Composer id="chat-composer" rows={3} enterSends autoFocus placeholder={`Message ${name}…`} onSend={(text) => onSend({ text, view: 'chat', ...(latest && { threadId: latest.id }) })} />
      </div>
    </aside>
  )
}

// Status bar button that opens and closes the chat; shows the link and unread replies.
export function ChatToggle({ open, onToggle, threads, connection }) {
  const link = useLink()
  const [tone, label, desc] = linkLabel(connection, link)
  const unread = !open && chatMessages(threads).at(-1)?.author === 'claude'
  return (
    <button className={`sb-item sb-btn sb-chat ${open ? 'on' : ''}`} onClick={onToggle} aria-pressed={open} {...tip(open ? 'Hide chat' : 'Show chat', { keys: '⌥⌘B', desc: `${label}\n${desc}`, side: 'top' })}>
      <span className={`chat-dot cd-${tone}`} />
      Chat
      <Icon name="panel-right" size={15} />
      {unread && <span className="chat-unread" aria-label={`New reply from ${link.agent || 'the agent'}`} />}
    </button>
  )
}
