import { memo, useEffect, useState } from 'react'
import { Handle, Position } from '@xyflow/react'
import { tip } from '../../tooltip.jsx'
import { Thinking } from '../../Chat.jsx'
import { useLink } from '../../agent.js'
import { FIELD, useActions, useDiscovery, useHighlight } from './context.js'
import { Correction } from './correction.jsx'
import { IMPACTS } from '../../../../domain/discovery/model.js'
import { uid } from '../../../../domain/plan/model.js'
import { AVAILABILITY, FILES, LATENCY_OPTIONS, NFR_ASK, NFR_KEYS, NFR_TITLE, READ_WRITE, RETENTION_MONTHS, SCALE_FIELDS, bytes, count, estimates, nfrFilled, nfrTitle, pct, rate } from '../../../../domain/discovery/nfr.js'
import { SCREEN_DRAFTERS, STAGES, STAGE_LABEL } from '../../../../domain/discovery/stages.js'

// The notes of the system-design stages: the stage headers, the non-functional tiles and
// estimates (Requirements), endpoints (API), entities (Data model), decisions and risks
// (High-level design) and screens. Hovering a requirement, endpoint or screen lights up what
// is linked to it in the other stages.

const STATE_LABEL = { draft: 'In progress', approved: '✓ Approved', review: 'Needs review', locked: 'Locked', off: 'Not started' }

// The header over a stage's columns: number, name, state, what it still needs, and Approve.
export const StageNode = memo(function StageNode({ data: { stage, n, state, gate } }) {
  const { approve, reopen } = useActions()
  const { ready, drafting, discovery } = useDiscovery()
  const { order, drafters } = discovery.stages.screens
  const link = useLink()
  // Claude is drafting this stage after the one before was approved (the flows after the last).
  const busy = drafting && (drafting.stage === stage || (drafting.stage === 'flows' && stage === 'design'))
  const { missing, open } = ready.stages[stage]
  const sub =
    state === 'approved' ? 'Approved. Reopen it to change it.'
    : state === 'review' ? 'Something it is built from changed: check it and approve it again.'
    : state === 'locked' ? `Starts once ${STAGE_LABEL[gate]} is approved.`
    : state === 'off' ? 'Only when you ask for them: choose how below.'
    : gate && ready.stages[gate].state !== 'approved' ? `Approve ${STAGE_LABEL[gate]} again first: it needs review.`
    : missing.length ? `Still missing: ${missing.slice(0, 3).join(', ')}${missing.length > 3 ? ', …' : ''}`
    : open.length ? `To answer: ${open.slice(0, 3).join(', ')}${open.length > 3 ? ', …' : ''}`
    : 'Ready for your approval.'
  const canApprove = (state === 'draft' || state === 'review') && (!gate || ready.stages[gate].state === 'approved')
  return (
    <div className={`bstage st-${state} ${busy ? 'busy' : ''}`}>
      <span className="bstage-n">{n}</span>
      <div className="bstage-text">
        <div className="bstage-title">
          {STAGE_LABEL[stage]}
          <span className="bstage-chip">{STATE_LABEL[state]}</span>
          {stage === 'screens' && order && <span className="bstage-chip bstage-order">{order === 'screens-first' ? 'Screens first' : 'Backend first'}</span>}
          {stage === 'screens' && drafters && drafters !== 'self' && <span className="bstage-chip bstage-order">{SCREEN_DRAFTERS[drafters].label}</span>}
        </div>
        {busy ? (
          <div className="bstage-sub bstage-busy">
            {drafting.stage === 'flows' && <span>Drafting the flows ·</span>}
            <Thinking compact since={drafting.since} link={link} />
          </div>
        ) : (
          <div className="bstage-sub">{sub}</div>
        )}
      </div>
      {canApprove && (
        <button className={`ins-btn tone-primary ${FIELD}`} onClick={() => approve(stage)} {...tip(`Approve ${STAGE_LABEL[stage]}`, { desc: missing.length || open.length ? 'Some points are still open. You can approve anyway.' : 'Claude drafts the next stage from it.', side: 'bottom' })}>
          Approve
        </button>
      )}
      {state === 'approved' && (
        <button className={`ins-btn ${FIELD}`} onClick={() => reopen(stage)} {...tip('Reopen', { desc: 'Make it editable again. Stages built on it get flagged for review when it changes.', side: 'bottom' })}>
          Reopen
        </button>
      )}
    </div>
  )
})

