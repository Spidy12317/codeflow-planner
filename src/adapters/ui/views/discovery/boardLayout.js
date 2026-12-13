import { layoutArchitecture, layoutDiagram, layoutEntities, layoutSequence, layoutSwimlane, refitGroups, sides } from './diagramLayout.js'
import { DIAGRAM_KINDS, DIAGRAM_LABEL, PRIORITIES, actorOf, diagramTitle } from '../../../../domain/discovery/model.js'
import { NFR_KEYS, nfrFilled, openNfr } from '../../../../domain/discovery/nfr.js'
import { GATE, STAGES, STAGE_LABEL, stageStates } from '../../../../domain/discovery/stages.js'

// The discovery as one whiteboard, read left to right: a column per system-design stage, each
// under a header with its state and Approve button.
//   Requirements          │ API        │ Data model │ High-level design │ Screens
//   problem · actors      │ endpoints  │ entities   │ decisions · risks │ (when asked for)
//   questions · assumptions│           │ (ER)       │ diagrams          │
//   features · NFR tiles  │            │            │                   │
// A stage that can't start yet shows one placeholder frame saying what it waits for; a stage
// with content that is locked again (an earlier stage reopened) keeps it, faded.
// Tiles or lines: a question gets its own tile (options, an answer, a follow-up thread); it
// shrinks to one compact row once answered. Everything decided with one click or read at a
// glance is a card with a line per item.
// Note heights are estimated first and replaced by measured ones (sizes) once rendered.
// positions: frame id → { x, y } the user dragged a frame to (and '<diagram>:<box>' for boxes).

// Bumped when the board's layout changes enough that places the user dragged things to no
// longer make sense; positions saved under another version are ignored (see placed()).
export const LAYOUT_VERSION = 2
export const placed = (discovery) => (discovery.positionsLayout === LAYOUT_VERSION ? discovery.positions || {} : {})

const GAP = 56 // between frames
const PAD = 18 // inside a frame
const HEAD = 46 // frame title
const GUT = 14 // between notes
const STAGE_H = 76 // stage header
const STAGE_GAP = 140 // between stages

const W = { goal: 520, list: 300, question: 300, assumptions: 520, reqs: 600, nfrs: 600, estimates: 614, appdecisions: 600, apis: 660, decisions: 600, risks: 600, screen: 520 }

// Rough text height for a note before it is measured.
function textHeight(text = '', width, px = 13, lh = 19) {
  const perLine = Math.max(10, Math.floor((width - 28) / (px * 0.55)))
  return String(text).split('\n').reduce((n, line) => n + Math.max(1, Math.ceil(line.length / perLine)), 0) * lh
}


const estimate = {
  goal: (b) => 70 + textHeight(b.goal, W.goal, 15, 23),
  list: ({ items, adder }) => 24 + items.reduce((n, it) => n + 8 + textHeight(it.desc ? `${it.name} — ${it.desc}` : it.text ?? it.name, W.list - 20), 0) + (adder ? 44 : 0),
  question: (q) => (q.answer?.trim() ? 60 + textHeight(q.text, W.question, 14, 20) + textHeight(q.answer, W.question, 12.5, 18) : 120) + textHeight(q.text, W.question, 14, 20) + (q.why ? textHeight(q.why, W.question, 12, 17) : 0) + (q.options?.length || 0) * 30,
  assumptions: ({ items }) => 40 + new Set(items.map((a) => a.status)).size * 30 + items.reduce((n, a) => n + 14 + textHeight(a.text, W.assumptions - 110) + (a.status === 'rejected' ? 40 : 0), 0),
  reqs: ({ items }) => 70 + PRIORITIES.filter((p) => items.some((r) => r.priority === p)).length * 30 + items.reduce((n, r) => n + 12 + textHeight(r.text, W.reqs - 230), 0),
  nfrs: ({ custom = 0 }) => 24 + (8 + custom) * 46 + custom * 24,
  estimates: () => 230,
  apis: ({ items }) => 30 + items.length * 64,
  appdecisions: ({ items }) => 70 + new Set(items.map((x) => x.stage)).size * 30 + items.reduce((n, x) => n + 34 + textHeight(`${x.title} → ${x.choice}`, W.appdecisions - 140) + (x.why ? textHeight(x.why, W.appdecisions - 80, 12, 17) : 0), 0),
  decisions: ({ items }) => 30 + items.reduce((n, x) => n + 70 + textHeight(x.why, W.decisions) + (x.options?.length ? 30 : 0), 0),
  risks: ({ items }) => 30 + items.reduce((n, x) => n + 60 + textHeight(`${x.failure} ${x.mitigation}`, W.risks), 0),
  screen: (s) => 130 + textHeight(s.purpose, W.screen) + (s.mockup ? 310 : s.elements.length * 24) + (s.calls.length ? 30 : 0),
}

