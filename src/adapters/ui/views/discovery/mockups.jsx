import { memo, useEffect, useRef, useState } from 'react'
import { tip } from '../../tooltip.jsx'
import { Thinking } from '../../Chat.jsx'
import { agentName, useLink } from '../../agent.js'
import { FIELD, useActions, useDiscovery, useFollowups, useHighlight } from './context.js'
import { ShortMessage } from './correction.jsx'

// Screens as HTML mockups: each screen's markup with the shared stylesheet, drawn in a
// sandboxed frame (no scripts run, nothing is submitted). On the board a card shows the top of
// the page scaled down; opened, it fills the canvas and links with data-screen="<id>" go to
// that screen, so a journey can be clicked through. A change asked for on a screen goes to
// Claude, who rewrites the mockup.

const PAGE_W = 1280 // the width mockups are drawn at
const PAGE_H = 800 // what a preview shows of the page
export const PREVIEW_W = 492

// Plain defaults under the mockup's own stylesheet, so a mockup without CSS still reads.
const BASE = 'html,body{margin:0}body{font:14px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif;color:#1f2430;background:#fff}*{box-sizing:border-box}'
const page = (mockup, css) => `<!doctype html><html><head><meta charset="utf-8"><style>${BASE}${css}</style></head><body>${mockup}</body></html>`

// The mockup in its frame. onScreen(id) makes data-screen links work; every other link and
// form is inert.
function MockupFrame({ mockup, css, onScreen, title, ...rest }) {
  const ref = useRef(null)
  useEffect(() => {
    const frame = ref.current
    if (!frame || !onScreen) return
    const wire = () => {
      const doc = frame.contentDocument
      if (!doc || doc.wired) return
      doc.wired = true
      doc.addEventListener('click', (e) => {
        const el = e.target.closest?.('a, button, [data-screen]')
        if (!el) return
        e.preventDefault()
        if (el.dataset.screen) onScreen(el.dataset.screen)
      })
      doc.addEventListener('submit', (e) => e.preventDefault())
      for (const el of doc.querySelectorAll('[data-screen]')) el.style.cursor = 'pointer'
    }
    frame.addEventListener('load', wire)
    if (frame.contentDocument?.readyState === 'complete' && frame.contentDocument.body?.childNodes.length) wire() // loaded before this ran
    return () => frame.removeEventListener('load', wire)
  }, [onScreen, mockup, css])
  // allow-same-origin without allow-scripts: no script in the mockup runs, and the board can
  // still catch its link clicks.
  return <iframe ref={ref} title={title} sandbox={onScreen ? 'allow-same-origin' : ''} srcDoc={page(mockup, css)} {...rest} />
}

const hoverable = (id, { ids, hover }) => ({ className: ids.has(id) ? 'hl' : ids.size ? 'dim' : '', onMouseEnter: () => hover(id), onMouseLeave: () => hover(null) })

// Ask Claude to change a screen; its replies and the thread stay under the card.
function ChangeRequest({ screen }) {
  const { ask } = useActions()
  const link = useLink()
  const thread = useFollowups()[screen.id]
  const msgs = thread?.messages || []
  const [text, setText] = useState('')
  const send = () => {
    if (!text.trim()) return
    ask(screen.id, thread?.id, `A change on screen ${screen.id} (${screen.name}): ${text.trim()}`)
    setText('')
  }
  return (
    <div className="bcorrection">
      {msgs.length > 0 && (
        <div className="bq-thread">
          {msgs.map((m) => (
            <ShortMessage key={m.id} m={m} />
          ))}
          {msgs.at(-1).author !== 'claude' && <Thinking compact since={msgs.at(-1).at} link={link} />}
        </div>
      )}
      <div className="bq-ask-row">
        <input className={`bnote-input ${FIELD}`} value={text} placeholder="What should change?" onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && send()} aria-label={`Change to ${screen.name}`} />
        <button className={`ins-add ${FIELD}`} onClick={send} disabled={!text.trim()} title={`${agentName(link)} rewrites the mockup`}>
          Ask for a change
        </button>
      </div>
    </div>
  )
}

export const ScreenNode = memo(function ScreenNode({ data: { item: s } }) {
  const { remove, openScreen } = useActions()
  const { discovery } = useDiscovery()
  const hl = useHighlight()
  const h = hoverable(s.id, hl)
  const api = new Map(discovery.apis.map((a) => [a.id, a]))
  const scale = (PREVIEW_W - 2) / PAGE_W
  return (
    <div {...h} className={`bnote bscreen ${h.className}`}>
      <div className="bnote-row">
        <span className="bnote-tag">Screen</span>
        {s.mockup && (
          <button className={`link-btn ${FIELD}`} onClick={() => openScreen(s.id)} {...tip('Open', { desc: 'See it full size and click through to the other screens', side: 'top' })}>
            Open ↗
          </button>
        )}
        <button className={`ins-x ${FIELD}`} aria-label="Remove screen" onClick={() => remove('screens', s.id)}>×</button>
      </div>
      <div className="bnote-title">{s.name}</div>
      <div className="bnote-sub">{s.purpose}</div>
      {s.mockup ? (
        <button className={`bmock ${FIELD}`} style={{ height: PAGE_H * scale }} onClick={() => openScreen(s.id)} aria-label={`Open ${s.name}`}>
          <MockupFrame mockup={s.mockup} css={discovery.mockupCss} title={s.name} tabIndex={-1} style={{ width: PAGE_W, height: PAGE_H, transform: `scale(${scale})` }} />
        </button>
      ) : (
        s.elements.length > 0 && (
          <div className="bwire">
            {s.elements.map((el) => (
              <div key={el} className="bwire-el">{el}</div>
            ))}
          </div>
        )
      )}
      {s.calls.length > 0 && (
        <div className="bserves">
          {s.calls.map((c) => (
            <span key={c} className="bserve mono">{api.get(c) ? `${api.get(c).method} ${api.get(c).path}` : c}</span>
          ))}
        </div>
      )}
      <ChangeRequest screen={s} />
    </div>
  )
})

// A screen full size over the board: the screens as tabs, clicking through with the mockup's
// own links. Esc closes.
export function MockupViewer({ screenId, onClose, onScreen }) {
  const { discovery } = useDiscovery()
  const screens = discovery.screens.filter((s) => s.mockup)
  const target = discovery.screens.find((x) => x.id === screenId)
  const s = target?.mockup ? target : null
  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <div className="mock-viewer" role="dialog" aria-label={`Screen: ${target?.name || screenId}`}>
      <div className="mock-bar">
        <div className="mock-tabs" role="tablist">
          {screens.map((x) => (
            <button key={x.id} role="tab" aria-selected={x.id === screenId} className={`mock-tab ${x.id === screenId ? 'on' : ''}`} onClick={() => onScreen(x.id)}>
              {x.name}
            </button>
          ))}
        </div>
        <span className="mock-hint">Click links and buttons to move between screens</span>
        <button className="ins-close" onClick={onClose} aria-label="Close" {...tip('Close', { keys: 'Esc', side: 'bottom' })}>
          ×
        </button>
      </div>
      {s ? (
        <MockupFrame key={s.id} className="mock-page" mockup={s.mockup} css={discovery.mockupCss} title={s.name} onScreen={onScreen} />
      ) : (
        <div className="mock-none">{target ? `"${target.name}" has no mockup yet.` : `There is no screen ${screenId}.`}</div>
      )}
    </div>
  )
}