// A number typed in, committed on Enter or when the field loses focus.
function NumInput({ value, onChange, percent, placeholder = 'other' }) {
  const shown = value === undefined ? '' : percent ? +(value * 100).toFixed(2) : value
  const [text, setText] = useState(String(shown))
  useEffect(() => setText(String(shown)), [shown])
  const commit = () => {
    const n = Number(text)
    if (text.trim() && n > 0 && (percent ? n / 100 : n) !== value) onChange(percent ? n / 100 : n)
  }
  return (
    <input
      className={`bnote-input bnum ${FIELD}`}
      value={text}
      inputMode="decimal"
      placeholder={placeholder}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
    />
  )
}

function Chips({ options, value, label = (o) => o, onPick, desc }) {
  return (
    <div className="bq-opts">
      {options.map((o) => (
        <button key={o} className={`bq-opt ${FIELD} ${value === o ? 'on' : ''}`} onClick={() => onPick(o)} {...(desc?.(o) ? tip(label(o), { desc: desc(o), side: 'top' }) : {})}>
          {label(o)}
        </button>
      ))}
    </div>
  )
}

// A list of short names with × and an add box (durability).
function Names({ items, onChange, placeholder }) {
  const [text, setText] = useState('')
  const submit = () => {
    if (!text.trim()) return
    onChange([...items, text.trim()])
    setText('')
  }
  return (
    <div className="bnames">
      {items.map((it) => (
        <span key={it} className="bname">
          {it}
          <button className={`ins-x ${FIELD}`} aria-label={`Remove ${it}`} onClick={() => onChange(items.filter((x) => x !== it))}>×</button>
        </span>
      ))}
      <input className={`bnote-input bname-add ${FIELD}`} value={text} placeholder={placeholder} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && submit()} onBlur={submit} />
    </div>
  )
}

const latencyLabel = (ms) => (ms >= 1000 ? `${ms / 1000} s` : `${ms} ms`)

