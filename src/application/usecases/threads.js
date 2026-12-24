import { describeRef } from '../../domain/plan/model.js'
import { addMessage, awaitingClaude, setThreadStatus } from '../../domain/plan/threads.js'
import { activeTasks, addTask, stopStaleTasks, updateTask } from '../../domain/plan/chatTasks.js'

const VIEW_ITEM = { classes: 'class', execution: 'task', discovery: 'discovery item' }
export const aboutThread = (t, tabs) =>
  t.view === 'chat' ? 'canvas chat' : t.view && t.view !== 'flows' ? `${VIEW_ITEM[t.view] || t.view} ${t.ref}` : describeRef(tabs[t.folder], t.ref) || 'general'

const PICK = { awaiting: awaitingClaude, open: (t) => t.status === 'open', all: () => true }

// Threads with the node each one is about. Default: waiting for Claude's reply.
export function listMessages({ repo }, include = 'awaiting') {
  const tabs = repo.listTabs()
  return repo
    .readThreads()
    .filter(PICK[include])
    .map((t) => ({
      threadId: t.id,
      folder: t.folder,
      view: t.view,
      ref: t.ref,
      about: aboutThread(t, tabs),
      status: t.status,
      messages: t.messages.map((m) => ({ from: m.author, text: m.text, at: m.at })),
      ...(t.tasks?.length && { tasks: t.tasks }),
    }))
}

// Post a message (reply with threadId, or start a thread on folder + ref). Returns { thread, write }.
// taskId: the reply is that task's result, so the task ends with it (taskStatus, default done).
export function postMessage({ repo }, msg) {
  if (!msg.text?.trim()) throw new Error('Message text is empty')
  if (msg.author === 'claude' && !msg.threadId && !msg.folder && !msg.view) throw new Error('Pass threadId to reply, or folder (+ ref) to start a thread')
  const threads = repo.readThreads()
  // Claude writing in the chat without a thread carries on the latest conversation; only the
  // user starts a new one (New chat on the canvas).
  const chat = msg.author === 'claude' && !msg.threadId && msg.view === 'chat' && threads.filter((t) => t.view === 'chat').at(-1)
  const thread = addMessage(threads, { ...msg, ...(chat && { threadId: chat.id }), text: msg.text.trim() })
  if (msg.resolve) thread.status = 'resolved'
  const task = msg.taskId ? updateTask(threads, { taskId: msg.taskId, status: msg.taskStatus || 'done' }).task : null
  return { thread, task, write: repo.writeThreads(threads) }
}

// Start a chat task (threadId + title + level) or change one (taskId). Returns { thread, task, write }.
export function recordTask({ repo }, { taskId, ...fields }) {
  const threads = repo.readThreads()
  const hit = taskId ? updateTask(threads, { taskId, ...fields }) : addTask(threads, fields)
  return { ...hit, write: repo.writeThreads(threads) }
}

// The chat's queued and running tasks, in short.
export const runningTasks = ({ repo }) => activeTasks(repo.readThreads()).map(({ id, threadId, title, level, scope, status }) => ({ taskId: id, threadId, title, level, status, ...(scope && { scope }) }))

// At canvas start: tasks a previous session left queued or running can't finish any more.
export function stopStaleChatTasks({ repo }) {
  const threads = repo.readThreads()
  return stopStaleTasks(threads) ? repo.writeThreads(threads) : null
}

export function changeThreadStatus({ repo }, { threadId, status }) {
  const threads = repo.readThreads()
  const thread = setThreadStatus(threads, threadId, status)
  return { thread, write: repo.writeThreads(threads) }
}
