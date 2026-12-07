import { createContext, memo, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { ReactFlow, ReactFlowProvider, Background, BaseEdge, EdgeText, Controls, MiniMap, Handle, Position, applyNodeChanges, getBezierPath, getSmoothStepPath, useInternalNode, useNodesInitialized, useReactFlow } from '@xyflow/react'
import { tip } from '../../tooltip.jsx'
import { Markdown } from '../../markdown.jsx'
import { Thinking } from '../../Chat.jsx'
import { AgentName, agentName, useLink, who } from '../../agent.js'
import { MEASURED, SECTION_FRAME, layoutBoard } from './boardLayout.js'
import { SEQ, playWaves } from './diagramLayout.js'
import { PRIORITIES, briefReadiness, normalizeBrief, validateBrief } from '../../../../domain/brief/model.js'
import { uid } from '../../../../domain/plan/model.js'

// Discovery view (brief.json): the brainstorm before any flow, as a whiteboard. Every part of the brief is a
// frame of sticky notes in a fixed grid (boardLayout.js); the user answers questions, decides
// assumptions and edits requirements right on the notes, and approves in the side bar. Any
// edit after approval puts the brief back to draft. Frames can be dragged; Tidy layout resets.

const SECTIONS = [
  ['goal', 'Goal'],
  ['questions', 'Questions'],
  ['assumptions', 'Assumptions'],
  ['requirements', 'Requirements'],
  ['actors', 'Actors'],
  ['constraints', 'Constraints'],
  ['outOfScope', 'Out of scope'],
]

// Edits from the notes: { setGoal, answer, decide, setReq, add, remove, ask }; Followups: the
// follow-up conversations on questions, by question id.
const Actions = createContext(null)
const useActions = () => useContext(Actions)
const Followups = createContext({})
// The diagram being played (▶ on its frame): { diagram, step, total, running, caption,
// toggle(diagramId), restart() }. A step is a wave of arrows that animate together.
const Playback = createContext({})
const STEP_MS = 1150 // one wave: the dot travels for TRAVEL_MS, then the boxes it reached glow
const TRAVEL_MS = 1000
const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

// Inputs inside notes must not pan, drag or zoom the board.
const FIELD = 'nodrag nopan nowheel'

// A text field in a note. Node data reaches the note a render after each edit, so the field
// keeps its own text while focused and takes the brief's value otherwise.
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
  const mine = data.diagram && play.diagram === data.diagram
  return (
    <div className={`bframe bt-${data.tone} ${data.diagram && play.picked === data.diagram ? 'picked' : ''}`}>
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
    </div>
  )
})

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
      <Field as="textarea" className="bnote-input grow" rows={2} value={q.answer || ''} placeholder="Your answer…" onChange={(v) => answer(q.id, v)} aria-label={`Answer: ${q.text}`} />
      <Followup q={q} thread={thread} />
    </div>
  )
})

// A message in a small space: markdown, clamped to a few lines with "Show more".
function ShortMessage({ m }) {
  const link = useLink()
  const [full, setFull] = useState(false)
  const long = m.text.length > 220 || m.text.split('\n').length > 4
  return (
    <div className={`bq-msg from-${m.author} ${long && !full ? 'clamped' : ''}`}>
      <b>{who(m.author, link)}</b>
      <Markdown text={m.text} />
      {long && (
        <button className={`link-btn ${FIELD}`} onClick={() => setFull(!full)}>
          {full ? 'Show less' : 'Show more'}
        </button>
      )}
    </div>
  )
}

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

// Assumptions: one card, a line each, grouped by what you decided; ✓ / ✕ on every line and
// a correction box on rejected ones.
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
                {a.status === 'rejected' && <Field className="bnote-input bas-note" value={a.note || ''} placeholder="What's true instead?" onChange={(note) => decide(a.id, { note })} aria-label={`Correction: ${a.text}`} />}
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
  const [text, setText] = useState('')
  const [nfr, setNfr] = useState(false)
  const submit = () => {
    if (!text.trim()) return
    add('requirements', { text: text.trim(), priority: 'must', kind: nfr ? 'non-functional' : 'functional' })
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
              <div key={r.id} className="breq-row">
                <span className="breq-text">{r.text}</span>
                {r.kind === 'non-functional' && <span className="bnote-chip" {...NFR_TIP}>NFR</span>}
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
        <label className={`badder-nfr ${FIELD}`} {...NFR_TIP}>
          <input type="checkbox" checked={nfr} onChange={(e) => setNfr(e.target.checked)} /> NFR
        </label>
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
  const [path, labelX, labelY] = getSmoothStepPath(props)
  return <Arrow path={path} labelX={labelX} labelY={labelY} {...pass(props)} />
}
function CurveEdge(props) {
  const [path, labelX, labelY] = getBezierPath(props)
  return <Arrow path={path} labelX={labelX} labelY={labelY} {...pass(props)} />
}
const edgeTypes = { routed: RoutedEdge, step: StepEdge, curve: CurveEdge }