function NfrBody({ k, d }) {
  const { nfr, decide } = useActions()
  const n = d.nfr
  if (k === 'scale') {
    const fmt = (f, o) => (f.percent ? pct(o) : f.factor ? `×${o}` : count(o))
    return SCALE_FIELDS.map((f) => (
      <div key={f.key} className="bnfr-field">
        <div className="bnfr-label">{f.label}</div>
        <div className="bnfr-pick">
          <Chips options={f.options} value={n.scale[f.key]} label={(o) => fmt(f, o)} onPick={(o) => nfr('scale', { [f.key]: o })} />
          <NumInput value={n.scale[f.key]} percent={f.percent} onChange={(v) => nfr('scale', { [f.key]: v })} />
        </div>
      </div>
    ))
  }
  if (k === 'readWrite') return <Chips options={READ_WRITE} value={n.readWrite} onPick={(o) => nfr('readWrite', o)} />
  if (k === 'availability') return <Chips options={Object.keys(AVAILABILITY)} value={n.availability} desc={(o) => AVAILABILITY[o]} onPick={(o) => nfr('availability', o)} />
  if (k === 'durability')
    return (
      <>
        <div className="bnfr-label">Must never be lost</div>
        <Names items={n.durability.critical} placeholder="Add… e.g. payments" onChange={(critical) => nfr('durability', { critical })} />
        <div className="bnfr-label">Safe to lose</div>
        <Names items={n.durability.lossy} placeholder="Add… e.g. view counts" onChange={(lossy) => nfr('durability', { lossy })} />
      </>
    )
  if (k === 'latency') {
    const features = d.requirements.filter((r) => r.kind !== 'non-functional')
    if (!features.length) return <div className="bnote-sub">Set once there are features.</div>
    return features.map((r) => (
      <div key={r.id} className="bnfr-field">
        <div className="bnfr-label" title={r.text}>{r.text}</div>
        <Chips options={LATENCY_OPTIONS} value={r.latencyMs} label={latencyLabel} onPick={(ms) => nfr('latency', { [r.id]: ms })} />
      </div>
    ))
  }
  if (k === 'storage') {
    const st = n.storage
    return (
      <>
        <div className="bnfr-label">How long data is kept</div>
        <Chips options={Object.keys(RETENTION_MONTHS)} value={st.retention} onPick={(o) => nfr('storage', { retention: o })} />
        <div className="bnfr-label">Records each user creates a month</div>
        <div className="bnfr-pick">
          <Chips options={[10, 100, 1000]} value={st.recordsPerUser} label={count} onPick={(o) => nfr('storage', { recordsPerUser: o })} />
          <NumInput value={st.recordsPerUser} onChange={(v) => nfr('storage', { recordsPerUser: v })} />
        </div>
        <div className="bnfr-label">Files</div>
        <Chips options={Object.keys(FILES)} value={st.files} label={(o) => FILES[o]} onPick={(o) => nfr('storage', { files: o })} />
        {st.files && st.files !== 'none' && (
          <>
            <div className="bnfr-label">MB of files per user a month</div>
            <NumInput value={st.fileMBPerUser} placeholder="MB" onChange={(v) => nfr('storage', { fileMBPerUser: v })} />
          </>
        )}
      </>
    )
  }
  // security: lines to confirm or reject, like assumptions
  if (!n.security.length) return <div className="bnote-sub">Claude suggests who signs in, what is sensitive and whether it is regulated.</div>
  return n.security.map((s) => (
    <div key={s.id} className={`bas-row as-${s.status}`}>
      <div className="breq-row">
        <span className="breq-text">{s.text}</span>
        <button className={`bas-btn ok ${FIELD} ${s.status === 'confirmed' ? 'on' : ''}`} aria-label="Confirm" onClick={() => decide(s.id, { status: s.status === 'confirmed' ? 'open' : 'confirmed' })}>✓</button>
        <button className={`bas-btn no ${FIELD} ${s.status === 'rejected' ? 'on' : ''}`} aria-label="Reject" onClick={() => decide(s.id, { status: s.status === 'rejected' ? 'open' : 'rejected' })}>✕</button>
      </div>
      <Correction item={s} kind="security line" />
    </div>
  ))
}

// The non-functional requirements as one list, a row per question: ✓ answered, ○ Claude's
// suggestion (or nothing yet). Single-choice questions show their options right on the row;
// the others show their answer in a line and open to edit (one at a time). ✓ on a row confirms
// Claude's suggestion as it is.
const INLINE = new Set(['readWrite', 'availability'])

const shortText = (t) => (t.length > 22 ? `${t.slice(0, 21)}…` : t)

