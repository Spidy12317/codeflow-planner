import { layoutDiagram, layoutEntities, layoutSequence, layoutSwimlane } from './diagramLayout.js'
import { DIAGRAM_KINDS, DIAGRAM_LABEL, PRIORITIES, diagramTitle } from '../../../../domain/discovery/model.js'
import { NFR_KEYS } from '../../../../domain/discovery/nfr.js'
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

const W = { goal: 520, list: 300, question: 300, assumptions: 520, reqs: 600, nfrs: 600, estimates: 614, apis: 660, decisions: 600, risks: 600, screen: 520 }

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
  nfrs: () => 24 + NFR_KEYS.length * 46,
  estimates: () => 230,
  apis: ({ items }) => 30 + items.length * 64,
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

export function layoutBoard(discovery, sizes = {}, positions = {}) {
  const states = stageStates(discovery)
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
  // plain curve between the boxes. A moved box keeps its place across updates unless it now
  // sits on another box; then it goes to the nearest free spot. The frame grows to hold it.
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
    items.push(...placed)
    const right = Math.max(at.x + laid.width, ...boxes.map((b) => b.pos.x + b.width))
    const bottom = Math.max(at.y + laid.height, ...boxes.map((b) => b.pos.y + hOf(b)))
    // zIndex: edges draw below nodes, so lift them over their frame's fill.
    for (const e of laid.edges) {
      const routed = e.type === 'routed' && !moved.has(e.source) && !moved.has(e.target)
      edges.push({
        ...e,
        id: `${key}:${e.id}`,
        source: `${key}:${e.source}`,
        target: `${key}:${e.target}`,
        zIndex: 2,
        ...(e.type === 'routed' && (routed ? { data: { ...e.data, frame: id, offset: at } } : { type: 'curve', data: undefined })),
      })
    }
    return add({ ...frame(id, title, { tone: 'diagram', ...extra }, right - PAD, bottom), diagram: extra.diagram })
  }
  const waiting = (stage) =>
    add(frame(`f-wait-${stage}`, STAGE_LABEL[stage], { tone: 'wait', empty: states[stage] === 'off' ? 'HTML mockups of the screens, when you ask for them.' : states[stage] === 'locked' ? WAITING[stage] : DRAFTING[stage], action: states[stage] === 'off' ? 'screens' : null }, 420, HEAD + (states[stage] === 'off' ? 300 : 60)))

  // ── Requirements: the problem and what's open about it, then the features and NFR tiles
  startColumn('requirements')
  cardFrame('f-goal', discovery.title || 'Problem statement', 'goal', 'goal', W.goal, { goal: discovery.goal })
  listFrame('f-actors', 'Actors', 'actors', discovery.actors, { empty: 'Who uses it' })
  const openQ = discovery.questions.filter((q) => !q.answer?.trim()).length
  const openA = discovery.assumptions.filter((a) => a.status === 'open').length
  // Open questions first; answered ones are compact rows after them.
  const questions = [...discovery.questions].sort((a, b) => !!a.answer?.trim() - !!b.answer?.trim())
  noteFrame({ id: 'f-questions', title: 'Questions for you', tone: 'questions', list: questions, kind: 'question', prefix: 'q', cols: 2, width: W.question, type: 'question', sub: openQ ? `${openQ} open` : discovery.questions.length ? 'all answered' : null, subOk: !openQ, empty: 'No questions' })
  cardFrame('f-assumptions', 'Assumptions', 'assumptions', 'assumptions', W.assumptions, { items: discovery.assumptions }, { count: discovery.assumptions.length, sub: openA ? `${openA} to confirm` : discovery.assumptions.length ? 'all decided' : null, subOk: !openA, empty: !discovery.assumptions.length && 'No assumptions' })
  listFrame('f-constraints', 'Constraints', 'constraints', discovery.constraints, { adder: 'constraints' })
  listFrame('f-outOfScope', 'Out of scope', 'scope', discovery.outOfScope, { adder: 'outOfScope' })

  startColumn('requirements')
  const features = discovery.requirements
  const must = features.filter((r) => r.priority === 'must').length
  cardFrame('f-requirements', 'Functional requirements', 'requirements', 'reqs', W.reqs, { items: features }, { count: features.length, sub: must ? `${must} must` : null, subOk: true })
  const openTiles = NFR_KEYS.filter((k) => (k === 'security' ? !discovery.nfr.security.length || discovery.nfr.security.some((s) => s.status === 'open') : !discovery.nfr.confirmed.includes(k))).length
  cardFrame('f-nfr', 'Non-functional requirements', 'nfr', 'nfrs', W.nfrs, {}, { sub: openTiles ? `${openTiles} to answer` : 'all answered', subOk: !openTiles })
  cardFrame('f-estimates', 'Estimates', 'estimates', 'estimates', W.estimates, {})

  // ── API
  startColumn('api')
  if (hasContent.api(discovery)) cardFrame('f-api', 'Endpoints', 'api', 'apis', W.apis, { items: discovery.apis }, { count: discovery.apis.length })
  else waiting('api')

  // ── Data model: entities as an ER diagram
  startColumn('data')
  if (hasContent.data(discovery)) diagramFrame('f-entities', 'Entities', 'er', layoutEntities(discovery.entities, discovery.relations), { count: discovery.entities.length })
  else waiting('data')

  // ── High-level design: decisions and risks, then each diagram at full size
  startColumn('design')
  if (hasContent.design(discovery)) {
    if (discovery.decisions.length) cardFrame('f-decisions', 'Decisions', 'decisions', 'decisions', W.decisions, { items: discovery.decisions }, { count: discovery.decisions.length })
    if (discovery.risks.length) cardFrame('f-risks', 'Risks', 'risks', 'risks', W.risks, { items: discovery.risks }, { count: discovery.risks.length })
    // By kind; journeys grouped by their actor.
    const diagrams = [...discovery.diagrams].sort((a, b) => DIAGRAM_KINDS.indexOf(a.kind) - DIAGRAM_KINDS.indexOf(b.kind) || (a.kind === 'journey' ? diagramTitle(discovery, a).localeCompare(diagramTitle(discovery, b)) : 0))
    // The diagrams sit next to the decisions and risks, a row per kind (architecture, then the
    // system flows, then the journeys…), each row wrapping at ROW_W.
    if (column.length && diagrams.length) startColumn('design')
    const diagramColumn = column
    for (const kind of DIAGRAM_KINDS) {
      column = [] // diagramFrame adds to the current column: collect this kind's frames
      for (const d of diagrams.filter((x) => x.kind === kind)) {
        const laid = d.style === 'swimlane' ? layoutSwimlane(d) : d.style === 'sequence' ? layoutSequence(d) : flowItems(d)
        const label = `${DIAGRAM_LABEL[d.kind] || 'Diagram'}${d.style !== 'flow' ? ` (${d.style})` : ''}`
        const name = diagramTitle(discovery, d)
        diagramFrame(`f-d-${d.id}`, name ? `${label} · ${name}` : label, d.id, laid, { diagram: d.id })
      }
      diagramColumn.push(...wrapRows(column))
    }
    column = diagramColumn
  } else waiting('design')

  // ── Screens
  startColumn('screens')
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
        zIndex: it.type === 'band' ? 0 : 1,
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

// Ids of the frames each side bar section flies to.
export const SECTION_FRAME = {
  goal: 'f-goal',
  actors: 'f-actors',
  questions: 'f-questions',
  assumptions: 'f-assumptions',
  requirements: 'f-requirements',
  nfr: 'f-nfr',
  constraints: 'f-constraints',
  outOfScope: 'f-outOfScope',
}

// Notes whose height is measured (diagram boxes and frames have fixed sizes).
export const MEASURED = new Set(['goal', 'list', 'question', 'assumptions', 'reqs', 'nfrs', 'estimates', 'apis', 'decisions', 'risks', 'screen'])
