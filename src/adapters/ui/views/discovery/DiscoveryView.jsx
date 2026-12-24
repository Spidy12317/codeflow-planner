import { settledChanges, createBatcher } from '../../../../domain/discovery/boardChanges.js'
import { createContext, memo, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { ReactFlow, ReactFlowProvider, Background, BaseEdge, EdgeText, Controls, MiniMap, Handle, Position, applyNodeChanges, getBezierPath, getSmoothStepPath, useInternalNode, useNodesInitialized, useReactFlow, useStore } from '@xyflow/react'
import { tip } from '../../tooltip.jsx'
import { KindIcon } from '../../shell.jsx'
import { Thinking } from '../../Chat.jsx'
import { AgentName, useLink } from '../../agent.js'
import { LAYOUT_VERSION, MEASURED, layoutBoard, placed } from './boardLayout.js'
import { SEQ, playWaves } from './diagramLayout.js'
import { Actions, Doc, FIELD, Followups, Highlight, useActions, useDiscovery, useHighlight } from './context.js'
import { Correction, ShortMessage } from './correction.jsx'
import { ApisNode, AppDecisionsNode, DecisionsNode, EntityNode, EstimatesNode, NfrListNode, RisksNode, StageNode } from './stageNodes.jsx'
import { MockupViewer, ScreenNode } from './mockups.jsx'
import { PRIORITIES, answerNfr, confirmNfr, discoveryReadiness, normalizeDiscovery, syncAnswerDecisions, discoveryProblems } from '../../../../domain/discovery/model.js'
import { NEXT, SCREEN_DRAFTERS, STAGES, liveDrafting, STAGE_LABEL, approveStage, coreApproved, reopenStage, requestScreens, restage, startDrafting } from '../../../../domain/discovery/stages.js'
import { activeDrafting } from '../../../../domain/discovery/progress.js'
import { implementationGate, startMessage } from '../../../../domain/discovery/implementation.js'
import { uid } from '../../../../domain/plan/model.js'

// Discovery view (discovery.json): the system design before any flow, as one whiteboard with a
// column per stage (boardLayout.js). The user answers questions, settles the non-functional
// tiles, decides assumptions and edits right on the notes, and approves each stage on its
// header. Editing a stage takes its approval away and flags the stages built on it.
// Frames can be dragged; Tidy layout resets.

// The diagram being played (▶ on its frame): { diagram, step, total, running, caption,
// toggle(diagramId), restart() }. A step is a wave of arrows that animate together.
const Playback = createContext({})
const STEP_MS = 1150 // one wave: the dot travels for TRAVEL_MS, then the boxes it reached glow
const TRAVEL_MS = 1000
const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

// A text field in a note. Node data reaches the note a render after each edit, so the field
// keeps its own text while focused and takes the discovery's value otherwise.
function Field({ as: Tag = 'input', value = '', onChange, className = '', ...rest }) {
  const [text, setText] = useState(value)
  const focused = useRef(false)
  useEffect(() => {
    if (!focused.current) setText(value)
  }, [value])
  return (
    <Tag
      {...rest}
      className={`${className} ${FIELD}`}
      value={text}
      onFocus={() => (focused.current = true)}
      onBlur={() => {
        focused.current = false
        setText(value)
      }}
      onChange={(e) => {
        setText(e.target.value)
        onChange(e.target.value)
      }}
    />
  )
}

const FrameNode = memo(function FrameNode({ data }) {
  const play = useContext(Playback)
  const { ids } = useHighlight()
  const mine = data.diagram && play.diagram === data.diagram
  return (
    <div className={`bframe bt-${data.tone} ${data.diagram && play.picked === data.diagram ? 'picked' : ''} ${data.diagram && ids.has(data.diagram) ? 'hl-frame' : ''}`}>
      <div className="bf-head" {...tip(data.title, { desc: 'Drag here to move this frame (Tidy layout puts it back)', side: 'top' })}>
        <span className="bf-grip" aria-hidden="true">⠿</span>
        {data.diagram && (
          <button className={`bf-play ${FIELD} ${mine && play.running ? 'on' : ''}`} onClick={() => play.toggle(data.diagram)} aria-label={mine && play.running ? 'Pause' : 'Play'} {...tip(mine && play.running ? 'Pause' : 'Play', { keys: 'Space', desc: 'Walk through this diagram step by step. Click a diagram, then Space plays or pauses it; Esc stops.', side: 'top' })}>
            {mine && play.running ? '⏸' : '▶'}
          </button>
        )}
        {mine && (
          <button className={`bf-play ${FIELD}`} onClick={play.restart} aria-label="Replay" {...tip('Replay from the start', { side: 'top' })}>⟲</button>
        )}
        <span className="bf-title">{data.title}</span>
        {mine ? (
          <span className="bf-caption">
            <b>{Math.min(play.step + 1, play.total)}/{play.total}</b> {play.caption}
          </span>
        ) : (
          <>
            {data.count !== undefined && <span className="tcount">{data.count}</span>}
            {data.sub && <span className={`bf-sub ${data.subOk ? 'ok' : ''}`}>{data.sub}</span>}
          </>
        )}
      </div>
      {data.empty && <div className="bf-empty">{data.empty}</div>}
      {data.action === 'screens' && <AskScreens />}
      {/* shown instead of the notes when zoomed out */}
      <div className="bf-summary" aria-hidden="true">
        <span>{data.title}</span>
        {(data.sub || data.count !== undefined) && <small>{data.sub || data.count}</small>}
      </div>
    </div>
  )
})

// Asking for screens: what comes first, the backend or the screens; then who drafts them.
const DRAFTER_HINT = {
  low: 'One sub-agent per screen on a small, fast model; a stronger model reviews them all.',
  medium: 'One sub-agent per screen on a mid-size model; the strongest model reviews them all.',
  self: 'No sub-agents: drafted in the main session.',
}
function AskScreens() {
  const { askScreens } = useActions()
  const link = useLink()
  const [order, setOrder] = useState(null)
  if (order)
    return (
      <div className="bf-choice">
        <div className="bf-choice-q">
          Who drafts them?
          <button className={`link-btn ${FIELD}`} onClick={() => setOrder(null)}>Back</button>
        </div>
        {Object.entries(SCREEN_DRAFTERS).map(([value, { label }]) => (
          <button key={value} className={`bf-choice-btn ${FIELD}`} onClick={() => askScreens(order, value)}>
            <b>{value === 'self' ? `${AgentName(link)} drafts them itself` : label}</b>
            <span>{DRAFTER_HINT[value]}</span>
          </button>
        ))}
      </div>
    )
  return (
    <div className="bf-choice">
      <div className="bf-choice-q">How do you want to go?</div>
      <button className={`bf-choice-btn ${FIELD}`} onClick={() => setOrder('backend-first')}>
        <b>Backend first, screens alongside</b>
        <span>{AgentName(link)} drafts the screens now. When you press Start implementation, the backend is built while the screens are settled; the web pages wait for your approval of the screens.</span>
      </button>
      <button className={`bf-choice-btn ${FIELD}`} onClick={() => setOrder('screens-first')}>
        <b>Screens first, then the backend</b>
        <span>{AgentName(link)} drafts the screens and builds nothing until you approve them.</span>
      </button>
    </div>
  )
}

const GoalNode = memo(function GoalNode({ data }) {
  const { setGoal } = useActions()
  return <Field as="textarea" className="bgoal-text" value={data.goal} placeholder="What should this achieve, and for whom?" onChange={setGoal} aria-label="Goal" />
})

// Reference items with nothing to decide: one card, one bullet each. Actors show their role;
// constraints and out of scope can be removed and added inline.
const ListNode = memo(function ListNode({ data: { items, adder, empty } }) {
  const { remove, add } = useActions()
  const [text, setText] = useState('')
  const submit = () => {
    if (!text.trim()) return
    add(adder, { text: text.trim() })
    setText('')
  }
  return (
    <div className="bnote blist-card">
      {!items.length && empty && <div className="bnote-sub">{empty}</div>}
      <ul className="blist">
        {items.map((it) => (
          <li key={it.id}>
            {it.name ? (
              <>
                <b>{it.name}</b>
                {it.desc && <span className="blist-desc"> — {it.desc}</span>}
              </>
            ) : (
              it.text
            )}
            {adder && <button className={`ins-x ${FIELD}`} aria-label="Remove" onClick={() => remove(adder, it.id)}>×</button>}
          </li>
        ))}
      </ul>
      {adder && (
        <div className="blist-add">
          <input className={`bnote-input ${FIELD}`} value={text} placeholder={PLACEHOLDER[adder]} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && submit()} />
          <button className={`ins-add ${FIELD}`} onClick={submit}>Add</button>
        </div>
      )}
    </div>
  )
})