function nfrSummary(k, d) {
  const n = d.nfr
  if (k === 'scale') {
    const s = n.scale
    const parts = [s.users > 0 && `${count(s.users)} users`, s.activeShare > 0 && `${pct(s.activeShare)} active`, s.requestsPerUser > 0 && `${count(s.requestsPerUser)} requests a day`, s.peakFactor > 0 && `×${s.peakFactor} at peak`].filter(Boolean)
    const r = estimates(d).requestRate
    return parts.length ? `${parts.join(' · ')}${r.open ? '' : ` → ${rate(r.peak)} req/s at peak`}` : null
  }
  if (k === 'durability') {
    const { critical, lossy } = n.durability
    return [critical.length && `Never lose: ${critical.join(', ')}`, lossy.length && `Safe to lose: ${lossy.join(', ')}`].filter(Boolean).join(' · ') || null
  }
  if (k === 'latency') {
    const features = d.requirements.filter((r) => r.kind !== 'non-functional')
    const set = features.filter((r) => r.latencyMs > 0)
    if (!set.length) return null
    const shown = set.slice(0, 3).map((r) => `${shortText(r.text)} ${latencyLabel(r.latencyMs)}`)
    const more = set.length > 3 ? [`+${set.length - 3}`] : []
    const missing = features.length - set.length ? [`${features.length - set.length} not set`] : []
    return [...shown, ...more, ...missing].join(' · ')
  }
  if (k === 'storage') {
    const st = n.storage
    const parts = [st.retention && `kept ${st.retention}`, st.recordsPerUser > 0 && `${count(st.recordsPerUser)} records a user a month`, st.files && FILES[st.files].toLowerCase()].filter(Boolean)
    const e = estimates(d).storage
    return parts.length ? `${parts.join(' · ')}${e.open ? '' : ` → ≈ ${bytes(e.bytes)} ${e.per}`}` : null
  }
  if (k === 'security') {
    if (!n.security.length) return null
    const by = (st) => n.security.filter((x) => x.status === st).length
    return [`${by('confirmed')} of ${n.security.length} confirmed`, by('rejected') && `${by('rejected')} rejected`, by('open') && `${by('open')} to decide`].filter(Boolean).join(' · ')
  }
  return n[k] || null
}

// A tile Claude added for this project: its question, why it matters, and the answer as
// option chips (or a text field). ✓ confirms Claude's suggested answer; ✕ marks it not relevant.
function CustomNfrRow({ c }) {
  const { nfr, confirm, decide } = useActions()
  const [text, setText] = useState(c.answer || '')
  useEffect(() => setText(c.answer || ''), [c.answer])
  const done = c.status === 'confirmed'
  const rejected = c.status === 'rejected'
  const save = () => text.trim() && text.trim() !== (c.answer || '') && nfr(c.id, text.trim())
  return (
    <div className={`bnfr-row bnfr-custom ${rejected ? 'rejected' : done ? 'done' : 'todo'}`}>
      <div className="bnfr-line">
        <span className="bnfr-mark" {...tip(rejected ? 'Not relevant' : done ? 'Answered' : c.answer ? 'Suggested: confirm it or change it' : 'Not answered yet', { side: 'top' })}>{rejected ? '–' : done ? '✓' : '○'}</span>
        <span className="bnfr-name" {...tip(c.title, { desc: c.ask, side: 'top' })}>{c.title}</span>
        <div className="bnfr-inline">
          {rejected ? (
            <span className="bnfr-none">Not relevant</span>
          ) : c.options?.length ? (
            <>
              <Chips options={c.options} value={c.answer} onPick={(o) => nfr(c.id, o)} />
              {c.answer && !c.options.includes(c.answer) && <div className="bnfr-value">{c.answer}</div>}
            </>
          ) : (
            <input className={`bnote-input bnfr-text ${FIELD}`} value={text} placeholder="Your answer…" aria-label={c.title} onChange={(e) => setText(e.target.value)} onBlur={save} onKeyDown={(e) => e.key === 'Enter' && save()} />
          )}
        </div>
        {!rejected && !done && c.answer && (
          <button className={`bas-btn ok ${FIELD}`} aria-label={`Confirm ${c.title}`} onClick={() => confirm(c.id, true)} {...tip('Looks right', { desc: 'Confirm the suggestion as it is', side: 'top' })}>
            ✓
          </button>
        )}
        <button className={`bas-btn no ${FIELD} ${rejected ? 'on' : ''}`} aria-label={rejected ? `Reopen ${c.title}` : `Not relevant: ${c.title}`} onClick={() => decide(c.id, { status: rejected ? 'open' : 'rejected' })} {...tip(rejected ? 'Bring it back' : 'Not relevant', { desc: rejected ? undefined : 'Dismiss this question', side: 'top' })}>
          ✕
        </button>
      </div>
      <div className="bnfr-why">{[c.ask, c.why].filter(Boolean).join(' · ')}</div>
    </div>
  )
}

