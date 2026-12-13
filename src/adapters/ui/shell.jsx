import { useEffect, useRef, useState } from 'react'
import { THEMES } from './useTheme.js'
import { tip } from './tooltip.jsx'
import { CHANGE_LETTER } from '../../domain/plan/change.js'
import { AgentName, agentName, useLink } from './agent.js'

// VS Code-style workbench pieces: activity bar, side bar tree rows, status bar, settings menu.

const ICONS = {
  discovery: (
    <>
      <path d="M9 17.5h6M10 20.5h4" />
      <path d="M12 3a6 6 0 0 0-3.6 10.8c.6.5 1 1.2 1 2V16h5.2v-.2c0-.8.4-1.5 1-2A6 6 0 0 0 12 3z" />
    </>
  ),
  flows: (
    <path d="M6 3h6v4H6zM12 17h6v4h-6zM3 10h6v4H3zM9 5H7.5A1.5 1.5 0 0 0 6 6.5V10M9 12h3a1.5 1.5 0 0 1 1.5 1.5V17" />
  ),
  classes: (
    <>
      <rect x="3" y="3" width="8" height="8" rx="1" />
      <path d="M3 6.5h8" />
      <rect x="13" y="13" width="8" height="8" rx="1" />
      <path d="M13 16.5h8M7 11v5.5h6" />
    </>
  ),
  messages: <path d="M4 5h16v11h-9l-4 3.5V16H4z" />,
  execution: (
    <>
      <circle cx="12" cy="5" r="2.2" />
      <circle cx="5" cy="18" r="2.2" />
      <circle cx="12" cy="18" r="2.2" />
      <circle cx="19" cy="18" r="2.2" />
      <path d="M12 7.2V12M5 15.8V13.5h14v2.3M12 12v3.8" />
    </>
  ),
  'panel-left': (
    <>
      <rect x="3.5" y="4.5" width="17" height="15" rx="2" />
      <path d="M9.5 4.5v15" />
    </>
  ),
  'panel-right': (
    <>
      <rect x="3.5" y="4.5" width="17" height="15" rx="2" />
      <path d="M14.5 4.5v15" />
    </>
  ),
  'new-chat': (
    <>
      <path d="M20 11.5V18a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h6.5" />
      <path d="M18 2.5v6M15 5.5h6" />
    </>
  ),
  settings: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M12 2.5v3M12 18.5v3M4.2 6.5l2.6 1.5M17.2 16l2.6 1.5M4.2 17.5l2.6-1.5M17.2 8l2.6-1.5" />
    </>
  ),
}

