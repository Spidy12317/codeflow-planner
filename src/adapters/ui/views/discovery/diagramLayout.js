import dagre from '@dagrejs/dagre'
import { MarkerType } from '@xyflow/react'

// Discovery diagrams: plain boxes and labelled arrows laid out by dagre. Flows read top-down;
// context, data flow and journeys read left to right. Arrows follow dagre's own routes
// (points), which go around boxes and leave room for their labels, instead of being
// redrawn between handles.

export const NODE_W = 180
const NODE_H = 58
const RANKDIR = { overall: 'TB', architecture: 'LR', context: 'LR', data: 'LR', journey: 'LR' }

// Architecture: the actors stand in the first column, so who uses what reads at a glance.
// dagre puts an actor just before the part it uses; stretching each actor's arrow over the
// ranks before that part (its rank among the parts, counted along their arrows) pulls every
// actor back to the first column, and dagre still routes those arrows around the boxes.
function partRanks(diagram, edges, actorIds) {
  const into = new Map(diagram.nodes.map((n) => [n.id, []]))
  for (const e of edges) if (!actorIds.has(e.from) && !actorIds.has(e.to)) into.get(e.to).push(e.from)
  const rank = new Map()
  const visit = (id, seen = new Set()) => {
    if (rank.has(id)) return rank.get(id)
    if (seen.has(id)) return 0 // a loop
    seen.add(id)
    const r = Math.max(-1, ...into.get(id).map((p) => visit(p, seen))) + 1
    rank.set(id, r)
    return r
  }
  for (const n of diagram.nodes) if (!actorIds.has(n.id)) visit(n.id)
  return rank
}

export function layoutDiagram(diagram) {
  const g = new dagre.graphlib.Graph({ multigraph: true })
  g.setGraph({ rankdir: RANKDIR[diagram.kind] || 'LR', nodesep: 44, ranksep: 90, edgesep: 24, marginx: 10, marginy: 10 })
  g.setDefaultEdgeLabel(() => ({}))
  const known = new Set(diagram.nodes.map((n) => n.id))
  for (const n of diagram.nodes) g.setNode(n.id, { width: NODE_W, height: NODE_H })
  const edges = diagram.edges.filter((e) => known.has(e.from) && known.has(e.to))
  const actorIds = new Set(diagram.kind === 'architecture' ? diagram.nodes.filter((n) => n.type === 'actor').map((n) => n.id) : [])
  const ranks = actorIds.size ? partRanks(diagram, edges, actorIds) : null
  // Labels take real space in the layout, so they don't land on boxes or each other.
  edges.forEach((e, i) =>
    g.setEdge(e.from, e.to, { width: e.label ? e.label.length * 6.6 + 14 : 0, height: e.label ? 20 : 0, labelpos: 'c', ...(actorIds.has(e.from) && ranks.has(e.to) && { minlen: ranks.get(e.to) + 1 }) }, `e${i}`),
  )
  dagre.layout(g)
  const pos = Object.fromEntries(diagram.nodes.map((n) => [n.id, g.node(n.id)]))
  const dir = RANKDIR[diagram.kind] || 'LR'
  const boxes = diagram.nodes.map((n) => {
    const p = pos[n.id]
    return { id: n.id, x1: p.x - NODE_W / 2, x2: p.x + NODE_W / 2, y1: p.y - NODE_H / 2, y2: p.y + NODE_H / 2 }
  })
  // each loop gets its own track past the far edge of the diagram, so loops never overlap
  const far = dir === 'LR' ? Math.max(...boxes.map((r) => r.y2)) : Math.max(...boxes.map((r) => r.x2))
  let loops = 0
  const loopOf = (e) => {
    const r = loopBack(g, e, dir, far + 34 + loops * 30, boxes)
    if (r) loops++
    return r
  }
  return {
    nodes: diagram.nodes.map((n) => {
      const p = pos[n.id]
      return { id: n.id, type: 'discovery', position: { x: p.x - NODE_W / 2, y: p.y - NODE_H / 2 }, data: { node: n, dir: RANKDIR[diagram.kind] || 'LR' }, draggable: false }
    }),
    edges: edges.map((e, i) => {
      const r = g.edge({ v: e.from, w: e.to, name: `e${i}` })
      const back = loopOf(e)
      return { ...edgeOf(e, i), type: 'routed', data: back || { points: r.points, labelAt: e.label ? { x: r.x, y: r.y } : null } }
    }),
  }
}

