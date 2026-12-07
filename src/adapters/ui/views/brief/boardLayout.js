import { layoutDiagram, layoutSequence, layoutSwimlane } from './diagramLayout.js'
import { DIAGRAM_KINDS, DIAGRAM_LABEL, PRIORITIES } from '../../../../domain/brief/model.js'

// The brief as a whiteboard: every part is a frame of sticky notes, in two zones side by side
// so the board reads left to right instead of as one long strip. Nothing overlaps.
//   brief zone     goal, actors,        │ questions     │ requirements (must | should | could)
//                  constraints, scope   │               │ assumptions (to confirm | decided)
//   diagram zone   one frame per diagram, packed in rows so the whole board is about 16:10
// Tiles or lines: a question gets its own tile (options, an answer, a follow-up thread); it
// shrinks to one compact row once answered. Everything decided with one click or read at a
// glance is a card with a line per item: requirements (priority), assumptions (✓ / ✕), and
// bullet lists for actors, constraints and out of scope.
// Diagrams are drawn in their style: flow, swimlane or UML sequence (diagramLayout.js).
// Note heights are estimated first and replaced by measured ones (sizes) once rendered.
// positions: frame id → { x, y } the user dragged a frame to.

const GAP = 56 // between frames
const PAD = 18 // inside a frame
const HEAD = 46 // frame title
const GUT = 14 // between notes
const ZONE_GAP = 140 // between the brief and the diagrams
const ASPECT = 1.6 // whole board, width : height
const BRIEF_COLUMNS = [
  ['f-goal', 'f-actors', 'f-constraints', 'f-outOfScope'],
  ['f-questions'],
  ['f-requirements', 'f-assumptions'],
]

const W = { goal: 560, list: 300, question: 320, assumptions: 560, reqs: 560 }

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
  reqs: ({ items }) => 70 + PRIORITIES.filter((p) => items.some((r) => r.priority === p)).length * 30 + items.reduce((n, r) => n + 12 + textHeight(r.text, W.reqs - 190), 0),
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

function frame(id, title, { tone, count, sub, subOk, empty }, inner, bottom) {
  return { id, type: 'frame', title, tone, count, sub, subOk, empty, width: inner + PAD * 2, height: Math.max(bottom, HEAD + 40) + PAD }
}