// A typed answer: kept as a draft while you type (saving each keystroke would mark the
// question answered and collapse the tile after the first character), saved on Enter or
// when the field loses focus. Shift+Enter adds a new line.
function AnswerField({ value, label, onCommit, onStart }) {
  const [text, setText] = useState(value)
  const focused = useRef(false)
  useEffect(() => {
    if (!focused.current) setText(value)
  }, [value])
  const commit = () => onCommit(text.trim())
  return (
    <textarea
      className={`bnote-input grow ${FIELD}`}
      rows={2}
      value={text}
      placeholder="Your answer… (Enter saves, Shift+Enter for a new line)"
      aria-label={`Answer: ${label}`}
      onFocus={() => {
        focused.current = true
        onStart()
      }}
      onBlur={() => {
        focused.current = false
        commit()
      }}
      onChange={(e) => setText(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
          e.preventDefault()
          e.currentTarget.blur() // blur commits
        }
      }}
    />
  )
}

const QuestionNode = memo(function QuestionNode({ data: { item: q } }) {
  const { answer, seen } = useActions()
  const thread = useContext(Followups)[q.id]
  const done = !!q.answer?.trim()
  const [editing, setEditing] = useState(false)
  // Claude answered a follow-up you haven't seen: open the tile so the reply is visible.
  const fresh = thread?.messages.at(-1)?.author === 'claude' && thread.status !== 'resolved'
  if (done && !editing && !fresh)
    return (
      <div className="bnote bn-question done compact">
        <div className="bnote-row">
          <span className="bnote-tag">✓ Answered</span>
          <button className={`link-btn ${FIELD}`} onClick={() => setEditing(true)}>Edit</button>
        </div>
        <div className="bnote-title">{q.text}</div>
        <div className="bq-answer">{q.answer}</div>
      </div>
    )
  return (
    <div className={`bnote bn-question ${done ? 'done' : ''}`}>
      <div className="bnote-row">
        <span className="bnote-tag">{done ? '✓ Answered' : 'Question'}</span>
        {done && (
          <button
            className={`link-btn ${FIELD}`}
            onClick={() => {
              setEditing(false)
              if (fresh) seen(thread.id) // read: resolving the follow-up lets the tile shrink
            }}
          >
            Done
          </button>
        )}
      </div>
      <div className="bnote-title">{q.text}</div>
      {q.why && <div className="bnote-sub">{q.why}</div>}
      {q.options?.length > 0 && (
        <div className="bq-opts">
          {q.options.map((o) => (
            <button key={o} className={`bq-opt ${FIELD} ${q.answer === o ? 'on' : ''}`} onClick={() => answer(q.id, o)}>
              {o}
            </button>
          ))}
        </div>
      )}
      <AnswerField
        value={q.answer || ''}
        label={q.text}
        onCommit={(v) => {
          if (v !== (q.answer || '')) answer(q.id, v)
          setEditing(false)
        }}
        onStart={() => setEditing(true)}
      />
      <Followup q={q} thread={thread} />
    </div>
  )
})

// Ask Claude about a question before answering it. The message wakes Claude like a chat
// message; it answers here and may reword the question or its options.
function Followup({ q, thread }) {
  const { ask } = useActions()
  const link = useLink()
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const msgs = thread?.messages || []
  const replied = msgs.at(-1)?.author === 'claude'
  const send = () => {
    if (!text.trim()) return
    ask(q.id, thread?.id, text.trim())
    setText('')
  }
  if (!open && !msgs.length)
    return (
      <button className={`bq-ask ${FIELD}`} onClick={() => setOpen(true)}>
        Ask about this question
      </button>
    )
  return (
    <div className="bq-thread">
      {msgs.map((m) => (
        <ShortMessage key={m.id} m={m} />
      ))}
      {msgs.length > 0 && !replied && <Thinking compact since={msgs.at(-1).at} link={link} />}
      <div className="bq-ask-row">
        <input className={`bnote-input ${FIELD}`} value={text} placeholder={msgs.length ? 'Reply…' : 'What do you want to know?'} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && send()} autoFocus={!msgs.length} />
        <button className={`ins-add ${FIELD}`} onClick={send}>Ask</button>
      </div>
    </div>
  )
}