// An arrow back to an earlier step (a loop) runs around the diagram on its own track, below
// it (left to right) or to its right (top down), instead of crowding the arrows that leave the
// box. It leaves and enters each box from below (or the far side), or from the side, using the
// first way that crosses no other box; with none clear it keeps dagre's route.
function loopBack(g, e, dir, track, boxes) {
  const [a, b] = [g.node(e.from), g.node(e.to)]
  if (dir === 'LR' ? b.x >= a.x : b.y >= a.y) return null
  // in "LR" terms: x along the flow, y across it; for TB swap the axes at the end
  const swap = (p) => (dir === 'LR' ? p : { x: p.y, y: p.x })
  const A = swap(a)
  const B = swap(b)
  const [w, h] = dir === 'LR' ? [NODE_W, NODE_H] : [NODE_H, NODE_W]
  // ways in or out of a box: from its far side straight to the track, or from a side via a
  // short jog then to the track
  const ports = (n, toward) => [
    [{ x: n.x, y: n.y + h / 2 }],
    [{ x: n.x + (toward * w) / 2, y: n.y }, { x: n.x + toward * (w / 2 + 18), y: n.y }],
    [{ x: n.x - (toward * w) / 2, y: n.y }, { x: n.x - toward * (w / 2 + 18), y: n.y }],
  ]
  const others = boxes.filter((r) => r.id !== e.from && r.id !== e.to)
  for (const out of ports(A, 1))
    for (const into of ports(B, -1)) {
      const o = out.at(-1)
      const i = into.at(-1)
      const pts = [...out, { x: o.x, y: track }, { x: i.x, y: track }, ...[...into].reverse()].map(swap)
      if (pts.slice(1).every((p, k) => !others.some((r) => crosses(pts[k], p, r)))) {
        const mid = swap({ x: (o.x + i.x) / 2, y: track })
        return { points: pts, labelAt: e.label ? mid : null, back: true }
      }
    }
  return null
}

// Does the straight (axis-aligned) segment p→q pass through box r (with a little air)?
function crosses(p, q, r, air = 6) {
  const [x1, x2] = [Math.min(p.x, q.x), Math.max(p.x, q.x)]
  const [y1, y2] = [Math.min(p.y, q.y), Math.max(p.y, q.y)]
  return x1 < r.x2 + air && x2 > r.x1 - air && y1 < r.y2 + air && y2 > r.y1 - air
}

// Swimlanes: one horizontal lane per actor or system (node.lane), steps left to right in
// dependency order; a step never shares a column with another step in its lane.
// → { items, edges, width, height } relative to the diagram's top-left.
const LANE_LABEL_W = 140
const COL_W = NODE_W + 64
const LANE_H = NODE_H + 46

export function layoutSwimlane(diagram) {
  const lanes = [...new Set([...(diagram.lanes || []), ...diagram.nodes.map((n) => n.lane || 'Other')])]
  const known = new Set(diagram.nodes.map((n) => n.id))
  const edges = diagram.edges.filter((e) => known.has(e.from) && known.has(e.to))
  // rank = longest path from a start, ignoring edges back to a node already ranked (loops)
  const rank = new Map()
  const order = diagram.nodes.map((n) => n.id)
  const incoming = new Map(order.map((id) => [id, edges.filter((e) => e.to === id).map((e) => e.from)]))
  const visit = (id, seen = new Set()) => {
    if (rank.has(id)) return rank.get(id)
    if (seen.has(id)) return 0
    seen.add(id)
    const r = Math.max(-1, ...incoming.get(id).map((p) => visit(p, seen))) + 1
    rank.set(id, r)
    return r
  }
  order.forEach((id) => visit(id))
  const last = new Map()
  const col = new Map()
  for (const n of [...diagram.nodes].sort((a, b) => rank.get(a.id) - rank.get(b.id) || order.indexOf(a.id) - order.indexOf(b.id))) {
    const lane = n.lane || 'Other'
    const c = Math.max(rank.get(n.id), (last.get(lane) ?? -1) + 1)
    col.set(n.id, c)
    last.set(lane, c)
  }
  const cols = Math.max(0, ...col.values()) + 1
  const width = LANE_LABEL_W + 24 + cols * COL_W - 64 + 24
  const items = [
    ...lanes.map((label, i) => ({ id: `lane${i}`, type: 'band', pos: { x: 0, y: i * LANE_H }, width, height: LANE_H, data: { label } })),
    ...diagram.nodes.map((n) => ({
      id: n.id,
      type: 'dnode',
      pos: { x: LANE_LABEL_W + 24 + col.get(n.id) * COL_W, y: lanes.indexOf(n.lane || 'Other') * LANE_H + (LANE_H - NODE_H) / 2 },
      width: NODE_W,
      data: { node: n, dir: 'LR' },
    })),
  ]
  // An arrow within a lane that would pass through a box between its ends goes underneath.
  const laneOf = (id) => diagram.nodes.find((n) => n.id === id)?.lane || 'Other'
  const blocked = (e) => {
    if (laneOf(e.from) !== laneOf(e.to)) return false
    const [a, b] = [col.get(e.from), col.get(e.to)].sort((x, y) => x - y)
    return diagram.nodes.some((n) => n.id !== e.from && n.id !== e.to && laneOf(n.id) === laneOf(e.from) && col.get(n.id) > a && col.get(n.id) < b)
  }
  const arrows = edges.map((e, i) => ({ ...edgeOf(e, i), type: 'step', ...(blocked(e) && { sourceHandle: 'below-out', targetHandle: 'below-in' }) }))
  return { items, edges: arrows, width, height: lanes.length * LANE_H }
}

