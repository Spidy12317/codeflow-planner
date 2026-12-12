import test from 'node:test'
import assert from 'node:assert/strict'
import { answerNfr, answerQuestion, confirmNfr, discoveryReadiness, stageReadiness, withScreen, decideAssumption, emptyDiscovery, mergeDiscovery, normalizeDiscovery, validateDiscovery } from '../src/domain/discovery/model.js'
import { approveStage, holdsImplementation, reopenStage, requestScreens, restage, stageStates, startDrafting } from '../src/domain/discovery/stages.js'
import { NFR_KEYS, requestRate, storageEstimate } from '../src/domain/discovery/nfr.js'
import { openProject, updateProject } from '../src/application/usecases/openProject.js'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createFsPlanRepository } from '../src/infrastructure/fsPlanRepository.js'

const diagram = (kind) => ({ kind, nodes: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], edges: [{ from: 'a', to: 'b' }] })
const full = () =>
  normalizeDiscovery({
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

test('discovery: open questions, assumptions and unanswered NFR tiles keep a stage unsettled; missing parts are listed', () => {
  const b = full()
  let r = discoveryReadiness(b)
  assert.equal(r.stage, 'requirements')
  assert.deepEqual(r.missing, ['Security and compliance'])
  assert.equal(r.open.length, 7)
  assert.equal(r.openQuestions.length, 1)
  assert.equal(r.openAssumptions.length, 1)
  assert.equal(r.settled, false)
  answerQuestion(b, 'q1', 'no')
  decideAssumption(b, 'm1', 'confirmed')
  b.nfr.security = [{ id: 's1', text: 'Email sign-in', status: 'confirmed' }]
  for (const k of NFR_KEYS) if (k !== 'security') confirmNfr(b, k, true)
  r = discoveryReadiness(b)
  assert.equal(r.settled, true)
  assert.equal(r.approved, false)
  assert.deepEqual(discoveryReadiness(normalizeDiscovery({})).missing.slice(0, 3), ['problem statement', 'actors', 'must-have features'])
})

test("discovery: Claude's rewrite keeps the user's answers and decisions and needs a new approval", () => {
  const cur = full()
  answerQuestion(cur, 'q1', 'no')
  decideAssumption(cur, 'm1', 'rejected', 'Email login')
  cur.status = 'approved'
  const next = mergeDiscovery(cur, { ...cur, questions: [{ id: 'q1', text: 'Mobile app?' }, { id: 'q2', text: 'Budget?' }], assumptions: [{ id: 'm1', text: 'SSO login' }] })
  assert.equal(next.status, 'draft')
  assert.equal(next.questions[0].answer, 'no')
  assert.equal(next.questions[1].answer, undefined)
  assert.equal(next.assumptions[0].status, 'rejected')
  assert.equal(next.assumptions[0].note, 'Email login')
  // Claude may record an answer given in chat itself.
  assert.equal(mergeDiscovery(cur, { ...cur, questions: [{ id: 'q1', text: 'Mobile app?', answer: 'yes' }] }).questions[0].answer, 'yes')
})

test('discovery: arrows to unknown nodes are problems', () => {
  const b = normalizeDiscovery({ diagrams: [{ kind: 'data', nodes: [{ id: 'a', label: 'A' }], edges: [{ from: 'a', to: 'zz' }] }] })
  assert.match(validateDiscovery(b)[0], /unknown node zz/)
  assert.deepEqual(validateDiscovery(full()), [])
})

test('new project opens on a visible, empty discovery; auto mode is off until switched on', () => {
  const repo = memRepo()
  const workspace = { sourceFolders: () => [], hasCode: () => false }
  const r = openProject({ repo, workspace }, { root: '/r', name: 'rooms' })
  assert.equal(r.state, 'new')
  assert.equal(r.auto, false)
  assert.deepEqual(repo.docs.discovery, emptyDiscovery(true))
  // nothing is drafted until the user says what to build
  assert.match(r.next, /Wait for the user.*Do not draft a discovery, assume an idea or create anything/)
  assert.match(openProject({ repo, workspace }, { root: '/r', name: 'rooms' }).next, /discovery is still empty\. Wait for the user/)
  repo.docs.discovery = { ...repo.docs.discovery, goal: 'Book rooms' }
  assert.match(openProject({ repo, workspace }, { root: '/r', name: 'rooms' }).next, /discovery is not approved yet \(stage: Requirements\)/)
  assert.equal(updateProject({ repo }, { auto: true }).auto, true)
  assert.equal(repo.readProject().auto, true)
  assert.equal(updateProject({ repo }, { name: 'x' }).auto, true)
})

test('discovery: diagrams default to flow; swimlane steps need a lane', () => {
  const b = normalizeDiscovery({ diagrams: [{ kind: 'overall', style: 'swimlane', nodes: [{ id: 'a', label: 'A', lane: 'User' }, { id: 'b', label: 'B' }], edges: [{ from: 'a', to: 'b' }] }, { kind: 'data', style: 'bogus', nodes: [], edges: [] }] })
  assert.equal(b.diagrams[1].style, 'flow')
  assert.deepEqual(validateDiscovery(b), ['Swimlane diagram "System flow": node b has no lane'])
})

test('discovery: diagram labels that read like code are problems; plain words and product names pass', () => {
  const d = (labels) => normalizeDiscovery({ diagrams: [{ kind: 'data', nodes: labels.map((label, i) => ({ id: `n${i}`, label })), edges: [] }] })
  assert.match(validateDiscovery(d(['inference_worker: extract pairs', 'result.json', 'loadPairs()']))[0], /read like code \("inference_worker: extract pairs", "result.json", "loadPairs\(\)"\)/)
  assert.deepEqual(validateDiscovery(d(['Pull out the page pairs', 'Save the results', 'SharePoint', 'Azure OpenAI Decisions API', 'Report ready?'])), [])
})

test('play waves: from the start along the arrows, branches together, the way back last', async () => {
  const { playWaves } = await import('../src/adapters/ui/views/discovery/diagramLayout.js')
  const nodes = ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id, label: id }))
  // a → b → (c | d) → e, and e → b loops back
  const edges = [['a', 'b'], ['b', 'c'], ['b', 'd'], ['c', 'e'], ['d', 'e'], ['e', 'b']].map(([from, to]) => ({ from, to }))
  assert.deepEqual(playWaves({ style: 'flow', nodes, edges }), [['e0'], ['e1', 'e2'], ['e3', 'e4'], ['e5']])
  assert.deepEqual(playWaves({ style: 'swimlane', nodes, edges: [edges[5], ...edges.slice(0, 5)] }), [['e1'], ['e2', 'e3'], ['e4', 'e5'], ['e0']])
  assert.deepEqual(playWaves({ style: 'sequence', nodes, edges: edges.slice(0, 3) }), [['e0'], ['e1'], ['e2']])
})