// Pack notes top-down into cols columns (each note goes to the shortest column).
function pack(items, cols, width, top) {
  const heights = Array(cols).fill(top)
  const placed = items.map((it) => {
    const c = heights.indexOf(Math.min(...heights))
    const pos = { x: PAD + c * (width + GUT), y: heights[c] }
    heights[c] += it.h + GUT
    return { ...it, pos }
  })
  return { placed, bottom: Math.max(...heights) - GUT }
}

function frame(id, title, { tone, count, sub, subOk, empty, action }, inner, bottom) {
  return { id, type: 'frame', title, tone, count, sub, subOk, empty, action, width: inner + PAD * 2, height: Math.max(bottom, HEAD + 40) + PAD }
}

const hasContent = {
  requirements: () => true,
  api: (d) => d.apis.length > 0,
  data: (d) => d.entities.length > 0,
  design: (d) => d.diagrams.length + d.decisions.length + d.risks.length > 0,
  screens: (d) => d.screens.length > 0,
}

const DRAFTING = {
  api: 'Claude drafts the endpoints here next.',
  data: 'Claude drafts the entities here next.',
  design: 'Claude drafts the architecture, decisions and risks here next.',
  screens: 'Claude drafts the screens here next.',
}

const WAITING = {
  api: 'Claude drafts the endpoints here once the requirements are approved.',
  data: 'Claude drafts the entities here once the API is approved.',
  design: 'Claude drafts the architecture, decisions and risks here once the data model is approved.',
  screens: 'Claude drafts the screens here once you approve the API.',
}

