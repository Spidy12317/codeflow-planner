// One server-sent-events connection per page. The server pushes plan files changed outside
// the canvas (Claude via MCP, hand edits): event name = kind (tab | threads | project |
// classes | execution | diagram | discovery), data = the file's JSON. "link" says which agent owns
// the canvas and whether canvas messages can wake it. "bye" means the session ended.

const target = new EventTarget()
let source = null
let status = 'connecting'

function setStatus(s) {
  if (s === status) return
  status = s
  target.dispatchEvent(new CustomEvent('status', { detail: s }))
}

const KINDS = ['tab', 'threads', 'project', 'classes', 'execution', 'diagram', 'discovery']
// agent: display name or null; linked: messages can wake it; listening: it is waiting now.
let link = { agent: null, linked: false, listening: false }

function connect() {
  if (source) return
  source = new EventSource('/api/events')
  source.addEventListener('hello', (e) => {
    setStatus('live')
    try {
      setLink(JSON.parse(e.data))
    } catch {
      /* older server */
    }
  })
  source.addEventListener('link', (e) => setLink(JSON.parse(e.data)))
  source.addEventListener('bye', () => {
    source.close()
    setStatus('ended')
  })
  // The server is gone (session ended or crashed): EventSource retries; after a few failed
  // tries call it ended.
  let failures = 0
  source.onerror = () => {
    if (++failures >= 3 || source.readyState === EventSource.CLOSED) {
      source.close()
      setStatus('ended')
      setLink({ ...link, listening: false })
    }
  }
  source.onopen = () => (failures = 0)
  for (const kind of KINDS) {
    source.addEventListener(kind, (e) => {
      try {
        target.dispatchEvent(new CustomEvent(kind, { detail: JSON.parse(e.data) }))
      } catch {
        /* ignore malformed pushes */
      }
    })
  }
}

// subscribe('tab', fn) → unsubscribe
export function subscribe(kind, fn) {
  connect()
  const h = (e) => fn(e.detail)
  target.addEventListener(kind, h)
  return () => target.removeEventListener(kind, h)
}

function setLink(d) {
  const next = { agent: d.agent ?? link.agent ?? null, linked: !!(d.linked ?? d.listening), listening: !!d.listening }
  if (next.agent === link.agent && next.linked === link.linked && next.listening === link.listening) return
  link = next
  target.dispatchEvent(new CustomEvent('link', { detail: next }))
}

export const connectionStatus = () => status
export const linkStatus = () => link
