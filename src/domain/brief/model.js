import { uid } from '../plan/model.js'

// Brief: the brainstorm that comes before any flow. Claude drafts it from the user's idea;
// the user answers its questions, confirms or rejects its assumptions and approves it on the
// canvas (or in chat). Flows are drafted only from an approved brief.
//   { visible, status: draft|approved, title, goal,
//     actors: [{ id, name, desc? }],
//     requirements: [{ id, kind: functional|non-functional, text, priority: must|should|could }],
//     assumptions: [{ id, text, status: open|confirmed|rejected, note? }],
//     constraints: [{ id, text }], outOfScope: [{ id, text }],
//     questions: [{ id, text, why?, options?: [string], answer? }],
//     diagrams: [{ id, kind, style, title, lanes?, nodes: [{ id, label, type, lane?, desc? }],
//                  edges: [{ from, to, label?, reply? }] }],
//       kind = what it shows (overall | context | data | journey); style = how it is drawn:
//       flow (boxes and arrows), swimlane (one lane per actor or system; nodes carry lane),
//       sequence (UML: nodes are participants, edges are messages in order; reply = return)
//     positions: { frameId: { x, y } } }   where the user dragged frames on the board

export const BRIEF_STATUS = ['draft', 'approved']
export const REQ_KINDS = ['functional', 'non-functional']
export const PRIORITIES = ['must', 'should', 'could']
export const ASSUMPTION_STATUS = ['open', 'confirmed', 'rejected']
export const DIAGRAM_KINDS = ['overall', 'context', 'data', 'journey']
export const DIAGRAM_STYLES = ['flow', 'swimlane', 'sequence']
export const NODE_TYPES = ['actor', 'system', 'process', 'store', 'external', 'decision', 'start', 'end']

export const DIAGRAM_LABEL = { overall: 'Overall flow', context: 'System context', data: 'Data flow', journey: 'User journey' }

export const emptyBrief = (visible = false) => ({
  visible,
  status: 'draft',
  title: '',
  goal: '',
  actors: [],
  requirements: [],
  assumptions: [],
  constraints: [],
  outOfScope: [],
  questions: [],
  diagrams: [],
  positions: {},
})

const LISTS = { actors: 'u', requirements: 'r', assumptions: 'm', constraints: 'c', outOfScope: 'o', questions: 'q', diagrams: 'd' }

export function normalizeBrief(brief) {
  const b = { ...emptyBrief(), ...brief }
  for (const [list, prefix] of Object.entries(LISTS)) b[list] = (b[list] || []).map((it) => ({ ...it, id: it.id || uid(prefix) }))
  b.requirements = b.requirements.map((r) => ({ kind: 'functional', priority: 'must', ...r }))
  b.assumptions = b.assumptions.map((a) => ({ ...a, status: ASSUMPTION_STATUS.includes(a.status) ? a.status : 'open' }))
  b.diagrams = b.diagrams.map((d) => ({
    ...d,
    title: d.title || DIAGRAM_LABEL[d.kind] || 'Diagram',
    style: DIAGRAM_STYLES.includes(d.style) ? d.style : 'flow',
    nodes: (d.nodes || []).map((n) => ({ type: 'process', ...n, id: n.id || uid('n') })),
    edges: d.edges || [],
  }))
  if (!BRIEF_STATUS.includes(b.status)) b.status = 'draft'
  return b
}

const answered = (q) => !!q.answer?.trim()

// Claude rewrites the whole brief; the user's answers and assumption decisions survive it
// unless Claude sets them itself (e.g. an answer the user gave in chat). Any rewrite needs a
// new approval.
export function mergeBrief(current, incoming) {
  const cur = normalizeBrief(current || {})
  const next = normalizeBrief({ ...incoming, visible: incoming.visible ?? true, status: 'draft', positions: cur.positions })
  const q = new Map(cur.questions.map((x) => [x.id, x]))
  next.questions = next.questions.map((x) => (answered(x) || !q.get(x.id)?.answer ? x : { ...x, answer: q.get(x.id).answer }))
  const a = new Map(cur.assumptions.map((x) => [x.id, x]))
  next.assumptions = next.assumptions.map((x) => {
    const prev = a.get(x.id)
    if (!prev || x.status !== 'open') return x
    return { ...x, status: prev.status, ...(prev.note && !x.note && { note: prev.note }) }
  })
  return next
}

