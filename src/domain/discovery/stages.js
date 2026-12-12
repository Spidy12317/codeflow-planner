// Discovery runs as a chain of system-design stages, each approved by the user before the next
// one is drafted:
//   requirements → api → data → design            (screens: only when the user asks, after api)
// Each stage owns some fields of the discovery. Changing a stage's fields takes its approval
// away; a later stage approved before an earlier one changed is flagged for review.
//   stages: { [stage]: { changed: rev, approved: rev | null } }, rev: counter of changes
//   screens also carries requested: true once the user asked for screens, and order: which
//   comes first, chosen by the user then (SCREEN_ORDERS).
//   drafting: { stage, since } after the user approved a stage on the board (or asked for
//   screens): Claude is drafting that stage (or 'flows' after the last one). It clears when
//   Claude writes that stage; the board also stops showing it once Claude replies in chat.

export const STAGES = ['requirements', 'api', 'data', 'design', 'screens']
export const CORE_STAGES = ['requirements', 'api', 'data', 'design']

export const STAGE_LABEL = { requirements: 'Requirements', api: 'API', data: 'Data model', design: 'High-level design', screens: 'Screens' }

export const STAGE_FIELDS = {
  requirements: ['title', 'goal', 'actors', 'requirements', 'nfr', 'constraints', 'outOfScope'],
  api: ['apis'],
  data: ['entities', 'relations'],
  design: ['diagrams', 'decisions', 'risks'],
  screens: ['screens', 'mockupCss'],
}

// When the user asks for screens they choose the order:
//   backend-first   implement the backend now, design the screens alongside; the web pages
//                   are built once the screens are approved
//   screens-first   design the screens first; nothing is implemented until they are approved
export const SCREEN_ORDERS = ['backend-first', 'screens-first']

// Who drafts the screens, also chosen by the user: one sub-agent per screen on a low or medium
// model, reviewed together by a model one tier up; or Claude itself.
export const SCREEN_DRAFTERS = {
  low: { agent: 'haiku', reviewer: 'sonnet', label: 'Haiku drafts, Sonnet reviews' },
  medium: { agent: 'sonnet', reviewer: 'opus', label: 'Sonnet drafts, Opus reviews' },
  self: { label: 'Claude drafts them itself' },
}

// What Claude drafts after each stage is approved.
export const NEXT = { requirements: 'api', api: 'data', data: 'design', design: 'flows' }

// The stage that must be approved before this one can be drafted.
export const GATE = { api: 'requirements', data: 'api', design: 'data', screens: 'api' }

// Everything a stage is built from (a change there flags it for review).
export const UPSTREAM = {
  requirements: [],
  api: ['requirements'],
  data: ['requirements', 'api'],
  design: ['requirements', 'api', 'data'],
  screens: ['requirements', 'api'],
}

const blank = () => ({ changed: 0, approved: null })

export function normalizeStages(stages, legacyApproved = false) {
  const out = {}
  for (const s of STAGES) out[s] = { ...blank(), ...(stages?.[s] || {}) }
  // A discovery approved before it had stages: its core stages count as approved.
  if (!stages && legacyApproved) for (const s of CORE_STAGES) out[s].approved = 0
  return out
}

const isApproved = (st) => st.approved !== null && st.approved >= st.changed

// What the stage is doing now:
//   off       screens the user hasn't asked for
//   locked    the stage before it isn't approved yet (and this one never was)
//   approved  approved, and nothing it is built from changed since
//   review    approved, but something it is built from changed since (or is being reworked)
//   draft     open for drafting and review
export function stageState(d, stage) {
  const st = d.stages[stage]
  if (stage === 'screens' && !st.requested) return 'off'
  if (!canDraft(d, stage)) return isApproved(st) ? 'review' : 'locked'
  if (!isApproved(st)) return 'draft'
  return UPSTREAM[stage].some((u) => d.stages[u].changed > st.approved) ? 'review' : 'approved'
}

// Whether the stage may be drafted or changed: the stage before it is approved.
export function canDraft(d, stage) {
  if (stage === 'screens' && !d.stages.screens.requested) return false
  const gate = GATE[stage]
  return !gate || isApproved(d.stages[gate])
}

export const stageStates = (d) => Object.fromEntries(STAGES.map((s) => [s, stageState(d, s)]))

// The whole discovery is approved once every core stage is (screens are optional).
export const coreApproved = (d) => CORE_STAGES.every((s) => stageState(d, s) === 'approved')

// The first core stage still needing work, or null when all are approved.
export const currentStage = (d) => CORE_STAGES.find((s) => stageState(d, s) !== 'approved') ?? null

const same = (a, b, fields) => fields.every((f) => JSON.stringify(a?.[f] ?? null) === JSON.stringify(b?.[f] ?? null))

// Stages whose fields differ between two versions.
export const changedStages = (prev, next) => STAGES.filter((s) => !same(prev, next, STAGE_FIELDS[s]))

// Record the change from prev to next on next: a new rev, and every changed stage loses its
// approval. Returns the changed stages.
export function restage(prev, next) {
  const changed = changedStages(prev, next)
  next.stages = normalizeStages(next.stages ?? prev.stages)
  next.rev = prev.rev || 0
  if (!changed.length) return changed
  next.rev++
  for (const s of changed) next.stages[s] = { ...next.stages[s], changed: next.rev, approved: null }
  return changed
}

// A stage can be approved once the stage before it is approved and up to date.
export const canApprove = (d, stage) => !GATE[stage] || stageState(d, GATE[stage]) === 'approved'

export function approveStage(d, stage) {
  if (!STAGES.includes(stage)) throw new Error(`stage must be one of ${STAGES.join(', ')}`)
  if (stageState(d, stage) === 'off') throw new Error('Screens have not been started. Start them only when the user asks.')
  if (!canDraft(d, stage)) throw new Error(`${STAGE_LABEL[stage]} is locked until ${STAGE_LABEL[GATE[stage]]} is approved.`)
  if (!canApprove(d, stage)) throw new Error(`${STAGE_LABEL[GATE[stage]]} needs review first: something it is built from changed.`)
  d.stages[stage] = { ...d.stages[stage], approved: d.rev || 0 }
}

export function reopenStage(d, stage) {
  if (!STAGES.includes(stage)) throw new Error(`stage must be one of ${STAGES.join(', ')}`)
  d.stages[stage] = { ...d.stages[stage], approved: null }
  d.drafting = null
}

// The user approved a stage on the board: Claude drafts what comes next.
export function startDrafting(d, stage, since = new Date().toISOString()) {
  d.drafting = { stage, since }
}

export function requestScreens(d, order, drafters) {
  if (!SCREEN_ORDERS.includes(order)) throw new Error(`order must be one of ${SCREEN_ORDERS.join(', ')}: ask the user whether to start the backend first (screens alongside) or the screens first`)
  d.stages.screens = { ...d.stages.screens, requested: true, order }
  if (drafters !== undefined) chooseDrafters(d, drafters)
}

export function chooseDrafters(d, drafters) {
  if (!SCREEN_DRAFTERS[drafters]) throw new Error(`drafters must be one of ${Object.keys(SCREEN_DRAFTERS).join(', ')}: ask the user`)
  d.stages.screens = { ...d.stages.screens, drafters }
}

// Whether implementation waits for the screens: the user chose screens first and hasn't
// approved them yet.
export const holdsImplementation = (d) => d.stages.screens.requested && d.stages.screens.order === 'screens-first' && stageState(d, 'screens') !== 'approved'
