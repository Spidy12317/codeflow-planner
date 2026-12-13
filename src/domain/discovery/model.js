import { uid } from '../plan/model.js'
import { DRAFTING_STAGES, STAGES, STAGE_LABEL, canDraft, coreApproved, currentStage, liveDrafting, normalizeStages, restage, stageStates, startDrafting } from './stages.js'
import { NFR_KEYS, NFR_TITLE, estimates, nfrTitle, normalizeNfr, openNfr } from './nfr.js'

// Discovery: the system design that comes before any flow, in stages the user approves one at
// a time (stages.js): requirements → API → data model → high-level design, and screens only
// when the user asks. Claude drafts each stage; the user reacts on the board (answers,
// confirms, edits) and approves it.
//   { visible, status: draft|approved (derived: every core stage approved), rev, stages,
//     title, goal (the problem statement), actors: [{ id, name, desc?, kind: person|system }],
//     requirements: [{ id, kind: functional|non-functional, text, priority: must|should|could, latencyMs? }],
//     nfr: the non-functional questions (nfr.js),
//     constraints: [{ id, text }], outOfScope: [{ id, text }],
//     apis: [{ id, method, path, summary, serves: [requirementId], auth?, request?, response? }],
//     entities: [{ id, name, desc?, store?, durability?: critical|lossy, fields: [{ name, type, key?: pk|fk, ref?: entityId }] }],
//     relations: [{ from, to, kind: 1-1|1-n|n-n, label? }],
//     diagrams: [{ id, kind, style, title, lanes?, nodes: [{ id, label, type, tech?, lane?, desc?, group?, usedBy? }],
//                  edges: [{ from, to, label?, reply? }], groups?: [{ id, label, kind, tech?, parent? }], actor?, covers? }],
//       kind = what it shows: architecture (the deployed pieces, from the clients in), context, overall (a
//       system flow: the system's steps for one feature, covers = its requirement ids), data,
//       journey (one actor reaching one goal, actor = that actor's id or name); style = how
//       it is drawn: flow (boxes and arrows), swimlane (one lane per actor or system; nodes
//       carry lane), sequence (UML: nodes are participants, edges are messages in order)
//       groups: deployment boundaries (a compose network, VPC, cluster, host, container) drawn
//       around the nodes whose group is theirs; a group can sit in another (parent).
//       usedBy (client nodes): who uses that client, actor names or ids.
//     decisions: [{ id, title, choice, options?: [string], why, drivenBy?: [string] }],
//     risks: [{ id, component, failure, mitigation, impact?: high|medium|low }],
//     screens: [{ id, name, purpose, calls: [apiId], elements: [string], mockup }],
//       mockup: the screen as an HTML fragment (no scripts, nothing loaded from outside); a
//       link or button with data-screen="<id>" goes to that screen. All mockups share
//     mockupCss: one stylesheet, the start of the real app's styles.
//     assumptions: [{ id, text, status: open|confirmed|rejected, note? }],
//     appDecisions: the application decision log, what the app does or is capable of (not the
//       technical choices of the design stage's decisions): [{ id, title, choice, why?, stage,
//       source: question|claude|user, questionId?, status: confirmed|open|rejected }]. Every
//       answered question lands here by itself (syncAnswerDecisions: confirmed, source question);
//       Claude's own defaults are open until the user confirms or rejects them.
//     questions: [{ id, text, why?, options?: [string], answer?, stage? }],   (stage: the stage it
//       concerns, requirements when missing; it shows in that stage's column)
//     drafting: { stage, since, touched } | null   what Claude is drafting (stages.js)
//     positions: { frameId: { x, y } },   where the user dragged frames on the board
//     positionsLayout }                   the board layout those positions were made on

