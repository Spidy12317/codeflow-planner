// MCP tool definitions. Each tool validates its input, runs one use case against the plan
// bound to this session, and returns JSON. Writes go straight to the plan files; an open
// canvas picks them up live.
import { z } from 'zod'
import { readPlan } from '../../application/usecases/readPlan.js'
import { writeFlow } from '../../application/usecases/writeFlow.js'
import { editTab } from '../../application/usecases/editTab.js'
import { generateFlows } from '../../application/usecases/generateFlows.js'
import { listMessages, postMessage, recordTask, runningTasks } from '../../application/usecases/threads.js'
import { LEVELS, TASK_STATUS } from '../../domain/plan/chatTasks.js'
import { agentOf, spawnHint } from './agent.js'
import { updateProject } from '../../application/usecases/openProject.js'
import { syncPlan } from '../../application/usecases/syncPlan.js'
import { scaffoldProject } from '../../application/usecases/scaffoldProject.js'
import { classReport } from '../../application/usecases/classModel.js'
import { checkPlan } from '../../application/usecases/checkPlan.js'
import { planValidation } from '../../application/usecases/validatePlan.js'
import { readExecution, revealExecution, setExecutionModel, setExecutionStatus, writeExecution } from '../../application/usecases/execution.js'
import { answerDiscovery, answerDiscoveryNfr, approveDiscovery, decideDiscoveryAssumption, markDrafting, readDiscovery, reopenDiscovery, revealDiscovery, startScreens, writeDiscovery } from '../../application/usecases/discovery.js'
import { ACTOR_KINDS, ASSUMPTION_STATUS, DIAGRAM_KINDS, DIAGRAM_STYLES, GROUP_KINDS, HTTP_METHODS, IMPACTS, NODE_TYPES, PRIORITIES, RELATION_KINDS, REQ_KINDS } from '../../domain/discovery/model.js'
import { AVAILABILITY, FILES, READ_WRITE, RETENTION_MONTHS } from '../../domain/discovery/nfr.js'
import { DRAFTING_STAGES, SCREEN_DRAFTERS, SCREEN_ORDERS, STAGES } from '../../domain/discovery/stages.js'
import { planScreenAgents, writeScreen } from '../../application/usecases/screenAgents.js'

const CHECK = 'Returns check (plan completeness: unwired new flows, unlinked calls, broken links, wrong change types); fix what it reports before presenting the plan.'

const TOPICS = ['discovery', 'planning', 'format', 'layers', 'new-project', 'execution', 'validation']

const json = (v) => ({ content: [{ type: 'text', text: typeof v === 'string' ? v : JSON.stringify(v) }] })
const fail = (msg) => ({ content: [{ type: 'text', text: msg }], isError: true })

// Wrap a handler: errors become tool errors instead of protocol failures.
const run = (fn) => async (args) => {
  try {
    return json(await fn(args))
  } catch (e) {
    return fail(String(e.message || e))
  }
}

// Long lists are cut to the first few, with the number left out, so a result stays small
// however large the plan is.
const CAP = 8
const CHECK_LISTS = ['orphans', 'unlinked', 'broken', 'changeMismatches']
function compactCheck(check) {
  if (check.ok) return { ok: true, summary: check.summary }
  const more = Object.fromEntries(CHECK_LISTS.filter((k) => check[k].length > CAP).map((k) => [k, check[k].length - CAP]))
  const lists = Object.fromEntries(CHECK_LISTS.filter((k) => check[k].length).map((k) => [k, check[k].slice(0, CAP)]))
  return { ok: false, summary: check.summary, ...lists, ...(Object.keys(more).length && { more }) }
}
const ids = (list) => (list.length > CAP ? { count: list.length, first: list.slice(0, CAP) } : list)
// Sync report: ids for what changed, counts for what did not.
function compactSync({ folders, ...report }) {
  const short = Object.fromEntries(
    Object.entries(folders).map(([folder, r]) => [
      folder,
      Object.fromEntries(
        Object.entries({ added: ids(r.added), updated: ids(r.updated), conflicts: ids(r.conflicts), unchanged: r.unchanged.length, handWritten: r.skippedManual.length }).filter(([, v]) => (Array.isArray(v) ? v.length : v)),
      ),
    ]),
  )
  const cut = (list) => (list.length > CAP ? [...list.slice(0, CAP), `(+${list.length - CAP} more)`] : list)
  return { summary: report.summary, folders: short, warnings: cut(report.warnings), staleManual: cut(report.staleManual), changeMismatches: cut(report.changeMismatches) }
}