test('board: a moved frame or box stays put unless it overlaps; then it goes to the nearest free spot', async () => {
  const { layoutBoard } = await import('../src/adapters/ui/views/discovery/boardLayout.js')
  const b = normalizeDiscovery({ goal: 'g', diagrams: [{ id: 'd1', kind: 'overall', nodes: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], edges: [{ from: 'a', to: 'b' }] }] })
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
  const { layoutDiagram } = await import('../src/adapters/ui/views/discovery/diagramLayout.js')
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

test('a plan from before the rename: brief.json becomes discovery.json and its threads move to the discovery view', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codeflow-'))
  fs.writeFileSync(path.join(dir, 'brief.json'), JSON.stringify({ goal: 'Book rooms' }))
  fs.writeFileSync(path.join(dir, 'threads.json'), JSON.stringify([{ id: 't1', view: 'brief', ref: 'q1', messages: [] }, { id: 't2', view: 'chat', messages: [] }]))
  const repo = createFsPlanRepository(dir)
  assert.equal(fs.existsSync(path.join(dir, 'brief.json')), false)
  assert.equal(repo.readDoc('discovery').goal, 'Book rooms')
  assert.deepEqual(repo.readThreads().map((t) => t.view), ['discovery', 'chat'])
  fs.rmSync(dir, { recursive: true })
})