export const DISCOVERY_STATUS = ['draft', 'approved']
export const REQ_KINDS = ['functional', 'non-functional']
export const PRIORITIES = ['must', 'should', 'could']
export const ASSUMPTION_STATUS = ['open', 'confirmed', 'rejected']
export const DECISION_SOURCES = ['question', 'claude', 'user']
export const DIAGRAM_KINDS = ['architecture', 'context', 'overall', 'data', 'journey']
export const DIAGRAM_STYLES = ['flow', 'swimlane', 'sequence']
// Architecture diagrams use the infrastructure kinds; system/process/store are the logical ones
// (still used by the other diagrams and by plans saved before the infrastructure kinds).
export const INFRA_NODE_TYPES = ['client', 'mobile', 'gateway', 'waf', 'cdn', 'service', 'worker', 'database', 'cache', 'queue', 'storage', 'volume']
export const NODE_TYPES = ['actor', 'system', 'process', 'store', 'queue', 'cache', 'external', 'decision', 'start', 'end', 'client', 'mobile', 'gateway', 'waf', 'cdn', 'service', 'worker', 'database', 'storage', 'volume']
// Deployment boundaries in an architecture diagram: network and cloud are drawn dashed.
export const GROUP_KINDS = ['network', 'host', 'container', 'cluster', 'cloud']
const CLIENT_TYPES = ['client', 'mobile']
export const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']
export const RELATION_KINDS = ['1-1', '1-n', 'n-n']
export const IMPACTS = ['high', 'medium', 'low']

export const ACTOR_KINDS = ['person', 'system']

export const DIAGRAM_LABEL = { architecture: 'Architecture', context: 'System context', overall: 'System flow', data: 'Data flow', journey: 'User journey' }

export const emptyDiscovery = (visible = false) => ({
  visible,
  status: 'draft',
  title: '',
  goal: '',
  actors: [],
  requirements: [],
  assumptions: [],
  appDecisions: [],
  constraints: [],
  outOfScope: [],
  questions: [],
  diagrams: [],
  positions: {},
})

const LISTS = { actors: 'u', requirements: 'r', assumptions: 'm', constraints: 'c', outOfScope: 'o', questions: 'q', appDecisions: 'z', diagrams: 'd', apis: 'a', entities: 'e', decisions: 'x', risks: 'k', screens: 's' }

// A decision in the log: source says where it came from (an answered question, Claude's own
// default, or the user adding it); the user's own and answered ones are confirmed by definition.
function normalizeAppDecision(x) {
  const source = DECISION_SOURCES.includes(x.source) ? x.source : x.questionId ? 'question' : 'claude'
  const status = source === 'claude' && ASSUMPTION_STATUS.includes(x.status) ? x.status : source === 'claude' ? 'open' : x.status === 'rejected' ? 'rejected' : 'confirmed'
  return { ...x, title: x.title || x.choice || '', choice: x.choice ?? '', stage: STAGES.includes(x.stage) ? x.stage : 'requirements', source, status }
}

// The log holds every answered question as a confirmed decision (id z-<question id>): answering
// creates it, changing the answer updates it, clearing the answer removes it. A question that
// was withdrawn after it was answered keeps its decision. Edits the board and the use cases
// make go through this, so the log is complete without Claude.
export const decisionIdOf = (questionId) => `z-${questionId}`
export function syncAnswerDecisions(d) {
  const log = (d.appDecisions || []).filter((x) => !(x.source === 'question' && x.questionId && d.questions.some((q) => q.id === x.questionId && !answered(q))))
  for (const q of d.questions.filter(answered)) {
    const prev = log.find((x) => x.questionId === q.id || x.id === decisionIdOf(q.id))
    const entry = { ...(prev || { id: decisionIdOf(q.id) }), title: q.text, choice: q.answer.trim(), stage: q.stage || 'requirements', source: 'question', questionId: q.id, status: 'confirmed' }
    if (q.why) entry.why = q.why
    else delete entry.why
    if (prev) log[log.indexOf(prev)] = entry
    else log.push(entry)
  }
  d.appDecisions = log
  return d
}