const Edit = z.object({
  ref: z.string().describe('id of the item; panel "<stepId>:left|right", try handler "<stepId>:except"'),
  op: z.enum(['set', 'insert_after', 'insert_before', 'append', 'remove']),
  fields: z.record(z.any()).optional().describe('for set: fields to change; null deletes a field'),
  item: z.any().optional().describe('for insert/append: the new item (same shape as its siblings)'),
  list: z.string().optional().describe('for append: yes|no|body|handler|items|spine|refs|notes|details'),
})

const Layers = z
  .object({ domain: z.array(z.string()), application: z.array(z.string()), adapters: z.array(z.string()), infrastructure: z.array(z.string()) })
  .partial()

// session: { open(root?) → result, ctx() → { repo, extractor, workspace }, guide(topic) → text,
//            handled(threadIds?) → Claude has seen these canvas messages }
export function registerTools(server, session) {
  const ctx = () => session.ctx()
  // Every plan write returns the completeness check, so it can't be skipped.
  const withCheck = (result) => ({ ...result, check: compactCheck(checkPlan(ctx())) })

  server.tool(
    'codeflow_open',
    'Open (or create) the plan in <root>/.codeflow and start this session\'s canvas UI. Call first, with the repo root. Returns the UI url, what to do next, and the working protocol to follow.',
    {
      root: z.string().optional().describe('absolute repo path; default: the server\'s working directory'),
      browser: z.boolean().optional().describe('open the browser (default true)'),
      protocol: z.boolean().optional().describe('false when you already have the protocol'),
    },
    run(({ root, browser, protocol }) => session.open(root, { browser, protocol })),
  )

  server.tool(
    'codeflow_guide',
    'One part of the Codeflow protocol; read it once, right before that kind of work. discovery: brainstorming a new project or feature before any flow. planning: drafting or changing flows (includes format). format: the plan\'s JSON shape. layers, new-project, execution, validation.',
    { topic: z.enum(TOPICS) },
    run(({ topic }) => session.guide(topic)),
  )

  server.tool(
    'codeflow_validate',
    'Validate flows against the code with sub-agents. No model: the size of the job and the questions to ask the user. With model and rewrite (the user\'s answers, never your choice): one ready prompt per sub-agent.',
    {
      model: z.string().optional().describe('haiku, sonnet, opus…'),
      rewrite: z.boolean().optional().describe('also reword flows into plain language'),
      folders: z.array(z.string()).optional(),
      includeTrivial: z.boolean().optional(),
    },
    run((args) => planValidation(ctx(), args)),
  )

  server.tool(
    'codeflow_read',
    'Read the plan. No folder: overview (flow counts per folder, layers, messages waiting) plus check. With folder: that tab, or one flow. format outline: compact text with every id, for reading and targeted edits; list: the folder\'s flow ids and titles; json (default): full shape, for rewriting a flow.',
    { folder: z.string().optional(), flow: z.string().optional().describe('flow id'), format: z.enum(['json', 'outline', 'list']).optional() },
    run((args) => (args.folder ? readPlan(ctx(), args) : withCheck(readPlan(ctx(), args)))),
  )

  server.tool(
    'codeflow_project',
    'Change the plan\'s name, folders (the tabs) or Clean Architecture layer mapping (folder prefixes per layer; confirm it with the user first). auto: the user\'s auto mode switch (only when they ask). scaffold: create the planned folders on disk as Python packages, only after the user approved a new project\'s plan.',
    { name: z.string().optional(), folders: z.array(z.string()).optional(), layers: Layers.optional(), auto: z.boolean().optional(), scaffold: z.boolean().optional() },
    run(({ scaffold, ...args }) => {
      const updated = updateProject(ctx(), args)
      return scaffold ? { ...updated, scaffold: scaffoldProject(ctx()) } : updated
    }),
  )

  server.tool(
    'codeflow_sync',
    `Refresh flows from the Python code in every folder (or the given ones): adds flows for new entry points, updates generated flows whose code changed (keeping status and notes), reports conflicts with hand edits and hand-written flows whose entry file is gone. entries / replace (one folder only): generate just those entry points; replace overwrites their flows. ${CHECK}`,
    {
      folders: z.array(z.string()).optional(),
      entries: z.array(z.string()).optional().describe('qualnames, e.g. "Service.method"'),
      replace: z.boolean().optional(),
    },
    run(async ({ folders, entries, replace }) => {
      if (!entries && !replace) return withCheck(compactSync(await syncPlan(ctx(), { folders })))
      if (folders?.length !== 1) throw new Error('entries / replace need exactly one folder in folders')
      return withCheck(await generateFlows(ctx(), { folder: folders[0], entries, replace }))
    }),
  )

  server.tool(
    'codeflow_classes',
    'UML class model of the code with Clean Architecture dependency-rule errors (DEP) and SOLID warnings (SRP, OCP, LSP, ISP, DIP). Refreshes from the code by default and updates the Classes view. classId: findings and detail for one class.',
    { refresh: z.boolean().optional(), classId: z.string().optional(), limit: z.number().int().optional() },
    run((args) => classReport(ctx(), args)),
  )

  // Checked in the handler, not advertised in the tool schema (the shape is in the execution guide).
  const Task = z.object({
    id: z.string().optional(),
    title: z.string(),
    desc: z.string().optional(),
    refs: z.array(z.object({ tab: z.string(), ref: z.string() })).optional(),
    deps: z.array(z.string()).optional(),
    agent: z.string().nullable().optional(),
    status: z.enum(['todo', 'in_progress', 'done', 'failed', 'blocked']).optional(),
  })
  const Agent = z.object({
    id: z.string().optional(),
    name: z.string(),
    type: z.string().optional(),
    model: z.string().optional(),
    isolation: z.enum(['none', 'worktree']).optional(),
    notes: z.string().optional(),
  })
  const ExecutionPlan = z.object({ orchestrator: z.object({ notes: z.string().optional() }).optional(), agents: z.array(Agent), tasks: z.array(Task) })

  server.tool(
    'codeflow_execution',
    'Execution plan (Execution view): orchestrator + sub-agents with tasks. Read codeflow_guide("execution") first: it has the plan shape. op read: plan, waves, ready tasks, problems, agents needing a model. write: replace the plan. set_status: one task. set_model: save the model the user chose (agentId, or every agent without one). reveal / hide: the view.',
    {
      op: z.enum(['read', 'write', 'set_status', 'set_model', 'reveal', 'hide']),
      plan: z.record(z.any()).optional().describe('{ orchestrator?, agents, tasks }'),
      taskId: z.string().optional(),
      status: z.enum(['todo', 'in_progress', 'done', 'failed', 'blocked']).optional(),
      agentId: z.string().optional(),
      model: z.string().optional(),
    },
    run(({ op, plan, taskId, status, agentId, model }) => {
      if (op === 'read') return readExecution(ctx())
      if (op === 'write') {
        if (!plan) throw new Error('write needs plan')
        const parsed = ExecutionPlan.safeParse(plan)
        if (!parsed.success) throw new Error(`Invalid plan: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`)
        return writeExecution(ctx(), parsed.data)
      }
      if (op === 'set_status') return setExecutionStatus(ctx(), { taskId, status })
      if (op === 'set_model') return setExecutionModel(ctx(), { agentId, model })
      return revealExecution(ctx(), op === 'reveal')
    }),
  )

  // Checked in the handler, not advertised in the tool schema (the shape is in the discovery guide).
  const Item = z.object({ id: z.string().optional(), text: z.string() })
  const Decided = Item.extend({ status: z.enum(ASSUMPTION_STATUS).optional(), note: z.string().optional() })
  const Discovery = z.object({
    title: z.string().optional(),
    goal: z.string().optional(),
    actors: z.array(z.object({ id: z.string().optional(), name: z.string(), desc: z.string().optional(), kind: z.enum(ACTOR_KINDS).optional() })).optional(),
    requirements: z.array(Item.extend({ kind: z.enum(REQ_KINDS).optional(), priority: z.enum(PRIORITIES).optional(), latencyMs: z.number().optional() })).optional(),
    nfr: z
      .object({
        scale: z.object({ users: z.number().optional(), activeShare: z.number().optional(), requestsPerUser: z.number().optional(), peakFactor: z.number().optional() }).optional(),
        readWrite: z.enum(READ_WRITE).optional(),
        durability: z.object({ critical: z.array(z.string()).optional(), lossy: z.array(z.string()).optional() }).optional(),
        availability: z.enum(Object.keys(AVAILABILITY)).optional(),
        custom: z.array(z.object({ id: z.string().optional(), title: z.string(), ask: z.string(), why: z.string().optional(), options: z.array(z.string()).optional(), answer: z.string().optional(), status: z.enum(ASSUMPTION_STATUS).optional() })).optional(),
        storage: z.object({ retention: z.enum(Object.keys(RETENTION_MONTHS)).optional(), recordsPerUser: z.number().optional(), files: z.enum(Object.keys(FILES)).optional(), fileMBPerUser: z.number().optional() }).optional(),
        security: z.array(Decided).optional(),
      })
      .optional(),
    assumptions: z.array(Decided).optional(),
    appDecisions: z.array(z.object({ id: z.string().optional(), title: z.string(), choice: z.string(), why: z.string().optional(), stage: z.enum(STAGES).optional(), status: z.enum(ASSUMPTION_STATUS).optional(), note: z.string().optional() })).optional(),
    constraints: z.array(Item).optional(),
    outOfScope: z.array(Item).optional(),
    questions: z.array(Item.extend({ why: z.string().optional(), options: z.array(z.string()).optional(), answer: z.string().optional(), stage: z.enum(STAGES).optional() })).optional(),
    apis: z.array(z.object({ id: z.string().optional(), method: z.enum(HTTP_METHODS), path: z.string(), summary: z.string(), serves: z.array(z.string()), auth: z.boolean().optional(), request: z.string().optional(), response: z.string().optional() })).optional(),
    entities: z
      .array(
        z.object({
          id: z.string().optional(),
          name: z.string(),
          desc: z.string().optional(),
          store: z.string().optional(),
          durability: z.enum(['critical', 'lossy']).optional(),
          fields: z.array(z.object({ name: z.string(), type: z.string(), key: z.enum(['pk', 'fk']).optional(), ref: z.string().optional() })),
        }),
      )
      .optional(),
    relations: z.array(z.object({ from: z.string(), to: z.string(), kind: z.enum(RELATION_KINDS), label: z.string().optional() })).optional(),
    diagrams: z
      .array(
        z.object({
          id: z.string().optional(),
          kind: z.enum(DIAGRAM_KINDS),
          style: z.enum(DIAGRAM_STYLES).optional(),
          title: z.string().optional(),
          lanes: z.array(z.string()).optional(),
          nodes: z.array(
            z.object({
              id: z.string(),
              label: z.string(),
              type: z.enum(NODE_TYPES).optional(),
              tech: z.string().optional(),
              desc: z.string().optional(),
              lane: z.string().optional(),
              group: z.string().optional(),
              usedBy: z.union([z.string(), z.array(z.string())]).optional(),
            }),
          ),
          edges: z.array(z.object({ from: z.string(), to: z.string(), label: z.string().optional(), reply: z.boolean().optional() })),
          groups: z.array(z.object({ id: z.string(), label: z.string(), kind: z.enum(GROUP_KINDS).optional(), tech: z.string().optional(), parent: z.string().optional(), desc: z.string().optional() })).optional(),
          actor: z.string().optional(),
          covers: z.array(z.string()).optional(),
        }),
      )
      .optional(),
    decisions: z.array(z.object({ id: z.string().optional(), title: z.string(), choice: z.string(), options: z.array(z.string()).optional(), why: z.string(), drivenBy: z.array(z.string()).optional() })).optional(),
    risks: z.array(z.object({ id: z.string().optional(), component: z.string(), failure: z.string(), mitigation: z.string(), impact: z.enum(IMPACTS).optional() })).optional(),
    screens: z.array(z.object({ id: z.string().optional(), name: z.string(), purpose: z.string(), calls: z.array(z.string()), elements: z.array(z.string()).optional(), mockup: z.string().optional() })).optional(),
    mockupCss: z.string().optional(),
  })

  const Screen = z.object({ id: z.string(), name: z.string().optional(), purpose: z.string().optional(), calls: z.array(z.string()).optional(), elements: z.array(z.string()).optional(), mockup: z.string().optional() })

  server.tool(
    'codeflow_discovery',
    'The Discovery view: the system design settled with the user before any flow, in stages they approve one at a time (requirements → api → data → design; screens only when the user asks). Read codeflow_guide("discovery") first: it has the shape. op read: the discovery, each stage\'s state and what the current one still needs. write: draft or change stages (send only the parts you change; partial: true sends a piece of a stage so its cards appear one by one: lists merge by id and open questions you leave out stay; drafting: the stage you start drafting, or done when finished, and the board shows placeholders meanwhile; keeps the user\'s answers and decisions; a stage can\'t be changed before the one before it is approved). answer: record an answer the user gave in chat (questionId, answer; it joins the decision log by itself; an empty answer clears it). assume: record the user\'s decision on an assumption, one of your appDecisions, a security line or custom non-functional tile (assumptionId, status, note?). nfr: record a non-functional answer the user gave in chat (key, value; the id of a custom tile as key). write nfr.custom adds project-specific non-functional tiles at any stage. approve: only when the user approves a stage in chat (stage; default the current one). reopen: when the user asks to rework an approved stage. drafting: mark the start of drafting a stage (drafting: the stage) or its end (drafting: done) without writing. screens: only when the user asks for screens, with order (ask them: backend first with the screens alongside, or the screens first) and drafters if they chose. screen_agents: one prompt per screen for sub-agents on the model tier the user chose (drafters: low = Haiku drafts, Sonnet reviews; medium = Sonnet drafts, Opus reviews; self), plus the reviewer\'s; without drafters it returns the question to ask. screen: save one screen ({ id, mockup… }) without touching the others. reveal: bring the Discovery view to the front.',
    {
      op: z.enum(['read', 'write', 'answer', 'assume', 'nfr', 'approve', 'reopen', 'screens', 'screen_agents', 'screen', 'drafting', 'reveal']),
      discovery: z.record(z.any()).optional(),
      partial: z.boolean().optional().describe('write: this is one piece of a stage; lists merge by id (nothing sent before is replaced or withdrawn) and drafting continues'),
      drafting: z.enum([...DRAFTING_STAGES, 'done']).optional().describe('write / drafting: the stage you start drafting (the board shows placeholders until you finish), or done when its last piece is written'),
      questionId: z.string().optional(),
      answer: z.string().optional().describe('answer: the user\'s answer; an empty string clears it (and its decision)'),
      assumptionId: z.string().optional(),
      status: z.enum(ASSUMPTION_STATUS).optional(),
      note: z.string().optional(),
      key: z.string().optional().describe('nfr: which answer (a built-in key, or the id of a custom tile)'),
      value: z.any().optional().describe('nfr: the answer, as in the guide'),
      stage: z.enum(STAGES).optional().describe('approve / reopen'),
      order: z.enum(SCREEN_ORDERS).optional().describe('screens: the order the user chose (backend-first or screens-first)'),
      drafters: z.enum(Object.keys(SCREEN_DRAFTERS)).optional().describe("screens / screen_agents: who drafts the screens, the user's choice (low, medium, self)"),
      screens: z.array(z.string()).optional().describe('screen_agents: screen ids to redraft'),
      screen: z.record(z.any()).optional().describe('screen: one screen to save ({ id, mockup, … })'),
    },
    run(({ op, discovery, partial, drafting, questionId, answer, assumptionId, status, note, key, value, stage, order, drafters, screens, screen }) => {
      if (op === 'read') return readDiscovery(ctx())
      if (op === 'write') {
        if (!discovery) throw new Error('write needs discovery')
        const parsed = Discovery.safeParse(discovery)
        if (!parsed.success) throw new Error(`Invalid discovery: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`)
        return writeDiscovery(ctx(), parsed.data, { partial, drafting })
      }
      if (op === 'answer') return answerDiscovery(ctx(), { questionId, answer })
      if (op === 'assume') return decideDiscoveryAssumption(ctx(), { assumptionId, status, note })
      if (op === 'nfr') return answerDiscoveryNfr(ctx(), { key, value })
      if (op === 'approve') return approveDiscovery(ctx(), { stage })
      if (op === 'reopen') {
        if (!stage) throw new Error('reopen needs stage')
        return reopenDiscovery(ctx(), { stage })
      }
      if (op === 'drafting') return markDrafting(ctx(), { stage: drafting })
      if (op === 'screens') return startScreens(ctx(), { order, drafters })
      if (op === 'screen_agents') return planScreenAgents(ctx(), { drafters, screens })
      if (op === 'screen') {
        const parsed = Screen.safeParse(screen)
        if (!parsed.success) throw new Error(`Invalid screen: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`)
        return writeScreen(ctx(), { screen: parsed.data })
      }
      return revealDiscovery(ctx())
    }),
  )

  server.tool(
    'codeflow_edit',
    `Change one folder tab. flow: create or replace a whole flow (matched by flow.id), for a new flow or a large rewrite. edits: targeted edits, applied all-or-nothing; set {status:"in_progress"} to track implementation, insert/append to add steps or lines, remove to delete. Pass one of flow or edits. The plan's JSON shape is in codeflow_guide("format"); read codeflow_guide("planning") before planning a change. ${CHECK}`,
    { folder: z.string(), flow: z.record(z.any()).optional(), edits: z.array(Edit).min(1).optional() },
    run(({ folder, flow, edits }) => {
      if (!flow === !edits) throw new Error('Pass one of flow or edits')
      return withCheck(flow ? writeFlow(ctx(), { folder, flow }) : editTab(ctx(), { folder, edits }))
    }),
  )

  server.tool(
    'codeflow_messages',
    'Canvas threads. op list (default): the user\'s messages with the node, class or task each is about; include defaults to threads awaiting your reply. op reply: reply in a thread (threadId), or start one on a node (folder + ref); resolve closes the thread; taskId: this reply is that chat task\'s result and ends it (taskStatus failed if it did not work). op task: record a chat task you hand to a sub-agent (threadId, title, level, scope; status queued when it must wait for a running task) or change one (taskId + status/fields); returns the taskId, the tasks already queued or running, and how to start the sub-agent at that level. op tasks: the queued and running chat tasks.',
    {
      op: z.enum(['list', 'reply', 'task', 'tasks']).optional(),
      include: z.enum(['awaiting', 'open', 'all']).optional(),
      text: z.string().min(1).optional(),
      threadId: z.string().optional(),
      folder: z.string().optional(),
      ref: z.string().optional(),
      view: z.enum(['flows', 'classes', 'execution', 'discovery', 'chat']).optional().describe('for a new thread on a class, task or discovery item; chat: the canvas chat'),
      resolve: z.boolean().optional(),
      taskId: z.string().optional().describe('reply: the task this reply finishes; task: the task to change'),
      taskStatus: z.enum(['done', 'failed']).optional().describe('reply with taskId: how the task ended (default done)'),
      title: z.string().optional().describe('task: what the sub-agent does, in a few words'),
      level: z.enum(LEVELS).optional().describe('task: low (small, mechanical), medium (ordinary work), high (hard or broad); the user\'s prefix wins'),
      scope: z.string().optional().describe('task: the files or areas it will change, to spot overlaps'),
      status: z.enum(TASK_STATUS).optional().describe('task: queued | running (default) | done | failed | stopped'),
    },
    run(({ op, include, taskId, taskStatus, title, level, scope, status, ...args }) => {
      if (op === 'tasks') return runningTasks(ctx())
      if (op === 'task') {
        const others = runningTasks(ctx()).filter((k) => k.taskId !== taskId)
        const { task } = recordTask(ctx(), { taskId, threadId: args.threadId, title, level, scope, status })
        const agent = agentOf(server.server.getClientVersion?.()?.name).name
        return { taskId: task.id, status: task.status, level: task.level, ...(!taskId && { others, spawn: spawnHint(agent, task.level) }) }
      }
      if (op !== 'reply') {
        const list = listMessages(ctx(), include)
        session.handled?.(list.map((t) => t.threadId))
        return list
      }
      if (!args.text) throw new Error('reply needs text')
      // A reply doesn't mark the thread's queued messages handled: one the user sent while you
      // worked is still unread, and must still wake you.
      const { thread, task } = postMessage(ctx(), { ...args, author: 'claude', taskId, taskStatus })
      return { ok: true, threadId: thread.id, status: thread.status, ...(task && { task: { taskId: task.id, status: task.status } }) }
    }),
  )
}
