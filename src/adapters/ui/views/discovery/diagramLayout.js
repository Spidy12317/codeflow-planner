import dagre from '@dagrejs/dagre'
import { MarkerType } from '@xyflow/react'

// Discovery diagrams: plain boxes and labelled arrows laid out by dagre. Flows read top-down;
// context, data flow and journeys read left to right. Arrows follow dagre's own routes
// (points), which go around boxes and leave room for their labels, instead of being
// redrawn between handles. Architecture diagrams have their own layout (layoutArchitecture).

export const NODE_W = 180
const NODE_H = 58
const RANKDIR = { overall: 'TB', context: 'LR', data: 'LR', journey: 'LR' }

export function layoutDiagram(diagram) {
  const g = new dagre.graphlib.Graph({ multigraph: true })
  g.setGraph({ rankdir: RANKDIR[diagram.kind] || 'LR', nodesep: 44, ranksep: 90, edgesep: 24, marginx: 10, marginy: 10 })
  g.setDefaultEdgeLabel(() => ({}))
  const known = new Set(diagram.nodes.map((n) => n.id))
  for (const n of diagram.nodes) g.setNode(n.id, { width: NODE_W, height: NODE_H })
  const edges = diagram.edges.filter((e) => known.has(e.from) && known.has(e.to))
  // Labels take real space in the layout, so they don't land on boxes or each other.
  edges.forEach((e, i) => g.setEdge(e.from, e.to, { width: e.label ? e.label.length * 6.6 + 14 : 0, height: e.label ? 20 : 0, labelpos: 'c' }, `e${i}`))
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
    const r = loopBack(g, e, dir, far + 34 + loops * 30, boxes, NODE_H)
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
function loopBack(g, e, dir, track, boxes, NODE_H) {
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

// ── Architecture: an infrastructure picture ─────────────────────────────────────────────
// Icon tiles in tiers, top to bottom: clients, the edge (CDN, WAF, gateway), compute
// (services, workers), data (databases, caches, queues, storage), then volumes; externals in a
// column to the right. Groups (deployment boundaries) are boxes around their members, laid out
// the same way inside, so a container holds its service and in-process worker and a compose
// network holds its containers. Arrows run at right angles between the tiles' facing sides,
// each label on a free spot along its arrow.
// → { items, edges, width, height } relative to the diagram's top-left.
// Generous on purpose: the diagram is read at the board's opening zoom, so the tiles are big,
// the gaps wide, and every arrow label has a clear stretch of line to sit on (the frame grows
// to hold it; the tiles never shrink).
export const ARCH_W = 200
export const ARCH_H = 190
export const GROUP_PAD = 48
export const GROUP_HEAD = 64
const TIER = { actor: 0, client: 0, mobile: 0, cdn: 1, waf: 1, gateway: 1, database: 3, cache: 3, queue: 3, storage: 3, store: 3, volume: 4 }
const tierOf = (n) => TIER[n.type] ?? 2
export const H_GAP = 130
export const V_GAP = 200
export const SIDE_GAP = 260
const groupMinW = (g) => 80 + (g.label.length + (g.tech ? g.tech.length + 3 : 0)) * 8
const labelSize = (text) => ({ w: text.length * 7.6 + 34, h: 30 })

// A group's parent, unless it is unknown or would put the group inside itself.
function safeParents(groups) {
  const reaches = (from, target) => {
    const seen = new Set()
    for (let g = groups.get(from); g && !seen.has(g.id); g = groups.get(g.parent)) {
      if (g.id === target) return true
      seen.add(g.id)
    }
    return false
  }
  return new Map([...groups.values()].map((g) => [g.id, g.parent && groups.has(g.parent) && !reaches(g.parent, g.id) ? g.parent : null]))
}

export function layoutArchitecture(diagram, userName = (u) => u) {
  const known = new Set(diagram.nodes.map((n) => n.id))
  const edges = diagram.edges.filter((e) => known.has(e.from) && known.has(e.to))
  const groups = new Map((diagram.groups || []).map((g) => [g.id, g]))
  const parent = safeParents(groups)
  const home = (n) => (n.group && groups.has(n.group) ? n.group : null)

  // What sits directly in the diagram (key null) or in a group, measured; groups recursively.
  const block = (key) => {
    const kids = [
      ...[...groups.values()].filter((g) => parent.get(g.id) === key).map(groupBox),
      ...diagram.nodes.filter((n) => home(n) === key).map((n) => ({ kind: 'node', id: n.id, node: n, w: ARCH_W, h: ARCH_H, tier: tierOf(n), leaves: new Set([n.id]) })),
    ]
    const side = key === null ? kids.filter((k) => k.kind === 'node' && k.node.type === 'external') : []
    const main = kids.filter((k) => !side.includes(k))
    const rows = [...new Set(main.map((k) => k.tier))].sort((a, b) => a - b).map((t) => main.filter((k) => k.tier === t))
    const rowW = (row) => row.reduce((w, k) => w + k.w, 0) + (row.length - 1) * H_GAP
    const width = Math.max(0, ...rows.map(rowW))
    const placed = []
    const centre = new Map() // child → x of its centre
    let y = 0
    let sideTop = 0
    for (const row of rows) {
      // under the things they connect to (rows after the first)
      const near = (k) => {
        const xs = edges.flatMap((e) => (k.leaves.has(e.from) ? [e.to] : k.leaves.has(e.to) ? [e.from] : [])).flatMap((id) => placed.filter((p) => p.k.leaves.has(id)).map((p) => centre.get(p.k)))
        return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null
      }
      const order = row.map((k, i) => ({ k, at: near(k) ?? (row.length > 1 ? (i / (row.length - 1)) * width : width / 2) }))
      if (placed.length) order.sort((a, b) => a.at - b.at)
      let x = (width - rowW(row)) / 2
      if (row[0].tier >= 2 && !sideTop) sideTop = y
      for (const { k } of order) {
        placed.push({ k, x, y })
        centre.set(k, x + k.w / 2)
        x += k.w + H_GAP
      }
      y += Math.max(...row.map((k) => k.h)) + V_GAP
    }
    let h = Math.max(0, y - V_GAP)
    let w = width
    let sy = sideTop
    for (const k of side) {
      placed.push({ k, x: width + (width ? SIDE_GAP : 0), y: sy })
      sy += k.h + V_GAP / 2
      w = width + (width ? SIDE_GAP : 0) + ARCH_W
      h = Math.max(h, sy - V_GAP / 2)
    }
    return { w, h, placed }
  }
  function groupBox(g) {
    const inner = block(g.id)
    const leaves = new Set(inner.placed.flatMap((p) => [...p.k.leaves]))
    const w = Math.max(inner.w, groupMinW(g) - GROUP_PAD * 2) + GROUP_PAD * 2
    const tiers = inner.placed.map((p) => p.k.tier)
    return { kind: 'group', id: g.id, group: g, inner, w, h: inner.h + GROUP_HEAD + GROUP_PAD, tier: tiers.length ? Math.min(...tiers) : 2, leaves }
  }

  const root = block(null)
  const items = []
  const rects = new Map() // node id → rect
  const heads = [] // group label areas, kept clear of arrow labels
  const flatten = (laid, ox, oy) => {
    for (const { k, x, y } of laid.placed) {
      const pos = { x: ox + x, y: oy + y }
      if (k.kind === 'node') {
        const users = (k.node.usedBy || []).map(userName)
        items.push({ id: k.node.id, type: 'dnode', pos, width: ARCH_W, height: ARCH_H, data: { node: k.node, arch: true, ...(users.length && { users }) } })
        rects.set(k.node.id, { x: pos.x, y: pos.y, w: ARCH_W, h: ARCH_H })
        continue
      }
      const inside = [...k.inner.placed.map((p) => (p.k.kind === 'node' ? p.k.id : `g:${p.k.id}`))]
      items.push({ id: `g:${k.id}`, type: 'dgroup', pos, width: k.w, height: k.h, data: { group: k.group, inside } })
      // its name: a tag of its own, drawn over the arrows that cross into the group
      items.push({ id: `gl:${k.id}`, type: 'dglabel', pos: { x: pos.x + 14, y: pos.y + 14 }, width: groupMinW(k.group) - 28, height: 30, data: { group: k.group } })
      heads.push({ x: pos.x, y: pos.y, w: groupMinW(k.group), h: GROUP_HEAD })
      flatten(k.inner, pos.x + (k.w - k.inner.w) / 2, pos.y + GROUP_HEAD)
    }
  }
  flatten(root, 0, 0)
  const routes = routeArchitecture(edges, rects, heads)
  const arrows = edges.map((e, i) => ({ ...edgeOf(e, i), type: 'routed', className: 'bedge aedge', labelBgPadding: [8, 3], labelBgBorderRadius: 11, sides: true, data: routes[i] }))
  const pts = [...items.flatMap((it) => [it.pos, { x: it.pos.x + it.width, y: it.pos.y + it.height }]), ...routes.flatMap((r) => [...r.points, ...(r.labelBox ? [{ x: r.labelBox.x, y: r.labelBox.y }, { x: r.labelBox.x + r.labelBox.w, y: r.labelBox.y + r.labelBox.h }] : [])])]
  const minX = Math.min(0, ...pts.map((p) => p.x))
  const minY = Math.min(0, ...pts.map((p) => p.y))
  const at = (p) => ({ x: p.x - minX, y: p.y - minY })
  return {
    items: items.map((it) => ({ ...it, pos: at(it.pos) })),
    edges: arrows.map((e) => ({ ...e, data: { points: e.data.points.map(at), labelAt: e.data.labelAt && at(e.data.labelAt) } })),
    width: Math.max(...pts.map((p) => p.x)) - minX,
    height: Math.max(...pts.map((p) => p.y)) - minY,
  }
}

// Which sides of two tiles an arrow joins: bottom to top when b is below a, top to bottom when
// above, else the facing left and right sides. (Handle ids on the architecture tiles.)
export function sides(a, b) {
  if (b.y >= a.y + a.h - 8) return { sourceHandle: 'bottom-out', targetHandle: 'top-in', dir: 'down' }
  if (b.y + b.h <= a.y + 8) return { sourceHandle: 'top-out', targetHandle: 'bottom-in', dir: 'up' }
  return b.x > a.x ? { sourceHandle: 'right-out', targetHandle: 'left-in', dir: 'right' } : { sourceHandle: 'left-out', targetHandle: 'right-in', dir: 'left' }
}

// Right-angled routes between the tiles. Arrows leaving (or entering) the same side spread out
// along it, ordered by where they go, so they don't share a line; bends that would run along
// another bend move apart. Each label goes on the middle of the longest straight run that
// is clear of boxes, group names and other labels.
function routeArchitecture(edges, rects, heads) {
  const how = edges.map((e) => sides(rects.get(e.from), rects.get(e.to)))
  const cx = (r) => r.x + r.w / 2
  const cy = (r) => r.y + r.h / 2
  const spread = (end, handle) => {
    const at = new Map()
    const groups = new Map()
    edges.forEach((e, i) => {
      const k = `${e[end]}|${how[i][handle]}`
      groups.set(k, [...(groups.get(k) || []), i])
    })
    for (const list of groups.values()) {
      const vertical = ['down', 'up'].includes(how[list[0]].dir)
      const other = (i) => rects.get(end === 'from' ? edges[i].to : edges[i].from)
      list.sort((a, b) => (vertical ? cx(other(a)) - cx(other(b)) : cy(other(a)) - cy(other(b))))
      list.forEach((i, j) => at.set(i, (j - (list.length - 1) / 2) * 26))
    }
    return at
  }
  const outShift = spread('from', 'sourceHandle')
  const inShift = spread('to', 'targetHandle')
  const bends = []
  const taken = [...rects.values(), ...heads]
  const overlaps = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y
  return edges.map((e, i) => {
    const [a, b] = [rects.get(e.from), rects.get(e.to)]
    const { dir } = how[i]
    const v = dir === 'down' || dir === 'up'
    const s = v ? { x: cx(a) + outShift.get(i), y: dir === 'down' ? a.y + a.h : a.y } : { x: dir === 'right' ? a.x + a.w : a.x, y: cy(a) + outShift.get(i) }
    const t = v ? { x: cx(b) + inShift.get(i), y: dir === 'down' ? b.y : b.y + b.h } : { x: dir === 'right' ? b.x : b.x + b.w, y: cy(b) + inShift.get(i) }
    // the bend: across the gap, moved off other bends on the same line
    let m = v ? (s.y + t.y) / 2 : (s.x + t.x) / 2
    const span = v ? [Math.min(s.x, t.x), Math.max(s.x, t.x)] : [Math.min(s.y, t.y), Math.max(s.y, t.y)]
    while (bends.some((o) => o.v === v && Math.abs(o.m - m) < 12 && o.span[0] < span[1] + 4 && span[0] < o.span[1] + 4)) m += 16
    bends.push({ v, m, span })
    const straight = v ? Math.abs(s.x - t.x) < 1 : Math.abs(s.y - t.y) < 1
    const points = straight ? [s, { x: v ? s.x : t.x, y: v ? t.y : s.y }] : v ? [s, { x: s.x, y: m }, { x: t.x, y: m }, t] : [s, { x: m, y: s.y }, { x: m, y: t.y }, t]
    if (!e.label) return { points, labelAt: null }
    const size = labelSize(e.label)
    // the middle of each straight run, longest run first; the bend's middle as the fallback
    const runs = points.slice(1).map((q, k) => ({ len: Math.hypot(q.x - points[k].x, q.y - points[k].y), at: { x: (q.x + points[k].x) / 2, y: (q.y + points[k].y) / 2 } }))
    // along each run, middle first, then off-centre, so a crowded middle still finds a clear stretch
    const along = (k, f) => ({ x: points[k].x + (points[k + 1].x - points[k].x) * f, y: points[k].y + (points[k + 1].y - points[k].y) * f })
    const spots = points
      .slice(1)
      .map((_, k) => ({ k, len: runs[k].len }))
      .sort((p, q) => q.len - p.len)
      .flatMap(({ k }) => [0.5, 0.35, 0.65, 0.22, 0.78].map((f) => along(k, f)))
    const box = (p) => ({ x: p.x - size.w / 2, y: p.y - size.h / 2, w: size.w, h: size.h })
    const free = spots.find((p) => !taken.some((r) => overlaps(box(p), r)))
    const spot = free || (points.length === 4 ? { x: (points[1].x + points[2].x) / 2, y: (points[1].y + points[2].y) / 2 } : spots[0])
    const lb = box(spot)
    taken.push({ x: lb.x - 8, y: lb.y - 4, w: lb.w + 16, h: lb.h + 8 }) // a little air around each label
    return { points, labelAt: spot, labelBox: lb }
  })
}

// Groups fitted around their members again after the user moved some of them: a group whose
// member moved (or whose inner group was refitted) wraps its members' boxes.
// items: { key, type, pos, width, height, data } as on the board; moved: keys of moved boxes.
export function refitGroups(items, moved) {
  const byKey = new Map(items.map((it) => [it.key, it]))
  const changed = new Set(moved)
  // inner groups come after the groups holding them, so go backwards
  for (const g of [...items].reverse().filter((it) => it.type === 'dgroup')) {
    const inside = g.data.inside.map((k) => byKey.get(k)).filter(Boolean)
    if (!inside.length || !g.data.inside.some((k) => changed.has(k))) continue
    const x1 = Math.min(...inside.map((it) => it.pos.x)) - GROUP_PAD
    const y1 = Math.min(...inside.map((it) => it.pos.y)) - GROUP_HEAD
    const x2 = Math.max(...inside.map((it) => it.pos.x + it.width)) + GROUP_PAD
    const y2 = Math.max(...inside.map((it) => it.pos.y + it.height)) + GROUP_PAD
    g.pos = { x: x1, y: y1 }
    g.width = Math.max(x2 - x1, groupMinW(g.data.group))
    g.height = y2 - y1
    changed.add(g.key)
    const tag = byKey.get(`gl:${g.key.slice(2)}`)
    if (tag) tag.pos = { x: x1 + 14, y: y1 + 14 }
  }
}