export function normalizeDiscovery(discovery) {
  const b = { ...emptyDiscovery(), ...discovery }
  for (const [list, prefix] of Object.entries(LISTS)) b[list] = (b[list] || []).map((it) => ({ ...it, id: it.id || uid(prefix) }))
  b.actors = b.actors.map((a) => ({ ...a, kind: ACTOR_KINDS.includes(a.kind) ? a.kind : 'person' }))
  b.requirements = b.requirements.map((r) => ({ kind: 'functional', priority: 'must', ...r }))
  b.assumptions = b.assumptions.map((a) => ({ ...a, status: ASSUMPTION_STATUS.includes(a.status) ? a.status : 'open' }))
  b.questions = b.questions.map((q) => (STAGES.includes(q.stage) ? q : { ...q, stage: 'requirements' }))
  b.appDecisions = b.appDecisions.map(normalizeAppDecision)
  syncAnswerDecisions(b)
  b.nfr = normalizeNfr(b.nfr, uid)
  b.apis = b.apis.map((a) => ({ ...a, method: HTTP_METHODS.includes(a.method?.toUpperCase()) ? a.method.toUpperCase() : 'GET', serves: a.serves || [] }))
  b.entities = b.entities.map((e) => ({ ...e, fields: e.fields || [] }))
  b.relations = (b.relations || []).map((r) => ({ ...r, kind: RELATION_KINDS.includes(r.kind) ? r.kind : '1-n' }))
  b.screens = b.screens.map((s) => ({ ...s, calls: s.calls || [], elements: s.elements || [], mockup: s.mockup || '' }))
  b.mockupCss = b.mockupCss || ''
  b.diagrams = b.diagrams.map((d) => ({
    ...d,
    title: d.title || DIAGRAM_LABEL[d.kind] || 'Diagram',
    style: DIAGRAM_STYLES.includes(d.style) ? d.style : 'flow',
    nodes: (d.nodes || []).map((n) => ({ type: 'process', ...n, id: n.id || uid('n'), ...(n.usedBy !== undefined && { usedBy: [].concat(n.usedBy).filter(Boolean) }) })),
    edges: d.edges || [],
    ...(d.groups && { groups: d.groups.map((g) => ({ ...g, id: g.id || uid('g'), label: g.label || g.id || 'Group', kind: GROUP_KINDS.includes(g.kind) ? g.kind : 'network' })) }),
    ...(d.kind === 'overall' && { covers: d.covers || [] }),
  }))
  b.stages = normalizeStages(discovery?.stages, discovery?.status === 'approved')
  b.drafting = b.drafting?.stage && b.drafting.since ? b.drafting : null
  b.rev = b.rev || 0
  b.status = coreApproved(b) ? 'approved' : 'draft'
  return b
}

const answered = (q) => !!q.answer?.trim()

// A list with the items sent merged in by key: an item sent replaces the one with its key (in
// place), new ones go on the end, the rest stay. Items without a key are new.
const relationKey = (r) => (r.from && r.to ? `${r.from}>${r.to}` : null)
function upsert(prevList, sentList, key) {
  const sentBy = new Map(sentList.filter((x) => key(x)).map((x) => [key(x), x]))
  const used = new Set()
  const merged = prevList.map((x) => {
    const k = key(x)
    if (!sentBy.has(k)) return x
    used.add(k)
    return sentBy.get(k)
  })
  return [...merged, ...sentList.filter((x) => !used.has(key(x)))]
}

const byId = (list) => new Map(list.map((x) => [x.id, x]))

// Keep the user's decisions on items Claude sends back undecided: answers, assumption and
// security decisions (with their notes).
function keepDecisions(prevList, nextList) {
  const prev = byId(prevList)
  return nextList.map((x) => {
    const p = prev.get(x.id)
    if (!p || x.status !== 'open') return x
    return { ...x, status: p.status, ...(p.note && !x.note && { note: p.note }) }
  })
}

// Custom non-functional tiles: Claude sends only new or changed ones, so tiles it leaves out
// stay. What the user settled is theirs: a confirmed tile keeps its answer, a rejected one
// stays rejected.
function mergeCustom(prevList, nextList) {
  const prev = byId(prevList)
  const sentIds = new Set(nextList.map((c) => c.id))
  const merged = nextList.map((c) => {
    const p = prev.get(c.id)
    if (!p || p.status === 'open') return c
    return p.status === 'confirmed' ? p : { ...c, status: 'rejected' }
  })
  return [...prevList.filter((c) => !sentIds.has(c.id)), ...merged]
}

