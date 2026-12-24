import { uid } from './model.js'

// Tasks the agent session (the orchestrator) hands to sub-agents from canvas chat messages.
// Each lives on the chat thread it came from, so the chat can show what is queued, running
// and finished. Pure: functions take the thread list and change it; callers persist it.
//   thread.tasks: [{ id, title, level, scope?, status, started, ended? }]
//
// level is a generic tier, not a model: each agent maps it to one of its own models
// (adapters/mcp/agent.js). low: small, mechanical; medium: ordinary work; high: hard or broad.

export const LEVELS = ['low', 'medium', 'high']
export const TASK_STATUS = ['queued', 'running', 'done', 'failed', 'stopped']
const ACTIVE = new Set(['queued', 'running'])

// "high: rework the login flow" → { level: 'high', text: 'rework the login flow' }.
export function levelPrefix(text = '') {
  const m = /^\s*(low|medium|high)\s*:\s*/i.exec(text)
  return m ? { level: m[1].toLowerCase(), text: text.slice(m[0].length) } : { level: null, text }
}

function check({ level, status }) {
  if (level !== undefined && !LEVELS.includes(level)) throw new Error(`level must be one of ${LEVELS.join(', ')}`)
  if (status !== undefined && !TASK_STATUS.includes(status)) throw new Error(`status must be one of ${TASK_STATUS.join(', ')}`)
}

export function addTask(threads, { threadId, title, level, scope, status = 'running', at = new Date().toISOString() }) {
  const thread = threads.find((t) => t.id === threadId)
  if (!thread) throw new Error(`No thread with id ${threadId}`)
  if (!title?.trim()) throw new Error('A task needs a title')
  if (!level) throw new Error(`A task needs a level: ${LEVELS.join(', ')}`)
  check({ level, status })
  const task = { id: uid('k'), title: title.trim(), level, status, started: at }
  if (scope?.trim()) task.scope = scope.trim()
  if (!ACTIVE.has(status)) task.ended = at
  ;(thread.tasks ||= []).push(task)
  return { thread, task }
}

export function findTask(threads, taskId) {
  for (const thread of threads) {
    const task = thread.tasks?.find((k) => k.id === taskId)
    if (task) return { thread, task }
  }
  throw new Error(`No task with id ${taskId}`)
}

// Change a task's fields; a queued task that starts running restarts its clock.
export function updateTask(threads, { taskId, status, title, level, scope, at = new Date().toISOString() }) {
  const hit = findTask(threads, taskId)
  const { task } = hit
  check({ level, status })
  if (title?.trim()) task.title = title.trim()
  if (level) task.level = level
  if (scope !== undefined) scope?.trim() ? (task.scope = scope.trim()) : delete task.scope
  if (status && status !== task.status) {
    if (status === 'running' && task.status === 'queued') task.started = at
    task.status = status
    if (ACTIVE.has(status)) delete task.ended
    else task.ended = at
  }
  return hit
}

// Queued and running tasks across the chat, oldest first.
export const activeTasks = (threads) =>
  threads
    .flatMap((t) => (t.tasks || []).filter((k) => ACTIVE.has(k.status)).map((k) => ({ ...k, threadId: t.id })))
    .sort((a, b) => a.started.localeCompare(b.started))

// A new session can't finish the last one's sub-agents: mark them stopped. → how many
export function stopStaleTasks(threads, at = new Date().toISOString()) {
  let n = 0
  for (const t of threads)
    for (const k of t.tasks || [])
      if (ACTIVE.has(k.status)) {
        k.status = 'stopped'
        k.ended = at
        n++
      }
  return n
}