// drafting: the stage Claude is drafting right now (or null). Its sections that aren't written
// yet show as "drafting…" placeholders (same frame ids as the real ones), which the real cards
// replace as they arrive.
export function layoutBoard(discovery, sizes = {}, positions = {}, drafting = null) {
  const states = stageStates(discovery)
  const pending = (stage) => drafting === stage && states[stage] !== 'locked' && states[stage] !== 'off'
  const h = (id, kind, item) => sizes[id] ?? estimate[kind](item)
  const frames = []
  const items = [] // { id, frame, type, pos, width, data }
  const edges = []
  const columns = Object.fromEntries(STAGES.map((s) => [s, []])) // stage → [[frame]]
  let column = null
  const startColumn = (stage) => columns[stage].push((column = []))
  const add = (f) => {
    frames.push(f)
    column.push(f)
    return f
  }

  const noteFrame = ({ id, title, tone, list, kind, prefix, cols, width, type, sub, subOk, empty }) => {
    const notes = list.map((it) => ({ id: `${prefix}-${it.id}`, type, data: { item: it }, h: h(`${prefix}-${it.id}`, kind, it) }))
    const n = Math.max(1, Math.min(cols, notes.length))
    const { placed, bottom } = pack(notes, n, width, HEAD)
    items.push(...placed.map((p) => ({ ...p, frame: id, width })))
    add(frame(id, title, { tone, count: list.length, sub, subOk, empty: !notes.length && empty }, n * width + (n - 1) * GUT, bottom))
  }
  // One card filling its frame.
  const cardFrame = (id, title, tone, type, width, data, opts = {}) => {
    const cid = `${id}-card`
    items.push({ id: cid, frame: id, type, width, pos: { x: PAD, y: HEAD }, data })
    return add(frame(id, title, { tone, ...opts }, width, HEAD + h(cid, type, data)))
  }
  const listFrame = (id, title, tone, list, data) => cardFrame(id, title, tone, 'list', W.list, { items: list, ...data }, { count: list.length })

  // A diagram's boxes and arrows in a frame. Boxes can be dragged inside their frame
  // (positions['<key>:<box>']); arrows touching a moved box fall back from dagre's route to a
  // plain curve between the boxes (architecture: a right-angled arrow between the facing
  // sides). A moved box keeps its place across updates unless it now sits on another box; then
  // it goes to the nearest free spot. Groups wrap their moved members again, and the frame
  // grows to hold it all.
  const diagramFrame = (id, title, key, laid, extra = {}) => {
    const at = { x: PAD, y: HEAD + 8 }
    const moved = new Set()
    const placed = laid.items.map((it) => ({ ...it, id: `${key}:${it.id}`, key: it.id, frame: id, pos: { x: at.x + it.pos.x, y: at.y + it.pos.y }, draggable: it.type === 'dnode' || it.type === 'entity' }))
    const boxes = placed.filter((it) => it.draggable)
    const hOf = (it) => it.height ?? BOX_H
    for (const it of boxes) {
      if (!positions[it.id]) continue
      moved.add(it.key)
      const others = boxes.filter((o) => o !== it).map((o) => rectOf(o.pos, o.width, hOf(o)))
      it.pos = nearestFree(positions[it.id], it.width, hOf(it), others, { minX: PAD, minY: HEAD + 8 })
    }
    const groups = placed.filter((it) => it.type === 'dgroup')
    if (moved.size && groups.length) refitGroups(placed, moved)
    items.push(...placed)
    const right = Math.max(at.x + laid.width, ...[...boxes, ...groups].map((b) => b.pos.x + b.width))
    const bottom = Math.max(at.y + laid.height, ...[...boxes, ...groups].map((b) => b.pos.y + hOf(b)))
    const rect = new Map(boxes.map((b) => [b.key, { x: b.pos.x, y: b.pos.y, w: b.width, h: hOf(b) }]))
    // zIndex: edges draw below nodes, so lift them over their frame's fill.
    for (const { sides: facing, ...e } of laid.edges) {
      const routed = e.type === 'routed' && !moved.has(e.source) && !moved.has(e.target)
      const fallback = facing ? (({ sourceHandle, targetHandle }) => ({ type: 'step', sourceHandle, targetHandle, data: undefined }))(sides(rect.get(e.source), rect.get(e.target))) : { type: 'curve', data: undefined }
      edges.push({
        ...e,
        id: `${key}:${e.id}`,
        source: `${key}:${e.source}`,
        target: `${key}:${e.target}`,
        zIndex: 2,
        ...(e.type === 'routed' && (routed ? { data: { ...e.data, frame: id, offset: at } } : fallback)),
      })
    }
    return add({ ...frame(id, title, { tone: 'diagram', ...extra }, right - PAD, bottom), diagram: extra.diagram })
  }
  // The questions that concern a stage, in its column; only a stage that has questions (or is
  // being drafted) gets the card. Open ones first; answered ones are compact rows after them.
  const questionsFrame = (stage) => {
    const list = discovery.questions.filter((q) => (q.stage || 'requirements') === stage).sort((a, b) => !!a.answer?.trim() - !!b.answer?.trim())
    const id = stage === 'requirements' ? 'f-questions' : `f-questions-${stage}`
    if (!list.length) return pending(stage) ? placeholder(id, 'Questions for you', 'the questions', W.question) : undefined
    const openQ = list.filter((q) => !q.answer?.trim()).length
    noteFrame({ id, title: 'Questions for you', tone: 'questions', list, kind: 'question', prefix: 'q', cols: 2, width: W.question, type: 'question', sub: openQ ? `${openQ} open` : 'all answered', subOk: !openQ })
  }
  const placeholder = (id, title, what, inner) => add(frame(id, title, { tone: 'drafting', empty: `Drafting ${what}…` }, inner, HEAD + 54))
  const waiting = (stage) =>
    add(frame(`f-wait-${stage}`, STAGE_LABEL[stage], { tone: 'wait', empty: states[stage] === 'off' ? 'HTML mockups of the screens, when you ask for them.' : states[stage] === 'locked' ? WAITING[stage] : DRAFTING[stage], action: states[stage] === 'off' ? 'screens' : null }, 420, HEAD + (states[stage] === 'off' ? 300 : 60)))

  // ── Requirements: the problem and what's open about it, then the features and NFR tiles
  startColumn('requirements')
  const dr = pending('requirements')
  if (dr && !discovery.goal?.trim()) placeholder('f-goal', discovery.title || 'Problem statement', 'the problem statement', W.goal)
  else cardFrame('f-goal', discovery.title || 'Problem statement', 'goal', 'goal', W.goal, { goal: discovery.goal })
  if (dr && !discovery.actors.length) placeholder('f-actors', 'Actors', 'the actors', W.list)
  else listFrame('f-actors', 'Actors', 'actors', discovery.actors, { empty: 'Who uses it' })
  const openA = discovery.assumptions.filter((a) => a.status === 'open').length
  questionsFrame('requirements')
  if (dr && !discovery.assumptions.length) placeholder('f-assumptions', 'Assumptions', 'the assumptions', W.assumptions)
  else cardFrame('f-assumptions', 'Assumptions', 'assumptions', 'assumptions', W.assumptions, { items: discovery.assumptions }, { count: discovery.assumptions.length, sub: openA ? `${openA} to confirm` : discovery.assumptions.length ? 'all decided' : null, subOk: !openA, empty: !discovery.assumptions.length && 'No assumptions' })
  if (dr && !discovery.constraints.length) placeholder('f-constraints', 'Constraints', 'the constraints', W.list)
  else listFrame('f-constraints', 'Constraints', 'constraints', discovery.constraints, { adder: 'constraints' })
  if (dr && !discovery.outOfScope.length) placeholder('f-outOfScope', 'Out of scope', 'what is out of scope', W.list)
  else listFrame('f-outOfScope', 'Out of scope', 'scope', discovery.outOfScope, { adder: 'outOfScope' })

  startColumn('requirements')
  const features = discovery.requirements
  const must = features.filter((r) => r.priority === 'must').length
  if (dr && !features.length) placeholder('f-requirements', 'Functional requirements', 'the requirements', W.reqs)
  else cardFrame('f-requirements', 'Functional requirements', 'requirements', 'reqs', W.reqs, { items: features }, { count: features.length, sub: must ? `${must} must` : null, subOk: true })
  // The application decision log: what the app does, from every stage.
  const log = discovery.appDecisions
  const openD = log.filter((x) => x.status === 'open').length
  if (dr && !log.length) placeholder('f-appdecisions', 'Decisions', 'the decisions', W.appdecisions)
  else cardFrame('f-appdecisions', 'Decisions', 'appdecisions', 'appdecisions', W.appdecisions, { items: log }, { count: log.length, sub: openD ? `what the app does · ${openD} to confirm` : 'what the app does', subOk: !openD })
  const openTiles = openNfr(discovery).length
  if (dr && !NFR_KEYS.some((k) => nfrFilled(discovery, k)) && !discovery.nfr.custom.length) placeholder('f-nfr', 'Non-functional requirements', 'the non-functional tiles', W.nfrs)
  else cardFrame('f-nfr', 'Non-functional requirements', 'nfr', 'nfrs', W.nfrs, { custom: discovery.nfr.custom.length }, { sub: openTiles ? `${openTiles} to answer` : 'all answered', subOk: !openTiles })
  cardFrame('f-estimates', 'Estimates', 'estimates', 'estimates', W.estimates, {})

  // ── API
  startColumn('api')
  questionsFrame('api')
  if (hasContent.api(discovery)) {
    cardFrame('f-api', 'Endpoints', 'api', 'apis', W.apis, { items: discovery.apis }, { count: discovery.apis.length })
    if (pending('api')) placeholder('f-api-more', 'More endpoints', 'more endpoints', W.apis)
  } else if (pending('api')) placeholder('f-api', 'Endpoints', 'the endpoints', W.apis)
  else waiting('api')

  // ── Data model: entities as an ER diagram
  startColumn('data')
  questionsFrame('data')
  if (hasContent.data(discovery)) {
    diagramFrame('f-entities', 'Entities', 'er', layoutEntities(discovery.entities, discovery.relations), { count: discovery.entities.length })
    if (pending('data')) placeholder('f-entities-more', 'More entities', 'more entities and relations', 520)
  } else if (pending('data')) placeholder('f-entities', 'Entities', 'the entities', 520)
  else waiting('data')

  // ── High-level design: decisions and risks, then each diagram at full size
  startColumn('design')
  questionsFrame('design')
  const dd = pending('design')
  if (hasContent.design(discovery) || dd) {
    if (discovery.decisions.length) cardFrame('f-decisions', 'Decisions', 'decisions', 'decisions', W.decisions, { items: discovery.decisions }, { count: discovery.decisions.length })
    else if (dd) placeholder('f-decisions', 'Decisions', 'the decisions', W.decisions)
    if (discovery.risks.length) cardFrame('f-risks', 'Risks', 'risks', 'risks', W.risks, { items: discovery.risks }, { count: discovery.risks.length })
    else if (dd) placeholder('f-risks', 'Risks', 'the risks', W.risks)
    // By kind; journeys grouped by their actor.
    const diagrams = [...discovery.diagrams].sort((a, b) => DIAGRAM_KINDS.indexOf(a.kind) - DIAGRAM_KINDS.indexOf(b.kind) || (a.kind === 'journey' ? diagramTitle(discovery, a).localeCompare(diagramTitle(discovery, b)) : 0))
    // The diagrams sit next to the decisions and risks, a row per kind (architecture, then the
    // system flows, then the journeys…), each row wrapping at ROW_W.
    if (column.length && (diagrams.length || dd)) startColumn('design')
    const diagramColumn = column
    if (dd && !diagrams.some((d) => d.kind === 'architecture')) placeholder('f-ph-architecture', 'Architecture', 'the architecture', 720)
    for (const kind of DIAGRAM_KINDS) {
      column = [] // diagramFrame adds to the current column: collect this kind's frames
      for (const d of diagrams.filter((x) => x.kind === kind)) {
        const laid = d.style === 'swimlane' ? layoutSwimlane(d) : d.style === 'sequence' ? layoutSequence(d) : d.kind === 'architecture' ? layoutArchitecture(d, (u) => actorOf(discovery, u)?.name || u) : flowItems(d)
        const label = `${DIAGRAM_LABEL[d.kind] || 'Diagram'}${d.style !== 'flow' ? ` (${d.style})` : ''}`
        const name = diagramTitle(discovery, d)
        diagramFrame(`f-d-${d.id}`, name ? `${label} · ${name}` : label, d.id, laid, { diagram: d.id })
      }
      diagramColumn.push(...wrapRows(column))
    }
    column = diagramColumn
    if (dd) placeholder('f-ph-diagrams', 'More diagrams', 'the system flows and user journeys', 720)
  } else waiting('design')

  // ── Screens
  startColumn('screens')
  questionsFrame('screens')
  if (hasContent.screens(discovery)) noteFrame({ id: 'f-screens', title: 'Screens', tone: 'screens', list: discovery.screens, kind: 'screen', prefix: 'sc', cols: 2, width: W.screen, type: 'screen' })
  else waiting('screens')

  // Stages left to right, each a header over its columns. A column is frames top to bottom;
  // an entry that is a list is a row of frames side by side.
  const stages = []
  let x = 0
  for (const stage of STAGES) {
    const x0 = x
    for (const col of columns[stage].filter((c) => c.length)) {
      let y = STAGE_H + GAP / 2
      let width = 0
      for (const entry of col) {
        const row = Array.isArray(entry) ? entry : [entry]
        let rx = x
        for (const f of row) {
          f.position = { x: rx, y }
          f.stage = stage
          rx += f.width + GAP
        }
        width = Math.max(width, rx - GAP - x)
        y += Math.max(...row.map((f) => f.height)) + GAP
      }
      x += width + GAP
    }
    stages.push({ stage, x: x0, width: x - GAP - x0 })
    x += STAGE_GAP - GAP
  }
  // A frame the user moved keeps its place unless it now overlaps another frame (an update
  // made something bigger); then it goes to the nearest free spot, never back to the grid.
  const settled = frames.filter((f) => !positions[f.id])
  for (const f of frames.filter((f) => positions[f.id])) {
    f.position = nearestFree(positions[f.id], f.width, f.height, settled.map((o) => rectOf(o.position, o.width, o.height, GAP / 2)))
    settled.push(f)
  }

  const faded = (stage) => (states[stage] === 'locked' || states[stage] === 'off') && hasContent[stage](discovery)
  const nodes = [
    ...stages.map((s, i) => ({
      id: `stage-${s.stage}`,
      type: 'stage',
      position: { x: s.x, y: 0 },
      style: { width: s.width, height: STAGE_H },
      data: { stage: s.stage, n: i + 1, state: states[s.stage], gate: GATE[s.stage] },
      draggable: false,
      selectable: false,
      zIndex: 0,
    })),
    ...frames.map((f) => ({
      id: f.id,
      type: 'frame',
      position: f.position,
      style: { width: f.width, height: f.height },
      data: { title: f.title, tone: f.tone, count: f.count, sub: f.sub, subOk: f.subOk, empty: f.empty, action: f.action, diagram: f.diagram, stage: f.stage },
      className: faded(f.stage) ? 'stage-faded' : undefined,
      dragHandle: '.bf-head',
      selectable: false,
      zIndex: 0,
    })),
    ...items.map((it) => {
      const stage = frames.find((f) => f.id === it.frame)?.stage
      return {
        id: it.id,
        type: it.type,
        parentId: it.frame,
        position: it.pos,
        style: { width: it.width, ...(it.height && { height: it.height }) },
        data: it.data,
        className: faded(stage) ? 'stage-faded' : undefined,
        draggable: !!it.draggable,
        ...(it.draggable && { extent: 'parent' }),
        selectable: false,
        zIndex: it.type === 'band' || it.type === 'dgroup' ? 0 : it.type === 'dglabel' ? 3 : 1,
      }
    }),
  ]
  return { nodes, edges }
}