// Claude's draft, merged into the current discovery. Only the parts Claude sends change, so a
// stage can be drafted without repeating the earlier ones. The user's answers and decisions
// survive unless Claude sets them itself (an answer the user gave in chat), and so do
// non-functional answers the user confirmed. Changing a stage takes its approval away and
// flags the stages built on it; a stage whose previous one isn't approved can't be changed.
//
// options.partial: a piece of a stage, written so its cards show up one by one. Every list
// (actors, apis, diagrams, questions…) is merged by id instead of replaced: an item sent
// replaces the one with its id, a new one is added, and the rest stay, so nothing written
// before needs resending and an open question left out is not withdrawn. It never ends
// drafting. options.drafting: a stage (or 'flows') Claude starts drafting, or 'done' to end it.
export function mergeDiscovery(current, incoming, { partial = false, drafting, now = Date.now() } = {}) {
  const cur = normalizeDiscovery(current || {})
  const sent = Object.fromEntries(Object.entries(incoming).filter(([, v]) => v !== undefined))
  if (partial) {
    for (const list of [...Object.keys(LISTS), 'relations']) if (sent[list]) sent[list] = upsert(cur[list] || [], sent[list], list === 'relations' ? relationKey : (x) => x.id)
    if (sent.nfr?.security) sent.nfr = { ...sent.nfr, security: upsert(cur.nfr.security, sent.nfr.security, (x) => x.id) }
  }
  if (sent.nfr) sent.nfr = { ...cur.nfr, ...sent.nfr } // only the tiles Claude sends change
  const next = normalizeDiscovery({ ...cur, ...sent, visible: incoming.visible ?? true, positions: cur.positions, stages: cur.stages, rev: cur.rev })
  const q = byId(cur.questions)
  next.questions = next.questions.map((x) => (answered(x) || !q.get(x.id)?.answer ? x : { ...x, answer: q.get(x.id).answer }))
  next.assumptions = keepDecisions(cur.assumptions, next.assumptions)
  next.appDecisions = keepDecisions(cur.appDecisions, next.appDecisions)
  // What the user settled stays on the board even when Claude leaves it out (it sends only new
  // or changed items): answered questions and decided assumptions. Open ones it leaves out are
  // withdrawn.
  const settled = (list, done) => {
    const sentIds = new Set(next[list].map((x) => x.id))
    next[list] = [...cur[list].filter((x) => done(x) && !sentIds.has(x.id)), ...next[list]]
  }
  if (sent.questions) settled('questions', answered)
  if (sent.assumptions) settled('assumptions', (a) => a.status !== 'open')
  if (sent.appDecisions) settled('appDecisions', (a) => a.status !== 'open')
  syncAnswerDecisions(next)
  next.nfr.security = keepDecisions(cur.nfr.security, next.nfr.security)
  next.nfr.custom = mergeCustom(cur.nfr.custom, next.nfr.custom)
  // Confirmed answers are the user's; Claude changes them only through recorded answers.
  for (const key of cur.nfr.confirmed) if (key !== 'latency' && key !== 'security') next.nfr[key] = cur.nfr[key]
  if (cur.nfr.confirmed.includes('latency')) {
    const prev = byId(cur.requirements)
    next.requirements = next.requirements.map((r) => (prev.get(r.id)?.latencyMs ? { ...r, latencyMs: prev.get(r.id).latencyMs } : r))
  }
  next.nfr.confirmed = cur.nfr.confirmed
  const changed = restage(cur, next)
  // A whole-stage write is Claude done with that stage; a partial one is a card among more.
  if (next.drafting && !partial && drafting === undefined && changed.includes(next.drafting.stage)) next.drafting = null
  const at = new Date(now).toISOString()
  if (drafting === 'done') next.drafting = null
  else if (drafting) {
    if (!DRAFTING_STAGES.includes(drafting)) throw new Error(`drafting must be one of ${DRAFTING_STAGES.join(', ')} or done`)
    startDrafting(next, drafting, at)
  } else if (partial && liveDrafting(next, now)) next.drafting = { ...next.drafting, touched: at }
  const locked = changed.filter((s) => !canDraft(cur, s))
  if (locked.length) throw new Error(`Can't change ${locked.map((s) => STAGE_LABEL[s]).join(', ')} yet: ${locked.map(lockReason(cur)).join('; ')}.`)
  next.status = coreApproved(next) ? 'approved' : 'draft'
  return next
}

