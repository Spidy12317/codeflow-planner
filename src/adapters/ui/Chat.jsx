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
// Each conversation is one thread: New chat starts another, and earlier ones can be reopened
// from the menu in the header (a message there carries on that conversation).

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

// A chat task the agent handed to a sub-agent: level, what it does, and where it is.
const TASK_LABEL = { queued: 'Queued', running: 'Working', done: 'Done', failed: 'Failed', stopped: 'Stopped' }
const LEVEL_DESC = { low: 'Small, mechanical task: the fastest model', medium: 'Ordinary task: a balanced model', high: 'Hard or broad task: the most capable model' }
const duration = (ms) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`
function TaskCard({ task }) {
  const live = task.status === 'running'
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (!live) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [live])
  const end = task.ended ? new Date(task.ended).getTime() : now
  const clock = task.status === 'queued' ? null : duration(Math.max(0, end - new Date(task.started).getTime()))
  return (
    <div className={`chat-task ct-${task.status}`} role="status" aria-label={`${TASK_LABEL[task.status]}: ${task.title}`}>
      <span className={`ct-level lv-${task.level}`} {...tip(`Level: ${task.level}`, { desc: LEVEL_DESC[task.level], side: 'top' })}>
        {task.level}
      </span>
      <span className="ct-title" title={task.title}>{task.title}</span>
      <span className="ct-state">
        {live && (
          <span className="thinking-dots" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
        )}
        {TASK_LABEL[task.status]}
        {clock && <span className="thinking-clock"> · {clock}</span>}
      </span>
    </div>
  )
}

function time(iso) {
  return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

// A conversation's name in the menu: its first message, and when it started.
function chatTitle(t) {
  const first = t.messages[0]
  const text = first?.text.replace(/\s+/g, ' ').trim() || 'Chat'
  return `${text.length > 42 ? `${text.slice(0, 41)}…` : text} · ${first ? new Date(first.at).toLocaleDateString([], { month: 'short', day: 'numeric' }) : ''}`
}

export function ChatPanel({ threads, onSend, connection, onClose }) {
  const link = useLink()
  const end = useRef(null)
  const chats = threads.filter((t) => t.view === 'chat')
  const [picked, setPicked] = useState(null) // the conversation shown; null = the latest
  // New chat: the panel stays empty until the first message has made its thread (startedAt is
  // how many conversations there were when it was pressed).
  const [startedAt, setStartedAt] = useState(null)
  const fresh = startedAt !== null && chats.length <= startedAt
  useEffect(() => {
    if (startedAt !== null && chats.length > startedAt) {
      setStartedAt(null)
      setPicked(null)
    }
  }, [chats.length, startedAt])
  const current = fresh ? null : chats.find((t) => t.id === picked) || chats.at(-1)
  const messages = current?.messages || []
  // Messages and the conversation's tasks, in time order (a task by when it was started).
  const timeline = [...messages.map((m) => ({ at: m.at, m })), ...(current?.tasks || []).map((k) => ({ at: k.started, k }))].sort((a, b) => a.at.localeCompare(b.at))
  const newChat = () => {
    setStartedAt(chats.length)
    setPicked(null)
  }
  const [tone, label, desc] = linkLabel(connection, link)
  const name = link.agent || 'your agent'
  // your last message, while the agent hasn't answered it
  const waiting = messages.at(-1)?.author === 'user' ? messages.at(-1) : null

  const taskKey = (current?.tasks || []).map((k) => k.status).join()
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' })
  }, [messages.length, !!waiting, taskKey])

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
        <div className="chat-actions">
          <button className="ins-close" onClick={newChat} disabled={fresh || !chats.length} aria-label="New chat" {...tip('New chat', { desc: `Start a new conversation with ${agentName(link)}. Earlier chats stay in the menu next to it.`, side: 'bottom' })}>
            <Icon name="new-chat" size={17} />
          </button>
          <button className="ins-close chat-collapse" onClick={onClose} aria-label="Hide chat" {...tip('Hide chat', { keys: '⌥⌘B', side: 'bottom' })}>
            <Icon name="panel-right" size={17} />
          </button>
        </div>
      </header>
      {(chats.length > 1 || (fresh && chats.length > 0)) && (
        <div className="chat-pick">
          <select
            value={fresh ? '' : current?.id}
            onChange={(e) => {
              setStartedAt(null)
              setPicked(e.target.value)
            }}
            aria-label="Conversation"
          >
            {fresh && <option value="">New chat</option>}
            {[...chats].reverse().map((t) => (
              <option key={t.id} value={t.id}>
                {chatTitle(t)}
              </option>
            ))}
          </select>
        </div>
      )}
      <div className="chat-body">
        {!messages.length && (
          <div className="chat-empty">
            <div className="chat-empty-title">{fresh ? 'New chat' : `Talk to ${name} here`}</div>
            <p>Describe what you want to build or change. {AgentName(link)} works on it in this session and answers in this panel.</p>
            {!link.linked && <p>{AgentName(link)} can't see this chat by itself: after you send a message, tell it "check the canvas" where you talk to it.</p>}
          </div>
        )}
        {timeline.map(({ m, k }) =>
          k ? (
            <TaskCard key={k.id} task={k} />
          ) : (
            <div key={m.id} className={`msg from-${m.author}`}>
              <div className="msg-meta">
                <span className="msg-who">{who(m.author, link)}</span>
                <span className="msg-at">{time(m.at)}</span>
              </div>
              <div className="msg-text">{m.author === 'claude' ? <Markdown text={m.text} /> : m.text}</div>
            </div>
          ),
        )}
        {waiting && (connection === 'ended' ? <div className="chat-ended">The session ended before {agentName(link)} replied. Open Codeflow again from your agent to continue.</div> : <Thinking since={waiting.at} link={link} />)}
        <div ref={end} />
      </div>
      <div className="chat-foot">
        <Composer id="chat-composer" rows={3} enterSends autoFocus placeholder={`Message ${name}… (start with low:, medium: or high: to pick the task level)`} onSend={(text) => onSend({ text, view: 'chat', ...(current && { threadId: current.id }) })} />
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