// Icons for the kinds of box in an architecture diagram (same 24px line style as above).
const KIND_ICONS = {
  client: (
    <>
      <rect x="3" y="4.5" width="18" height="15" rx="2" />
      <path d="M3 9h18M6.5 6.8h.01M9.5 6.8h.01" />
    </>
  ),
  mobile: (
    <>
      <rect x="6.5" y="2.5" width="11" height="19" rx="2.2" />
      <path d="M10.5 5.5h3M11.5 18.5h1" />
    </>
  ),
  gateway: (
    <>
      <path d="M3 12h6M9 12l7-6M9 12l7 6" />
      <path d="M14 3.5h3.5V7M14 20.5h3.5V17" />
    </>
  ),
  waf: (
    <>
      <path d="M12 3l7.5 2.8v5.6c0 4.4-3.1 8.1-7.5 9.6-4.4-1.5-7.5-5.2-7.5-9.6V5.8z" />
      <path d="M8.8 12l2.2 2.2 4.2-4.4" />
    </>
  ),
  cdn: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18M12 3c2.6 2.6 3.8 5.6 3.8 9S14.6 18.4 12 21c-2.6-2.6-3.8-5.6-3.8-9S9.4 5.6 12 3z" />
    </>
  ),
  service: (
    <>
      <rect x="3.5" y="4" width="17" height="6.5" rx="1.5" />
      <rect x="3.5" y="13.5" width="17" height="6.5" rx="1.5" />
      <path d="M7 7.250h.01M7 16.750h.01" />
    </>
  ),
  worker: (
    <>
      <path d="M12.2 2h-.4a2 2 0 0 0-2 2v.2a2 2 0 0 1-1 1.7l-.4.3a2 2 0 0 1-2 0l-.2-.1a2 2 0 0 0-2.7.7l-.2.4a2 2 0 0 0 .7 2.7l.2.1a2 2 0 0 1 1 1.7v.5a2 2 0 0 1-1 1.7l-.2.1a2 2 0 0 0-.7 2.7l.2.4a2 2 0 0 0 2.7.7l.2-.1a2 2 0 0 1 2 0l.4.3a2 2 0 0 1 1 1.7v.2a2 2 0 0 0 2 2h.4a2 2 0 0 0 2-2v-.2a2 2 0 0 1 1-1.7l.4-.3a2 2 0 0 1 2 0l.2.1a2 2 0 0 0 2.7-.7l.2-.4a2 2 0 0 0-.7-2.7l-.2-.1a2 2 0 0 1-1-1.7v-.5a2 2 0 0 1 1-1.7l.2-.1a2 2 0 0 0 .7-2.7l-.2-.4a2 2 0 0 0-2.7-.7l-.2.1a2 2 0 0 1-2 0l-.4-.3a2 2 0 0 1-1-1.7V4a2 2 0 0 0-2-2z" />
      <circle cx="12" cy="12" r="3" />
    </>
  ),
  database: (
    <>
      <ellipse cx="12" cy="6" rx="7.5" ry="3" />
      <path d="M4.5 6v12c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3V6M4.5 12c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3" />
    </>
  ),
  cache: <path d="M13 2.5L5 13.5h6l-1 8 8-11h-6z" />,
  queue: (
    <>
      <rect x="2.5" y="6.5" width="19" height="11" rx="2" />
      <path d="M6.5 9.5v5M10 9.5v5M13.5 9.5v5M17.5 12h.01" />
    </>
  ),
  storage: (
    <>
      <ellipse cx="12" cy="6.5" rx="8" ry="2.5" />
      <path d="M4 6.5l2 13c.2 1 2.8 1.8 6 1.8s5.8-.8 6-1.8l2-13" />
    </>
  ),
  volume: (
    <>
      <rect x="3" y="5" width="18" height="14" rx="2.5" />
      <path d="M3 13h18M7 16h.01M10 16h.01M15 16h3" />
    </>
  ),
  external: <path d="M7 18.5a4.5 4.5 0 0 1-.4-9A6 6 0 0 1 18 9.8a4.4 4.4 0 0 1-.5 8.7z" />,
  // deployment boundaries (architecture groups)
  network: (
    <>
      <rect x="9" y="2.5" width="6" height="5" rx="1" />
      <rect x="2.5" y="16.5" width="6" height="5" rx="1" />
      <rect x="15.5" y="16.5" width="6" height="5" rx="1" />
      <path d="M12 7.5V12M5.5 16.5V12h13v4.5" />
    </>
  ),
  container: (
    <>
      <path d="M12 2.5l8.5 4.7v9.6L12 21.5l-8.5-4.7V7.2z" />
      <path d="M3.5 7.2L12 12l8.5-4.8M12 12v9.5" />
    </>
  ),
  host: (
    <>
      <rect x="3" y="4" width="18" height="12" rx="1.5" />
      <path d="M8 20h8M12 16v4" />
    </>
  ),
  cluster: (
    <>
      <circle cx="12" cy="6.5" r="3.5" />
      <circle cx="6" cy="16.5" r="3.5" />
      <circle cx="18" cy="16.5" r="3.5" />
    </>
  ),
  cloud: <path d="M7 18.5a4.5 4.5 0 0 1-.4-9A6 6 0 0 1 18 9.8a4.4 4.4 0 0 1-.5 8.7z" />,
  actor: (
    <>
      <circle cx="12" cy="8" r="3.5" />
      <path d="M5 20c.5-4 3.2-6 7-6s6.5 2 7 6" />
    </>
  ),
}
export function KindIcon({ kind, size = 14 }) {
  if (!KIND_ICONS[kind]) return null
  return (
    <svg className="kind-icon" viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {KIND_ICONS[kind]}
    </svg>
  )
}

export function Icon({ name, size = 22 }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {ICONS[name]}
    </svg>
  )
}

export const VIEW_INFO = {
  discovery: { label: 'Discovery', keys: '⌘0', desc: 'Work out what to build: goal, questions, assumptions, requirements and overview diagrams' },
  flows: { label: 'Flows', keys: '⌘1', desc: 'Code flow per folder: steps, panels, status' },
  classes: { label: 'Classes (UML)', keys: '⌘2', desc: 'Class diagram with dependency-rule and SOLID checks' },
  messages: { label: 'Messages', keys: '⌘3', desc: 'Threads between you and Claude' },
  execution: { label: 'Execution plan', keys: '⌘4', desc: 'Orchestrator and sub-agents; drag tasks to assign' },
}