const lockReason = (d) => (s) => (s === 'screens' && !d.stages.screens.requested ? 'screens start only when the user asks (op screens)' : `the stage before ${STAGE_LABEL[s]} isn't approved`)

// Diagram labels are for non-technical readers. Something that reads like code: snake_case,
// camelCase, a file name, a call "()" or a path. The technical name belongs in the node's desc.
// (PascalCase is left alone: "DecisionClassifier" can't be told from "SharePoint".)
const CODE_LIKE = /\w_\w|\b[a-z]+[A-Z]|\.(py|js|ts|json|csv|yaml|yml|sql|md|txt|pdf|png)\b|\(\)|\/\w/
export const looksTechnical = (text = '') => CODE_LIKE.test(text)

// Problems in the discovery itself: broken references between stages, diagram edges to
// missing nodes, duplicate ids, labels that read like code.
// Each problem names the stage it belongs to (the board shows it on that stage's row).
export function discoveryProblems(discovery) {
  const problems = []
  const add = (stage) => (text) => problems.push({ stage, text })
  const reqs = new Set(discovery.requirements.map((r) => r.id))
  const apis = new Set(discovery.apis.map((a) => a.id))
  const entities = new Set(discovery.entities.map((e) => e.id))
  const routes = new Set()
  for (const a of discovery.apis) {
    const route = `${a.method} ${a.path}`
    if (routes.has(route)) add('api')(`Two endpoints are ${route}`)
    routes.add(route)
    for (const r of a.serves) if (!reqs.has(r)) add('api')(`Endpoint ${route} serves unknown requirement ${r}`)
  }
  for (const e of discovery.entities) for (const f of e.fields) if (f.ref && !entities.has(f.ref)) add('data')(`Field ${e.name}.${f.name} refers to unknown entity ${f.ref}`)
  for (const r of discovery.relations) for (const end of [r.from, r.to]) if (!entities.has(end)) add('data')(`A relation refers to unknown entity ${end}`)
  for (const s of discovery.screens) for (const c of s.calls) if (!apis.has(c)) add('screens')(`Screen "${s.name}" calls unknown endpoint ${c}`)
  const screens = new Set(discovery.screens.map((s) => s.id))
  for (const s of discovery.screens) {
    if (SCRIPT.test(s.mockup)) add('screens')(`Screen "${s.name}": the mockup has a script or an on… handler; mockups are markup and CSS only`)
    if (REMOTE.test(s.mockup)) add('screens')(`Screen "${s.name}": the mockup loads something from outside; draw images as boxes and use the shared stylesheet`)
    for (const [, to] of s.mockup.matchAll(/data-screen=["']([^"']+)["']/g)) if (!screens.has(to)) add('screens')(`Screen "${s.name}" links to unknown screen ${to}`)
  }
  if (REMOTE.test(discovery.mockupCss)) add('screens')('The mockup stylesheet loads something from outside (@import or url(http…)); keep it self-contained')
  for (const d of discovery.diagrams) {
    if (d.kind === 'journey' && d.actor && !actorOf(discovery, d.actor)) add('design')(`Journey "${d.title}" is for unknown actor ${d.actor}`)
    if (d.kind === 'overall') for (const r of d.covers) if (!reqs.has(r)) add('design')(`System flow "${d.title}" covers unknown requirement ${r}`)
    // Architecture: starts at the clients (who uses each is its usedBy, not an actor box), and
    // every client reaches the part it talks to.
    if (d.kind === 'architecture') {
      const infra = d.nodes.filter((n) => INFRA_NODE_TYPES.includes(n.type))
      if (d.nodes.length && !infra.length) add('design')(`Architecture "${d.title}" shows only logical parts (process/system); draw the deployable pieces with client, gateway, service, worker, database, cache, queue, storage, volume or external nodes`)
      const untech = d.nodes.filter((n) => n.type !== 'actor' && !CLIENT_TYPES.includes(n.type) && !n.tech?.trim())
      if (untech.length) add('design')(`Architecture: say the technology (name and version) in tech for ${untech.slice(0, 4).map((n) => n.label).join(', ')}${untech.length > 4 ? ', …' : ''}`)
      const actors = d.nodes.filter((n) => n.type === 'actor')
      if (actors.length) add('design')(`Architecture: drop the actor nodes (${actors.map((n) => n.label).join(', ')}); start at the clients and name who uses each in its usedBy`)
      for (const n of d.nodes.filter((n) => CLIENT_TYPES.includes(n.type))) {
        if (!d.edges.some((e) => e.from === n.id)) add('design')(`Architecture: client ${n.label} has no arrow to the part it talks to`)
        for (const u of n.usedBy || []) if (!actorOf(discovery, u)) add('design')(`Architecture: client ${n.label} is used by unknown actor ${u}`)
      }
    }
    for (const t of groupProblems(d)) add('design')(t)
    if (!DIAGRAM_KINDS.includes(d.kind)) add('design')(`Diagram "${d.title}" has unknown kind ${d.kind} (use ${DIAGRAM_KINDS.join(', ')})`)
    if (d.style === 'swimlane') for (const n of d.nodes) if (!n.lane) add('design')(`Swimlane diagram "${d.title}": node ${n.id} has no lane`)
    const ids = new Set()
    for (const n of d.nodes) {
      if (ids.has(n.id)) add('design')(`Diagram "${d.title}" has two nodes with id ${n.id}`)
      ids.add(n.id)
    }
    for (const e of d.edges) for (const end of [e.from, e.to]) if (!ids.has(end)) add('design')(`Diagram "${d.title}" has an arrow to unknown node ${end}`)
    // Architecture boxes and arrows are meant to carry technology names and ports.
    const technical = d.kind === 'architecture' ? [] : [...d.nodes.map((n) => n.label), ...d.edges.map((e) => e.label), ...(d.lanes || [])].filter(looksTechnical)
    if (technical.length) add('design')(`Diagram "${d.title}" has labels that read like code (${technical.slice(0, 3).map((t) => `"${t}"`).join(', ')}${technical.length > 3 ? ', …' : ''}): use plain words and put the technical name in the node's desc`)
  }
  return problems
}