// Assumptions: one card, a line each, grouped by what you decided; ✓ / ✕ on every line, and
// on a rejected one what's true instead, which goes to Claude to check (Correction).
const ASSUMPTION_GROUPS = [
  ['open', 'To confirm'],
  ['confirmed', 'Confirmed'],
  ['rejected', 'Rejected'],
]
const AssumptionsNode = memo(function AssumptionsNode({ data: { items } }) {
  const { decide } = useActions()
  return (
    <div className="bnote bas-card">
      {ASSUMPTION_GROUPS.map(([status, label]) => {
        const list = items.filter((a) => a.status === status)
        if (!list.length) return null
        return (
          <section key={status} className={`breq-group as-${status}`}>
            <div className="breq-head">
              {label}
              <span>{list.length}</span>
            </div>
            {list.map((a) => (
              <div key={a.id} className={`bas-row as-${a.status}`}>
                <div className="breq-row">
                  <span className="breq-text">{a.text}</span>
                  <button className={`bas-btn ok ${FIELD} ${a.status === 'confirmed' ? 'on' : ''}`} aria-label="Confirm" {...tip(a.status === 'confirmed' ? 'Undo confirm' : 'Confirm', { side: 'top' })} onClick={() => decide(a.id, { status: a.status === 'confirmed' ? 'open' : 'confirmed' })}>✓</button>
                  <button className={`bas-btn no ${FIELD} ${a.status === 'rejected' ? 'on' : ''}`} aria-label="Reject" {...tip(a.status === 'rejected' ? 'Undo reject' : 'Reject', { side: 'top' })} onClick={() => decide(a.id, { status: a.status === 'rejected' ? 'open' : 'rejected' })}>✕</button>
                </div>
                <Correction item={a} kind="assumption" />
              </div>
            ))}
          </section>
        )
      })}
    </div>
  )
})

const PLACEHOLDER = { requirements: 'Add a requirement…', constraints: 'Add a constraint…', outOfScope: 'Add something it won’t do…' }
const NFR_TIP = tip('Non-functional requirement', { desc: 'How well it must work: performance, security, scale, cost…' })

// Requirements: one card, one line each, grouped by priority; change a priority in place.
const ReqsNode = memo(function ReqsNode({ data: { items } }) {
  const { setReq, remove, add } = useActions()
  const { ids, hover } = useHighlight()
  const [text, setText] = useState('')
  const submit = () => {
    if (!text.trim()) return
    add('requirements', { text: text.trim(), priority: 'must', kind: 'functional' })
    setText('')
  }
  return (
    <div className="bnote breqs-card">
      {PRIORITIES.map((p) => {
        const list = items.filter((r) => r.priority === p)
        if (!list.length) return null
        return (
          <section key={p} className={`breq-group pr-${p}`}>
            <div className="breq-head">
              {p}
              <span>{list.length}</span>
            </div>
            {list.map((r) => (
              <div key={r.id} className={`breq-row ${ids.has(r.id) ? 'hl' : ids.size ? 'dim' : ''}`} onMouseEnter={() => hover(r.id)} onMouseLeave={() => hover(null)}>
                <span className="breq-text">{r.text}</span>
                {r.kind === 'non-functional' && <span className="bnote-chip" {...NFR_TIP}>NFR</span>}
                {r.latencyMs > 0 && <span className="bnote-chip blat" {...tip('Target latency', { desc: 'Set in the Latency per feature tile' })}>{r.latencyMs >= 1000 ? `${r.latencyMs / 1000} s` : `${r.latencyMs} ms`}</span>}
                <select className={`bprio pr-${r.priority} ${FIELD}`} value={r.priority} onChange={(e) => setReq(r.id, { priority: e.target.value })} aria-label="Priority">
                  {PRIORITIES.map((x) => (
                    <option key={x}>{x}</option>
                  ))}
                </select>
                <button className={`ins-x ${FIELD}`} aria-label="Remove requirement" onClick={() => remove('requirements', r.id)}>×</button>
              </div>
            ))}
          </section>
        )
      })}
      <div className="blist-add">
        <input className={`bnote-input ${FIELD}`} value={text} placeholder={PLACEHOLDER.requirements} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && submit()} />
        <button className={`ins-add ${FIELD}`} onClick={submit}>Add</button>
      </div>
    </div>
  )
})