// UML sequence diagram: drawn by one node (lifelines and messages); here only its size.
export const SEQ = { COL: 200, HEAD: 64, ROW: 46, FOOT: 28 }
export function layoutSequence(diagram) {
  const width = Math.max(1, diagram.nodes.length) * SEQ.COL
  const height = SEQ.HEAD + diagram.edges.length * SEQ.ROW + SEQ.FOOT
  return { items: [{ id: 'seq', type: 'seq', pos: { x: 0, y: 0 }, width, height, data: { diagram } }], edges: [], width, height }
}

function edgeOf(e, i) {
  return {
    id: `e${i}`,
    source: e.from,
    target: e.to,
    label: e.label,
    type: 'smoothstep',
    className: 'bedge',
    markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16 },
    labelBgPadding: [5, 2],
    labelBgBorderRadius: 4,
  }
}

// How a diagram plays (▶ on its frame): a list of waves, each a list of edge ids ("e<i>", as
// the layouts number them) whose arrows animate together. Sequence: one message per wave, in
// order. Flow and swimlane: breadth-first from the start boxes (no incoming arrow), so at a
// branch every path leaves at once and the dot never jumps back; arrows not reached that way
// play in a last wave.
export function playWaves(diagram) {
  const known = new Set(diagram.nodes.map((n) => n.id))
  const edges = diagram.edges.filter((e) => known.has(e.from) && known.has(e.to))
  const id = (e) => `e${edges.indexOf(e)}`
  if (diagram.style === 'sequence') return edges.map((e) => [id(e)])
  const hasIn = new Set(edges.map((e) => e.to))
  let frontier = diagram.nodes.filter((n) => !hasIn.has(n.id)).map((n) => n.id)
  if (!frontier.length && diagram.nodes.length) frontier = [diagram.nodes[0].id]
  const seen = new Set(frontier)
  const played = new Set()
  const waves = []
  while (frontier.length) {
    const wave = edges.filter((e) => frontier.includes(e.from) && !played.has(e))
    if (!wave.length) break
    wave.forEach((e) => played.add(e))
    waves.push(wave.map(id))
    frontier = [...new Set(wave.map((e) => e.to))].filter((n) => !seen.has(n))
    frontier.forEach((n) => seen.add(n))
  }
  const rest = edges.filter((e) => !played.has(e))
  if (rest.length) waves.push(rest.map(id))
  return waves
}

// Data model: an entity-relationship diagram. Entity boxes (name, then a row per field) laid out
// left to right by dagre; relations are arrows labelled with their kind (1-n…).
// → { items, edges, width, height } relative to the diagram's top-left, like a flow diagram.
export const ENTITY_W = 250
const ENTITY_HEAD = 42
const FIELD_ROW = 21
export const entityHeight = (e) => ENTITY_HEAD + Math.max(1, e.fields.length) * FIELD_ROW + 10

export function layoutEntities(entities, relations) {
  const g = new dagre.graphlib.Graph({ multigraph: true })
  g.setGraph({ rankdir: 'LR', nodesep: 40, ranksep: 120, edgesep: 24, marginx: 0, marginy: 0 })
  g.setDefaultEdgeLabel(() => ({}))
  const known = new Set(entities.map((e) => e.id))
  for (const e of entities) g.setNode(e.id, { width: ENTITY_W, height: entityHeight(e) })
  const rels = relations.filter((r) => known.has(r.from) && known.has(r.to))
  const label = (r) => (r.label ? `${r.kind} · ${r.label}` : r.kind)
  rels.forEach((r, i) => g.setEdge(r.from, r.to, { width: label(r).length * 6.6 + 14, height: 20, labelpos: 'c' }, `e${i}`))
  dagre.layout(g)
  const routes = rels.map((r, i) => g.edge({ v: r.from, w: r.to, name: `e${i}` }))
  const pts = [
    ...entities.flatMap((e) => {
      const p = g.node(e.id)
      return [{ x: p.x - ENTITY_W / 2, y: p.y - p.height / 2 }, { x: p.x + ENTITY_W / 2, y: p.y + p.height / 2 }]
    }),
    ...routes.flatMap((r) => r.points),
  ]
  const minX = Math.min(0, ...pts.map((p) => p.x))
  const minY = Math.min(0, ...pts.map((p) => p.y))
  const at = (p) => ({ x: p.x - minX, y: p.y - minY })
  return {
    items: entities.map((e) => {
      const p = g.node(e.id)
      return { id: e.id, type: 'entity', width: ENTITY_W, height: entityHeight(e), pos: at({ x: p.x - ENTITY_W / 2, y: p.y - p.height / 2 }), data: { entity: e } }
    }),
    edges: rels.map((r, i) => ({ ...edgeOf({ from: r.from, to: r.to, label: label(r) }, i), type: 'routed', data: { points: routes[i].points.map(at), labelAt: at({ x: routes[i].x, y: routes[i].y }) } })),
    width: pts.length ? Math.max(...pts.map((p) => p.x)) - minX : 200,
    height: pts.length ? Math.max(...pts.map((p) => p.y)) - minY : 60,
  }
}
