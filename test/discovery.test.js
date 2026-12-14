import test from 'node:test'
import assert from 'node:assert/strict'
import { NODE_TYPES, syncAnswerDecisions, answerNfr, answerQuestion, confirmNfr, discoveryReadiness, stageReadiness, withScreen, decideAssumption, emptyDiscovery, mergeDiscovery, normalizeDiscovery, validateDiscovery } from '../src/domain/discovery/model.js'
import { approveStage, holdsImplementation, reopenStage, requestScreens, restage, stageStates, startDrafting } from '../src/domain/discovery/stages.js'
import { NFR_KEYS, requestRate, storageEstimate } from '../src/domain/discovery/nfr.js'
import { progressStatus, sectionProgress } from '../src/domain/discovery/progress.js'
import { answerDiscovery, decideDiscoveryAssumption } from '../src/application/usecases/discovery.js'
import { liveDrafting, DRAFTING_TIMEOUT_MS } from '../src/domain/discovery/stages.js'
import { markDrafting, readDiscovery, writeDiscovery } from '../src/application/usecases/discovery.js'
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
  assert.equal(r.open.length, 7) // 6 NFR tiles + its question (requirements is the default stage)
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
  const b = normalizeDiscovery({ goal: 'g', questions: [{ id: 'q1', text: 'Which frontend?' }], diagrams: [{ id: 'd1', kind: 'overall', nodes: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], edges: [{ from: 'a', to: 'b' }] }] })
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
  assert.deepEqual(normalizeDiscovery(d).drafting, { stage: 'data', since: '2026-12-12T10:00:00.000Z', touched: '2026-12-12T10:00:00.000Z' })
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

