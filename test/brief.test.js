import test from 'node:test'
import assert from 'node:assert/strict'
import { answerQuestion, briefReadiness, decideAssumption, emptyBrief, mergeBrief, normalizeBrief, validateBrief } from '../src/domain/brief/model.js'
import { openProject, updateProject } from '../src/application/usecases/openProject.js'

const diagram = (kind) => ({ kind, nodes: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], edges: [{ from: 'a', to: 'b' }] })
const full = () =>
  normalizeBrief({
    goal: 'Let teams book rooms',
    actors: [{ name: 'Employee' }],
    requirements: [{ text: 'Book a room', priority: 'must' }],
    assumptions: [{ id: 'm1', text: 'SSO login' }],
    questions: [{ id: 'q1', text: 'Mobile app?', options: ['yes', 'no'] }],
    diagrams: ['overall', 'context', 'data', 'journey'].map(diagram),
  })

// In-memory repo with the PlanRepository calls these use cases make.
const memRepo = () => {
  const docs = {}
  let project = null
  return {
    exists: () => !!project,
    readProject: () => ({ ...project, root: '/r' }),
    writeProject: (p) => (project = p),
    writeTab: () => {},
    readDoc: (n, f = null) => docs[n] ?? f,
    writeDoc: (n, v) => (docs[n] = v),
    docs,
  }
}

test('brief: open questions and assumptions keep it unsettled; missing parts are listed', () => {
  const b = full()
  let r = briefReadiness(b)
  assert.deepEqual(r.missing, [])
  assert.equal(r.openQuestions.length, 1)
  assert.equal(r.openAssumptions.length, 1)
  assert.equal(r.settled, false)
  answerQuestion(b, 'q1', 'no')
  decideAssumption(b, 'm1', 'confirmed')
  r = briefReadiness(b)
  assert.equal(r.settled, true)
  assert.equal(r.approved, false)
  assert.deepEqual(briefReadiness(normalizeBrief({})).missing.slice(0, 3), ['goal', 'actors', 'must-have requirements'])
})

test("brief: Claude's rewrite keeps the user's answers and decisions and needs a new approval", () => {
  const cur = full()
  answerQuestion(cur, 'q1', 'no')
  decideAssumption(cur, 'm1', 'rejected', 'Email login')
  cur.status = 'approved'
  const next = mergeBrief(cur, { ...cur, questions: [{ id: 'q1', text: 'Mobile app?' }, { id: 'q2', text: 'Budget?' }], assumptions: [{ id: 'm1', text: 'SSO login' }] })
  assert.equal(next.status, 'draft')
  assert.equal(next.questions[0].answer, 'no')
  assert.equal(next.questions[1].answer, undefined)
  assert.equal(next.assumptions[0].status, 'rejected')
  assert.equal(next.assumptions[0].note, 'Email login')
  // Claude may record an answer given in chat itself.
  assert.equal(mergeBrief(cur, { ...cur, questions: [{ id: 'q1', text: 'Mobile app?', answer: 'yes' }] }).questions[0].answer, 'yes')
})

test('brief: arrows to unknown nodes are problems', () => {
  const b = normalizeBrief({ diagrams: [{ kind: 'data', nodes: [{ id: 'a', label: 'A' }], edges: [{ from: 'a', to: 'zz' }] }] })
  assert.match(validateBrief(b)[0], /unknown node zz/)
  assert.deepEqual(validateBrief(full()), [])
})

test('new project opens on a visible, empty brief; auto mode is off until switched on', () => {
  const repo = memRepo()
  const workspace = { sourceFolders: () => [], hasCode: () => false }
  const r = openProject({ repo, workspace }, { root: '/r', name: 'rooms' })
  assert.equal(r.state, 'new')
  assert.equal(r.auto, false)
  assert.deepEqual(repo.docs.brief, emptyBrief(true))
  assert.match(openProject({ repo, workspace }, { root: '/r', name: 'rooms' }).next, /brief is not approved/)
  assert.equal(updateProject({ repo }, { auto: true }).auto, true)
  assert.equal(repo.readProject().auto, true)
  assert.equal(updateProject({ repo }, { name: 'x' }).auto, true)
})

test('brief: diagrams default to flow; swimlane steps need a lane', () => {
  const b = normalizeBrief({ diagrams: [{ kind: 'overall', style: 'swimlane', nodes: [{ id: 'a', label: 'A', lane: 'User' }, { id: 'b', label: 'B' }], edges: [{ from: 'a', to: 'b' }] }, { kind: 'data', style: 'bogus', nodes: [], edges: [] }] })
  assert.equal(b.diagrams[1].style, 'flow')
  assert.deepEqual(validateBrief(b), ['Swimlane diagram "Overall flow": node b has no lane'])
})