export const NfrListNode = memo(function NfrListNode() {
  const { confirm } = useActions()
  const { discovery: d } = useDiscovery()
  const [openKey, setOpenKey] = useState(null)
  return (
    <div className="bnote bnfr-list">
      {NFR_KEYS.map((k) => {
        const done = k === 'security' ? d.nfr.security.length > 0 && d.nfr.security.every((s) => s.status !== 'open') : d.nfr.confirmed.includes(k)
        const filled = nfrFilled(d, k)
        const inline = INLINE.has(k)
        const expanded = !inline && openKey === k
        const toggle = () => setOpenKey(expanded ? null : k)
        const summary = nfrSummary(k, d)
        return (
          <div key={k} className={`bnfr-row ${done ? 'done' : 'todo'} ${expanded ? 'exp' : ''}`}>
            <div className="bnfr-line">
              <span className="bnfr-mark" {...tip(done ? 'Answered' : filled ? `Suggested: confirm it or change it` : 'Not answered yet', { side: 'top' })}>{done ? '✓' : '○'}</span>
              <span className="bnfr-name" {...tip(NFR_TITLE[k], { desc: NFR_ASK[k], side: 'top' })}>{NFR_TITLE[k]}</span>
              {inline ? (
                <div className="bnfr-inline">
                  <NfrBody k={k} d={d} />
                </div>
              ) : (
                <button className={`bnfr-sum ${FIELD}`} onClick={toggle} aria-expanded={expanded}>
                  {summary || <span className="bnfr-none">Not answered yet</span>}
                </button>
              )}
              {k !== 'security' && !done && filled && (
                <button className={`bas-btn ok ${FIELD}`} aria-label={`Confirm ${NFR_TITLE[k]}`} onClick={() => confirm(k, true)} {...tip('Looks right', { desc: 'Confirm the suggestion as it is', side: 'top' })}>
                  ✓
                </button>
              )}
              {!inline && (
                <button className={`bnfr-chev ${FIELD}`} onClick={toggle} aria-label={expanded ? 'Close' : 'Change'} {...tip(expanded ? 'Close' : 'Change', { side: 'top' })}>
                  {expanded ? '▾' : '▸'}
                </button>
              )}
            </div>
            {expanded && (
              <div className="bnfr-edit">
                <div className="bnote-sub">{NFR_ASK[k]}</div>
                <NfrBody k={k} d={d} />
                {k !== 'security' && done && (
                  <button className={`link-btn ${FIELD}`} onClick={() => confirm(k, false)}>
                    Mark as not answered
                  </button>
                )}
              </div>
            )}
          </div>
        )
      })}
      {d.nfr.custom.map((c) => (
        <CustomNfrRow key={c.id} c={c} />
      ))}
    </div>
  )
})