// A discovery with requirements approved and an API drafted.
const staged = () => {
  let d = mergeDiscovery({}, { goal: 'Book rooms', actors: [{ name: 'Employee' }], requirements: [{ id: 'r1', text: 'Book a room' }] })
  approveStage(d, 'requirements')
  d = mergeDiscovery(d, { apis: [{ id: 'a1', method: 'POST', path: '/bookings', summary: 'Book', serves: ['r1'] }] })
  return d
}

test('stages: each one waits for the one before; screens wait until asked for', () => {
  const d = normalizeDiscovery({})
  assert.deepEqual(stageStates(d), { requirements: 'draft', api: 'locked', data: 'locked', design: 'locked', screens: 'off' })
  assert.throws(() => mergeDiscovery(d, { apis: [{ method: 'GET', path: '/x', summary: 'x', serves: [] }] }), /Can't change API yet/)
  assert.throws(() => approveStage(d, 'api'), /locked until Requirements is approved/)
  const s = staged()
  assert.deepEqual(stageStates(s), { requirements: 'approved', api: 'draft', data: 'locked', design: 'locked', screens: 'off' })
  assert.throws(() => mergeDiscovery(s, { screens: [{ name: 'Home', purpose: 'p', calls: [] }] }), /screens start only when the user asks/)
})

test('stages: Claude sends one stage at a time; the earlier ones stay as they are', () => {
  const s = staged()
  assert.equal(s.goal, 'Book rooms')
  assert.equal(s.requirements[0].text, 'Book a room')
  assert.equal(s.apis.length, 1)
})

test('stages: changing an earlier stage takes its approval away and flags the later ones for review', () => {
  const d = staged()
  approveStage(d, 'api')
  assert.equal(stageStates(d).api, 'approved')
  const next = structuredClone(d)
  next.requirements[0].text = 'Book a room for a team'
  assert.deepEqual(restage(d, next), ['requirements'])
  assert.equal(stageStates(next).requirements, 'draft')
  assert.equal(stageStates(next).api, 'review') // can't be changed until requirements are approved again
  approveStage(next, 'requirements')
  assert.equal(stageStates(next).api, 'review')
  approveStage(next, 'api')
  assert.equal(stageStates(next).api, 'approved')
  // moving things on the board or answering a question changes no stage
  const moved = { ...structuredClone(next), positions: { 'f-goal': { x: 1, y: 2 } } }
  assert.deepEqual(restage(next, moved), [])
})

test('stages: a discovery approved before stages existed keeps its core stages approved', () => {
  const d = normalizeDiscovery({ status: 'approved', goal: 'g' })
  assert.equal(d.status, 'approved')
  assert.equal(stageStates(d).design, 'approved')
})

test("nfr: confirmed answers are the user's; Claude's rewrite keeps them", () => {
  const d = normalizeDiscovery({ requirements: [{ id: 'r1', text: 'Book' }], nfr: { scale: { users: 500 }, readWrite: 'balanced' } })
  answerNfr(d, 'scale', { users: 20000 })
  answerNfr(d, 'latency', { r1: 300 })
  assert.deepEqual(d.nfr.confirmed, ['scale', 'latency'])
  const next = mergeDiscovery(d, { requirements: [{ id: 'r1', text: 'Book', latencyMs: 2000 }], nfr: { scale: { users: 10 }, readWrite: 'read-heavy' } })
  assert.equal(next.nfr.scale.users, 20000)
  assert.equal(next.requirements[0].latencyMs, 300)
  assert.equal(next.nfr.readWrite, 'read-heavy') // not confirmed: Claude may change it
  assert.throws(() => answerNfr(d, 'security', []), /key must be one of/)
})

test('estimates: requests per second with the working; what is missing stays open', () => {
  assert.deepEqual(requestRate({ scale: { users: 1000 } }).open, ['share of users active on a day', 'requests per active user a day', 'peak vs average'])
  const r = requestRate({ scale: { users: 100000, activeShare: 0.2, requestsPerUser: 50, peakFactor: 3 }, readWrite: 'read-heavy' })
  assert.ok(Math.abs(r.avg - 11.574) < 0.01)
  assert.ok(Math.abs(r.peak - 34.72) < 0.01)
  assert.deepEqual(r.working, ['100k users × 20% active = 20k active a day', '× 50 requests ÷ 86,400 s = 12 req/s on average', '× 3 at peak = 35 req/s', 'read-heavy: about 31 reads and 3.5 writes per second at peak'])
})

test('estimates: storage needs retention, volume, files and the data model', () => {
  const nfr = { scale: { users: 10000 }, storage: { retention: '1 year', recordsPerUser: 30, files: 'none' } }
  assert.deepEqual(storageEstimate(nfr, []).open, ['the data model (record sizes come from it)'])
  const entities = [{ name: 'Booking', fields: [{ name: 'id', type: 'uuid' }, { name: 'room', type: 'uuid' }, { name: 'starts', type: 'timestamp' }, { name: 'note', type: 'string' }] }]
  const s = storageEstimate(nfr, entities)
  assert.equal(s.bytes, 10000 * 30 * 12 * (40 + 16 + 16 + 8 + 64))
  assert.equal(s.working.at(-1), '≈ 518 MB over 1 year')
  assert.match(storageEstimate({ ...nfr, storage: { ...nfr.storage, retention: 'forever', files: 'some' } }, entities).open[0], /MB of files/)
})

test('validation: references between stages must exist', () => {
  const d = normalizeDiscovery({
    requirements: [{ id: 'r1', text: 'Book' }],
    apis: [{ id: 'a1', method: 'post', path: '/b', summary: 'Book', serves: ['r1', 'r9'] }, { method: 'POST', path: '/b', summary: 'Again', serves: [] }],
    entities: [{ id: 'e1', name: 'Booking', fields: [{ name: 'room', type: 'uuid', ref: 'e9' }] }],
    relations: [{ from: 'e1', to: 'e2', kind: '1-n' }],
    screens: [{ name: 'Home', purpose: 'p', calls: ['a9'] }],
  })
  assert.deepEqual(validateDiscovery(d), [
    'Endpoint POST /b serves unknown requirement r9',
    'Two endpoints are POST /b',
    'Field Booking.room refers to unknown entity e9',
    'A relation refers to unknown entity e2',
    'Screen "Home" calls unknown endpoint a9',
  ])
})

test('board: a header per stage, left to right; stages not started yet hold one placeholder', async () => {
  const { layoutBoard } = await import('../src/adapters/ui/views/discovery/boardLayout.js')
  const board = layoutBoard(staged())
  const stages = board.nodes.filter((n) => n.type === 'stage')
  assert.deepEqual(stages.map((n) => [n.id, n.data.state]), [['stage-requirements', 'approved'], ['stage-api', 'draft'], ['stage-data', 'locked'], ['stage-design', 'locked'], ['stage-screens', 'off']])
  for (let i = 1; i < stages.length; i++) assert.ok(stages[i].position.x > stages[i - 1].position.x + stages[i - 1].style.width)
  const frames = new Map(board.nodes.filter((n) => n.type === 'frame').map((n) => [n.id, n]))
  assert.ok(frames.has('f-api') && frames.has('f-wait-data') && frames.has('f-wait-design'))
  assert.equal(frames.get('f-wait-screens').data.action, 'screens')
  assert.equal(frames.get('f-api').data.stage, 'api')
})

test('stages: a stage waits for the one before it to be approved again after a review', () => {
  const d = staged()
  approveStage(d, 'api')
  const next = structuredClone(d)
  next.requirements[0].text = 'Book a room for a team'
  restage(d, next)
  approveStage(next, 'requirements')
  assert.equal(stageStates(next).api, 'review')
  next.entities = [{ id: 'e1', name: 'Booking', fields: [] }]
  assert.throws(() => approveStage(next, 'data'), /API needs review first/)
  approveStage(next, 'api')
  approveStage(next, 'data')
  assert.equal(stageStates(next).data, 'approved')
})

test('drafting: set when the user approves on the board; cleared once Claude writes that stage or the stage is reopened', () => {
  const d = staged()
  approveStage(d, 'api')
  startDrafting(d, 'data', '2026-12-12T10:00:00.000Z')
  assert.deepEqual(normalizeDiscovery(d).drafting, { stage: 'data', since: '2026-12-12T10:00:00.000Z' })
  // writing something else (a question) leaves it; writing the data model clears it
  assert.equal(mergeDiscovery(d, { questions: [{ text: 'Soft delete?' }] }).drafting.stage, 'data')
  assert.equal(mergeDiscovery(d, { entities: [{ name: 'Booking', fields: [{ name: 'id', type: 'uuid' }] }] }).drafting, null)
  reopenStage(d, 'api')
  assert.equal(d.drafting, null)
})

test("discovery: new questions don't remove the ones the user answered; open ones Claude leaves out are withdrawn", () => {
  const cur = normalizeDiscovery({
    questions: [{ id: 'q1', text: 'Mobile app?', answer: 'No' }, { id: 'q2', text: 'Budget?' }],
    assumptions: [{ id: 'm1', text: 'SSO', status: 'confirmed' }, { id: 'm2', text: 'React', status: 'rejected', note: 'Vue' }, { id: 'm3', text: 'AWS' }],
  })
  const next = mergeDiscovery(cur, { questions: [{ id: 'q3', text: 'Which calendar?' }], assumptions: [{ id: 'm4', text: 'Postgres' }] })
  assert.deepEqual(next.questions.map((q) => [q.id, q.answer]), [['q1', 'No'], ['q3', undefined]])
  assert.deepEqual(next.assumptions.map((a) => [a.id, a.status]), [['m1', 'confirmed'], ['m2', 'rejected'], ['m4', 'open']])
  assert.equal(next.assumptions[1].note, 'Vue')
  // sending an answered question again (reworded, same id) keeps one copy with its answer
  const again = mergeDiscovery(next, { questions: [{ id: 'q1', text: 'A mobile app too?' }] })
  assert.deepEqual(again.questions.map((q) => [q.id, q.text, q.answer]), [['q1', 'A mobile app too?', 'No']])
})

test('design: a user journey for every person, a system flow for every must-have feature', () => {
  const flow = (extra) => ({ nodes: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], edges: [{ from: 'a', to: 'b' }], ...extra })
  const d = normalizeDiscovery({
    actors: [{ id: 'u1', name: 'Visitor' }, { id: 'u2', name: 'Link owner' }, { id: 'u3', name: 'Analytics', kind: 'system' }],
    requirements: [{ id: 'r1', text: 'Open a short link' }, { id: 'r2', text: 'Shorten a link' }, { id: 'r3', text: 'Export clicks', priority: 'could' }],
    diagrams: [flow({ kind: 'journey', actor: 'Link owner', title: 'Shorten a link' }), flow({ kind: 'overall', covers: ['r1'] })],
  })
  const { missing } = stageReadiness(d, 'design')
  assert.ok(missing.includes('a user journey for Visitor'))
  assert.ok(!missing.some((m) => m.includes('Link owner') || m.includes('Analytics'))) // by name; systems need none
  assert.ok(missing.includes('a system flow for "Shorten a link"'))
  assert.ok(!missing.some((m) => m.includes('Open a short link') || m.includes('Export clicks'))) // covered; not a must
})

