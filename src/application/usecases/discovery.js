import { answerNfr, answerQuestion, decideAssumption, discoveryReadiness, mergeDiscovery, normalizeDiscovery, validateDiscovery } from '../../domain/discovery/model.js'
import { STAGES, STAGE_LABEL, approveStage, coreApproved, holdsImplementation, reopenStage, requestScreens, restage, liveDrafting, startDrafting, DRAFTING_STAGES } from '../../domain/discovery/stages.js'

// A drafting mark Claude never cleared lapses here (and on the board) once untouched for a while.
const load = ({ repo }, now = Date.now()) => {
  const d = normalizeDiscovery(repo.readDoc('discovery', {}))
  if (!liveDrafting(d, now)) d.drafting = null
  return d
}

const NEXT_STAGE = { requirements: 'api', api: 'data', data: 'design' }

// What Claude does next, from the stages' states and the project's auto mode.
function next(ready, auto) {
  const review = STAGES.filter((s) => ready.stages[s].state === 'review')
  const reviewNote = review.length ? ` Flagged for review (something they are built from changed): ${review.map((s) => STAGE_LABEL[s]).join(', ')}; check them, update them with op write if needed and ask the user to approve them again.` : ''
  if (ready.approved) {
    const sc = ready.stages.screens.state
    const order = ready.screensOrder
    const screens =
      sc === 'off'
        ? ' Draft screens only if the user asks; then ask whether to start the backend first or the screens first, and pass their choice as order in op screens.'
        : sc === 'approved'
          ? ' The screens are approved: once the user has started implementation (Start implementation on the sidebar), build the web pages from their mockups (see the discovery guide).'
          : !ready.screensDrafters
            ? ' Ask the user who drafts the screens (sub-agents on Haiku reviewed by Sonnet, on Sonnet reviewed by Opus, or you) and pass it as drafters in op screen_agents.'
            : ready.screensDrafters !== 'self' && ready.stages.screens.missing.some((m) => m.startsWith('a mockup'))
              ? ` Draft the missing mockups with sub-agents: op screen_agents (${ready.screensDrafters}).${order === 'screens-first' ? ' Do not scaffold or implement anything until the user approves the screens.' : ' The user chose the backend first: do not implement anything yet. Once they press Start implementation on the sidebar, build the backend while the screens are settled.'}`
              : order === 'screens-first'
            ? ` The user chose screens first: draft and settle the screens (${ready.stages.screens.missing.join(', ') || 'awaiting their approval'}); do not scaffold or implement anything until they approve them.`
            : ' The user chose the backend first: draft the screens, but do not implement anything until they press Start implementation on the sidebar; then build the backend while the screens are settled, and the web pages only after the screens are approved.'
    return `Discovery approved.${reviewNote} Read codeflow_guide("planning") and draft the flows from it.${auto ? ' Auto mode is on: after the self-review, approve the flows yourself and go on to scaffold and implement without waiting for a review.' : ' Then wait for the user to review them on the canvas.'}${screens}`
  }
  const label = STAGE_LABEL[ready.stage]
  if (ready.missing.length) return `Stage ${label}: fill the gaps (${ready.missing.join(', ')}) with op write, sending only this stage's fields, or ask about them as questions.${reviewNote}`
  if (ready.open.length || ready.openAssumptions.length)
    return `Stage ${label}: ask the user what is still open in one chat message (they can also answer on the board) and record chat answers with op answer / assume / nfr. Do not draft the next stage yet.${reviewNote}`
  const after = NEXT_STAGE[ready.stage]
  return `Stage ${label} is ready. Ask the user to approve it (Approve on its column, or op approve with stage "${ready.stage}" when they approve in chat).${after ? ` Draft ${STAGE_LABEL[after]} only after that.` : ''}${reviewNote}`
}

// Estimates as their working (or what they still need).
const working = (e) => (e.open ? { open: e.open } : e.working)