// Requests per second and storage, with the working, or what they still need.
export const EstimatesNode = memo(function EstimatesNode() {
  const { discovery } = useDiscovery()
  const { requestRate: r, storage: s } = estimates(discovery)
  const block = (title, e, headline) => (
    <section className="best">
      <div className="breq-head">{title}</div>
      {e.open ? (
        <div className="best-open">Needs {e.open.join(', ')}</div>
      ) : (
        <>
          <div className="best-head">{headline}</div>
          <ol className="best-work">
            {e.working.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ol>
        </>
      )}
    </section>
  )
  return (
    <div className="bnote bestimates">
      {block('Requests per second', r, !r.open && `${rate(r.peak)} req/s at peak · ${rate(r.avg)} on average`)}
      {block('Storage', s, !s.open && `≈ ${bytes(s.bytes)} ${s.per}`)}
    </div>
  )
})

// Hover a row to light up what is linked to it.
const hoverable = (id, { ids, hover }) => ({ className: ids.has(id) ? 'hl' : ids.size ? 'dim' : '', onMouseEnter: () => hover(id), onMouseLeave: () => hover(null) })

export const ApisNode = memo(function ApisNode({ data: { items } }) {
  const { remove } = useActions()
  const { discovery } = useDiscovery()
  const hl = useHighlight()
  const req = new Map(discovery.requirements.map((r) => [r.id, r.text]))
  return (
    <div className="bnote bapis">
      {items.map((a) => {
        const h = hoverable(a.id, hl)
        return (
          <div key={a.id} {...h} className={`bapi ${h.className}`}>
            <div className="bapi-row">
              <span className={`bmethod m-${a.method}`}>{a.method}</span>
              <code className="bapi-path">{a.path}</code>
              {a.auth && <span className="bnote-chip" {...tip('Needs sign-in')}>auth</span>}
              <button className={`ins-x ${FIELD}`} aria-label="Remove endpoint" onClick={() => remove('apis', a.id)}>×</button>
            </div>
            <div className="bapi-sum">{a.summary}</div>
            {(a.request || a.response) && (
              <div className="bapi-io">
                {a.request && <span>in <code>{a.request}</code></span>}
                {a.response && <span>out <code>{a.response}</code></span>}
              </div>
            )}
            {a.serves.length > 0 && (
              <div className="bserves">
                {a.serves.map((r) => (
                  <span key={r} className="bserve" title={req.get(r)}>{req.get(r) || r}</span>
                ))}
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
})

export const EntityNode = memo(function EntityNode({ data: { entity: e } }) {
  const hl = useHighlight()
  const h = hoverable(e.id, hl)
  return (
    <div {...h} className={`bentity ${e.durability ? `du-${e.durability}` : ''} ${h.className}`} {...(e.desc ? tip(e.name, { desc: e.desc }) : {})}>
      <Handle type="target" position={Position.Left} isConnectable={false} />
      <div className="bentity-head">
        <span className="bentity-name">{e.name}</span>
        {e.store && <span className="bnote-chip">{e.store}</span>}
        {e.durability === 'critical' && <span className="bentity-du" {...tip('Must never be lost')}>never lose</span>}
      </div>
      {e.fields.map((f) => (
        <div key={f.name} className="bfield">
          <span className={`bkey ${f.key || ''}`}>{f.key?.toUpperCase()}</span>
          <span className="bfield-name">{f.name}</span>
          <span className="bfield-type">{f.type}</span>
        </div>
      ))}
      <Handle type="source" position={Position.Right} isConnectable={false} />
    </div>
  )
})

export const DecisionsNode = memo(function DecisionsNode({ data: { items } }) {
  const { setItem, remove } = useActions()
  const { discovery } = useDiscovery()
  const hl = useHighlight()
  const name = (k) => discovery.requirements.find((r) => r.id === k)?.text || nfrTitle(discovery, k)
  return (
    <div className="bnote bdecisions">
      {items.map((x) => {
        const h = hoverable(x.id, hl)
        return (
          <div key={x.id} {...h} className={`bdecision ${h.className}`}>
            <div className="bnote-row">
              <span className="bdecision-title">{x.title}</span>
              <button className={`ins-x ${FIELD}`} aria-label="Remove decision" onClick={() => remove('decisions', x.id)}>×</button>
            </div>
            {x.options?.length > 1 ? (
              <Chips options={x.options} value={x.choice} onPick={(choice) => setItem('decisions', x.id, { choice })} />
            ) : (
              <div className="bdecision-choice">{x.choice}</div>
            )}
            <div className="bnote-sub">{x.why}</div>
            {x.drivenBy?.length > 0 && (
              <div className="bserves">
                {x.drivenBy.map((k) => (
                  <span key={k} className="bserve">{name(k)}</span>
                ))}
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
})

export const RisksNode = memo(function RisksNode({ data: { items } }) {
  const { setItem, remove } = useActions()
  return (
    <div className="bnote brisks">
      {items.map((x) => (
        <div key={x.id} className="brisk">
          <div className="bnote-row">
            <span className="brisk-comp">{x.component}</span>
            <select className={`bprio im-${x.impact || 'medium'} ${FIELD}`} value={x.impact || 'medium'} onChange={(e) => setItem('risks', x.id, { impact: e.target.value })} aria-label="Impact">
              {IMPACTS.map((i) => (
                <option key={i}>{i}</option>
              ))}
            </select>
            <button className={`ins-x ${FIELD}`} aria-label="Remove risk" onClick={() => remove('risks', x.id)}>×</button>
          </div>
          <div className="brisk-line"><b>If it fails</b> {x.failure}</div>
          <div className="brisk-line"><b>Then</b> {x.mitigation}</div>
        </div>
      ))}
    </div>
  )
})

// The application decision log: what the app does or is capable of, from every stage, grouped
// by the stage each concerns. Answered questions are in it by themselves (confirmed); Claude's
// own defaults are open until you confirm (✓) or reject (✕) them; you can add your own.
const SOURCE_TAG = { question: ['from question', 'Settled by your answer to a question'], claude: ['Claude', 'A default Claude chose: confirm or reject it'], user: ['you', 'Added by you'] }
export const AppDecisionsNode = memo(function AppDecisionsNode({ data: { items } }) {
  const { decide, remove, add } = useActions()
  const [text, setText] = useState('')
  const submit = () => {
    if (!text.trim()) return
    add('appDecisions', { id: uid('z'), title: text.trim(), choice: '', stage: 'requirements', source: 'user', status: 'confirmed' })
    setText('')
  }
  return (
    <div className="bnote bdl-card">
      {STAGES.map((stage) => {
        const list = items.filter((x) => x.stage === stage)
        if (!list.length) return null
        return (
          <section key={stage} className="breq-group">
            <div className="breq-head">
              {STAGE_LABEL[stage]}
              <span>{list.length}</span>
            </div>
            {list.map((x) => {
              const [tag, why] = SOURCE_TAG[x.source] || SOURCE_TAG.claude
              const mine = x.source === 'claude'
              return (
                <div key={x.id} className={`bas-row bdl-row as-${x.status}`}>
                  <div className="breq-row">
                    <span className="breq-text">
                      <span className="bdl-title">{x.title}</span>
                      {x.choice && x.choice !== x.title && (
                        <>
                          <span className="bdl-arrow"> → </span>
                          <b className="bdl-choice">{x.choice}</b>
                        </>
                      )}
                    </span>
                    <span className={`bnote-chip bdl-src src-${x.source}`} {...tip(tag, { desc: why, side: 'top' })}>{tag}</span>
                    {mine && (
                      <>
                        <button className={`bas-btn ok ${FIELD} ${x.status === 'confirmed' ? 'on' : ''}`} aria-label="Confirm" {...tip(x.status === 'confirmed' ? 'Undo confirm' : 'Confirm', { side: 'top' })} onClick={() => decide(x.id, { status: x.status === 'confirmed' ? 'open' : 'confirmed' })}>✓</button>
                        <button className={`bas-btn no ${FIELD} ${x.status === 'rejected' ? 'on' : ''}`} aria-label="Reject" {...tip(x.status === 'rejected' ? 'Undo reject' : 'Reject', { side: 'top' })} onClick={() => decide(x.id, { status: x.status === 'rejected' ? 'open' : 'rejected' })}>✕</button>
                      </>
                    )}
                    {x.source !== 'question' && <button className={`ins-x ${FIELD}`} aria-label="Remove decision" onClick={() => remove('appDecisions', x.id)}>×</button>}
                  </div>
                  {x.why && <div className="bnote-sub bdl-why">{x.why}</div>}
                </div>
              )
            })}
          </section>
        )
      })}
      {!items.length && <div className="bnote-sub">Answer a question, or add what the app does or can do.</div>}
      <div className="blist-add">
        <input className={`bnote-input ${FIELD}`} value={text} placeholder="Add a decision…" aria-label="Add a decision" onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && submit()} />
        <button className={`ins-add ${FIELD}`} onClick={submit}>Add</button>
      </div>
    </div>
  )
})
