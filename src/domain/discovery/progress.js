import { STAGE_LABEL, liveDrafting } from './stages.js'
import { stageReadiness } from './model.js'
import { startMessage } from './implementation.js'

// What Claude is doing right now, as one short line and how far along it is: the canvas's
// progress strip. Derived from state that already exists (the discovery's drafting mark, the
// chat, the execution plan), so it is live without anything new being stored.
//   progressStatus({ discovery, threads, execution, now }) → null (idle) |
//     { phase: implementing | starting | drafting | updating, text, done?, total? }
// done / total are there when the progress is known; without them the bar just moves.

const BOARD_ANSWERS = 'I answered on the board:'

// Every chat message, oldest first.
const chatMessages = (threads = []) => threads.filter((t) => t.view === 'chat').flatMap((t) => t.messages || []).sort((a, b) => (a.at > b.at ? 1 : -1))

// The last chat message when it is the user's and Claude hasn't answered since, else null.
export function pendingMessage(threads) {
  const last = chatMessages(threads).at(-1)
  return last?.author === 'user' ? last : null
}

// The drafting mark while it is live and Claude hasn't replied in the chat since its last write.
export function activeDrafting(discovery, threads = [], now = Date.now()) {
  const d = liveDrafting(discovery, now)
  if (!d) return null
  const replied = threads.some((t) => t.view === 'chat' && (t.messages || []).some((m) => m.author === 'claude' && m.at > (d.touched || d.since)))
  return replied ? null : d
}

// How many of a stage's sections are written: { done, total } (total 0: not countable yet).
export function sectionProgress(d, stage) {
  const left = (stageReadiness(d, stage).missing || []).length
  if (stage === 'requirements') {
    const parts = [!!d.goal?.trim(), d.actors.length > 0, d.requirements.length > 0, d.nfr.confirmed.length + d.nfr.custom.length > 0 || Object.values(d.nfr.scale || {}).some(Boolean), d.constraints.length + d.outOfScope.length > 0, d.assumptions.length + d.appDecisions.length > 0]
    return { done: parts.filter(Boolean).length, total: parts.length }
  }
  if (stage === 'api') {
    const must = d.requirements.filter((r) => r.kind !== 'non-functional' && r.priority === 'must').length
    const total = Math.max(must, 1)
    return { done: Math.max(0, total - left), total }
  }
  if (stage === 'data') return { done: (d.entities.length > 0) + (d.relations.length > 0), total: 2 }
  if (stage === 'design') {
    const persons = d.actors.filter((a) => a.kind === 'person').length
    const must = d.requirements.filter((r) => r.kind !== 'non-functional' && r.priority === 'must').length
    const total = 3 + persons + must // architecture, decisions, risks, a journey per person, a flow per must feature
    return { done: Math.max(0, total - left), total }
  }
  if (stage === 'screens') return { done: d.screens.filter((s) => s.mockup.trim()).length, total: d.screens.length }
  return { done: 0, total: 0 }
}

const noun = { requirements: 'sections', api: 'sections', data: 'sections', design: 'sections', screens: 'screens' }

export function progressStatus({ discovery, threads = [], execution, now = Date.now() } = {}) {
  // Implementing: an execution plan with tasks in progress.
  const tasks = execution?.tasks || []
  if (tasks.some((t) => t.status === 'in_progress')) {
    const done = tasks.filter((t) => t.status === 'done').length
    return { phase: 'implementing', text: `Implementing · ${done} of ${tasks.length} tasks`, done, total: tasks.length }
  }
  const pending = pendingMessage(threads)
  if (pending && (pending.text === startMessage(true) || pending.text === startMessage(false))) return { phase: 'starting', text: 'Starting implementation…' }
  if (discovery) {
    const drafting = activeDrafting(discovery, threads, now)
    if (drafting) {
      if (drafting.stage === 'flows') return { phase: 'drafting', text: 'Drafting the flows…' }
      const label = `Drafting ${STAGE_LABEL[drafting.stage]}`
      const { done, total } = sectionProgress(discovery, drafting.stage)
      return total ? { phase: 'drafting', text: `${label} · ${done} of ${total} ${noun[drafting.stage]}`, done, total } : { phase: 'drafting', text: `${label}…` }
    }
  }
  if (pending?.text.startsWith(BOARD_ANSWERS)) return { phase: 'updating', text: 'Updating from your answers…' }
  return null
}
