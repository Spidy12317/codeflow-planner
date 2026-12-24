import { test } from 'node:test'
import assert from 'node:assert/strict'
import { activeTasks, addTask, levelPrefix, stopStaleTasks, updateTask } from '../src/domain/plan/chatTasks.js'
import { addMessage } from '../src/domain/plan/threads.js'
import { spawnHint } from '../src/adapters/mcp/agent.js'
import { createInbox } from '../src/adapters/http/inbox.js'

const chat = () => {
  const threads = []
  const thread = addMessage(threads, { view: 'chat', author: 'user', text: 'add a logout button' })
  return { threads, thread }
}

test('levelPrefix reads a low:/medium:/high: prefix', () => {
  assert.deepEqual(levelPrefix('High: rework login'), { level: 'high', text: 'rework login' })
  assert.deepEqual(levelPrefix('  low :rename x'), { level: 'low', text: 'rename x' })
  assert.deepEqual(levelPrefix('highlight the button'), { level: null, text: 'highlight the button' })
  assert.deepEqual(levelPrefix('what is high: about?'), { level: null, text: 'what is high: about?' })
})

test('a chat task is added to its thread, runs, and ends', () => {
  const { threads, thread } = chat()
  const { task } = addTask(threads, { threadId: thread.id, title: 'Logout button', level: 'medium', scope: 'src/ui/Header.jsx', at: '2026-01-01T00:00:00Z' })
  assert.equal(task.status, 'running')
  assert.equal(thread.tasks.length, 1)
  assert.deepEqual(activeTasks(threads).map((k) => [k.id, k.threadId]), [[task.id, thread.id]])
  updateTask(threads, { taskId: task.id, status: 'done', at: '2026-01-01T00:01:00Z' })
  assert.equal(task.ended, '2026-01-01T00:01:00Z')
  assert.deepEqual(activeTasks(threads), [])
})

test('a queued task restarts its clock when it starts running', () => {
  const { threads, thread } = chat()
  const { task } = addTask(threads, { threadId: thread.id, title: 'Later', level: 'low', status: 'queued', at: '2026-01-01T00:00:00Z' })
  updateTask(threads, { taskId: task.id, status: 'running', at: '2026-01-01T00:05:00Z' })
  assert.equal(task.started, '2026-01-01T00:05:00Z')
})

test('tasks need a known level, a title and a known status', () => {
  const { threads, thread } = chat()
  assert.throws(() => addTask(threads, { threadId: thread.id, title: 'x' }), /level/)
  assert.throws(() => addTask(threads, { threadId: thread.id, title: 'x', level: 'extreme' }), /level/)
  assert.throws(() => addTask(threads, { threadId: thread.id, title: ' ', level: 'low' }), /title/)
  assert.throws(() => addTask(threads, { threadId: thread.id, title: 'x', level: 'low', status: 'paused' }), /status/)
  assert.throws(() => updateTask(threads, { taskId: 'nope', status: 'done' }), /No task/)
})

test('stopStaleTasks stops what an earlier session left running', () => {
  const { threads, thread } = chat()
  addTask(threads, { threadId: thread.id, title: 'a', level: 'low' })
  addTask(threads, { threadId: thread.id, title: 'b', level: 'low', status: 'queued' })
  addTask(threads, { threadId: thread.id, title: 'c', level: 'low', status: 'done' })
  assert.equal(stopStaleTasks(threads), 2)
  assert.deepEqual(thread.tasks.map((k) => k.status), ['stopped', 'stopped', 'done'])
})

test('spawnHint maps levels to Claude models and stays generic for other agents', () => {
  assert.equal(spawnHint('Claude', 'low').model, 'haiku')
  assert.equal(spawnHint('Claude', 'medium').model, 'sonnet')
  assert.equal(spawnHint('Claude', 'high').model, 'opus')
  const other = spawnHint('Codex', 'high')
  assert.equal(other.model, null)
  assert.match(other.how, /most capable/)
  assert.equal(spawnHint(null, 'low').model, null)
})

test('the inbox sends the running tasks with each delivery', () => {
  const inbox = createInbox({ context: () => ({ tasks: [{ taskId: 'k1' }] }) })
  inbox.push({ threadId: 't1', text: 'hi' })
  let body
  inbox.wait({ on() {} }, { setHeader() {}, end: (b) => (body = JSON.parse(b)) }, 'w1')
  assert.deepEqual(body, { messages: [{ threadId: 't1', text: 'hi' }], tasks: [{ taskId: 'k1' }] })
  inbox.close()
})