test('validation: architecture actors are flagged (an older plan still loads); journeys and system flows point at what exists', () => {
  const d = normalizeDiscovery({
    actors: [{ id: 'u1', name: 'Visitor' }],
    requirements: [{ id: 'r1', text: 'Open' }],
    diagrams: [
      { kind: 'architecture', nodes: [{ id: 'v', label: 'Visitor', type: 'actor' }, { id: 'o', label: 'Owner', type: 'actor' }, { id: 'app', label: 'App', type: 'process' }], edges: [{ from: 'v', to: 'app', label: 'uses' }] },
      { kind: 'journey', actor: 'Nobody', title: 'J', nodes: [], edges: [] },
      { kind: 'overall', title: 'F', covers: ['r9'], nodes: [], edges: [] },
    ],
  })
  assert.deepEqual(validateDiscovery(d), [
    'Architecture "Architecture" shows only logical parts (process/system); draw the deployable pieces with client, gateway, service, worker, database, cache, queue, storage, volume or external nodes',
    'Architecture: say the technology (name and version) in tech for App',
    'Architecture: drop the actor nodes (Visitor, Owner); start at the clients and name who uses each in its usedBy',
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

test('validation: architecture nodes name their technology and use infrastructure kinds', () => {
  const node = (id, type, tech) => ({ id, label: id, type, ...(tech && { tech }) })
  const d = normalizeDiscovery({
    diagrams: [{ kind: 'architecture', nodes: [node('Browser', 'client'), node('API', 'service', 'FastAPI'), node('DB', 'database'), node('Cache', 'cache', 'Redis 7')], edges: [{ from: 'Browser', to: 'API', label: 'HTTP :8000' }, { from: 'API', to: 'DB', label: 'SQL :5432/x' }] }],
  })
  assert.deepEqual(validateDiscovery(d), ['Architecture: say the technology (name and version) in tech for DB'])
  d.diagrams[0].nodes[2].tech = 'PostgreSQL 16'
  assert.deepEqual(validateDiscovery(d), [])
  assert.ok(NODE_TYPES.includes('worker') && NODE_TYPES.includes('system'))
})

// ── cost removed, custom non-functional tiles ──────────────────────────────

const offline = { id: 'n1', title: 'Offline use', ask: 'Must it work without a connection?', why: 'Needs local storage and sync', options: ['Online only', 'Read offline', 'Full offline'], answer: 'Read offline' }
const openTitles = (d) => stageReadiness(d, 'requirements').open

test('nfr: cost is gone; a saved plan that still has it loads without a blocking tile', () => {
  assert.ok(!NFR_KEYS.includes('cost'))
  const d = normalizeDiscovery({ nfr: { cost: 'Under $100 / month', confirmed: ['cost', 'scale'] } })
  assert.equal('cost' in d.nfr, false)
  assert.deepEqual(d.nfr.confirmed, ['scale'])
  assert.ok(!openTitles(d).includes('Cost'))
  assert.deepEqual(validateDiscovery(d), [])
  assert.throws(() => answerNfr(d, 'cost', 'x'), /key must be one of/)
})

test('nfr custom: Claude adds tiles; they are normalized and open', () => {
  const d = mergeDiscovery({}, { goal: 'g', nfr: { custom: [offline, { title: 'Audit log', ask: 'Who changed what?' }, { title: '', ask: '' }] } })
  assert.equal(d.nfr.custom.length, 2)
  assert.equal(d.nfr.custom[0].status, 'open')
  assert.ok(d.nfr.custom[1].id)
  assert.deepEqual(d.nfr.custom.map((c) => c.options), [offline.options, undefined])
  assert.ok(openTitles(d).includes('Offline use'))
  // sending only custom tiles leaves the other answers alone, and tiles left out stay
  const more = mergeDiscovery(mergeDiscovery(d, { nfr: { readWrite: 'balanced' } }), { nfr: { custom: [{ title: 'i18n', ask: 'Which languages?' }] } })
  assert.equal(more.nfr.readWrite, 'balanced')
  assert.equal(more.nfr.custom.length, 3)
})

test('nfr custom: open tiles block, answering or rejecting unblocks', () => {
  const d = mergeDiscovery({}, { nfr: { custom: [offline, { id: 'n2', title: 'Audit log', ask: 'Who changed what?' }] } })
  assert.deepEqual(openTitles(d).filter((t) => ['Offline use', 'Audit log'].includes(t)), ['Offline use', 'Audit log'])
  answerNfr(d, 'n1', 'Full offline')
  assert.equal(d.nfr.custom[0].answer, 'Full offline')
  assert.equal(d.nfr.custom[0].status, 'confirmed')
  assert.ok(!openTitles(d).includes('Offline use'))
  decideAssumption(d, 'n2', 'rejected')
  assert.ok(!openTitles(d).includes('Audit log'))
  confirmNfr(d, 'n1', false)
  assert.ok(openTitles(d).includes('Offline use'))
  confirmNfr(d, 'n1', true) // confirms the suggestion as it is
  assert.ok(!openTitles(d).includes('Offline use'))
  assert.throws(() => confirmNfr(normalizeDiscovery({ nfr: { custom: [{ id: 'z', title: 't', ask: 'a' }] } }), 'z', true), /no answer/)
})

test("nfr custom: the user's confirmed and rejected tiles survive Claude's rewrite", () => {
  const d = mergeDiscovery({}, { nfr: { custom: [offline, { id: 'n2', title: 'Audit log', ask: 'Who changed what?', answer: 'Yes' }, { id: 'n3', title: 'i18n', ask: 'Languages?', answer: 'English' }] } })
  answerNfr(d, 'n1', 'Full offline')
  decideAssumption(d, 'n2', 'rejected')
  const next = mergeDiscovery(d, { nfr: { custom: [{ ...offline, answer: 'Online only', status: 'open' }, { id: 'n2', title: 'Audit log', ask: 'Who changed what?', status: 'open' }, { id: 'n3', title: 'i18n', ask: 'Languages?', answer: 'English, German' }] } })
  const by = Object.fromEntries(next.nfr.custom.map((c) => [c.id, c]))
  assert.equal(by.n1.answer, 'Full offline')
  assert.equal(by.n1.status, 'confirmed')
  assert.equal(by.n2.status, 'rejected')
  assert.equal(by.n3.answer, 'English, German') // still open: Claude may change it
})

test('nfr custom: added after requirements are approved, it reopens Requirements and keeps later approvals for review', () => {
  const d = staged()
  approveStage(d, 'api')
  const next = mergeDiscovery(d, { nfr: { custom: [offline] } })
  assert.equal(stageStates(next).requirements, 'draft')
  assert.equal(stageStates(next).api, 'review')
  assert.equal(next.stages.api.approved, d.stages.api.approved) // not wiped
  assert.ok(openTitles(next).includes('Offline use'))
})

// ── architecture: clients with usedBy, groups, volumes ──────────────────────

const infra = (extra = {}) =>
  normalizeDiscovery({
    actors: [{ id: 'u1', name: 'Visitor' }, { id: 'u2', name: 'Link owner' }],
    diagrams: [
      {
        id: 'arch',
        kind: 'architecture',
        groups: [
          { id: 'compose', label: 'docker-compose', kind: 'network', tech: 'Docker Compose' },
          { id: 'appc', label: 'app', kind: 'container', parent: 'compose' },
          { id: 'pgc', label: 'postgres', kind: 'container', parent: 'compose' },
        ],
        nodes: [
          { id: 'web', label: 'Web browser', type: 'client', usedBy: 'Visitor' },
          { id: 'api', label: 'API client', type: 'client', usedBy: ['u2'] },
          { id: 'app', label: 'App', type: 'service', tech: 'FastAPI', group: 'appc' },
          { id: 'job', label: 'Cleanup', type: 'worker', tech: 'asyncio task', group: 'appc' },
          { id: 'db', label: 'PostgreSQL', type: 'database', tech: 'PostgreSQL 16', group: 'pgc' },
          { id: 'vol', label: 'pgdata', type: 'volume', tech: 'Docker volume', group: 'compose' },
        ],
        edges: [
          { from: 'web', to: 'app', label: 'HTTP :8000' },
          { from: 'api', to: 'app', label: 'HTTP :8000' },
          { from: 'app', to: 'db', label: 'SQL postgres:5432' },
          { from: 'job', to: 'db', label: 'SQL' },
          { from: 'db', to: 'vol', label: 'mount' },
        ],
        ...extra,
      },
    ],
  })

test('architecture: clients name their users in usedBy (a string becomes a list); every client needs an arrow; volumes are infrastructure', () => {
  const d = infra()
  assert.deepEqual(d.diagrams[0].nodes[0].usedBy, ['Visitor'])
  assert.deepEqual(validateDiscovery(d), [])
  assert.ok(NODE_TYPES.includes('volume'))
  d.diagrams[0].edges = d.diagrams[0].edges.filter((e) => e.from !== 'api')
  d.diagrams[0].nodes[0].usedBy = ['Nobody']
  assert.deepEqual(validateDiscovery(d), ['Architecture: client Web browser is used by unknown actor Nobody', 'Architecture: client API client has no arrow to the part it talks to'])
  // journeys keep their actors
  const j = normalizeDiscovery({ actors: [{ id: 'u1', name: 'Visitor' }], diagrams: [{ kind: 'journey', actor: 'u1', nodes: [{ id: 'a', label: 'Visitor', type: 'actor' }, { id: 'b', label: 'Open the link' }], edges: [{ from: 'a', to: 'b' }] }] })
  assert.deepEqual(validateDiscovery(j), [])
})

test('architecture: groups must exist, and a group cannot end up inside itself', () => {
  const d = infra()
  d.diagrams[0].groups.push({ id: 'x', label: 'X', kind: 'host', parent: 'y' }, { id: 'y', label: 'Y', kind: 'host', parent: 'x' }, { id: 'z', label: 'Z', kind: 'host', parent: 'nope' })
  d.diagrams[0].nodes[2].group = 'gone'
  assert.deepEqual(validateDiscovery(d), [
    'Diagram "Architecture": group Z sits in unknown group nope',
    'Diagram "Architecture": App is in unknown group gone',
    'Diagram "Architecture": group X ends up inside itself (parent loop)',
    'Diagram "Architecture": group Y ends up inside itself (parent loop)',
  ])
  assert.equal(normalizeDiscovery({ diagrams: [{ kind: 'architecture', groups: [{ id: 'g', label: 'G', kind: 'odd' }], nodes: [], edges: [] }] }).diagrams[0].groups[0].kind, 'network')
})

test('architecture layout: clients on top, data below, groups wrap their members (nested), worker inside its container', async () => {
  const { layoutArchitecture } = await import('../src/adapters/ui/views/discovery/diagramLayout.js')
  const d = infra()
  // a group loop and an unknown group still lay out (as top-level groups)
  d.diagrams[0].groups.push({ id: 'x', label: 'X', kind: 'host', parent: 'x' })
  const laid = layoutArchitecture(d.diagrams[0], (u) => ({ u2: 'Link owner' })[u] || u)
  const at = new Map(laid.items.map((it) => [it.id, it]))
  const inside = (a, g) => a.pos.x >= g.pos.x && a.pos.y >= g.pos.y && a.pos.x + a.width <= g.pos.x + g.width && a.pos.y + a.height <= g.pos.y + g.height
  assert.ok(at.get('web').pos.y < at.get('app').pos.y && at.get('app').pos.y < at.get('db').pos.y && at.get('db').pos.y < at.get('vol').pos.y)
  for (const [n, g] of [['app', 'g:appc'], ['job', 'g:appc'], ['db', 'g:pgc'], ['vol', 'g:compose'], ['g:appc', 'g:compose'], ['g:pgc', 'g:compose']]) assert.ok(inside(at.get(n), at.get(g)), `${n} in ${g}`)
  assert.ok(at.has('g:x'))
  assert.deepEqual(at.get('api').data.users, ['Link owner'])
  // no two boxes overlap; arrows are routed with their labels placed
  const boxes = laid.items.filter((it) => it.type === 'dnode')
  for (const a of boxes) for (const b of boxes) if (a !== b) assert.ok(a.pos.x + a.width <= b.pos.x || b.pos.x + b.width <= a.pos.x || a.pos.y + a.height <= b.pos.y || b.pos.y + b.height <= a.pos.y, `${a.id} overlaps ${b.id}`)
  assert.ok(laid.edges.every((e) => e.type === 'routed' && e.data.points.length >= 2 && e.data.labelAt))
})

test('board: an architecture box the user moved stays put, its group follows it, and its arrows join the facing sides', async () => {
  const { layoutBoard } = await import('../src/adapters/ui/views/discovery/boardLayout.js')
  const d = infra()
  const pos = (layout, id) => layout.nodes.find((n) => n.id === id)
  const grid = layoutBoard(d)
  const job = pos(grid, 'arch:job').position
  const want = { x: job.x + 400, y: job.y }
  const moved = layoutBoard(d, {}, { 'arch:job': want })
  assert.deepEqual(pos(moved, 'arch:job').position, want)
  const group = pos(moved, 'arch:g:appc')
  assert.ok(group.position.x + group.style.width >= want.x + 172)
  const e = moved.edges.find((x) => x.source === 'arch:job')
  assert.equal(e.type, 'step')
  assert.deepEqual([e.sourceHandle, e.targetHandle], ['bottom-out', 'top-in'])
  assert.equal(moved.edges.find((x) => x.source === 'arch:web').type, 'routed')
})

// ── board changes → one message to Claude ──────────────────────────────────
import { BATCH_MS, changesMessage, createBatcher, settledChanges } from '../src/domain/discovery/boardChanges.js'

const board = () =>
  normalizeDiscovery({
    goal: 'g',
    requirements: [{ id: 'r1', text: 'Shorten a link', priority: 'must' }],
    assumptions: [{ id: 'm1', text: 'Redis as a cache' }],
    questions: [{ id: 'q1', text: 'Which frontend?' }],
    nfr: { custom: [{ id: 'n1', title: 'Offline use', ask: 'Offline?' }] },
  })
const edit = (d, fn) => {
  const n = structuredClone(d)
  fn(n)
  return n
}
const fakeTimers = () => {
  let fn = null
  let at = null
  return { setTimer: (f, ms) => ((fn = f), (at = ms), 1), clearTimer: () => (fn = null), fire: () => fn?.(), get at() { return at } }
}

test('settledChanges lists each settled item with its id', () => {
  const a = board()
  const b = edit(a, (d) => {
    answerQuestion(d, 'q1', 'React SPA')
    decideAssumption(d, 'm1', 'rejected', 'No cache')
    answerNfr(d, 'availability', '99.95%')
    d.nfr.custom[0].status = 'confirmed'
    d.nfr.custom[0].answer = 'Yes'
  })
  const text = changesMessage(settledChanges(a, b))
  assert.match(text, /^I answered on the board:/)
  assert.match(text, /• Q q1 'Which frontend\?' → 'React SPA'/)
  assert.match(text, /• Rejected assumption m1 'Redis as a cache' \(No cache\)/)
  assert.match(text, /Availability \(nfr availability\) → 99\.95%/)
  assert.match(text, /Confirmed custom tile n1 'Offline use' → 'Yes'/)
  assert.match(text, /Update what these affect\.$/)
  assert.deepEqual(settledChanges(b, b), [])
})

test('batcher sends one message after the quiet window', () => {
  const t = fakeTimers()
  const sent = []
  const batch = createBatcher({ send: (x) => sent.push(x), ...t })
  const a = board()
  const b = edit(a, (d) => answerQuestion(d, 'q1', 'R'))
  const c = edit(b, (d) => answerQuestion(d, 'q1', 'React SPA'))
  const e = edit(c, (d) => answerNfr(d, 'availability', '99.9%'))
  batch.add(settledChanges(a, b))
  batch.add(settledChanges(b, c))
  batch.add(settledChanges(c, e))
  assert.equal(sent.length, 0)
  assert.equal(t.at, BATCH_MS)
  t.fire()
  assert.equal(sent.length, 1)
  assert.equal((sent[0].match(/•/g) || []).length, 2) // the question counted once, latest answer
  assert.match(sent[0], /'React SPA'/)
  assert.doesNotMatch(sent[0], /'R'/)
})

test('batcher drops an edit that is undone and flushes on demand', () => {
  const t = fakeTimers()
  const sent = []
  const batch = createBatcher({ send: (x) => sent.push(x), ...t })
  const a = board()
  const b = edit(a, (d) => answerQuestion(d, 'q1', 'X'))
  batch.add(settledChanges(a, b))
  batch.add(settledChanges(b, a))
  assert.equal(batch.size(), 0)
  t.fire()
  assert.equal(sent.length, 0)
  batch.add(settledChanges(a, b))
  batch.flush()
  assert.equal(sent.length, 1)
})

test('only the board notifies: the MCP and use-case paths never touch the batcher', () => {
  for (const f of ['src/adapters/mcp/tools.js', 'src/application/usecases/discovery.js', 'src/adapters/http/routes.js']) {
    assert.doesNotMatch(fs.readFileSync(f, 'utf8'), /boardChanges|createBatcher/, f)
  }
  // An MCP-style write (answerQuestion on the domain) produces no message by itself.
  const t = fakeTimers()
  const sent = []
  createBatcher({ send: (x) => sent.push(x), ...t })
  answerQuestion(board(), 'q1', 'React SPA')
  t.fire()
  assert.equal(sent.length, 0)
})

// ── Partial writes: cards arrive one at a time ──
const T0 = Date.parse('2026-01-01T10:00:00Z')
const ctxOf = () => ({ repo: memRepo() })

test('partial write: lists merge by id, so what was written before keeps its ids and place', () => {
  let d = mergeDiscovery({}, { title: 'Rooms', goal: 'Book rooms', actors: [{ id: 'u1', name: 'Employee' }] }, { partial: true })
  d = mergeDiscovery(d, { actors: [{ id: 'u2', name: 'Admin' }] }, { partial: true })
  assert.deepEqual(d.actors.map((a) => a.id), ['u1', 'u2'])
  d = mergeDiscovery(d, { actors: [{ id: 'u1', name: 'Staff' }] }, { partial: true })
  assert.deepEqual(d.actors.map((a) => `${a.id}:${a.name}`), ['u1:Staff', 'u2:Admin'])
  assert.equal(d.goal, 'Book rooms')
  // without partial a list still replaces the whole list
  assert.deepEqual(mergeDiscovery(d, { actors: [{ id: 'u3', name: 'Guest' }] }).actors.map((a) => a.id), ['u3'])
})

test('partial write: apis, diagrams, entities and relations are appended, not replaced', () => {
  let d = approved('requirements')
  d = mergeDiscovery(d, { apis: [{ id: 'a1', method: 'GET', path: '/a', summary: 'A' }] }, { partial: true })
  d = mergeDiscovery(d, { apis: [{ id: 'a2', method: 'GET', path: '/b', summary: 'B' }] }, { partial: true })
  assert.deepEqual(d.apis.map((a) => a.id), ['a1', 'a2'])
  d = approved('requirements', 'api', d)
  d = mergeDiscovery(d, { entities: [{ id: 'e1', name: 'Room' }, { id: 'e2', name: 'Booking' }] }, { partial: true })
  d = mergeDiscovery(d, { relations: [{ from: 'e1', to: 'e2', kind: '1-n' }] }, { partial: true })
  d = mergeDiscovery(d, { relations: [{ from: 'e1', to: 'e2', kind: 'n-n' }, { from: 'e2', to: 'e1', kind: '1-1' }] }, { partial: true })
  assert.equal(d.entities.length, 2)
  assert.deepEqual(d.relations.map((r) => r.kind), ['n-n', '1-1'])
  d = approved('requirements', 'api', 'data', d)
  d = mergeDiscovery(d, { diagrams: [{ id: 'g1', kind: 'architecture', nodes: [], edges: [] }] }, { partial: true })
  d = mergeDiscovery(d, { diagrams: [{ id: 'g2', kind: 'journey', nodes: [], edges: [] }] }, { partial: true })
  assert.deepEqual(d.diagrams.map((x) => x.id), ['g1', 'g2'])
})

function approved(...stages) {
  const last = stages.at(-1)
  const base = typeof last === 'object' ? last : normalizeDiscovery({})
  const d = structuredClone(base)
  for (const s of stages.filter((x) => typeof x === 'string')) d.stages[s].approved = d.rev || 0
  return d
}

test('partial write: an open question left out is not withdrawn (a whole-stage write still withdraws it)', () => {
  let d = mergeDiscovery({}, { questions: [{ id: 'q1', text: 'Mobile?' }, { id: 'q2', text: 'SSO?' }] }, { partial: true })
  d = mergeDiscovery(d, { questions: [{ id: 'q3', text: 'Regions?' }] }, { partial: true })
  assert.deepEqual(d.questions.map((q) => q.id), ['q1', 'q2', 'q3'])
  d = mergeDiscovery(d, { assumptions: [{ id: 'm1', text: 'x' }] }, { partial: true })
  assert.equal(d.questions.length, 3)
  const whole = mergeDiscovery(d, { questions: [{ id: 'q3', text: 'Regions?' }] })
  assert.deepEqual(whole.questions.map((q) => q.id), ['q3'])
})

test("partial write: what the user settled survives (answers, decisions, confirmed tiles, latency)", () => {
  let d = mergeDiscovery({}, { requirements: [{ id: 'r1', text: 'Book', priority: 'must' }], questions: [{ id: 'q1', text: 'Mobile?' }], assumptions: [{ id: 'm1', text: 'SSO' }], nfr: { custom: [{ id: 'n1', title: 'Audit', ask: 'Audit trail?' }], availability: '99.9%' } }, { partial: true })
  answerQuestion(d, 'q1', 'yes')
  decideAssumption(d, 'm1', 'rejected', 'Email login')
  answerNfr(d, 'n1', 'Yes, 1 year')
  confirmNfr(d, 'availability', true)
  answerNfr(d, 'latency', { r1: 300 })
  // Claude resends the same items undecided, as a later piece
  d = mergeDiscovery(d, { requirements: [{ id: 'r1', text: 'Book a room', priority: 'must' }], questions: [{ id: 'q1', text: 'Mobile?' }], assumptions: [{ id: 'm1', text: 'SSO' }], nfr: { custom: [{ id: 'n1', title: 'Audit', ask: 'Audit trail?' }], availability: '99.99%' } }, { partial: true })
  assert.equal(d.questions[0].answer, 'yes')
  assert.equal(d.assumptions[0].status, 'rejected')
  assert.equal(d.nfr.custom[0].answer, 'Yes, 1 year')
  assert.equal(d.nfr.availability, '99.9%')
  assert.equal(d.requirements[0].latencyMs, 300)
  assert.equal(d.requirements[0].text, 'Book a room')
})

test('drafting: set by a write or op, kept by partial writes, ended by done or a whole-stage write', () => {
  const ctx = ctxOf()
  writeDiscovery(ctx, { title: 'Rooms', goal: 'Book rooms' }, { partial: true, drafting: 'requirements', now: T0 })
  let d = ctx.repo.docs.discovery
  assert.equal(d.drafting.stage, 'requirements')
  assert.equal(d.drafting.since, new Date(T0).toISOString())
  writeDiscovery(ctx, { actors: [{ id: 'u1', name: 'Employee' }] }, { partial: true, now: T0 + 60000 })
  d = ctx.repo.docs.discovery
  assert.equal(d.drafting.stage, 'requirements')
  assert.equal(d.drafting.since, new Date(T0).toISOString())
  assert.equal(d.drafting.touched, new Date(T0 + 60000).toISOString())
  writeDiscovery(ctx, { constraints: [{ text: 'EU only' }] }, { partial: true, drafting: 'done', now: T0 + 90000 })
  assert.equal(ctx.repo.docs.discovery.drafting, null)
  // the op form
  markDrafting(ctx, { stage: 'requirements', now: T0 + 100000 })
  assert.equal(ctx.repo.docs.discovery.drafting.stage, 'requirements')
  markDrafting(ctx, { now: T0 + 110000 })
  assert.equal(ctx.repo.docs.discovery.drafting, null)
  assert.throws(() => markDrafting(ctx, { stage: 'nope' }), /stage must be/)
  // a whole-stage write (the old way) still ends it
  markDrafting(ctx, { stage: 'requirements', now: T0 + 120000 })
  writeDiscovery(ctx, { goal: 'New goal' }, { now: T0 + 130000 })
  assert.equal(ctx.repo.docs.discovery.drafting, null)
})

test('drafting lapses by itself after a few quiet minutes; a write refreshes it', () => {
  const ctx = ctxOf()
  markDrafting(ctx, { stage: 'requirements', now: T0 })
  const d = ctx.repo.docs.discovery
  assert.ok(liveDrafting(d, T0 + DRAFTING_TIMEOUT_MS - 1000))
  assert.equal(liveDrafting(d, T0 + DRAFTING_TIMEOUT_MS + 1000), null)
  // a piece written just before the end pushes the deadline out
  writeDiscovery(ctx, { goal: 'g' }, { partial: true, now: T0 + DRAFTING_TIMEOUT_MS - 1000 })
  assert.ok(liveDrafting(ctx.repo.docs.discovery, T0 + DRAFTING_TIMEOUT_MS + 60000))
  // a mark that lapsed is gone on the next read/write, and a partial write doesn't revive it
  writeDiscovery(ctx, { constraints: [{ text: 'c' }] }, { partial: true, now: T0 + 3 * DRAFTING_TIMEOUT_MS })
  assert.equal(ctx.repo.docs.discovery.drafting, null)
  assert.equal(readDiscovery({ repo: ctx.repo }).discovery.drafting, null)
})

test("drafting: an approval's mark (no touched) lapses too, and the board's own saves keep it", () => {
  const d = normalizeDiscovery({})
  startDrafting(d, 'api', new Date(T0).toISOString())
  assert.equal(d.drafting.touched, new Date(T0).toISOString())
  assert.equal(liveDrafting({ drafting: { stage: 'api', since: new Date(T0).toISOString() } }, T0 + DRAFTING_TIMEOUT_MS + 1), null)
  assert.equal(normalizeDiscovery(d).drafting.stage, 'api')
})

test('partial writes are Claude\'s: they never go through the board batcher', () => {
  const sent = []
  const b = createBatcher({ send: (t) => sent.push(t), setTimer: () => 1, clearTimer: () => {} })
  mergeDiscovery({}, { questions: [{ id: 'q1', text: 'x' }] }, { partial: true })
  assert.equal(b.size(), 0)
  assert.equal(sent.length, 0)
})

import { implementationGate, startMessage } from '../src/domain/discovery/implementation.js'

test('Start implementation: enabled only when every core stage is approved', () => {
  const d = normalizeDiscovery({})
  const g = implementationGate(d)
  assert.equal(g.ready, false)
  assert.match(g.hint, /^Approve Requirements, API, Data model and High-level design first$/)
  for (const s of ['requirements', 'api', 'data']) approveStage(d, s)
  assert.equal(implementationGate(d).hint, 'Approve High-level design first')
  approveStage(d, 'design')
  assert.deepEqual(implementationGate(d), { ready: true, hint: '' })
})

test('Start implementation: screens-first holds it until the screens are approved', () => {
  const d = normalizeDiscovery({})
  for (const s of ['requirements', 'api', 'data', 'design']) approveStage(d, s)
  requestScreens(d, 'screens-first', 'self')
  assert.equal(implementationGate(d).ready, false)
  assert.match(implementationGate(d).hint, /Screens/)
  approveStage(d, 'screens')
  assert.equal(implementationGate(d).ready, true)
})

test('Start implementation message: no flows yet vs flows exist', () => {
  assert.equal(startMessage(false), 'Discovery is done. Start implementation: draft the flows from the discovery, then follow the plan protocol (my approval of the flows, or yours in auto mode, then scaffold and the execution plan).')
  assert.match(startMessage(true), /flows already exist, so check them against the discovery/)
  assert.match(startMessage(true), /instead of redrafting/)
})

// ── application decision log, per-stage questions, spacious architecture, progress strip ──

const decisionsOf = (d) => d.appDecisions.map((x) => [x.id, x.title, x.choice, x.stage, x.source, x.status])

test('decision log: answering a question creates its decision, changing updates it, clearing removes it (domain path)', () => {
  const d = normalizeDiscovery({ questions: [{ id: 'q1', text: 'Code alphabet?', why: 'Length of URLs', stage: 'data' }, { id: 'q2', text: 'Mobile app?' }] })
  assert.deepEqual(d.appDecisions, [])
  answerQuestion(d, 'q1', 'base62, 7 characters')
  assert.deepEqual(decisionsOf(d), [['z-q1', 'Code alphabet?', 'base62, 7 characters', 'data', 'question', 'confirmed']])
  assert.equal(d.appDecisions[0].questionId, 'q1')
  assert.equal(d.appDecisions[0].why, 'Length of URLs')
  answerQuestion(d, 'q1', 'base64url, 8 characters')
  assert.deepEqual(decisionsOf(d).map((x) => x[2]), ['base64url, 8 characters'])
  answerQuestion(d, 'q1', '')
  assert.deepEqual(d.appDecisions, [])
  // a question without a stage lands in Requirements
  answerQuestion(d, 'q2', 'No')
  assert.equal(d.appDecisions[0].stage, 'requirements')
  // a withdrawn question keeps what was settled; normalizing again changes nothing
  d.questions = []
  assert.equal(normalizeDiscovery(d).appDecisions.length, 1)
})

test('decision log: board edits (a plain answer written to the question) and MCP op answer both fill it', () => {
  const repo = memRepo()
  repo.writeProject({ name: 'p', folders: [] })
  const ctx = { repo }
  writeDiscovery(ctx, { goal: 'g', questions: [{ id: 'q1', text: 'Expire?', options: ['30 days', 'never'] }] })
  // MCP path
  answerDiscovery(ctx, { questionId: 'q1', answer: '30 days' })
  assert.deepEqual(readDiscovery(ctx).discovery.appDecisions.map((x) => [x.title, x.choice, x.status]), [['Expire?', '30 days', 'confirmed']])
  answerDiscovery(ctx, { questionId: 'q1', answer: '' })
  assert.deepEqual(readDiscovery(ctx).discovery.appDecisions, [])
  // board path: the board sets the answer on a copy and syncs it (DiscoveryView.change)
  const prev = readDiscovery(ctx).discovery
  const next = structuredClone(prev)
  next.questions[0].answer = 'never'
  syncAnswerDecisions(next)
  assert.deepEqual(next.appDecisions.map((x) => x.choice), ['never'])
  // the board reports the answer once (the decision is not reported again)
  assert.equal(settledChanges(prev, next).length, 1)
  // a later write by Claude keeps the log complete, and ignores a Claude-sent copy of an answered one
  const again = mergeDiscovery(next, { questions: [{ id: 'q9', text: 'Other?' }], appDecisions: [{ id: 'z-q1', title: 'x', choice: 'y' }] })
  assert.deepEqual(again.appDecisions.map((x) => [x.title, x.choice]), [['Expire?', 'never']])
})

test("decision log: Claude's own entries are open until confirmed or rejected, count as open for Requirements, and survive its rewrites", () => {
  let d = normalizeDiscovery({ goal: 'g' })
  d = mergeDiscovery(d, { appDecisions: [{ id: 'p1', title: 'Anonymous users can create links', choice: 'yes', stage: 'requirements' }, { id: 'p2', title: 'Link lifetime', choice: '30 days', stage: 'data', why: 'Keeps the table small' }] }, { partial: true })
  assert.deepEqual(d.appDecisions.map((x) => [x.source, x.status]), [['claude', 'open'], ['claude', 'open']])
  let r = discoveryReadiness(d)
  assert.deepEqual(r.stages.requirements.open.slice(-2), ['Anonymous users can create links', 'Link lifetime'])
  assert.equal(r.openDecisions.length, 2)
  assert.equal(r.settled, false)
  decideAssumption(d, 'p1', 'confirmed')
  decideAssumption(d, 'p2', 'rejected', 'make it 7 days')
  assert.deepEqual(d.appDecisions.map((x) => x.status), ['confirmed', 'rejected'])
  assert.equal(discoveryReadiness(d).openDecisions.length, 0)
  assert.equal(discoveryReadiness(d).stages.requirements.open.length, discoveryReadiness(d).stages.requirements.open.filter((o) => o !== 'Link lifetime').length)
  // Claude resends them open: the user's verdict stays; leaving them out keeps settled ones
  const again = mergeDiscovery(d, { appDecisions: [{ id: 'p1', title: 'Anonymous users can create links', choice: 'yes' }, { id: 'p3', title: 'New default', choice: 'x' }] })
  assert.deepEqual(again.appDecisions.map((x) => [x.id, x.status]), [['p2', 'rejected'], ['p1', 'confirmed'], ['p3', 'open']])
  // a user's own entry is confirmed; a stray status or source is normalized
  const mine = normalizeDiscovery({ appDecisions: [{ title: 'Links are public', source: 'user' }, { title: 'T', choice: 'c', status: 'weird' }] })
  assert.deepEqual(mine.appDecisions.map((x) => [x.source, x.status, x.stage]), [['user', 'confirmed', 'requirements'], ['claude', 'open', 'requirements']])
  // confirming one of Claude's entries through the use case
  const repo = memRepo()
  repo.writeProject({ name: 'p', folders: [] })
  writeDiscovery({ repo }, { goal: 'g', appDecisions: [{ id: 'p1', title: 'T', choice: 'c' }] })
  decideDiscoveryAssumption({ repo }, { assumptionId: 'p1', status: 'confirmed' })
  assert.equal(readDiscovery({ repo }).discovery.appDecisions[0].status, 'confirmed')
  assert.throws(() => decideAppDecisionOf(), /./)
})
const decideAppDecisionOf = () => {
  const d = normalizeDiscovery({ questions: [{ id: 'q1', text: 'Q', answer: 'A' }] })
  decideAssumption(d, 'z-q1', 'rejected') // an answer is the user's: nothing to confirm or reject
}

test('questions: each stage keeps the open ones that concern it (Requirements by default), and they block that stage only', () => {
  const d = normalizeDiscovery({
    goal: 'g',
    actors: [{ name: 'Visitor' }],
    requirements: [{ id: 'r1', text: 'Shorten', priority: 'must' }],
    questions: [
      { id: 'a', text: 'Frontend?' },
      { id: 'b', text: 'Rate limit per key?', stage: 'api' },
      { id: 'c', text: 'Soft delete?', stage: 'data' },
      { id: 'e', text: 'Own the DNS?', stage: 'design' },
      { id: 'f', text: 'Dark mode?', stage: 'screens' },
      { id: 'g', text: 'Answered one', stage: 'api', answer: 'yes' },
      { id: 'h', text: 'Bogus stage', stage: 'nope' },
    ],
  })
  assert.equal(d.questions.find((q) => q.id === 'h').stage, 'requirements')
  const r = discoveryReadiness(d)
  const openOf = (s) => r.stages[s].open
  assert.ok(openOf('requirements').includes('Frontend?') && openOf('requirements').includes('Bogus stage'))
  assert.ok(!openOf('requirements').includes('Rate limit per key?'))
  assert.deepEqual(openOf('api'), ['Rate limit per key?'])
  assert.deepEqual(openOf('data'), ['Soft delete?'])
  assert.deepEqual(openOf('design'), ['Own the DNS?'])
  assert.deepEqual(openOf('screens'), ['Dark mode?'])
  // answering the requirements ones settles Requirements although api questions stay open
  for (const id of ['a', 'h']) answerQuestion(d, id, 'x')
  for (const k of NFR_KEYS) if (k !== 'security') confirmNfr(d, k, true)
  d.nfr.security = [{ id: 's1', text: 'Email sign-in', status: 'confirmed' }]
  d.assumptions = []
  assert.equal(discoveryReadiness(d).settled, true)
  assert.equal(discoveryReadiness(d).stages.api.open.length, 1)
})

test('board: a question card in the column of its stage, only for stages that have questions; drafting shows one too', async () => {
  const { layoutBoard } = await import('../src/adapters/ui/views/discovery/boardLayout.js')
  const d = normalizeDiscovery({ goal: 'g', questions: [{ id: 'a', text: 'Frontend?' }, { id: 'b', text: 'Rate limit?', stage: 'api' }, { id: 'c', text: 'Soft delete?', stage: 'data', answer: 'no' }] })
  const nodes = (b) => b.nodes
  const frame = (b, id) => nodes(b).find((n) => n.id === id)
  const laid = layoutBoard(d)
  assert.equal(frame(laid, 'f-questions').data.stage, 'requirements')
  assert.equal(frame(laid, 'f-questions-api').data.stage, 'api')
  assert.equal(frame(laid, 'f-questions-data').data.stage, 'data')
  assert.equal(frame(laid, 'f-questions-design'), undefined)
  assert.ok(nodes(laid).some((n) => n.id === 'q-a' && n.parentId === 'f-questions'))
  assert.ok(nodes(laid).some((n) => n.id === 'q-b' && n.parentId === 'f-questions-api'))
  assert.match(frame(laid, 'f-questions-api').data.sub, /1 open/)
  assert.equal(frame(laid, 'f-questions-data').data.sub, 'all answered')
  // none at all: no empty card in Requirements either
  assert.equal(frame(layoutBoard(normalizeDiscovery({ goal: 'g' })), 'f-questions'), undefined)
  // the Requirements column carries the decision log
  assert.equal(frame(laid, 'f-appdecisions').data.stage, 'requirements')
  assert.equal(frame(laid, 'f-appdecisions').data.count, 1) // the answered data question
  // drafting the design stage: a placeholder for its questions
  const staged = normalizeDiscovery({ goal: 'g', stages: { requirements: { changed: 0, approved: 0 }, api: { changed: 0, approved: 0 }, data: { changed: 0, approved: 0 } } })
  const ph = layoutBoard(staged, {}, {}, 'design')
  assert.equal(frame(ph, 'f-questions-design').data.tone, 'drafting')
  assert.equal(frame(ph, 'f-questions-design').data.stage, 'design')
})

test('architecture layout: generous gaps (tiles, rows, group padding) and every label clear of tiles, group names and other labels', async () => {
  const { layoutArchitecture, ARCH_W, ARCH_H, GROUP_PAD, GROUP_HEAD, H_GAP, V_GAP } = await import('../src/adapters/ui/views/discovery/diagramLayout.js')
  // before: tiles 172×156, 72 apart, rows 110 apart, group padding 26, group head 40
  assert.ok(H_GAP >= 72 * 1.5 && V_GAP >= 110 * 1.5 && GROUP_PAD >= 26 * 1.5 && GROUP_HEAD >= 40 * 1.5 && ARCH_W >= 172 && ARCH_H >= 156)
  const d = infra()
  d.diagrams[0].nodes.push({ id: 'cache', label: 'Cache', type: 'cache', tech: 'Redis 7 (in-memory, 256 MB, eviction)', group: 'pgc' }, { id: 'mail', label: 'Mail', type: 'external', tech: 'SMTP' })
  d.diagrams[0].edges.push({ from: 'app', to: 'cache', label: 'RESP redis:6379' }, { from: 'app', to: 'mail', label: 'SMTP :587' })
  const laid = layoutArchitecture(d.diagrams[0])
  const boxes = laid.items.filter((it) => it.type === 'dnode')
  const groups = laid.items.filter((it) => it.type === 'dgroup')
  const gap = (a, b) => Math.max(b.pos.x - (a.pos.x + a.width), a.pos.x - (b.pos.x + b.width), b.pos.y - (a.pos.y + a.height), a.pos.y - (b.pos.y + b.height))
  for (const a of boxes) for (const b of boxes) if (a !== b) assert.ok(gap(a, b) >= 72 * 1.5, `${a.id} and ${b.id} are only ${gap(a, b)} apart`)
  // a group keeps its padding around its members and room for its name on top
  const members = new Map(groups.map((g) => [g.id, laid.items.filter((it) => g.data.inside.includes(it.id))]))
  for (const g of groups) {
    const m = members.get(g.id)
    assert.ok(Math.min(...m.map((it) => it.pos.y)) - g.pos.y >= GROUP_HEAD, `${g.id} head room`)
    assert.ok(Math.min(...m.map((it) => it.pos.x)) - g.pos.x >= GROUP_PAD - 1, `${g.id} left pad`)
    assert.ok(g.pos.x + g.width - Math.max(...m.map((it) => it.pos.x + it.width)) >= GROUP_PAD - 1, `${g.id} right pad`)
    assert.ok(g.pos.y + g.height - Math.max(...m.map((it) => it.pos.y + it.height)) >= GROUP_PAD - 1, `${g.id} bottom pad`)
  }
  // every label pill is clear of tiles, group names and the other pills, and inside the frame
  const pill = (e) => ({ x: e.data.labelAt.x - (e.label.length * 7.6 + 34) / 2, y: e.data.labelAt.y - 15, w: e.label.length * 7.6 + 34, h: 30 })
  const hit = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y
  const pills = laid.edges.filter((e) => e.label).map((e) => [e, pill(e)])
  assert.equal(pills.length, laid.edges.length)
  const tags = laid.items.filter((it) => it.type === 'dglabel').map((it) => ({ x: it.pos.x, y: it.pos.y, w: it.width, h: it.height }))
  for (const [e, p] of pills) {
    for (const b of boxes) assert.ok(!hit(p, { x: b.pos.x, y: b.pos.y, w: b.width, h: b.height }), `label ${e.label} over ${b.id}`)
    for (const t of tags) assert.ok(!hit(p, t), `label ${e.label} over a group name`)
    assert.ok(p.x >= 0 && p.y >= 0 && p.x + p.w <= laid.width && p.y + p.h <= laid.height, `label ${e.label} inside the frame`)
  }
  for (const [e, p] of pills) for (const [f, q] of pills) if (e !== f) assert.ok(!hit(p, q), `labels ${e.label} and ${f.label} overlap`)
})

const chat = (...messages) => [{ id: 't', view: 'chat', messages: messages.map(([author, text, at]) => ({ author, text, at })) }]

test('progress strip: idle, drafting (sections written), answers sent, starting implementation, implementing', () => {
  const idle = normalizeDiscovery({ goal: 'g' })
  assert.equal(progressStatus({ discovery: idle, threads: [], execution: { tasks: [] } }), null)
  // drafting: the mark, and how many sections of the stage are written
  const now = Date.parse('2026-12-12T10:01:00.000Z')
  const stages = Object.fromEntries(['requirements', 'api', 'data'].map((s) => [s, { changed: 0, approved: 0 }]))
  const base = {
    goal: 'g',
    actors: [{ id: 'u1', name: 'Visitor' }],
    requirements: [{ id: 'r1', text: 'Shorten', priority: 'must' }],
    stages,
    drafting: { stage: 'design', since: '2026-12-12T10:00:00.000Z', touched: '2026-12-12T10:00:30.000Z' },
  }
  let d = normalizeDiscovery(base)
  // design sections: architecture, decisions, risks, a journey for Visitor, a flow for the must feature = 5
  assert.deepEqual(sectionProgress(d, 'design'), { done: 0, total: 5 })
  assert.deepEqual(progressStatus({ discovery: d, now }), { phase: 'drafting', text: 'Drafting High-level design · 0 of 5 sections', done: 0, total: 5 })
  d = normalizeDiscovery({ ...base, diagrams: [{ id: 'a', kind: 'architecture', nodes: [{ id: 'w', label: 'W', type: 'client' }], edges: [] }], decisions: [{ title: 't', choice: 'c', why: 'w' }] })
  assert.equal(progressStatus({ discovery: d, now }).text, 'Drafting High-level design · 2 of 5 sections')
  assert.deepEqual(sectionProgress(normalizeDiscovery({ ...base, entities: [{ name: 'E', fields: [] }] }), 'data'), { done: 1, total: 2 })
  assert.deepEqual(sectionProgress(normalizeDiscovery(base), 'requirements'), { done: 3, total: 6 })
  assert.equal(progressStatus({ discovery: normalizeDiscovery({ ...base, drafting: { stage: 'flows', since: base.drafting.since, touched: base.drafting.touched } }), now }).text, 'Drafting the flows…')
  // a lapsed mark, or Claude having replied since its last write, shows nothing
  assert.equal(progressStatus({ discovery: d, now: now + DRAFTING_TIMEOUT_MS }), null)
  assert.equal(progressStatus({ discovery: d, now, threads: chat(['claude', 'Done.', '2026-12-12T10:00:45.000Z']) }), null)
  // answers sent from the board, no reply yet
  const asked = chat(['user', "I answered on the board:\n• Q q1 'x' → 'y'\nUpdate what these affect.", '2026-12-12T10:00:00.000Z'])
  assert.deepEqual(progressStatus({ discovery: idle, threads: asked }), { phase: 'updating', text: 'Updating from your answers…' })
  assert.equal(progressStatus({ discovery: idle, threads: [...asked, ...chat(['claude', 'ok', '2026-12-12T10:00:05.000Z'])] }), null)
  // start implementation sent, no reply yet
  const started = chat(['user', startMessage(false), '2026-12-12T10:00:00.000Z'])
  assert.deepEqual(progressStatus({ discovery: idle, threads: started }), { phase: 'starting', text: 'Starting implementation…' })
  // the execution plan running wins: done tasks of all
  const execution = { tasks: [{ status: 'done' }, { status: 'done' }, { status: 'in_progress' }, { status: 'todo' }] }
  assert.deepEqual(progressStatus({ discovery: idle, threads: started, execution }), { phase: 'implementing', text: 'Implementing · 2 of 4 tasks', done: 2, total: 4 })
  assert.equal(progressStatus({ discovery: idle, execution: { tasks: [{ status: 'done' }, { status: 'todo' }] } }), null)
})

test('startDrafting refuses a stage with nothing to draft instead of crashing on no mark', () => {
  const d = normalizeDiscovery({})
  assert.equal(d.drafting, null)
  assert.throws(() => startDrafting(d, undefined), /drafting must be one of/)
  startDrafting(d, 'api', '2026-01-01T00:00:00.000Z')
  assert.equal(d.drafting.stage, 'api')
})
