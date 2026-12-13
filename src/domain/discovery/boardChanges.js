// What the user settled on the board, as one message for Claude. Board edits are diffed
// (settledChanges), collected for a short quiet window (createBatcher) and sent as a single
// chat message (changesMessage). Only the board feeds this: Claude's own MCP writes never go
// through it, so they don't notify.
import { NFR_KEYS, nfrTitle } from './nfr.js'

export const BATCH_MS = 4000 // quiet time after the last edit before the message goes out

const BUILT_IN = NFR_KEYS.filter((k) => k !== 'security' && k !== 'latency')
const show = (v) => (v && typeof v === 'object' ? Object.entries(v).map(([k, x]) => `${k}: ${Array.isArray(x) ? x.join(', ') : x}`).join('; ') : String(v))
const sig = (v) => JSON.stringify(v ?? null)

// → [{ key, label, from, to }] for every question, assumption, security line, built-in NFR
// tile and custom tile whose settled state differs between two discoveries.
export function settledChanges(prev, next) {
  const out = []
  const add = (key, label, from, to) => sig(from) !== sig(to) && out.push({ key, label, from, to })

  for (const q of next.questions) {
    const was = prev.questions.find((x) => x.id === q.id)?.answer
    add(q.id, `Q ${q.id} '${q.text}' → ${q.answer ? `'${q.answer}'` : 'answer cleared'}`, was || null, q.answer || null)
  }
  const verdict = (kind, x, was) => {
    const status = x.status === 'open' ? 'reopened' : x.status === 'confirmed' ? 'Confirmed' : 'Rejected'
    add(x.id, `${status} ${kind} ${x.id} '${x.text || x.title}'${x.note ? ` (${x.note})` : ''}`, was && `${was.status}|${was.note || ''}`, `${x.status}|${x.note || ''}`)
  }
  for (const a of next.assumptions) verdict('assumption', a, prev.assumptions.find((x) => x.id === a.id))
  // The decision log: answered questions are already reported as their answer; the user's own
  // entries (added or removed) and their verdicts on Claude's proposals are reported here.
  const log = (d) => (d.appDecisions || []).filter((x) => x.source !== 'question')
  for (const x of log(next)) {
    const was = log(prev).find((y) => y.id === x.id)
    if (x.source === 'user') {
      if (!was) add(x.id, `Added decision ${x.id} '${x.title}${x.choice && x.choice !== x.title ? ` → ${x.choice}` : ''}'`, null, x.title)
    } else verdict('decision', { ...x, text: `${x.title} → ${x.choice}` }, was)
  }
  for (const x of log(prev)) if (x.source === 'user' && !log(next).some((y) => y.id === x.id)) add(x.id, `Removed decision ${x.id} '${x.title}'`, x.title, null)
  for (const s of next.nfr.security) verdict('security line', s, prev.nfr.security.find((x) => x.id === s.id))
  for (const c of next.nfr.custom) {
    const was = prev.nfr.custom.find((x) => x.id === c.id)
    const state = (x) => x && `${x.status}|${x.answer || ''}`
    if (state(was) === state(c)) continue
    const answer = c.answer ? ` → '${c.answer}'` : ''
    const status = c.status === 'rejected' ? 'Rejected (not relevant)' : c.status === 'confirmed' ? 'Confirmed' : 'Reopened'
    out.push({ key: c.id, label: `${status} custom tile ${c.id} '${c.title}'${answer}`, from: state(was), to: state(c) })
  }
  for (const key of BUILT_IN) {
    const was = { v: prev.nfr[key], c: prev.nfr.confirmed.includes(key) }
    const now = { v: next.nfr[key], c: next.nfr.confirmed.includes(key) }
    if (sig(was) === sig(now)) continue
    const value = now.v == null || sig(now.v) === '{}' ? 'not set' : show(now.v)
    out.push({ key: `nfr:${key}`, label: `${nfrTitle(next, key)} (nfr ${key}) → ${value}${now.c ? ' [confirmed]' : ' [not confirmed]'}`, from: sig(was), to: sig(now) })
  }
  // Latency is per requirement.
  for (const r of next.requirements) {
    const was = prev.requirements.find((x) => x.id === r.id)?.latencyMs
    add(`lat:${r.id}`, `Latency of requirement ${r.id} '${r.text}' → ${r.latencyMs ? `${r.latencyMs} ms` : 'cleared'}`, was || null, r.latencyMs || null)
  }
  return out
}

export function changesMessage(changes) {
  const lines = changes.map((c) => `• ${c.label}`).join('\n')
  return `I answered on the board:\n${lines}\nUpdate what these affect.`
}

// Collects changes and calls send(text) once, `delay` ms after the last add. Later edits of the
// same item replace earlier ones (keeping the original value); one that ends up where it
// started is dropped. flush() sends now (e.g. when the user leaves the board).
export function createBatcher({ send, delay = BATCH_MS, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let pending = new Map()
  let timer = null
  const flush = () => {
    if (timer != null) clearTimer(timer)
    timer = null
    const list = [...pending.values()]
    pending = new Map()
    if (list.length) send(changesMessage(list))
  }
  const add = (changes) => {
    if (!changes.length) return
    for (const c of changes) {
      const old = pending.get(c.key)
      if (old && sig(old.from) === sig(c.to)) pending.delete(c.key)
      else pending.set(c.key, old ? { ...c, from: old.from } : c)
    }
    if (timer != null) clearTimer(timer)
    timer = setTimer(flush, delay)
  }
  return { add, flush, size: () => pending.size }
}
