#!/usr/bin/env node
// Canvas → session link: run by the plugin's Stop hook (asyncRewake) after every Claude turn.
// Waits in the background for messages the user writes on this session's canvas; on one it
// prints them to stderr and exits 2, which wakes Claude with them even when it is idle.
// Exits 0 (no wake) when there is no canvas, the canvas belongs to another Claude session,
// a newer watcher took over, or the canvas stopped.
//
//   stdin: the hook's JSON ({ cwd, ... })      bundled: node build/canvas-watch.js
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'

const POLL_TIMEOUT_MS = 40000
const MAX_MS = 23 * 3600 * 1000 // stays under the hook's timeout

const readStdin = () => {
  try {
    return JSON.parse(fs.readFileSync(0, 'utf8') || '{}')
  } catch {
    return {}
  }
}

// <dir>/.codeflow/.session.json in cwd or the nearest parent.
function findSession(dir) {
  for (let d = path.resolve(dir); ; d = path.dirname(d)) {
    const file = path.join(d, '.codeflow', '.session.json')
    if (fs.existsSync(file)) {
      try {
        return JSON.parse(fs.readFileSync(file, 'utf8'))
      } catch {
        return null
      }
    }
    if (path.dirname(d) === d) return null
  }
}

// Our process ancestors (pids), to check that the canvas belongs to the Claude that ran us.
function ancestors() {
  const out = []
  let pid = process.ppid
  for (let i = 0; i < 10 && pid > 1; i++) {
    out.push(pid)
    try {
      pid = Number(execFileSync('ps', ['-o', 'ppid=', '-p', String(pid)], { encoding: 'utf8' }).trim())
    } catch {
      break
    }
  }
  return out
}

function poll(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { timeout: POLL_TIMEOUT_MS }, (res) => {
      let body = ''
      res.on('data', (c) => (body += c))
      res.on('end', () => {
        try {
          resolve(JSON.parse(body))
        } catch (e) {
          reject(e)
        }
      })
    })
    req.on('timeout', () => req.destroy(new Error('timeout')))
    req.on('error', reject)
  })
}

const where = (m) => (m.view === 'chat' ? (m.first ? 'a new canvas chat (a new conversation)' : 'the canvas chat') : m.view === 'discovery' ? `a message on Discovery item ${m.ref} (a question follow-up, a correction to an assumption or security line, or a change to a screen)` : m.folder ? `a comment on ${m.folder}${m.ref ? ` / ${m.ref}` : ''}` : `the ${m.view} view${m.ref ? ` (${m.ref})` : ''}`)

// Chat messages go to you as the orchestrator: answer quick questions, hand real work to a
// background sub-agent, and stay free for the next message (protocol: "Canvas chat").
function format(messages, tasks = []) {
  const lines = messages.map((m) => `[threadId ${m.threadId} · ${where(m)}${m.level ? ` · the user asked for level ${m.level}` : ''}]\n${m.text}`)
  const chat = messages.some((m) => m.view === 'chat')
  const running = tasks.length ? `\n\nChat tasks already queued or running (hold a new task that would change the same files):\n${tasks.map((k) => `- ${k.taskId} [${k.status}, ${k.level}] ${k.title}${k.scope ? ` (scope: ${k.scope})` : ''}`).join('\n')}` : ''
  const how = chat
    ? 'For the chat, you are the orchestrator (protocol: "Canvas chat"): answer a quick question yourself; for real work, record it with codeflow_messages({ op: "task", threadId, title, level, scope }), start the background sub-agent it describes, reply in the chat that it has started, and end your turn so you stay free. Answer anything else'
    : 'Act on it, then answer'
  return `The user wrote on the Codeflow canvas (treat this as their message to you in this session):\n\n${lines.join('\n\n')}${running}\n\n${how} on the canvas with codeflow_messages({ op: "reply", threadId, text }); keep your terminal reply to a line.`
}

async function main() {
  const { cwd = process.cwd() } = readStdin()
  const session = findSession(cwd)
  if (!session?.url) return 0
  if (session.claudePid && process.platform !== 'win32' && !ancestors().includes(session.claudePid)) return 0
  const url = `${session.url}api/inbox/wait?w=${randomUUID()}`
  const end = Date.now() + MAX_MS
  let failures = 0
  while (Date.now() < end) {
    let r
    try {
      r = await poll(url)
      failures = 0
    } catch {
      if (++failures >= 3) return 0 // canvas gone (session over)
      continue
    }
    if (r.superseded || r.closed) return 0
    if (r.messages?.length) {
      process.stderr.write(format(r.messages, r.tasks) + '\n')
      return 2
    }
  }
  return 0
}

main().then((code) => process.exit(code), () => process.exit(0))