// An arrow along dagre's route (points are frame-relative, so it follows a dragged frame).
// The moving part of a playing arrow: a lit trail drawn along the path and a dot that eases
// along it, both placed by hand every frame from the same progress, so they can't drift apart
// (SMIL animateMotion froze in place on some arrows). key restarts both on every step.
const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2)
function Travel({ path }) {
  const trail = useRef(null)
  const dot = useRef(null)
  const still = reducedMotion()
  useEffect(() => {
    if (still) return
    const line = trail.current
    const len = line.getTotalLength()
    const t0 = performance.now()
    let frame
    const tick = (now) => {
      const p = ease(Math.min(1, (now - t0) / TRAVEL_MS))
      const at = line.getPointAtLength(p * len)
      dot.current.setAttribute('cx', at.x)
      dot.current.setAttribute('cy', at.y)
      dot.current.style.visibility = 'visible'
      line.style.strokeDashoffset = `${len * (1 - p)}`
      if (p < 1) frame = requestAnimationFrame(tick)
    }
    line.style.strokeDasharray = `${len}`
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [path, still])
  if (still) return <path d={path} className="pl-trail" fill="none" />
  return (
    <g>
      <path ref={trail} d={path} className="pl-trail" fill="none" style={{ strokeDashoffset: '100000', strokeDasharray: '100000' }} />
      <circle ref={dot} r="6" className="pl-dot" style={{ visibility: 'hidden' }} />
    </g>
  )
}

// An arrow, plus the trail and dot while its step plays: the line, then the trail, then the
// label, so the trail never covers the label's text.
function Arrow({ path, labelX, labelY, data, label, labelStyle, labelBgStyle, labelBgPadding, labelBgBorderRadius, ...props }) {
  return (
    <>
      <BaseEdge path={path} {...props} />
      {data?.now && <Travel key={data.now} path={path} />}
      {label && labelX !== undefined && <EdgeText x={labelX} y={labelY} label={label} labelStyle={labelStyle} labelShowBg labelBgStyle={labelBgStyle} labelBgPadding={labelBgPadding} labelBgBorderRadius={labelBgBorderRadius} />}
    </>
  )
}
const pass = ({ markerEnd, style, label, labelStyle, labelBgStyle, labelBgPadding, labelBgBorderRadius, data }) => ({ markerEnd, style, label, labelStyle, labelBgStyle, labelBgPadding, labelBgBorderRadius, data })

// An arrow along dagre's route (points are frame-relative, so it follows a dragged frame).
function RoutedEdge(props) {
  const { data } = props
  const frame = useInternalNode(data.frame)
  const o = frame?.internals.positionAbsolute || { x: 0, y: 0 }
  const at = (p) => ({ x: o.x + data.offset.x + p.x, y: o.y + data.offset.y + p.y })
  const path = roundedPath(data.points.map(at))
  const l = data.labelAt && at(data.labelAt)
  return <Arrow path={path} labelX={l?.x} labelY={l?.y} {...pass(props)} />
}
// Straight runs through the route's points, with each bend rounded off.
function roundedPath(pts) {
  let d = `M${pts[0].x},${pts[0].y}`
  for (let i = 1; i < pts.length - 1; i++) {
    const [p, c, n] = [pts[i - 1], pts[i], pts[i + 1]]
    const r = Math.min(28, Math.hypot(c.x - p.x, c.y - p.y) / 2, Math.hypot(n.x - c.x, n.y - c.y) / 2)
    const into = (q, k) => ({ x: c.x + ((q.x - c.x) * k) / (Math.hypot(q.x - c.x, q.y - c.y) || 1), y: c.y + ((q.y - c.y) * k) / (Math.hypot(q.x - c.x, q.y - c.y) || 1) })
    const [s1, s2] = [into(p, r), into(n, r)]
    d += ` L${s1.x},${s1.y} Q${c.x},${c.y} ${s2.x},${s2.y}`
  }
  const last = pts[pts.length - 1]
  return `${d} L${last.x},${last.y}`
}

function StepEdge(props) {
  const [path, labelX, labelY] = getSmoothStepPath({ ...props, borderRadius: 14 })
  return <Arrow path={path} labelX={labelX} labelY={labelY} {...pass(props)} />
}
function CurveEdge(props) {
  const [path, labelX, labelY] = getBezierPath(props)
  return <Arrow path={path} labelX={labelX} labelY={labelY} {...pass(props)} />
}
const edgeTypes = { routed: RoutedEdge, step: StepEdge, curve: CurveEdge }

// An architecture box: an icon tile, the icon first (its colour and shape say the kind), the
// name under it, the technology muted under that, and who uses a client. The kind is in the
// tooltip. Arrows join any side (handle "<side>-in" / "<side>-out").
const SIDES = [['top', Position.Top], ['right', Position.Right], ['bottom', Position.Bottom], ['left', Position.Left]]
const KIND_NAME = { client: 'Client', mobile: 'Mobile app', gateway: 'Gateway / load balancer', waf: 'Web application firewall', cdn: 'CDN', service: 'Service', worker: 'Worker', database: 'Database', cache: 'Cache', queue: 'Queue', storage: 'Object storage', volume: 'Volume', external: 'External service', actor: 'Actor' }
function ArchNode({ node, users }) {
  const kind = KIND_NAME[node.type] || node.type
  return (
    <div className={`bnode anode bn-${node.type}`} {...tip(node.label, { desc: [kind + (node.tech ? ` · ${node.tech}` : ''), node.desc].filter(Boolean).join('\n') })}>
      {SIDES.map(([side, pos]) => (
        <span key={side}>
          <Handle type="target" position={pos} id={`${side}-in`} isConnectable={false} />
          <Handle type="source" position={pos} id={`${side}-out`} isConnectable={false} />
        </span>
      ))}
      <div className="anode-icon">
        <KindIcon kind={node.type} size={56} />
      </div>
      <div className="anode-name">{node.label}</div>
      {node.tech && <div className="anode-tech">{node.tech}</div>}
      {users && (
        <div className="anode-users">
          <KindIcon kind="actor" size={12} />
          <span>{users.join(', ')}</span>
        </div>
      )}
    </div>
  )
}

// A deployment boundary around architecture boxes: a compose network, VPC, cluster, host or
// container, its kind's icon and its name in the corner.
// (The box and its name are two nodes: the name sits above the arrows crossing into the box.)
const GroupNode = memo(function GroupNode({ data: { group } }) {
  return <div className={`bgroup bg-${group.kind}`} />
})
const GroupLabelNode = memo(function GroupLabelNode({ data: { group } }) {
  return (
    <div className={`bgroup-head bg-${group.kind}`} {...(group.desc ? tip(group.label, { desc: group.desc }) : {})}>
      <KindIcon kind={group.kind} size={18} />
      <span className="bgroup-label">{group.label}</span>
      {group.tech && <span className="bgroup-tech">{group.tech}</span>}
    </div>
  )
})

const DiagramNode = memo(function DiagramNode({ data }) {
  const { node, dir } = data
  if (data.arch) return <ArchNode node={node} users={data.users} />
  const [into, out] = dir === 'TB' ? [Position.Top, Position.Bottom] : [Position.Left, Position.Right]
  return (
    <div className={`bnode bn-${node.type}`} {...(node.desc ? tip(node.label, { desc: node.desc }) : {})}>
      <Handle type="target" position={into} isConnectable={false} />
      <div className="bnode-type"><KindIcon kind={node.type} />{node.type}</div>
      <div className="bnode-label">{node.label}</div>
      {node.tech && <div className="bnode-tech">{node.tech}</div>}
      <Handle type="source" position={out} isConnectable={false} />
      {/* swimlane arrows that skip over a box in their lane run underneath it */}
      <Handle type="source" position={Position.Bottom} id="below-out" isConnectable={false} />
      <Handle type="target" position={Position.Bottom} id="below-in" isConnectable={false} />
    </div>
  )
})

// A swimlane: a band across the diagram with its actor or system on the left.
const BandNode = memo(function BandNode({ data }) {
  return (
    <div className="bband">
      <div className="bband-label">{data.label}</div>
    </div>
  )
})

// UML sequence diagram: participants across the top, dashed lifelines, messages top to
// bottom in order (reply = dashed return arrow; from === to = self-call).
const SeqNode = memo(function SeqNode({ data: { diagram } }) {
  const play = useContext(Playback)
  const step = play.diagram === diagram.id ? play.step : null
  const state = (i) => (step === null ? '' : i < step ? 'pl-done' : i === step ? 'pl-now' : 'pl-dim')
  const col = new Map(diagram.nodes.map((n, i) => [n.id, i]))
  const cx = (id) => (col.get(id) ?? 0) * SEQ.COL + SEQ.COL / 2
  const height = SEQ.HEAD + diagram.edges.length * SEQ.ROW + SEQ.FOOT
  return (
    <svg className="bseq" width={diagram.nodes.length * SEQ.COL} height={height}>
      <defs>
        <marker id={`seq-arrow-${diagram.id}`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse">
          <path d="M0 0L10 5L0 10z" className="bseq-head" />
        </marker>
      </defs>
      {diagram.nodes.map((n) => (
        <g key={n.id}>
          <line className="bseq-life" x1={cx(n.id)} y1={SEQ.HEAD - 14} x2={cx(n.id)} y2={height - 6} />
          <foreignObject x={cx(n.id) - SEQ.COL / 2 + 12} y={0} width={SEQ.COL - 24} height={SEQ.HEAD - 18}>
            <div className={`bnode bseq-part bn-${n.type || 'system'}`}>
              <div className="bnode-type"><KindIcon kind={n.type} />{n.type || 'system'}</div>
              <div className="bnode-label">{n.label}</div>
              {n.tech && <div className="bnode-tech">{n.tech}</div>}
            </div>
          </foreignObject>
        </g>
      ))}
      {diagram.edges.map((e, i) => {
        const y = SEQ.HEAD + 18 + i * SEQ.ROW
        const [x1, x2] = [cx(e.from), cx(e.to)]
        const marker = `url(#seq-arrow-${diagram.id})`
        const d = e.from === e.to ? `M${x1} ${y - 8} h34 v16 h-30` : `M${x1} ${y} L${x2 + (x2 > x1 ? -3 : 3)} ${y}`
        const dot = state(i) === 'pl-now' && <Travel key={`t${play.tick}`} path={d} />
        if (e.from === e.to)
          return (
            <g key={i} className={state(i)}>
              <path className="bseq-msg" d={d} markerEnd={marker} fill="none" />
              <text className="bseq-label" x={x1 + 40} y={y + 4}>{e.label}</text>
              {dot}
            </g>
          )
        return (
          <g key={i} className={state(i)}>
            <path className={`bseq-msg ${e.reply ? 'reply' : ''}`} d={d} markerEnd={marker} />
            {dot}
            <text className="bseq-label" x={(x1 + x2) / 2} y={y - 6} textAnchor="middle">
              <tspan className="bseq-num">{i + 1}. </tspan>
              {e.label}
            </text>
          </g>
        )
      })}
    </svg>
  )
})

const nodeTypes = {
  frame: FrameNode,
  stage: StageNode,
  goal: GoalNode,
  list: ListNode,
  question: QuestionNode,
  assumptions: AssumptionsNode,
  reqs: ReqsNode,
  nfrs: NfrListNode,
  estimates: EstimatesNode,
  apis: ApisNode,
  entity: EntityNode,
  appdecisions: AppDecisionsNode,
  decisions: DecisionsNode,
  risks: RisksNode,
  screen: ScreenNode,
  dnode: DiagramNode,
  dgroup: GroupNode,
  dglabel: GroupLabelNode,
  band: BandNode,
  seq: SeqNode,
}

// Playback of one diagram, a wave at a time; ends on the last wave.
function usePlayback(discovery) {
  const [play, setPlay] = useState(null) // { diagram, step, running, tick }
  const [picked, setPicked] = useState(null) // the diagram Space plays: the last one clicked
  const diagram = play && discovery.diagrams.find((d) => d.id === play.diagram)
  const waves = useMemo(() => (diagram ? playWaves(diagram) : []), [diagram])
  const total = waves.length
  useEffect(() => {
    if (!play?.running) return
    const t = setTimeout(() => setPlay((p) => (p.step + 1 < total ? { ...p, step: p.step + 1, tick: p.tick + 1 } : { ...p, running: false })), STEP_MS)
    return () => clearTimeout(t)
  }, [play, total])
  const toggle = (id) =>
    setPlay((p) => {
      if (p?.diagram !== id) return { diagram: id, step: 0, running: true, tick: 0 }
      if (!p.running && p.step + 1 >= total) return { ...p, step: 0, running: true, tick: p.tick + 1 }
      return { ...p, running: !p.running }
    })
  const keys = useRef({})
  keys.current = { picked, toggle }
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') setPlay(null)
      if (e.key !== ' ' || !keys.current.picked || e.target.closest?.('input, textarea, select, button, [contenteditable]')) return
      e.preventDefault()
      keys.current.toggle(keys.current.picked)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  // The diagram's edges, numbered as the layouts number them ("e<i>").
  const edges = useMemo(() => {
    if (!diagram) return []
    const known = new Set(diagram.nodes.map((n) => n.id))
    return diagram.edges.filter((e) => known.has(e.from) && known.has(e.to))
  }, [diagram])
  const edgesAt = (i) => (waves[i] || []).map((id) => edges[Number(id.slice(1))]).filter(Boolean)
  const label = (id) => diagram?.nodes.find((n) => n.id === id)?.label || id
  const cur = play ? edgesAt(play.step) : []
  const caption =
    cur.length === 1
      ? `${label(cur[0].from)} → ${label(cur[0].to)}${cur[0].label ? `: ${cur[0].label}` : ''}`
      : cur.length
        ? `${[...new Set(cur.map((e) => label(e.from)))].join(', ')} → ${cur.map((e) => label(e.to) + (e.label ? ` (${e.label})` : '')).join(' · ')}`
        : ''
  return {
    ...(play || {}),
    waves,
    total,
    edgesAt,
    caption,
    picked,
    pick: setPicked,
    toggle: (id) => {
      setPicked(id)
      toggle(id)
    },
    restart: () => setPlay((p) => p && { ...p, step: 0, running: true, tick: p.tick + 1 }),
  }
}

// Below this zoom the notes are too small to read: frames show their title and count instead.
const SUMMARY_ZOOM = 0.25

function Board({ discovery, stage, theme, focus, onMove }) {
  const rf = useReactFlow()
  const zoomedOut = useStore((s) => s.transform[2] < SUMMARY_ZOOM)
  const play = usePlayback(discovery)
  const [sizes, setSizes] = useState({})
  const { drafting } = useDiscovery()
  const draftingStage = drafting?.stage ?? null
  const built = useMemo(() => layoutBoard(discovery, sizes, placed(discovery), draftingStage), [discovery, sizes, draftingStage])

  // Local nodes so frames follow the pointer while dragged; keep measured sizes across rebuilds.
  const [nodes, setNodes] = useState(built.nodes)
  useEffect(
    () =>
      setNodes((prev) => {
        const measured = new Map(prev.map((n) => [n.id, n.measured]))
        return built.nodes.map((n) => (measured.get(n.id) ? { ...n, measured: measured.get(n.id) } : n))
      }),
    [built.nodes],
  )

  const types = useMemo(() => new Map(built.nodes.map((n) => [n.id, n.type])), [built.nodes])
  const onNodesChange = useCallback(
    (changes) => {
      setNodes((ns) => applyNodeChanges(changes.filter((c) => c.type === 'position' || c.type === 'dimensions'), ns))
      // Real note heights replace the estimates, so frames fit their notes exactly.
      const next = {}
      for (const c of changes) if (c.type === 'dimensions' && c.dimensions && MEASURED.has(types.get(c.id))) next[c.id] = Math.ceil(c.dimensions.height)
      if (Object.keys(next).length) setSizes((s) => (Object.entries(next).some(([id, h]) => Math.abs((s[id] ?? 0) - h) > 1) ? { ...s, ...next } : s))
    },
    [types],
  )

  // Open on the stage being worked on, at a readable zoom.
  const ready = useNodesInitialized()
  const opened = useRef(false)
  // A section picked in the side bar flies there; one picked before the board was ready waits
  // for it and replaces the opening view.
  useEffect(() => {
    if (!ready) return
    if (focus?.id) {
      opened.current = true
      // A stage fits its header and every frame in its column; anything else, that one node.
      const column = focus.stage && built.nodes.filter((n) => n.id === `stage-${focus.stage}` || (n.type === 'frame' && n.data.stage === focus.stage)).map((n) => ({ id: n.id }))
      rf.fitView({ nodes: column?.length ? column : [{ id: focus.id }], padding: column?.length ? 0.08 : 0.12, maxZoom: column?.length ? 1 : 1.1, duration: 400 })
    } else if (!opened.current) {
      opened.current = true
      const open = stage || 'requirements'
      const ids = built.nodes.filter((n) => n.id === `stage-${open}` || (n.type === 'frame' && n.data.stage === open)).map((n) => ({ id: n.id }))
      rf.fitView({ nodes: open === 'requirements' ? [{ id: 'stage-requirements' }, { id: 'f-goal' }, { id: 'f-questions' }, { id: 'f-requirements' }] : ids, padding: 0.08, maxZoom: 1 })
    }
  }, [ready, focus, rf]) // eslint-disable-line react-hooks/exhaustive-deps

  // While a diagram plays: done steps stay lit, the current arrow carries the dot and its
  // boxes glow, everything not reached yet in that diagram dims.
  const shown = useMemo(() => {
    if (!play.diagram) return { nodes, edges: built.edges }
    const prefix = `${play.diagram}:`
    const waveOf = new Map(play.waves.flatMap((w, i) => w.map((id) => [`${prefix}${id}`, i])))
    const reached = new Map()
    for (let i = 0; i <= play.step && i < play.total; i++)
      for (const e of play.edgesAt(i)) {
        if (!reached.has(`${prefix}${e.from}`)) reached.set(`${prefix}${e.from}`, 'done')
        reached.set(`${prefix}${e.to}`, i === play.step ? 'now' : 'done')
      }
    return {
      nodes: nodes.map((n) => (n.type === 'dnode' && n.id.startsWith(prefix) ? { ...n, className: `pl-${reached.get(n.id) || 'dim'}` } : n)),
      edges: built.edges.map((e) => {
        if (!waveOf.has(e.id)) return e
        const i = waveOf.get(e.id)
        const cls = i < play.step ? 'pl-done' : i === play.step ? 'pl-now' : 'pl-dim'
        return { ...e, className: `${e.className} ${cls}`, data: { ...e.data, now: i === play.step ? `${e.id}:${play.tick}` : null } }
      }),
    }
  }, [nodes, built.edges, play.diagram, play.step, play.tick, play.waves, play.total]) // eslint-disable-line react-hooks/exhaustive-deps

  // Tracing an actor (hover or click it in a diagram): what it reaches, following the arrows,
  // stays lit and the rest of that diagram fades.
  const [trace, setTrace] = useState(null) // the actor box's node id
  const traced = useMemo(() => {
    if (!trace) return shown
    const prefix = trace.slice(0, trace.indexOf(':') + 1)
    const lit = new Set([trace])
    const litEdges = new Set()
    let frontier = [trace]
    while (frontier.length) {
      const next = []
      for (const e of shown.edges)
        if (frontier.includes(e.source) && !litEdges.has(e.id)) {
          litEdges.add(e.id)
          if (!lit.has(e.target)) next.push(e.target)
          lit.add(e.target)
        }
      frontier = next
    }
    const mark = (on) => (on ? ' tr-on' : ' tr-off')
    return {
      nodes: shown.nodes.map((n) => (n.type === 'dnode' && n.id.startsWith(prefix) ? { ...n, className: `${n.className || ''}${mark(lit.has(n.id))}` } : n)),
      edges: shown.edges.map((e) => (e.id.startsWith(prefix) ? { ...e, className: `${e.className || ''}${mark(litEdges.has(e.id))}` } : e)),
    }
  }, [shown, trace])
  const isActor = (n) => n.type === 'dnode' && ['actor', 'client', 'mobile'].includes(n.data.node?.type)

  return (
    <Playback.Provider value={play}>
    <ReactFlow
      nodes={traced.nodes}
      edges={traced.edges}
      nodeTypes={nodeTypes}
      edgeTypes={edgeTypes}
      onNodesChange={onNodesChange}
      onNodeDragStop={(_, n) => (n.type === 'frame' || n.type === 'dnode' || n.type === 'entity') && onMove(n.id, { x: Math.round(n.position.x), y: Math.round(n.position.y) })}
      // React Flow turns pointer events off on nodes that can't be selected or dragged unless
      // there's a click handler; the notes' buttons and fields need them.
      onNodeMouseEnter={(_, n) => isActor(n) && setTrace(n.id)}
      onNodeMouseLeave={(_, n) => isActor(n) && setTrace(null)}
      onNodeClick={(_, n) => {
        if (isActor(n)) setTrace((t) => (t === n.id ? null : n.id))
        play.pick(n.type === 'frame' ? n.data.diagram || null : n.type === 'dnode' || n.type === 'band' || n.type === 'seq' ? n.parentId?.replace(/^f-d-/, '') : null)
      }}
      onPaneClick={() => {
        play.pick(null)
        setTrace(null)
      }}
      nodesConnectable={false}
      elementsSelectable={false}
      deleteKeyCode={null}
      minZoom={0.05}
      maxZoom={2}
      panOnScroll
      zoomOnPinch
      zoomOnScroll={false}
      colorMode={theme}
      className={zoomedOut ? 'zoomed-out' : ''}
      proOptions={{ hideAttribution: true }}
    >
      <Background gap={24} size={1.2} color={theme === 'dark' ? '#2a3040' : '#c3c9d5'} />
      <Controls position="bottom-right" showInteractive={false} />
      <MiniMap position="bottom-left" pannable zoomable nodeColor={(n) => (n.type === 'frame' ? 'transparent' : n.type === 'question' ? '#f6c453' : '#5a60c8')} nodeStrokeColor={(n) => (n.type === 'frame' ? '#7c8799' : 'transparent')} />
    </ReactFlow>
    </Playback.Provider>
  )
}

export function AutoSwitch({ auto, onChange }) {
  return (
    <label className="auto-switch" {...tip('Auto mode', { desc: 'On: after Discovery is approved, Claude approves its own flows and implements without waiting for your review.\nOff (default): you review the flows on the canvas first.\nSub-agent models are always your choice.' })}>
      <input type="checkbox" role="switch" checked={!!auto} onChange={(e) => onChange(e.target.checked)} />
      <span className="auto-track" />
      <span>Auto mode {auto ? 'on' : 'off'}</span>
    </label>
  )
}

// What each item is linked to across stages: a requirement to the endpoints serving it, the
// decisions driven by it and the system flows covering it, an endpoint to the screens calling it. Hovering one lights up its
// links and theirs (requirement → endpoint → screen).
function linksOf(d) {
  const links = new Map()
  const link = (a, b) => {
    for (const [x, y] of [[a, b], [b, a]]) links.set(x, (links.get(x) || new Set()).add(y))
  }
  for (const a of d.apis) for (const r of a.serves) link(a.id, r)
  for (const s of d.screens) for (const c of s.calls) link(s.id, c)
  for (const x of d.decisions) for (const r of x.drivenBy || []) link(x.id, r)
  for (const x of d.diagrams) for (const r of x.covers || []) link(x.id, r)
  return links
}

const STATE_TONE = { approved: 'ok', review: 'warn', draft: 'now' }

export function DiscoveryView({ doc, save, project, setAuto, theme, chatOpen, onOpenChat, threads = [], hasFlows = false, onSend, onThreadStatus }) {
  const link = useLink()
  const discovery = useMemo(() => normalizeDiscovery(doc || {}), [doc])
  const ready = useMemo(() => discoveryReadiness(discovery), [discovery])
  // Problems grouped by the stage they belong to; shown on that stage's row in the sidebar.
  const problems = useMemo(() => discoveryProblems(discovery), [discovery])
  const [focus, setFocus] = useState(null)
  const [viewing, setViewing] = useState(null) // the screen open full size
  const [clock, setClock] = useState(() => Date.now())

  const latest = useRef(discovery)
  latest.current = discovery
  // Batches board answers into one chat message to Claude, sent a few seconds after the last
  // edit (or when leaving the board).
  const sendRef = useRef(onSend)
  sendRef.current = onSend
  const threadRef = useRef(null)
  const notify = useRef(null)
  if (!notify.current) notify.current = createBatcher({ send: (text) => sendRef.current?.({ view: 'chat', text, ...(threadRef.current && { threadId: threadRef.current }) }) })
  useEffect(() => () => notify.current.flush(), [])

  // Saves a changed copy. A stage whose content changed loses its approval and the stages
  // built on it are flagged for review; moving things on the board changes no stage.
  const change = useCallback(
    (fn) => {
      const edit = (prev) => {
        const next = structuredClone(prev)
        fn(next)
        syncAnswerDecisions(next) // an answer given or cleared updates its decision
        restage(prev, next)
        next.status = coreApproved(next) ? 'approved' : 'draft'
        return next
      }
      const prev = latest.current
      const next = edit(prev)
      // If Claude writes another card before this is saved, the edit is replayed on its version.
      save(next, (remote) => edit(normalizeDiscovery(remote)))
      // What the user settled goes to Claude as one batched message (board edits only).
      notify.current?.add(settledChanges(prev, next))
    },
    [save],
  )
  // The latest chat thread, so a message sent from the board joins the conversation.
  const chatThread = useMemo(() => threads.filter((t) => t.view === 'chat').at(-1)?.id, [threads])
  threadRef.current = chatThread
  const actions = useMemo(
    () => ({
      setGoal: (goal) => change((b) => (b.goal = goal)),
      answer: (id, answer) => change((b) => (b.questions.find((q) => q.id === id).answer = answer)),
      decide: (id, fields) => change((b) => Object.assign(b.assumptions.find((a) => a.id === id) || b.appDecisions.find((a) => a.id === id) || b.nfr.security.find((s) => s.id === id) || b.nfr.custom.find((c) => c.id === id), fields)),
      setReq: (id, fields) => change((b) => Object.assign(b.requirements.find((r) => r.id === id), fields)),
      setItem: (list, id, fields) => change((b) => Object.assign(b[list].find((x) => x.id === id), fields)),
      add: (list, item) => change((b) => b[list].push({ id: uid(list[0]), ...item })),
      remove: (list, id) => change((b) => (b[list] = b[list].filter((x) => x.id !== id))),
      nfr: (key, value) => change((b) => answerNfr(b, key, value)),
      confirm: (key, on) => change((b) => confirmNfr(b, key, on)),
      // Approving wakes Claude to draft what comes next; the next stage shows it working.
      approve: (stage) => {
        const next = NEXT[stage]
        change((b) => {
          approveStage(b, stage)
          if (next) startDrafting(b, next)
        })
        // Screens come last: nothing is drafted after them.
        const text = !next
          ? `Approved ${STAGE_LABEL[stage]}.${latest.current.stages.screens.order === 'backend-first' ? ' Once implementation has started, build the web pages from their mockups.' : ''}`
          : next === 'flows' ? `Approved ${STAGE_LABEL[stage]}. The discovery is complete: go ahead and draft the flows.` : `Approved ${STAGE_LABEL[stage]}. Go ahead with the ${STAGE_LABEL[next]}.`
        onSend?.({ view: 'chat', text, ...(chatThread && { threadId: chatThread }) })
      },
      reopen: (stage) => change((b) => reopenStage(b, stage)),
      // The user asks for screens: what comes first (SCREEN_ORDERS) and who drafts them.
      askScreens: (order, drafters) => {
        change((b) => {
          requestScreens(b, order, drafters)
          startDrafting(b, 'screens')
        })
        const who = drafters === 'self' ? 'Draft them yourself.' : `Draft them with sub-agents: ${SCREEN_DRAFTERS[drafters].label}.`
        const text = `${order === 'screens-first' ? 'Please draft the screens first. Hold the backend implementation until I approve them.' : 'Please draft the screens. I chose the backend first, but do not start implementing yet: I will press Start implementation when I am ready, and then the backend can be built while the screens are settled. Build the web pages only once I approve the screens.'} ${who}`
        onSend?.({ view: 'chat', text, ...(chatThread && { threadId: chatThread }) })
      },
      openScreen: (id) => setViewing(id),
      seen: (threadId) => onThreadStatus?.(threadId, 'resolved'),
      ask: (questionId, threadId, text) => onSend?.({ view: 'discovery', ref: questionId, text, ...(threadId && { threadId }) }),
    }),
    [change, onSend, onThreadStatus, chatThread],
  )
  // Latest follow-up thread per question.
  const followups = useMemo(() => Object.fromEntries(threads.filter((t) => t.view === 'discovery' && t.ref).map((t) => [t.ref, t])), [threads])
  const move = (id, pos) => save({ ...latest.current, positions: { ...placed(latest.current), [id]: pos }, positionsLayout: LAYOUT_VERSION })

  const links = useMemo(() => linksOf(discovery), [discovery])
  const [hovered, hover] = useState(null)
  const highlight = useMemo(() => {
    if (!hovered) return { ids: new Set(), hover }
    const ids = new Set([hovered])
    for (const a of links.get(hovered) || []) {
      ids.add(a)
      for (const b of links.get(a) || []) ids.add(b)
    }
    return { ids: ids.size > 1 ? ids : new Set(), hover }
  }, [hovered, links])
  // What Claude is drafting after an approval, until it has written that stage (the drafting
  // mark clears) or answered in the chat since.
  const drafting = useMemo(() => {
    return activeDrafting(discovery, threads, clock)
  }, [discovery.drafting, threads, clock])
  const doc_ = useMemo(() => ({ discovery, ready, drafting }), [discovery, ready, drafting])
  // Drafting lapses by itself when Claude stops touching it: re-check while it is on.
  useEffect(() => {
    if (!discovery.drafting) return
    const t = setInterval(() => setClock(Date.now()), 10000)
    return () => clearInterval(t)
  }, [discovery.drafting])

  const open = Object.fromEntries(STAGES.map((s) => [s, ready.stages[s].open.length]))
  const gate = useMemo(() => implementationGate(discovery), [discovery])
  // Started until Claude replies in the chat: the last chat message is our own start message.
  const text = startMessage(hasFlows)
  const started = useMemo(() => {
    const last = threads.filter((t) => t.view === 'chat').flatMap((t) => t.messages).sort((a, b) => (a.at > b.at ? 1 : -1)).at(-1)
    return last?.author === 'user' && (last.text === startMessage(true) || last.text === startMessage(false))
  }, [threads])
  // Claude drafts the flows by itself after the final approval: the button waits for that.
  const draftingFlows = drafting?.stage === 'flows'
  const start = () => {
    if (!gate.ready || started || draftingFlows) return
    onSend?.({ view: 'chat', text, ...(chatThread && { threadId: chatThread }) })
  }
  const empty = !drafting && !discovery.goal && !discovery.requirements.length && !discovery.questions.length && !discovery.diagrams.length
  const fly = (stage) => setFocus({ id: `stage-${stage}`, stage, n: Date.now() })

  // Nothing to look at yet: the idea starts in the chat.
  useEffect(() => {
    if (empty && doc !== undefined) onOpenChat?.()
  }, [empty, doc === undefined]) // eslint-disable-line react-hooks/exhaustive-deps

  const current = ready.stage
  // Each problem goes on its stage's row; one that names no known stage goes on the current one.
  const stageProblems = Object.fromEntries(STAGES.map((s) => [s, []]))
  for (const p of problems) stageProblems[STAGES.includes(p.stage) ? p.stage : current || 'design'].push(p.text)
  return (
    <>
      <aside className="sidebar">
        <div className="side-title">Discovery</div>
        <div className={`bstatus bs-${discovery.status}`}>{discovery.status === 'approved' ? '✓ Approved' : current ? `Stage: ${STAGE_LABEL[current]}` : 'Draft'}</div>
        {!empty && (
          <nav className="bnav" aria-label="Discovery stages">
            <div className="side-label">Stages</div>
            {STAGES.map((s, i) => {
              const state = ready.stages[s].state
              return (
                <button key={s} className={`trow bnav-stage ${s === current ? 'on' : ''}`} onClick={() => fly(s)} title={stageProblems[s].join('\n') || undefined}>
                  <span className={`bnav-n st-${state}`}>{state === 'approved' ? '✓' : i + 1}</span>
                  <span className="tlabel">{STAGE_LABEL[s]}</span>
                  {open[s] > 0 && <span className="tbadge-sm">{open[s]} open</span>}
                  {STATE_TONE[state] && state !== 'approved' && <span className={`tbadge-sm tone-${STATE_TONE[state]}`}>{state === 'review' ? 'review' : s === current ? 'now' : 'draft'}</span>}
                  {stageProblems[s].length > 0 && <span className="tbadge-sm tone-warn">⚠ {stageProblems[s].length}</span>}
                </button>
              )
            })}
          </nav>
        )}
        {!empty && (
          <div className="side-section bstart">
            <button className="ins-btn tone-primary bstart-btn" disabled={!gate.ready || started || draftingFlows} onClick={start} {...tip('Start implementation', { desc: hasFlows ? 'Tells Claude to check the flows against the discovery, then scaffold and implement following the plan protocol.' : 'Tells Claude the discovery is done: it drafts the flows from it and follows the plan protocol.', side: 'right' })}>
              {draftingFlows ? <><span className="bstart-spin" aria-hidden /> Drafting the flows…</> : started ? <><span className="bstart-spin" aria-hidden /> Started</> : 'Start implementation'}
            </button>
            {!gate.ready ? <div className="bstart-hint">{gate.hint}</div>
              : draftingFlows ? <div className="bstart-hint">{AgentName(link)} started on the flows after your final approval. Nothing is built yet: press Start implementation once they are drafted.</div>
              : hasFlows && !started && <div className="bstart-hint">Flows are drafted. Review them, then start implementation.</div>}
          </div>
        )}
        <div className="side-section bside-foot">
          {!empty && Object.keys(placed(discovery)).length > 0 && (
            <button className="ins-btn" onClick={() => save({ ...discovery, positions: {}, positionsLayout: LAYOUT_VERSION })} {...tip('Tidy layout', { desc: 'Put every frame and diagram box back where the layout puts it' })}>
              Tidy layout
            </button>
          )}
          <AutoSwitch auto={project?.auto} onChange={setAuto} />
        </div>
      </aside>

      <main className="editor">
        {empty ? (
          <div className="discovery-empty">
            <div className="empty-state">
              <div className="empty-title">Nothing designed yet</div>
              <p className="empty-hint">Describe what you want to build in the chat. {AgentName(link)} lays it out here stage by stage: requirements, API, data model and high-level design, each for you to approve.</p>
              {!chatOpen && <button className="ins-btn tone-primary" onClick={onOpenChat}>Open chat</button>}
            </div>
          </div>
        ) : (
          <div className="canvas discovery-board">
            <Actions.Provider value={actions}>
              <Doc.Provider value={doc_}>
                <Highlight.Provider value={highlight}>
                  <ReactFlowProvider>
                    <Followups.Provider value={followups}>
                      <Board discovery={discovery} stage={current} theme={theme} focus={focus} onMove={move} />
                      {viewing && <MockupViewer screenId={viewing} onScreen={setViewing} onClose={() => setViewing(null)} />}
                    </Followups.Provider>
                  </ReactFlowProvider>
                </Highlight.Provider>
              </Doc.Provider>
            </Actions.Provider>
          </div>
        )}
      </main>
    </>
  )
}
