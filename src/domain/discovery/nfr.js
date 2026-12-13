// Non-functional requirements: the same questions for every project, one tile each on the
// board. Claude pre-fills a suggestion; a tile counts as answered once the user confirms it
// (✓) or changes it, which puts its key in confirmed.
//   nfr: { scale: { users, activeShare, requestsPerUser, peakFactor },
//          readWrite: read-heavy | balanced | write-heavy,
//          durability: { critical: [string], lossy: [string] },   never lost | safe to lose
//          availability: 99% | 99.9% | 99.95% | 99.99%,
//          storage: { retention, recordsPerUser, files: none | some | heavy, fileMBPerUser },
//          security: [{ id, text, status: open | confirmed | rejected, note? }],
//          custom: [{ id, title, ask, why?, options?: [string], answer?, status: open | confirmed | rejected }],
//          confirmed: [key] }
// Custom tiles are added by Claude whenever the project raises a concern the fixed ones don't
// cover (offline use, data residency…). Like security lines, they are settled once confirmed
// (the user accepted or changed the answer) or rejected (not relevant).
// Latency is set per feature: latencyMs on each functional requirement.
// From the answers come estimates (requests per second; storage once the data model exists),
// each with its working. Whatever can't be worked out yet is listed as open.

export const NFR_KEYS = ['scale', 'readWrite', 'durability', 'availability', 'latency', 'storage', 'security']

export const NFR_TITLE = {
  scale: 'Users and traffic',
  readWrite: 'Reads or writes',
  durability: 'Data loss',
  availability: 'Availability',
  latency: 'Latency per feature',
  storage: 'Retention and storage',
  security: 'Security and compliance',
}

export const NFR_ASK = {
  scale: 'How many users, how active, and how spiky is the traffic?',
  readWrite: 'Is it mostly reading data, or mostly writing it?',
  durability: 'Which data must never be lost, and which is safe to lose?',
  availability: 'How much downtime is acceptable?',
  latency: 'How fast must each feature respond?',
  storage: 'How long is data kept, and how much does each user create?',
  security: 'Who signs in, is any data sensitive, is it regulated?',
}

export const SCALE_FIELDS = [
  { key: 'users', label: 'Target users', options: [1000, 10000, 100000, 1000000] },
  { key: 'activeShare', label: 'Active on a typical day', options: [0.05, 0.2, 0.5, 1], percent: true },
  { key: 'requestsPerUser', label: 'Requests per active user a day', options: [10, 50, 200, 1000] },
  { key: 'peakFactor', label: 'Peak vs average', options: [1.5, 3, 10], factor: true },
]
export const READ_WRITE = ['read-heavy', 'balanced', 'write-heavy']
export const READ_SHARE = { 'read-heavy': 0.9, balanced: 0.5, 'write-heavy': 0.3 }
export const AVAILABILITY = { '99%': '~7 h down a month', '99.9%': '~43 min down a month', '99.95%': '~22 min down a month', '99.99%': '~4 min down a month' }
export const LATENCY_OPTIONS = [100, 300, 1000, 3000]
export const RETENTION_MONTHS = { '30 days': 1, '1 year': 12, '7 years': 84, forever: Infinity }
export const FILES = { none: 'No files', some: 'Some files', heavy: 'Media-heavy' }

export const emptyNfr = () => ({ scale: {}, durability: { critical: [], lossy: [] }, storage: {}, security: [], custom: [], confirmed: [] })

export function normalizeNfr(nfr, uid) {
  const n = { ...emptyNfr(), ...(nfr || {}) }
  n.scale = { ...(n.scale || {}) }
  n.storage = { ...(n.storage || {}) }
  n.durability = { critical: n.durability?.critical || [], lossy: n.durability?.lossy || [] }
  n.security = (n.security || []).map((s) => ({ ...s, id: s.id || uid('s'), status: ['open', 'confirmed', 'rejected'].includes(s.status) ? s.status : 'open' }))
  n.custom = (n.custom || [])
    .filter((c) => c && (c.title?.trim() || c.ask?.trim()))
    .map((c) => {
      const { id, title, ask, why, options, answer, status } = c
      const opts = (options || []).filter((o) => typeof o === 'string' && o.trim())
      return {
        id: id || uid('n'),
        title: title?.trim() || ask.trim(),
        ask: ask?.trim() || title.trim(),
        ...(why?.trim() && { why: why.trim() }),
        ...(opts.length && { options: opts }),
        ...(answer?.trim() && { answer: answer.trim() }),
        status: ['open', 'confirmed', 'rejected'].includes(status) ? status : 'open',
      }
    })
  delete n.cost // no longer a tile; old plans may still carry it
  n.confirmed = [...new Set((n.confirmed || []).filter((k) => NFR_KEYS.includes(k)))]
  return n
}

// Whether a tile has anything in it yet (a suggestion or an answer).
export function nfrFilled(d, key) {
  const n = d.nfr
  if (key === 'scale') return SCALE_FIELDS.some((f) => n.scale[f.key] > 0)
  if (key === 'durability') return !!(n.durability.critical.length || n.durability.lossy.length)
  if (key === 'storage') return !!(n.storage.retention || n.storage.recordsPerUser || n.storage.files)
  if (key === 'security') return n.security.length > 0
  const c = n.custom.find((x) => x.id === key)
  if (c) return !!c.answer
  if (key === 'latency') return functional(d).some((r) => r.latencyMs > 0)
  return !!n[key]
}

const functional = (d) => d.requirements.filter((r) => r.kind !== 'non-functional')