// items: [{ view, badge? }]. Clicking the active view hides or shows the side bar (⌘B).
export function ActivityBar({ items, view, sideHidden, onView, settings }) {
  return (
    <nav className="activity" aria-label="Views">
      <div className="act-brand" {...tip('Codeflow', { desc: 'Press ⌘K to search everything', side: 'right' })} />
      {items.map(({ view: v, badge }) => {
        const info = VIEW_INFO[v]
        const desc = [info.desc, badge?.desc, view === v ? `Click again to ${sideHidden ? 'show' : 'hide'} the side bar (⌘B)` : null].filter(Boolean).join('\n')
        return (
          <button
            key={v}
            className={`act-btn ${view === v ? 'on' : ''}`}
            onClick={() => onView(v)}
            aria-label={info.label}
            aria-pressed={view === v}
            {...tip(info.label, { keys: info.keys, desc, side: 'right' })}
          >
            <Icon name={v} />
            {badge ? <span className={`act-badge ab-${badge.tone}`}>{badge.n}</span> : null}
          </button>
        )
      })}
      <div className="act-spacer" />
      {settings}
    </nav>
  )
}

export function SettingsMenu({ mode, setMode, executionVisible, onToggleExecution, auto, onToggleAuto }) {
  const [open, setOpen] = useState(false)
  const ref = useRef(null)
  useEffect(() => {
    if (!open) return
    const close = (e) => !ref.current?.contains(e.target) && setOpen(false)
    window.addEventListener('mousedown', close)
    return () => window.removeEventListener('mousedown', close)
  }, [open])
  return (
    <div className="settings" ref={ref}>
      <button className={`act-btn ${open ? 'on' : ''}`} onClick={() => setOpen((v) => !v)} aria-label="Settings" aria-expanded={open} {...tip('Settings', { desc: 'Theme, execution plan view, auto mode', side: 'right' })}>
        <Icon name="settings" />
      </button>
      {open && (
        <div className="menu" role="menu">
          <div className="menu-label">Theme</div>
          <div className="theme" role="radiogroup" aria-label="Theme">
            {THEMES.map((t) => (
              <button key={t} role="radio" aria-checked={mode === t} className={`theme-opt ${mode === t ? 'on' : ''}`} onClick={() => setMode(t)}>
                {t[0].toUpperCase() + t.slice(1)}
              </button>
            ))}
          </div>
          <div className="menu-sep" />
          <button
            className="menu-item"
            role="menuitemcheckbox"
            aria-checked={executionVisible}
            onClick={() => {
              onToggleExecution()
              setOpen(false)
            }}
          >
            <span className="menu-check">{executionVisible ? '✓' : ''}</span>
            Show execution plan
          </button>
          <div className="menu-sep" />
          <button
            className="menu-item"
            role="menuitemcheckbox"
            aria-checked={!!auto}
            onClick={() => {
              onToggleAuto()
              setOpen(false)
            }}
            {...tip('Auto mode', { desc: 'Claude approves its own flows and implements without waiting for your review. Off by default.', side: 'right' })}
          >
            <span className="menu-check">{auto ? '✓' : ''}</span>
            Auto mode
          </button>
        </div>
      )}
    </div>
  )
}

export function Tree({ children }) {
  return (
    <div className="tree" role="tree">
      {children}
    </div>
  )
}

// Explorer row icons: folders are filled tabs, files a page with a folded corner.
const ROW_ICONS = {
  folder: <path d="M1.5 4.5a1 1 0 0 1 1-1h3.6l1.4 1.5h5.9a1 1 0 0 1 1 1v6.5a1 1 0 0 1-1 1h-10.9a1 1 0 0 1-1-1z" />,
  'folder-open': <path d="M1.5 4.5a1 1 0 0 1 1-1h3.6l1.4 1.5h5.4a1 1 0 0 1 1 1v1H4.2l-1.9 5.5H2.5a1 1 0 0 1-1-1zM4.2 7h10.6l-2 5.5H2.3z" />,
  file: <path d="M4 1.5h5l3.5 3.5v9a.5.5 0 0 1-.5.5H4a.5.5 0 0 1-.5-.5V2a.5.5 0 0 1 .5-.5zM9 1.5V5h3.5" />,
}
export function RowIcon({ name }) {
  return (
    <svg className={`ticon ticon-${name}`} viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
      {ROW_ICONS[name]}
    </svg>
  )
}

