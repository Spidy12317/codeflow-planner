// Canvas → session link. Messages the user writes on the canvas queue here; the session's
// watcher (the plugin's Stop hook, src/main/canvasWatch.js) long-polls for them and wakes
// Claude with their text. One watcher at a time: a newer one supersedes the older, so only
// one wakes Claude per message. Claude listing a thread's messages over MCP drops its queued
// messages, so it isn't woken for something it already read. (Replying doesn't: a message sent
// while Claude worked on the previous one is still unread.)

const HOLD_MS = 25000

// context(): extra fields sent with each delivery (the chat tasks already running).
export function createInbox({ onListening = () => {}, context = () => ({}) } = {}) {
  const queue = []
  let waiter = null // { id, res, timer }
  // A watcher has polled at least once: this agent can be woken (Claude Code's Stop hook).
  let seen = false
  // The watcher re-polls right after each answer; report "not listening" only if it stays away.
  let shown = false
  let notifyTimer = null
  const notify = () => {
    clearTimeout(notifyTimer)
    notifyTimer = setTimeout(() => {
      if (shown !== !!waiter) onListening((shown = !!waiter))
    }, waiter ? 0 : 3000)
  }

  const reply = (w, body) => {
    clearTimeout(w.timer)
    w.res.setHeader('Content-Type', 'application/json')
    w.res.end(JSON.stringify(body))
  }
  const deliver = () => {
    const messages = queue.splice(0)
    let extra = {}
    try {
      extra = context()
    } catch {
      /* deliver the messages without it */
    }
    return { messages, ...extra }
  }
  const release = (body) => {
    if (!waiter) return
    const w = waiter
    waiter = null
    reply(w, body)
    notify()
  }

  return {
    get listening() {
      return !!waiter
    },
    get seen() {
      return seen
    },

    // A user message: { threadId, view, folder, ref, text, first, level? } (first: it started its
    // thread; level: the user's "low:/medium:/high:" prefix).
    push(message) {
      queue.push(message)
      if (waiter) release(deliver())
    },

    // GET /inbox/wait?w=<watcher id>: messages now, or [] after HOLD_MS (the watcher asks again).
    wait(req, res, id) {
      seen = true
      if (waiter && waiter.id !== id) release({ superseded: true })
      else if (waiter) release({ messages: [] })
      if (queue.length) return reply({ res }, deliver())
      waiter = { id, res, timer: setTimeout(() => waiter?.res === res && release({ messages: [] }), HOLD_MS) }
      req.on('close', () => {
        if (waiter?.res !== res || res.writableEnded) return
        clearTimeout(waiter.timer)
        waiter = null
        notify()
      })
      notify()
    },

    // Claude handled these threads (or all of them) itself.
    drop(threadIds) {
      for (let i = queue.length - 1; i >= 0; i--) if (!threadIds || threadIds.includes(queue[i].threadId)) queue.splice(i, 1)
    },

    close() {
      clearTimeout(notifyTimer)
      release({ closed: true })
      clearTimeout(notifyTimer)
    },
  }
}
