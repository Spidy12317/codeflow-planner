import { useEffect, useState } from 'react'
import { Markdown } from '../../markdown.jsx'
import { Thinking } from '../../Chat.jsx'
import { agentName, useLink, who } from '../../agent.js'
import { FIELD, useActions, useFollowups } from './context.js'

// A message in a small space: markdown, clamped to a few lines with "Show more".
export function ShortMessage({ m }) {
  const link = useLink()
  const [full, setFull] = useState(false)
  const long = m.text.length > 220 || m.text.split('\n').length > 4
  return (
    <div className={`bq-msg from-${m.author} ${long && !full ? 'clamped' : ''}`}>
      <b>{who(m.author, link)}</b>
      <Markdown text={m.text} />
      {long && (
        <button className={`link-btn ${FIELD}`} onClick={() => setFull(!full)}>
          {full ? 'Show less' : 'Show more'}
        </button>
      )}
    </div>
  )
}

// What's true instead of a rejected assumption (or security line), sent to Claude to check.
// Claude answers in the thread under it and, when the correction holds, rewrites the item to
// what's true and updates what it affects. kind names the item in the message.
export function Correction({ item, kind }) {
  const { decide, ask } = useActions()
  const thread = useFollowups()[item.id]
  const link = useLink()
  const msgs = thread?.messages || []
  const [text, setText] = useState(item.note || '')
  useEffect(() => setText(item.note || ''), [item.note])
  const sent = msgs.length > 0 && text.trim() === (item.note || '').trim()
  const send = () => {
    const note = text.trim()
    if (!note || sent) return
    decide(item.id, { note })
    ask(item.id, thread?.id, msgs.length ? `Changed what's true instead to: ${note}. Is that okay?` : `I rejected the ${kind} "${item.text}". What's true instead: ${note}. Is that okay?`)
  }
  return (
    <div className="bcorrection">
      {item.status === 'rejected' && (
        <div className="bq-ask-row">
          <input
            className={`bnote-input bas-note ${FIELD}`}
            value={text}
            placeholder="What's true instead?"
            onChange={(e) => setText(e.target.value)}
            onBlur={() => text.trim() !== (item.note || '') && decide(item.id, { note: text.trim() })}
            onKeyDown={(e) => e.key === 'Enter' && send()}
            aria-label={`Correction: ${item.text}`}
          />
          <button className={`ins-add ${FIELD}`} onClick={send} disabled={!text.trim() || sent} title={`${agentName(link)} checks it against the rest of the discovery`}>
            {msgs.length ? 'Send again' : `Send to ${agentName(link)}`}
          </button>
        </div>
      )}
      {msgs.length > 0 && (
        <div className="bq-thread">
          {msgs.map((m) => (
            <ShortMessage key={m.id} m={m} />
          ))}
          {msgs.at(-1).author !== 'claude' && <Thinking compact since={msgs.at(-1).at} link={link} />}
        </div>
      )}
    </div>
  )
}