// One explorer row. twisty: shows the expand chevron; onTwisty toggles without selecting.
// tools: [{ icon, label, keys?, run }] small buttons shown on hover.
// change: 'new' | 'edit' | 'remove' → git-style A / M / D letter.
// icon: 'folder' | 'folder-open' | 'file'.
export function TreeRow({ depth = 0, label, title, tipDesc, mono, icon, open, twisty, on, muted, action, count, badge, status, change, tone, tools, onClick, onTwisty }) {
  return (
    <div
      role="treeitem"
      aria-selected={!!on}
      aria-expanded={twisty ? !!open : undefined}
      className={`trow ${on ? 'on' : ''} ${muted ? 'muted' : ''} ${action ? 'action' : ''} ${status ? `deco-${status}` : ''} ${change ? `tch-${change}` : ''}`}
      {...(title || tipDesc ? tip(title || label, { desc: tipDesc, side: 'right' }) : {})}
      style={{ paddingLeft: 8 + depth * 14 }}
      onClick={onClick}
      tabIndex={0}
      onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), onClick?.())}
    >
      <span
        className={`twisty ${twisty ? '' : 'none'} ${open ? 'open' : ''}`}
        onClick={(e) => {
          if (!onTwisty) return
          e.stopPropagation()
          onTwisty()
        }}
      />
      {icon && <RowIcon name={icon} />}
      {status && <span className={`tdot st-${status}`} />}
      {tone && <span className={`tdot tone-${tone}`} />}
      <span className={`tlabel ${mono ? 'mono' : ''}`}>{label}</span>
      {tools?.length > 0 && (
        <span className="ttools">
          {tools.map((t) => (
            <button
              key={t.label}
              className="ttool"
              aria-label={t.label}
              onClick={(e) => {
                e.stopPropagation()
                t.run()
              }}
              {...tip(t.label, { keys: t.keys, side: 'bottom' })}
            >
              {t.icon}
            </button>
          ))}
        </span>
      )}
      {badge && <span className="tbadge-sm">{badge}</span>}
      {change && <span className={`tchange chg-${change}`}>{CHANGE_LETTER[change]}</span>}
      {count !== undefined && <span className="tcount">{count}</span>}
    </div>
  )
}

const SAVE_LABEL = { saved: 'Saved', saving: 'Saving…', error: 'Not saved' }

const CONN = {
  live: ['Live', 'Connected to the agent session. Changes the agent makes appear as they happen.'],
  connecting: ['Connecting…', 'Waiting for the agent session.'],
  ended: ['Session ended', 'The agent session that owned this canvas is over. Open Codeflow again from your agent.'],
}

export function StatusBar({ project, connection, saveState, findings, waiting, progress, onFindings, onMessages, onPalette, chat, sideHidden, onToggleSide }) {
  const [label, desc] = CONN[connection]
  const link = useLink()
  return (
    <footer className={`statusbar conn-${connection}`}>
      <button className={`sb-item sb-btn sb-layout ${sideHidden ? '' : 'on'}`} onClick={onToggleSide} aria-pressed={!sideHidden} aria-label={sideHidden ? 'Show side bar' : 'Hide side bar'} {...tip(sideHidden ? 'Show side bar' : 'Hide side bar', { keys: '⌘B', side: 'top' })}>
        <Icon name="panel-left" size={15} />
      </button>
      <span className="sb-item" {...tip(label, { desc, side: 'top' })}>
        <span className="sb-dot" />
        {label}
      </span>
      <span className="sb-item mono" {...tip(project?.name || 'Project', { desc: project?.root, side: 'top' })}>{project?.name || '…'}</span>
      {project?.auto && (
        <span className="sb-item sb-auto" {...tip('Auto mode is on', { desc: 'Claude approves its own flows and implements without waiting for your review. Turn it off in Settings.', side: 'top' })}>
          AUTO
        </span>
      )}
      {progress && (
        <span className={`sb-item sb-progress ph-${progress.phase}`} role="status" aria-live="polite">
          <span className="sb-ptext">{progress.text}</span>
          <span className={`sb-pbar ${progress.total ? '' : 'indeterminate'}`} aria-hidden="true">
            <span style={progress.total ? { width: `${Math.round((progress.done / progress.total) * 100)}%` } : undefined} />
          </span>
        </span>
      )}
      <span className="sb-spacer" />
      <button className="sb-item sb-btn" onClick={onPalette} {...tip('Go to anything', { keys: '⌘K', desc: 'Folders, flows, classes, tasks, views and actions', side: 'top' })}>
        ⌘K
      </button>
      {findings && (
        <button
          className="sb-item sb-btn"
          onClick={onFindings}
          {...tip('Architecture checks', { desc: `${findings.errors} dependency-rule errors\n${findings.warnings} SOLID warnings\nClick to open the Classes view`, side: 'top' })}
        >
          <span className="sb-err">⊗ {findings.errors}</span>
          <span className="sb-warn">⚠ {findings.warnings}</span>
        </button>
      )}
      {waiting > 0 && (
        <button className="sb-item sb-btn" onClick={onMessages} {...tip('Messages waiting', { desc: link.linked ? `${AgentName(link)} reads them when its current turn ends, or say "check the canvas"` : `Tell ${agentName(link)} "check the canvas" to answer them`, side: 'top' })}>
          {waiting} waiting for {agentName(link)}
        </button>
      )}
      {chat}
      <span className={`sb-item save-${saveState}`} {...tip(SAVE_LABEL[saveState], { desc: 'Plan files in <repo>/.codeflow', side: 'top' })}>
        {SAVE_LABEL[saveState]}
      </span>
    </footer>
  )
}