// Frames in rows, left to right, starting a new row before one gets wider than ROW_W.
const ROW_W = 2600
function wrapRows(frames) {
  const rows = []
  let width = Infinity
  for (const f of frames) {
    if (width + GAP + f.width > ROW_W) {
      rows.push([])
      width = -GAP
    }
    rows.at(-1).push(f)
    width += GAP + f.width
  }
  return rows
}

const BOX_H = 58 // a diagram box

const rectOf = (p, w, h, margin = 12) => ({ x1: p.x - margin, y1: p.y - margin, x2: p.x + w + margin, y2: p.y + h + margin })
const hits = (r, p, w, h) => p.x < r.x2 && p.x + w > r.x1 && p.y < r.y2 && p.y + h > r.y1

// want, if nothing in taken is there; else the nearest spot (rings around want, 40px apart)
// that is free and not above or left of the given limits.
export function nearestFree(want, w, h, taken, { minX = -Infinity, minY = -Infinity } = {}) {
  const free = (p) => p.x >= minX && p.y >= minY && !taken.some((r) => hits(r, p, w, h))
  if (free(want)) return want
  for (let ring = 1; ring <= 80; ring++) {
    const spots = []
    for (let i = -ring; i <= ring; i++)
      for (const [dx, dy] of [[i, -ring], [i, ring], [-ring, i], [ring, i]]) spots.push({ x: want.x + dx * 40, y: want.y + dy * 40 })
    const best = spots.filter(free).sort((a, b) => Math.hypot(a.x - want.x, a.y - want.y) - Math.hypot(b.x - want.x, b.y - want.y))[0]
    if (best) return best
  }
  return want
}