test('validation: architecture actors say what they do; journeys and system flows point at what exists', () => {
  const d = normalizeDiscovery({
    requirements: [{ id: 'r1', text: 'Open' }],
    diagrams: [
      { kind: 'architecture', nodes: [{ id: 'v', label: 'Visitor', type: 'actor' }, { id: 'o', label: 'Owner', type: 'actor' }, { id: 'app', label: 'App', type: 'process' }], edges: [{ from: 'v', to: 'app', label: 'uses' }] },
      { kind: 'journey', actor: 'Nobody', title: 'J', nodes: [], edges: [] },
      { kind: 'overall', title: 'F', covers: ['r9'], nodes: [], edges: [] },
    ],
  })
  assert.deepEqual(validateDiscovery(d), [
    'Architecture: say what Visitor does on its arrow ("opens a short link"), not "uses"',
    'Architecture: Owner has no arrow to the part it uses',
    'Journey "J" is for unknown actor Nobody',
    'System flow "F" covers unknown requirement r9',
  ])
})

test('screens: asking needs an order; screens first holds the implementation until they are approved', () => {
  const d = staged()
  approveStage(d, 'api')
  assert.throws(() => requestScreens(d), /order must be one of backend-first, screens-first/)
  requestScreens(d, 'screens-first')
  assert.equal(holdsImplementation(d), true)
  const next = mergeDiscovery(d, { screens: [{ id: 's1', name: 'Home', purpose: 'p', calls: ['a1'], mockup: '<main>Home</main>' }], mockupCss: 'main { padding: 8px }' })
  approveStage(next, 'screens')
  assert.equal(holdsImplementation(next), false)
  const other = staged()
  approveStage(other, 'api')
  requestScreens(other, 'backend-first')
  assert.equal(holdsImplementation(other), false)
})