const DiagramNode = memo(function DiagramNode({ data }) {
  const { node, dir } = data
  const [into, out] = dir === 'TB' ? [Position.Top, Position.Bottom] : [Position.Left, Position.Right]
  return (
    <div className={`bnode bn-${node.type}`} {...(node.desc ? tip(node.label, { desc: node.desc }) : {})}>
      <Handle type="target" position={into} isConnectable={false} />
      <div className="bnode-type">{node.type}</div>
      <div className="bnode-label">{node.label}</div>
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
              <div className="bnode-type">{n.type || 'system'}</div>
              <div className="bnode-label">{n.label}</div>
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

const nodeTypes = { frame: FrameNode, goal: GoalNode, list: ListNode, question: QuestionNode, assumptions: AssumptionsNode, reqs: ReqsNode, dnode: DiagramNode, band: BandNode, seq: SeqNode }

// Playback of one diagram, a wave at a time; ends on the last wave.
function usePlayback(brief) {
  const [play, setPlay] = useState(null) // { diagram, step, running, tick }
  const [picked, setPicked] = useState(null) // the diagram Space plays: the last one clicked
  const diagram = play && brief.diagrams.find((d) => d.id === play.diagram)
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

function Board({ brief, theme, focus, onMove }) {
  const rf = useReactFlow()
  const play = usePlayback(brief)
  const [sizes, setSizes] = useState({})
  const built = useMemo(() => layoutBoard(brief, sizes, brief.positions || {}), [brief, sizes])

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

  // Open on what needs the user: goal, questions and assumptions, at a readable zoom.
  const ready = useNodesInitialized()
  const opened = useRef(false)
  // A section picked in the side bar flies there; one picked before the board was ready waits
  // for it and replaces the opening view.
  useEffect(() => {
    if (!ready) return
    if (focus?.id) {
      opened.current = true
      rf.fitView({ nodes: [{ id: focus.id }], padding: 0.12, maxZoom: 1.1, duration: 400 })
    } else if (!opened.current) {
      opened.current = true
      rf.fitView({ nodes: [{ id: 'f-goal' }, { id: 'f-questions' }, { id: 'f-assumptions' }], padding: 0.08, maxZoom: 1 })
    }
  }, [ready, focus, rf])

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

  return (
    <Playback.Provider value={play}>
    <ReactFlow
      nodes={shown.nodes}
      edges={shown.edges}
      nodeTypes={nodeTypes}
      edgeTypes={edgeTypes}
      onNodesChange={onNodesChange}
      onNodeDragStop={(_, n) => (n.type === 'frame' || n.type === 'dnode') && onMove(n.id, { x: Math.round(n.position.x), y: Math.round(n.position.y) })}
      // React Flow turns pointer events off on nodes that can't be selected or dragged unless
      // there's a click handler; the notes' buttons and fields need them.
      onNodeClick={(_, n) => play.pick(n.type === 'frame' ? n.data.diagram || null : n.type === 'dnode' || n.type === 'band' || n.type === 'seq' ? n.parentId?.replace(/^f-d-/, '') : null)}
      onPaneClick={() => play.pick(null)}
      nodesConnectable={false}
      elementsSelectable={false}
      deleteKeyCode={null}
      minZoom={0.05}
      maxZoom={2}
      panOnScroll
      zoomOnPinch
      zoomOnScroll={false}
      colorMode={theme}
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

export function BriefView({ doc, save, project, setAuto, theme, chatOpen, onOpenChat, threads = [], onSend, onThreadStatus }) {
  const link = useLink()
  const brief = useMemo(() => normalizeBrief(doc || {}), [doc])
  const ready = useMemo(() => briefReadiness(brief), [brief])
  const problems = useMemo(() => validateBrief(brief), [brief])
  const [focus, setFocus] = useState(null)
  const latest = useRef(brief)
  latest.current = brief

  // Every edit changes what was approved, so it needs approving again. Layout moves don't.
  const change = useCallback(
    (fn) => {
      const next = structuredClone(latest.current)
      fn(next)
      next.status = 'draft'
      save(next)
    },
    [save],
  )
  const actions = useMemo(
    () => ({
      setGoal: (goal) => change((b) => (b.goal = goal)),
      answer: (id, answer) => change((b) => (b.questions.find((q) => q.id === id).answer = answer)),
      decide: (id, fields) => change((b) => Object.assign(b.assumptions.find((a) => a.id === id), fields)),
      setReq: (id, fields) => change((b) => Object.assign(b.requirements.find((r) => r.id === id), fields)),
      add: (list, item) => change((b) => b[list].push({ id: uid(list[0]), ...item })),
      remove: (list, id) => change((b) => (b[list] = b[list].filter((x) => x.id !== id))),
      seen: (threadId) => onThreadStatus?.(threadId, 'resolved'),
      ask: (questionId, threadId, text) => onSend?.({ view: 'brief', ref: questionId, text, ...(threadId && { threadId }) }),
    }),
    [change, onSend, onThreadStatus],
  )
  // Latest follow-up thread per question.
  const followups = useMemo(() => Object.fromEntries(threads.filter((t) => t.view === 'brief' && t.ref).map((t) => [t.ref, t])), [threads])
  const move = (id, pos) => save({ ...latest.current, positions: { ...latest.current.positions, [id]: pos } })
  const approve = (approved) => save({ ...brief, status: approved ? 'approved' : 'draft' })

  const counts = { questions: ready.openQuestions.length, assumptions: ready.openAssumptions.length }
  const empty = !brief.goal && !brief.requirements.length && !brief.questions.length && !brief.diagrams.length

  // Nothing to look at yet: the idea starts in the chat.
  useEffect(() => {
    if (empty && doc !== undefined) onOpenChat?.()
  }, [empty, doc === undefined]) // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <>
      <aside className="sidebar">
        <div className="side-title">Discovery</div>
        <div className={`bstatus bs-${brief.status}`}>{brief.status === 'approved' ? '✓ Approved' : 'Draft'}</div>
        <p className="side-note">
          {empty
            ? <>Describe your idea in the <b>chat</b> on the right. {AgentName(link)} lays out what to build here.</>
            : brief.status === 'approved'
              ? <>Tell {agentName(link)} <b>"go"</b> in the chat to draft the flows from it.</>
              : <>Answer the questions, confirm or reject the assumptions, then approve. Send <b>"done"</b> in the chat when you want {agentName(link)} to pick up your answers.</>}
        </p>
        {!empty && (
          <nav className="bnav" aria-label="Brief sections">
            {SECTIONS.map(([id, label]) => (
              <button key={id} className="trow" onClick={() => setFocus({ id: SECTION_FRAME[id], n: Date.now() })}>
                <span className="tlabel">{label}</span>
                {counts[id] > 0 && <span className="tbadge-sm">{counts[id]} open</span>}
              </button>
            ))}
            {brief.diagrams.length > 0 && <div className="side-label">Diagrams</div>}
            {brief.diagrams.map((d) => (
              <button key={d.id} className="trow" onClick={() => setFocus({ id: `f-d-${d.id}`, n: Date.now() })}>
                <span className="tlabel">{d.title}</span>
              </button>
            ))}
          </nav>
        )}
        {ready.missing.length > 0 && !empty && (
          <div className="side-section">
            <div className="side-label">Still missing</div>
            {ready.missing.map((m) => (
              <div key={m} className="finding-row">{m}</div>
            ))}
          </div>
        )}
        {problems.length > 0 && (
          <div className="side-section">
            <div className="side-label">Problems</div>
            {problems.map((p) => (
              <div key={p} className="finding-row sev-error">{p}</div>
            ))}
          </div>
        )}
        <div className="side-section bside-foot">
          {!empty && Object.keys(brief.positions || {}).length > 0 && (
            <button className="ins-btn" onClick={() => save({ ...brief, positions: {} })} {...tip('Tidy layout', { desc: 'Put every frame and diagram box back where the layout puts it' })}>
              Tidy layout
            </button>
          )}
          <AutoSwitch auto={project?.auto} onChange={setAuto} />
          {brief.status === 'approved' ? (
            <button className="ins-btn" onClick={() => approve(false)}>Reopen</button>
          ) : (
            <button
              className="ins-btn tone-primary"
              disabled={empty}
              onClick={() => approve(true)}
              {...tip('Approve', { desc: ready.settled ? `${AgentName(link)} drafts the flows from it next` : `Still open: ${[counts.questions && `${counts.questions} question(s)`, counts.assumptions && `${counts.assumptions} assumption(s)`, ready.missing.length && `${ready.missing.length} missing part(s)`].filter(Boolean).join(', ')}. You can approve anyway.` })}
            >
              Approve
            </button>
          )}
        </div>
      </aside>

      <main className="editor">
        {empty ? (
          <div className="brief-empty">
            <div className="empty-state">
              <div className="empty-title">Nothing brainstormed yet</div>
              <p className="empty-hint">Describe what you want to build in the chat. {AgentName(link)} lays out the goal, requirements, assumptions, questions and diagrams here as a board.</p>
              {!chatOpen && <button className="ins-btn tone-primary" onClick={onOpenChat}>Open chat</button>}
            </div>
          </div>
        ) : (
          <div className="canvas brief-board">
            <Actions.Provider value={actions}>
              <ReactFlowProvider>
                <Followups.Provider value={followups}>
                  <Board brief={brief} theme={theme} focus={focus} onMove={move} />
                </Followups.Provider>
              </ReactFlowProvider>
            </Actions.Provider>
          </div>
        )}
      </main>
    </>
  )
}