// Diagram labels are for non-technical readers. Something that reads like code: snake_case,
// camelCase, a file name, a call "()" or a path. The technical name belongs in the node's desc.
// (PascalCase is left alone: "DecisionClassifier" can't be told from "SharePoint".)
const CODE_LIKE = /\w_\w|\b[a-z]+[A-Z]|\.(py|js|ts|json|csv|yaml|yml|sql|md|txt|pdf|png)\b|\(\)|\/\w/
export const looksTechnical = (text = '') => CODE_LIKE.test(text)

// Problems in the brief itself: diagram edges to missing nodes, duplicate ids, labels that
// read like code.
export function validateBrief(brief) {
  const problems = []
  for (const d of brief.diagrams) {
    if (!DIAGRAM_KINDS.includes(d.kind)) problems.push(`Diagram "${d.title}" has unknown kind ${d.kind} (use ${DIAGRAM_KINDS.join(', ')})`)
    if (d.style === 'swimlane') for (const n of d.nodes) if (!n.lane) problems.push(`Swimlane diagram "${d.title}": node ${n.id} has no lane`)
    const ids = new Set()
    for (const n of d.nodes) {
      if (ids.has(n.id)) problems.push(`Diagram "${d.title}" has two nodes with id ${n.id}`)
      ids.add(n.id)
    }
    for (const e of d.edges) for (const end of [e.from, e.to]) if (!ids.has(end)) problems.push(`Diagram "${d.title}" has an arrow to unknown node ${end}`)
    const technical = [...d.nodes.map((n) => n.label), ...d.edges.map((e) => e.label), ...(d.lanes || [])].filter(looksTechnical)
    if (technical.length) problems.push(`Diagram "${d.title}" has labels that read like code (${technical.slice(0, 3).map((t) => `"${t}"`).join(', ')}${technical.length > 3 ? ', …' : ''}): use plain words and put the technical name in the node's desc`)
  }
  return problems
}

// What still stands between the brief and approval. Missing parts are gaps for Claude to
// fill; open questions and assumptions are the user's to settle.
export function briefReadiness(brief) {
  const missing = []
  if (!brief.goal?.trim()) missing.push('goal')
  if (!brief.actors.length) missing.push('actors')
  if (!brief.requirements.some((r) => r.priority === 'must')) missing.push('must-have requirements')
  for (const kind of DIAGRAM_KINDS) if (!brief.diagrams.some((d) => d.kind === kind && d.nodes.length)) missing.push(`${DIAGRAM_LABEL[kind].toLowerCase()} diagram`)
  const openQuestions = brief.questions.filter((q) => !answered(q))
  const openAssumptions = brief.assumptions.filter((a) => a.status === 'open')
  return {
    approved: brief.status === 'approved',
    missing,
    openQuestions: openQuestions.map((q) => ({ id: q.id, text: q.text })),
    openAssumptions: openAssumptions.map((a) => ({ id: a.id, text: a.text })),
    settled: !missing.length && !openQuestions.length && !openAssumptions.length,
  }
}

export function answerQuestion(brief, id, answer) {
  const q = brief.questions.find((x) => x.id === id)
  if (!q) throw new Error(`No question ${id}`)
  q.answer = answer
  return q
}

export function decideAssumption(brief, id, status, note) {
  if (!ASSUMPTION_STATUS.includes(status)) throw new Error(`status must be one of ${ASSUMPTION_STATUS.join(', ')}`)
  const a = brief.assumptions.find((x) => x.id === id)
  if (!a) throw new Error(`No assumption ${id}`)
  a.status = status
  if (note !== undefined) a.note = note
  return a
}