test('mockups: markup and CSS only, nothing from outside, links to screens that exist', () => {
  const d = normalizeDiscovery({
    screens: [
      { id: 's1', name: 'Home', purpose: 'p', calls: [], mockup: '<button data-screen="s2">My links</button><script>x()</script><img src="https://x.io/a.png">' },
      { id: 's2', name: 'Links', purpose: 'p', calls: [], mockup: '<a data-screen="s9" onclick="go()">Back</a>' },
      { id: 's3', name: 'Empty', purpose: 'p', calls: [] },
    ],
    mockupCss: "@import url('https://fonts.x/a.css');",
  })
  assert.deepEqual(validateDiscovery(d), [
    'Screen "Home": the mockup has a script or an on… handler; mockups are markup and CSS only',
    'Screen "Home": the mockup loads something from outside; draw images as boxes and use the shared stylesheet',
    'Screen "Links": the mockup has a script or an on… handler; mockups are markup and CSS only',
    'Screen "Links" links to unknown screen s9',
    'The mockup stylesheet loads something from outside (@import or url(http…)); keep it self-contained',
  ])
  d.stages.screens.requested = true
  assert.ok(stageReadiness(d, 'screens').missing.includes('a mockup for "Empty"'))
})

test('screens: who drafts them is the user\'s choice; one screen can be written without touching the others', () => {
  const d = staged()
  approveStage(d, 'api')
  assert.throws(() => requestScreens(d, 'backend-first', 'huge'), /drafters must be one of low, medium, self/)
  requestScreens(d, 'backend-first', 'low')
  assert.deepEqual([d.stages.screens.order, d.stages.screens.drafters], ['backend-first', 'low'])
  let next = mergeDiscovery(d, { screens: [{ id: 's1', name: 'Home', purpose: 'p', calls: [] }, { id: 's2', name: 'Links', purpose: 'p', calls: [] }] })
  next = mergeDiscovery(next, { screens: withScreen(next, { id: 's2', mockup: '<main>Links</main>' }) })
  assert.deepEqual(next.screens.map((s) => [s.id, s.name, s.mockup]), [['s1', 'Home', ''], ['s2', 'Links', '<main>Links</main>']])
  assert.throws(() => withScreen(next, { name: 'x' }), /needs its id/)
})