// Tiles the user hasn't settled. Security is settled when every line is decided.
// Custom tiles count until confirmed or rejected; their ids stand in for keys.
export function openNfr(d) {
  const builtIn = NFR_KEYS.filter((k) => (k === 'security' ? !d.nfr.security.length || d.nfr.security.some((s) => s.status === 'open') : !d.nfr.confirmed.includes(k)))
  return [...builtIn, ...d.nfr.custom.filter((c) => c.status === 'open').map((c) => c.id)]
}

// A tile's name: a fixed one, or a custom tile by its id.
export const nfrTitle = (d, key) => NFR_TITLE[key] || d.nfr.custom.find((c) => c.id === key)?.title || key

// ── estimates ──────────────────────────────────────────────────────────────

const SCALE_NEED = { users: 'target users', activeShare: 'share of users active on a day', requestsPerUser: 'requests per active user a day', peakFactor: 'peak vs average' }

// Requests per second, average and at peak, from users × activity.
export function requestRate(nfr) {
  const s = nfr.scale
  const open = Object.entries(SCALE_NEED).filter(([k]) => !(s[k] > 0)).map(([, label]) => label)
  if (open.length) return { open }
  const daily = s.users * s.activeShare
  const avg = (daily * s.requestsPerUser) / 86400
  const peak = avg * s.peakFactor
  const working = [
    `${count(s.users)} users × ${pct(s.activeShare)} active = ${count(daily)} active a day`,
    `× ${count(s.requestsPerUser)} requests ÷ 86,400 s = ${rate(avg)} req/s on average`,
    `× ${s.peakFactor} at peak = ${rate(peak)} req/s`,
  ]
  const share = READ_SHARE[nfr.readWrite]
  if (share) working.push(`${nfr.readWrite}: about ${rate(peak * share)} reads and ${rate(peak * (1 - share))} writes per second at peak`)
  return { avg, peak, working }
}

// Rough bytes for a field, from its type.
const TYPE_BYTES = [
  [/uuid|id\b|ref|fk/i, 16],
  [/bool/i, 1],
  [/int|long|float|double|decimal|number|money|price|amount/i, 8],
  [/date|time|stamp/i, 8],
  [/enum|status|kind|type/i, 8],
  [/json|object|map|blob/i, 500],
  [/text|description|body|content|markdown|html/i, 1000],
  [/string|char|email|name|url|phone/i, 64],
]
export const fieldBytes = (type = '') => TYPE_BYTES.find(([re]) => re.test(type))?.[1] ?? 32
const ROW_OVERHEAD = 40
export const entityBytes = (e) => ROW_OVERHEAD + (e.fields || []).reduce((n, f) => n + fieldBytes(f.type), 0)

// Storage over the retention period (or per year when kept forever): users × records per
// user per month × months × average record size from the data model, plus files.
export function storageEstimate(nfr, entities = []) {
  const st = nfr.storage
  const users = nfr.scale.users
  const months = RETENTION_MONTHS[st.retention]
  const modelled = entities.filter((e) => e.fields?.length)
  const open = [
    !(users > 0) && 'target users',
    !months && 'how long data is kept',
    !(st.recordsPerUser > 0) && 'records each user creates a month',
    !st.files && 'whether it stores files',
    st.files && st.files !== 'none' && !(st.fileMBPerUser > 0) && 'MB of files per user a month',
    !modelled.length && 'the data model (record sizes come from it)',
  ].filter(Boolean)
  if (open.length) return { open }
  const span = months === Infinity ? 12 : months
  const per = months === Infinity ? 'a year (kept forever)' : `over ${st.retention}`
  const recordBytes = modelled.reduce((n, e) => n + entityBytes(e), 0) / modelled.length
  const records = users * st.recordsPerUser * span
  const fileBytes = st.files === 'none' ? 0 : users * st.fileMBPerUser * 1e6 * span
  const total = records * recordBytes + fileBytes
  const working = [
    `${count(users)} users × ${count(st.recordsPerUser)} records a month × ${span} months = ${count(records)} records`,
    `× ~${bytes(recordBytes)} a record (average of ${modelled.length} ${modelled.length === 1 ? 'entity' : 'entities'}) = ${bytes(records * recordBytes)}`,
  ]
  if (fileBytes) working.push(`+ ${count(users)} users × ${st.fileMBPerUser} MB of files a month × ${span} months = ${bytes(fileBytes)}`)
  working.push(`≈ ${bytes(total)} ${per}`)
  return { bytes: total, per, working }
}

export const estimates = (d) => ({ requestRate: requestRate(d.nfr), storage: storageEstimate(d.nfr, d.entities) })

// ── formatting ─────────────────────────────────────────────────────────────

export function count(n) {
  if (n >= 1e9) return `${+(n / 1e9).toFixed(1)}B`
  if (n >= 1e6) return `${+(n / 1e6).toFixed(1)}M`
  if (n >= 1e4) return `${+(n / 1e3).toFixed(0)}k`
  if (n >= 1e3) return `${+(n / 1e3).toFixed(1)}k`
  return `${+n.toFixed(n < 10 ? 1 : 0)}`
}
export const rate = (n) => (n < 1 ? n.toFixed(2) : n < 10 ? n.toFixed(1) : count(n))
export const pct = (n) => `${+(n * 100).toFixed(1)}%`
export function bytes(n) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB']
  let i = 0
  while (n >= 1000 && i < units.length - 1) {
    n /= 1000
    i++
  }
  return `${+n.toFixed(n < 10 ? 1 : 0)} ${units[i]}`
}