// A flow diagram (dagre boxes and arrows) as items relative to its top-left.
function flowItems(d) {
  const laid = layoutDiagram(d)
  // Bounds of boxes, arrow routes and labels, so nothing sticks out of the frame.
  const pts = [
    ...laid.nodes.flatMap((n) => [n.position, { x: n.position.x + 180, y: n.position.y + 58 }]),
    ...laid.edges.flatMap((e) => [...(e.data?.points || []), ...(e.data?.labelAt ? [{ x: e.data.labelAt.x - e.label.length * 3.4 - 8, y: e.data.labelAt.y - 11 }, { x: e.data.labelAt.x + e.label.length * 3.4 + 8, y: e.data.labelAt.y + 11 }] : [])]),
  ]
  const xs = pts.map((p) => p.x)
  const ys = pts.map((p) => p.y)
  const minX = xs.length ? Math.min(...xs) : 0
  const minY = ys.length ? Math.min(...ys) : 0
  return {
    items: laid.nodes.map((n) => ({ id: n.id, type: 'dnode', width: 180, pos: { x: n.position.x - minX, y: n.position.y - minY }, data: n.data })),
    edges: laid.edges.map((e) => (e.data ? { ...e, data: { points: e.data.points.map((p) => ({ x: p.x - minX, y: p.y - minY })), labelAt: e.data.labelAt && { x: e.data.labelAt.x - minX, y: e.data.labelAt.y - minY } } } : e)),
    width: xs.length ? Math.max(...xs) - minX : 200,
    height: ys.length ? Math.max(...ys) - minY : 60,
  }
}

// Notes whose height is measured (diagram boxes and frames have fixed sizes).
export const MEASURED = new Set(['goal', 'list', 'question', 'assumptions', 'reqs', 'nfrs', 'estimates', 'apis', 'appdecisions', 'decisions', 'risks', 'screen'])