export const validateDiscovery = (discovery) => discoveryProblems(discovery).map((p) => p.text)

// Groups: unique ids, a parent and every node's group that exist, no group inside itself.
function groupProblems(d) {
  const problems = []
  const groups = new Map()
  for (const g of d.groups || []) {
    if (groups.has(g.id)) problems.push(`Diagram "${d.title}" has two groups with id ${g.id}`)
    groups.set(g.id, g)
  }
  for (const g of groups.values()) if (g.parent && !groups.has(g.parent)) problems.push(`Diagram "${d.title}": group ${g.label} sits in unknown group ${g.parent}`)
  for (const n of d.nodes) if (n.group && !groups.has(n.group)) problems.push(`Diagram "${d.title}": ${n.label} is in unknown group ${n.group}`)
  for (const g of groups.values()) {
    const seen = new Set([g.id])
    for (let p = groups.get(g.parent); p; p = groups.get(p.parent)) {
      if (seen.has(p.id)) {
        if (p.id === g.id) problems.push(`Diagram "${d.title}": group ${g.label} ends up inside itself (parent loop)`)
        break
      }
      seen.add(p.id)
    }
  }
  return problems
}

// What a mockup must not have: scripts or inline handlers, and anything loaded from outside.
const SCRIPT = /<script\b|\son[a-z]+\s*=|javascript:/i
const REMOTE = /\b(src|href)\s*=\s*["']?(https?:)?\/\/|@import|url\(\s*["']?(https?:)?\/\//i

// A diagram's name: a journey leads with its actor ("Link owner · Shorten a link").
export function diagramTitle(d, diagram) {
  const title = diagram.title === DIAGRAM_LABEL[diagram.kind] ? '' : diagram.title
  if (diagram.kind !== 'journey') return title
  const actor = diagram.actor && (actorOf(d, diagram.actor)?.name || diagram.actor)
  return [actor, title].filter(Boolean).join(' · ')
}

// The actor a journey is for: by id or by name.
export const actorOf = (d, ref) => d.actors.find((a) => a.id === ref || a.name.toLowerCase() === String(ref).toLowerCase())

const mustFeatures = (d) => d.requirements.filter((r) => r.kind !== 'non-functional' && r.priority === 'must')
const short = (text) => (text.length > 48 ? `${text.slice(0, 47)}…` : text)
const hasDiagram = (d, kind) => d.diagrams.some((x) => x.kind === kind && x.nodes.length)

// What a stage still needs. missing: gaps for Claude to fill; open: answers the user owes.
export function stageReadiness(d, stage) {
  const missing = []
  const open = []
  if (stage === 'requirements') {
    if (!d.goal?.trim()) missing.push('problem statement')
    if (!d.actors.length) missing.push('actors')
    if (!mustFeatures(d).length) missing.push('must-have features')
    for (const k of openNfr(d)) (k === 'security' && !d.nfr.security.length ? missing : open).push(nfrTitle(d, k))
    for (const x of d.appDecisions.filter((x) => x.status === 'open')) open.push(short(x.title || x.choice))
  }
  // Open questions count for the stage they concern.
  for (const q of d.questions.filter((q) => !answered(q) && (q.stage || 'requirements') === stage)) open.push(short(q.text))
  if (stage === 'api') {
    if (!d.apis.length) missing.push('endpoints')
    const served = new Set(d.apis.flatMap((a) => a.serves))
    for (const r of mustFeatures(d)) if (!served.has(r.id)) missing.push(`an endpoint for "${short(r.text)}"`)
  }
  if (stage === 'data') {
    if (!d.entities.length) missing.push('entities')
    for (const e of d.entities) if (!e.fields.length) missing.push(`fields for ${e.name}`)
  }
  if (stage === 'design') {
    if (!hasDiagram(d, 'architecture')) missing.push('architecture diagram')
    // A journey for every person using it, and a system flow for every must-have feature.
    const journeys = d.diagrams.filter((x) => x.kind === 'journey' && x.nodes.length)
    for (const a of d.actors.filter((a) => a.kind === 'person')) if (!journeys.some((j) => actorOf(d, j.actor) === a)) missing.push(`a user journey for ${a.name}`)
    const covered = new Set(d.diagrams.filter((x) => x.kind === 'overall' && x.nodes.length).flatMap((x) => x.covers))
    for (const r of mustFeatures(d)) if (!covered.has(r.id)) missing.push(`a system flow for "${short(r.text)}"`)
    if (!d.decisions.length) missing.push('decisions')
    if (!d.risks.length) missing.push('risks')
  }
  if (stage === 'screens' && d.stages.screens.requested) {
    if (!d.screens.length) missing.push('screens')
    for (const s of d.screens) if (!s.mockup.trim()) missing.push(`a mockup for "${s.name}"`)
    if (d.screens.some((s) => s.mockup.trim()) && !d.mockupCss.trim()) missing.push('the shared mockup stylesheet')
  }
  return { missing, open }
}

// Where the discovery stands: each stage's state and gaps, the stage being worked on (the
// first core stage not approved), the questions and assumptions still open, and the estimates.
// settled: the current stage is ready for the user to approve.
export function discoveryReadiness(discovery) {
  const states = stageStates(discovery)
  const stage = currentStage(discovery)
  const stages = Object.fromEntries(STAGES.map((s) => [s, { state: states[s], ...stageReadiness(discovery, s) }]))
  const cur = stage ? stages[stage] : { missing: [], open: [] }
  const openQuestions = discovery.questions.filter((q) => !answered(q))
  const openAssumptions = discovery.assumptions.filter((a) => a.status === 'open')
  return {
    approved: !stage,
    stage,
    stages,
    missing: cur.missing,
    open: cur.open,
    openQuestions: openQuestions.map((q) => ({ id: q.id, text: q.text })),
    openAssumptions: openAssumptions.map((a) => ({ id: a.id, text: a.text })),
    openDecisions: discovery.appDecisions.filter((x) => x.status === 'open').map((x) => ({ id: x.id, title: x.title })),
    settled: !!stage && !cur.missing.length && !cur.open.length && !openAssumptions.length,
    screensOrder: discovery.stages.screens.order || null,
    screensDrafters: discovery.stages.screens.drafters || null,
    estimates: estimates(discovery),
  }
}

export function answerQuestion(discovery, id, answer) {
  const q = discovery.questions.find((x) => x.id === id)
  if (!q) throw new Error(`No question ${id}`)
  q.answer = answer
  syncAnswerDecisions(discovery)
  return q
}

// A decision in the log: Claude's open one confirmed or rejected by the user (or reopened).
export function decideAppDecision(discovery, id, status, note) {
  if (!ASSUMPTION_STATUS.includes(status)) throw new Error(`status must be one of ${ASSUMPTION_STATUS.join(', ')}`)
  const x = discovery.appDecisions.find((a) => a.id === id)
  if (!x) throw new Error(`No decision ${id}`)
  if (x.source !== 'claude') throw new Error('Only Claude\'s own decisions are confirmed or rejected; change a question\'s answer, or remove the decision')
  x.status = status
  if (note !== undefined) x.note = note
  return x
}

export function decideAssumption(discovery, id, status, note) {
  if (!ASSUMPTION_STATUS.includes(status)) throw new Error(`status must be one of ${ASSUMPTION_STATUS.join(', ')}`)
  if (discovery.appDecisions.some((x) => x.id === id)) return decideAppDecision(discovery, id, status, note)
  const a = discovery.assumptions.find((x) => x.id === id) || discovery.nfr.security.find((x) => x.id === id) || discovery.nfr.custom.find((x) => x.id === id)
  if (!a) throw new Error(`No assumption, decision, security line or custom non-functional tile ${id}`)
  a.status = status
  if (note !== undefined) a.note = note
  return a
}

// One screen written on its own (a sub-agent drafting it): it replaces the screen with the same
// id, or is added. The other screens stay as they are.
export function withScreen(discovery, screen) {
  if (!screen?.id) throw new Error('screen needs its id (the one in the screen list)')
  const has = discovery.screens.some((s) => s.id === screen.id)
  return has ? discovery.screens.map((s) => (s.id === screen.id ? { ...s, ...screen } : s)) : [...discovery.screens, screen]
}

// A non-functional answer the user gave (in chat, or on its tile); it confirms the tile.
//   scale, storage, durability: the fields given replace those fields; latency: { requirementId: ms };
//   readWrite, availability: the value; a custom tile (key = its id): the answer, as text.
//   Security lines are decided one by one, and a custom tile can be rejected (decideAssumption).
export function answerNfr(discovery, key, value) {
  const custom = discovery.nfr.custom.find((c) => c.id === key)
  if (custom) {
    if (typeof value !== 'string' || !value.trim()) throw new Error(`${custom.title}: value is the answer, as text`)
    custom.answer = value.trim()
    custom.status = 'confirmed'
    return
  }
  if (!NFR_KEYS.includes(key) || key === 'security') throw new Error(`key must be one of ${NFR_KEYS.filter((k) => k !== 'security').join(', ')}, or the id of a custom tile`)
  if (key === 'latency') {
    for (const [id, ms] of Object.entries(value || {})) {
      const r = discovery.requirements.find((x) => x.id === id)
      if (!r) throw new Error(`No requirement ${id}`)
      r.latencyMs = Number(ms)
    }
  } else if (['scale', 'storage', 'durability'].includes(key)) discovery.nfr[key] = { ...discovery.nfr[key], ...value }
  else discovery.nfr[key] = value
  confirmNfr(discovery, key, true)
}

export function confirmNfr(discovery, key, on) {
  const custom = discovery.nfr.custom.find((c) => c.id === key)
  if (custom) {
    if (on && !custom.answer) throw new Error(`${custom.title} has no answer to confirm`)
    custom.status = on ? 'confirmed' : 'open'
    return
  }
  const rest = discovery.nfr.confirmed.filter((k) => k !== key)
  discovery.nfr.confirmed = on ? [...rest, key] : rest
}