test('brief: diagram labels that read like code are problems; plain words and product names pass', () => {
  const d = (labels) => normalizeBrief({ diagrams: [{ kind: 'data', nodes: labels.map((label, i) => ({ id: `n${i}`, label })), edges: [] }] })
  assert.match(validateBrief(d(['inference_worker: extract pairs', 'result.json', 'loadPairs()']))[0], /read like code \("inference_worker: extract pairs", "result.json", "loadPairs\(\)"\)/)
  assert.deepEqual(validateBrief(d(['Pull out the page pairs', 'Save the results', 'SharePoint', 'Azure OpenAI Decisions API', 'Report ready?'])), [])
})

test('play waves: from the start along the arrows, branches together, the way back last', async () => {
  const { playWaves } = await import('../src/adapters/ui/views/brief/diagramLayout.js')
  const nodes = ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id, label: id }))
  // a → b → (c | d) → e, and e → b loops back
  const edges = [['a', 'b'], ['b', 'c'], ['b', 'd'], ['c', 'e'], ['d', 'e'], ['e', 'b']].map(([from, to]) => ({ from, to }))
  assert.deepEqual(playWaves({ style: 'flow', nodes, edges }), [['e0'], ['e1', 'e2'], ['e3', 'e4'], ['e5']])
  assert.deepEqual(playWaves({ style: 'swimlane', nodes, edges: [edges[5], ...edges.slice(0, 5)] }), [['e1'], ['e2', 'e3'], ['e4', 'e5'], ['e0']])
  assert.deepEqual(playWaves({ style: 'sequence', nodes, edges: edges.slice(0, 3) }), [['e0'], ['e1'], ['e2']])
})

test('board: a moved frame or box stays put unless it overlaps; then it goes to the nearest free spot', async () => {
  const { layoutBoard } = await import('../src/adapters/ui/views/brief/boardLayout.js')
  const b = normalizeBrief({ goal: 'g', diagrams: [{ id: 'd1', kind: 'overall', nodes: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], edges: [{ from: 'a', to: 'b' }] }] })
  const pos = (layout, id) => layout.nodes.find((n) => n.id === id).position
  const grid = layoutBoard(b)
  const goal = pos(grid, 'f-goal')
  // far away from everything: stays exactly there
  assert.deepEqual(pos(layoutBoard(b, {}, { 'f-goal': { x: 9000, y: 9000 } }), 'f-goal'), { x: 9000, y: 9000 })
  // dropped on top of the Questions frame: moves off it, to a spot near where it was put
  const onQuestions = pos(grid, 'f-questions')
  const nudged = pos(layoutBoard(b, {}, { 'f-goal': onQuestions }), 'f-goal')
  assert.notDeepEqual(nudged, onQuestions)
  assert.notDeepEqual(nudged, goal)
  assert.ok(Math.hypot(nudged.x - onQuestions.x, nudged.y - onQuestions.y) < 1500)
  // a diagram box moved onto the other box shifts off it; moved to a free spot it stays
  const boxA = pos(grid, 'd1:a')
  assert.notDeepEqual(pos(layoutBoard(b, {}, { 'd1:b': boxA }), 'd1:b'), boxA)
  assert.deepEqual(pos(layoutBoard(b, {}, { 'd1:b': { x: boxA.x + 600, y: boxA.y } }), 'd1:b'), { x: boxA.x + 600, y: boxA.y })
})

test('loops get their own tracks and never cross a box', async () => {
  const { layoutDiagram } = await import('../src/adapters/ui/views/brief/diagramLayout.js')
  const nodes = ['o', 'rep', 'split', 'tool', 'api', 'res'].map((id) => ({ id, label: id }))
  const edges = [['o', 'tool'], ['rep', 'split'], ['split', 'tool'], ['tool', 'api'], ['api', 'tool'], ['tool', 'res'], ['res', 'o']].map(([from, to]) => ({ from, to, label: `${from}-${to}` }))
  const { nodes: laid, edges: routed } = layoutDiagram({ kind: 'data', nodes, edges })
  const box = new Map(laid.map((n) => [n.id, { x1: n.position.x, x2: n.position.x + 180, y1: n.position.y, y2: n.position.y + 58 }]))
  const loops = routed.filter((e) => e.data.back)
  assert.equal(loops.length, 2)
  assert.notEqual(loops[0].data.points[2].y, loops[1].data.points[2].y) // separate tracks
  for (const e of loops) {
    const pts = e.data.points
    for (let i = 1; i < pts.length; i++) {
      const [p, q] = [pts[i - 1], pts[i]]
      for (const [id, r] of box) {
        if (id === e.source || id === e.target) continue
        const hit = Math.min(p.x, q.x) < r.x2 && Math.max(p.x, q.x) > r.x1 && Math.min(p.y, q.y) < r.y2 && Math.max(p.y, q.y) > r.y1
        assert.ok(!hit, `${e.source}→${e.target} crosses ${id}`)
      }
    }
  }
})