export function layoutBoard(brief, sizes = {}, positions = {}) {
  const h = (id, kind, item) => sizes[id] ?? estimate[kind](item)
  const frames = []
  const items = [] // { id, frame, type, pos, width, data }

  const noteFrame = ({ id, title, tone, list, kind, prefix, cols, width, type, sub, subOk, adder, empty }) => {
    const notes = list.map((it) => ({ id: `${prefix}-${it.id}`, type, data: { item: it }, h: h(`${prefix}-${it.id}`, kind, it) }))
    if (adder) notes.push({ id: `${id}-add`, type: 'adder', data: { list: adder }, h: sizes[`${id}-add`] ?? 46 })
    const n = Math.max(1, Math.min(cols, notes.length))
    const { placed, bottom } = pack(notes, n, width, HEAD)
    items.push(...placed.map((p) => ({ ...p, frame: id, width })))
    frames.push(frame(id, title, { tone, count: list.length, sub, subOk, empty: !notes.length && empty }, n * width + (n - 1) * GUT, bottom))
  }

  // ── row: goal · actors
  const goalId = 'goal'
  items.push({ id: goalId, frame: 'f-goal', type: 'goal', width: W.goal, pos: { x: PAD, y: HEAD }, data: { goal: brief.goal } })
  frames.push(frame('f-goal', brief.title || 'Goal', { tone: 'goal' }, W.goal, HEAD + h(goalId, 'goal', brief)))
  // One bullet-list card per frame.
  const listFrame = (id, title, tone, list, data) => {
    const cid = `${id}-list`
    const card = { items: list, ...data }
    items.push({ id: cid, frame: id, type: 'list', width: W.list, pos: { x: PAD, y: HEAD }, data: card })
    frames.push(frame(id, title, { tone, count: list.length }, W.list, HEAD + h(cid, 'list', card)))
  }
  listFrame('f-actors', 'Actors', 'actors', brief.actors, { empty: 'Who uses it' })

  // ── row: questions · assumptions
  const openQ = brief.questions.filter((q) => !q.answer?.trim()).length
  const openA = brief.assumptions.filter((a) => a.status === 'open').length
  // Open questions first; answered ones are compact rows after them.
  const questions = [...brief.questions].sort((a, b) => !!a.answer?.trim() - !!b.answer?.trim())
  noteFrame({ id: 'f-questions', title: 'Questions for you', tone: 'questions', list: questions, kind: 'question', prefix: 'q', cols: 2, width: W.question, type: 'question', sub: openQ ? `${openQ} open` : brief.questions.length ? 'all answered' : null, subOk: !openQ, empty: 'No questions' })
  {
    const cid = 'f-assumptions-list'
    const card = { items: brief.assumptions }
    items.push({ id: cid, frame: 'f-assumptions', type: 'assumptions', width: W.assumptions, pos: { x: PAD, y: HEAD }, data: card })
    frames.push(frame('f-assumptions', 'Assumptions', { tone: 'assumptions', count: brief.assumptions.length, sub: openA ? `${openA} to confirm` : brief.assumptions.length ? 'all decided' : null, subOk: !openA, empty: !brief.assumptions.length && 'No assumptions' }, W.assumptions, HEAD + h(cid, 'assumptions', card)))
  }

  // ── requirements: one card, a line each, grouped by priority
  {
    const cid = 'f-requirements-list'
    const card = { items: brief.requirements }
    items.push({ id: cid, frame: 'f-requirements', type: 'reqs', width: W.reqs, pos: { x: PAD, y: HEAD }, data: card })
    const must = brief.requirements.filter((r) => r.priority === 'must').length
    frames.push(frame('f-requirements', 'Requirements', { tone: 'requirements', count: brief.requirements.length, sub: must ? `${must} must` : null, subOk: true }, W.reqs, HEAD + h(cid, 'reqs', card)))
  }
  listFrame('f-constraints', 'Constraints', 'constraints', brief.constraints, { adder: 'constraints' })
  listFrame('f-outOfScope', 'Out of scope', 'scope', brief.outOfScope, { adder: 'outOfScope' })

  // ── diagrams, each at full size in its own frame
  const edges = []
  const diagrams = [...brief.diagrams].sort((a, b) => DIAGRAM_KINDS.indexOf(a.kind) - DIAGRAM_KINDS.indexOf(b.kind))
  for (const d of diagrams) {
    const id = `f-d-${d.id}`
    const laid = d.style === 'swimlane' ? layoutSwimlane(d) : d.style === 'sequence' ? layoutSequence(d) : flowItems(d)
    // Diagram boxes can be dragged inside their frame (positions['<diagram>:<node>']); arrows
    // touching a moved box fall back from dagre's route to a plain curve between the boxes.
    // A moved box keeps its place across updates unless it now sits on another box; then it
    // goes to the nearest free spot. The frame grows to hold moved boxes.
    const at = { x: PAD, y: HEAD + 8 }
    const moved = new Set()
    const placed = laid.items.map((it) => ({ ...it, id: `${d.id}:${it.id}`, key: it.id, frame: id, pos: { x: at.x + it.pos.x, y: at.y + it.pos.y }, draggable: it.type === 'dnode' }))
    const boxes = placed.filter((it) => it.type === 'dnode')
    for (const it of boxes) {
      if (!positions[it.id]) continue
      moved.add(it.key)
      const others = boxes.filter((o) => o !== it).map((o) => rectOf(o.pos, o.width, BOX_H))
      it.pos = nearestFree(positions[it.id], it.width, BOX_H, others, { minX: PAD, minY: HEAD + 8 })
    }
    items.push(...placed)
    const right = Math.max(at.x + laid.width, ...boxes.map((b) => b.pos.x + b.width))
    const bottom = Math.max(at.y + laid.height, ...boxes.map((b) => b.pos.y + BOX_H))
    // zIndex: edges draw below nodes, so lift them over their frame's fill.
    for (const e of laid.edges) {
      const routed = e.type === 'routed' && !moved.has(e.source) && !moved.has(e.target)
      edges.push({
        ...e,
        id: `${d.id}:${e.id}`,
        source: `${d.id}:${e.source}`,
        target: `${d.id}:${e.target}`,
        zIndex: 2,
        ...(e.type === 'routed' && (routed ? { data: { ...e.data, frame: id, offset: at } } : { type: 'curve', data: undefined })),
      })
    }
    const label = `${DIAGRAM_LABEL[d.kind] || 'Diagram'}${d.style !== 'flow' ? ` (${d.style})` : ''}`
    const title = d.title && d.title !== DIAGRAM_LABEL[d.kind] ? `${label} · ${d.title}` : label
    frames.push({ ...frame(id, title, { tone: 'diagram' }, right - PAD, bottom), diagram: d.id })
  }

  const byId = new Map(frames.map((f) => [f.id, f]))
  const zone = placeColumns(BRIEF_COLUMNS.map((col) => col.map((id) => byId.get(id))))
  const diagramFrames = frames.filter((f) => f.tone === 'diagram')
  if (diagramFrames.length) placeRows(diagramFrames, zone)
  // A frame the user moved keeps its place unless it now overlaps another frame (an update
  // made something bigger); then it goes to the nearest free spot, never back to the grid.
  const settled = frames.filter((f) => !positions[f.id])
  for (const f of frames.filter((f) => positions[f.id])) {
    f.position = nearestFree(positions[f.id], f.width, f.height, settled.map((o) => rectOf(o.position, o.width, o.height, GAP / 2)))
    settled.push(f)
  }

  const nodes = [
    ...frames.map((f) => ({
      id: f.id,
      type: 'frame',
      position: f.position,
      style: { width: f.width, height: f.height },
      data: { title: f.title, tone: f.tone, count: f.count, sub: f.sub, subOk: f.subOk, empty: f.empty, diagram: f.diagram },
      dragHandle: '.bf-head',
      selectable: false,
      zIndex: 0,
    })),
    ...items.map((it) => ({
      id: it.id,
      type: it.type,
      parentId: it.frame,
      position: it.pos,
      style: { width: it.width, ...(it.height && { height: it.height }) },
      data: it.data,
      draggable: !!it.draggable,
      ...(it.draggable && { extent: 'parent' }),
      selectable: false,
      zIndex: it.type === 'band' ? 0 : 1,
    })),
  ]
  return { nodes, edges }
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

// Fixed columns of frames from (0, 0); → the zone's { width, height }.
function placeColumns(cols) {
  let x = 0
  let height = 0
  for (const col of cols) {
    let y = 0
    for (const f of col) {
      f.position = { x, y }
      y += f.height + GAP
    }
    height = Math.max(height, y - GAP)
    x += Math.max(...col.map((f) => f.width)) + GAP
  }
  return { width: x - GAP, height }
}

// Rows of frames in order, wrapping at maxWidth; → { rows, height }.
function shelve(frames, maxWidth) {
  const rows = [[]]
  let w = 0
  for (const f of frames) {
    if (rows.at(-1).length && w + GAP + f.width > maxWidth) {
      rows.push([])
      w = 0
    }
    w += (rows.at(-1).length ? GAP : 0) + f.width
    rows.at(-1).push(f)
  }
  const height = rows.reduce((n, r) => n + Math.max(...r.map((f) => f.height)) + GAP, -GAP)
  const width = Math.max(...rows.map((r) => r.reduce((n, f) => n + f.width + GAP, -GAP)))
  return { rows, width, height }
}

// Pack frames into rows to the right of the brief zone, choosing the row width that brings
// the whole board closest to ASPECT.
function placeRows(frames, zone) {
  const x0 = zone.width + ZONE_GAP
  const widest = Math.max(...frames.map((f) => f.width))
  const total = frames.reduce((n, f) => n + f.width + GAP, 0)
  let best = null
  for (let w = widest; w <= total; w += 80) {
    const r = shelve(frames, w)
    const score = Math.abs(Math.log((x0 + r.width) / Math.max(zone.height, r.height) / ASPECT))
    if (!best || score < best.score) best = { ...r, score }
  }
  let y = 0
  for (const row of best.rows) {
    let x = x0
    for (const f of row) {
      f.position = { x, y }
      x += f.width + GAP
    }
    y += Math.max(...row.map((f) => f.height)) + GAP
  }
}

// Ids of the frames each side bar section flies to.
export const SECTION_FRAME = {
  goal: 'f-goal',
  actors: 'f-actors',
  questions: 'f-questions',
  assumptions: 'f-assumptions',
  requirements: 'f-requirements',
  constraints: 'f-constraints',
  outOfScope: 'f-outOfScope',
}

// Notes whose height is measured (diagram boxes and frames have fixed sizes).
export const MEASURED = new Set(['goal', 'list', 'question', 'assumptions', 'reqs'])