const report = (ctx, discovery) => {
  const ready = discoveryReadiness(discovery)
  const auto = !!ctx.repo.readProject().auto
  return {
    status: discovery.status,
    stage: ready.stage,
    stages: Object.fromEntries(STAGES.map((s) => [s, ready.stages[s].state])),
    missing: ready.missing,
    open: ready.open,
    openQuestions: ready.openQuestions,
    openAssumptions: ready.openAssumptions,
    openDecisions: ready.openDecisions,
    problems: validateDiscovery(discovery),
    estimates: { requestRate: working(ready.estimates.requestRate), storage: working(ready.estimates.storage) },
    auto,
    next: next(ready, auto),
  }
}

const save = (ctx, discovery) => {
  ctx.repo.writeDoc('discovery', discovery)
  return { ok: true, ...report(ctx, discovery) }
}

// A change on the user's behalf (an answer or approval given in chat): stages it touches lose
// their approval, exactly as an edit on the board does.
function change(ctx, fn) {
  const prev = load(ctx)
  const next = structuredClone(prev)
  fn(next)
  restage(prev, next)
  next.status = coreApproved(next) ? 'approved' : 'draft'
  return save(ctx, next)
}

// The discovery and what it still needs.
export function readDiscovery(ctx) {
  const discovery = load(ctx)
  return { discovery, ...report(ctx, discovery) }
}

// Claude's draft of one or more stages. Keeps the user's answers and decisions. partial: one
// piece of a stage (lists merge by id, an open question left out stays, drafting goes on);
// drafting: the stage Claude starts drafting, or 'done'.
export function writeDiscovery(ctx, incoming, { partial = false, drafting, now = Date.now() } = {}) {
  return save(ctx, mergeDiscovery(load(ctx, now), incoming, { partial, drafting, now }))
}

// Claude marks the start of drafting a stage (the board shows placeholders for what isn't
// written yet), or its end (no stage).
export function markDrafting(ctx, { stage, now = Date.now() } = {}) {
  const d = load(ctx, now)
  if (!stage || stage === 'done') d.drafting = null
  else {
    if (!DRAFTING_STAGES.includes(stage)) throw new Error(`stage must be one of ${DRAFTING_STAGES.join(', ')}`)
    startDrafting(d, stage, new Date(now).toISOString())
  }
  return save(ctx, d)
}

// Record answers the user gave in chat.
export function answerDiscovery(ctx, { questionId, answer }) {
  if (typeof answer !== 'string') throw new Error('answer needs text (an empty string clears the answer)')
  return change(ctx, (d) => answerQuestion(d, questionId, answer.trim()))
}

export function decideDiscoveryAssumption(ctx, { assumptionId, status, note }) {
  return change(ctx, (d) => decideAssumption(d, assumptionId, status, note))
}

export function answerDiscoveryNfr(ctx, { key, value }) {
  if (value === undefined) throw new Error('nfr needs value')
  return change(ctx, (d) => answerNfr(d, key, value))
}

// The user approved a stage in chat (the current one when none is named). Open points are
// reported, not blocking: it is the user's call.
export function approveDiscovery(ctx, { stage } = {}) {
  const d = load(ctx)
  approveStage(d, stage || discoveryReadiness(d).stage || 'design')
  d.status = coreApproved(d) ? 'approved' : 'draft'
  return save(ctx, d)
}

export function reopenDiscovery(ctx, { stage }) {
  const d = load(ctx)
  reopenStage(d, stage)
  d.status = 'draft'
  return save(ctx, d)
}

// The user asked for screens and chose the order: the Screens stage opens (once the API is
// approved).
export function startScreens(ctx, { order, drafters }) {
  const d = load(ctx)
  requestScreens(d, order, drafters)
  return save(ctx, d)
}

// Bring the Discovery view to the front on the canvas (it is always in the activity bar).
export function revealDiscovery(ctx) {
  const discovery = load(ctx)
  discovery.visible = true
  ctx.repo.writeDoc('discovery', discovery)
  return { ok: true }
}
