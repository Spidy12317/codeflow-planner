import { test } from 'node:test'
import assert from 'node:assert/strict'
import { agentOf } from '../src/adapters/mcp/agent.js'
import { createInbox } from '../src/adapters/http/inbox.js'

test('agentOf names the MCP client; only Claude Code can be woken', () => {
  assert.deepEqual(agentOf('claude-code'), { name: 'Claude', wakes: true })
  assert.deepEqual(agentOf('claude-ai'), { name: 'Claude', wakes: false })
  assert.deepEqual(agentOf('codex-mcp-client'), { name: 'Codex', wakes: false })
  assert.deepEqual(agentOf('cursor-vscode'), { name: 'Cursor', wakes: false })
  assert.deepEqual(agentOf('Antigravity'), { name: 'Antigravity', wakes: false })
  assert.deepEqual(agentOf('some-new-client'), { name: null, wakes: false })
  assert.deepEqual(agentOf(undefined), { name: null, wakes: false })
})

test('inbox remembers that a watcher has connected', () => {
  const inbox = createInbox()
  assert.equal(inbox.seen, false)
  const res = { setHeader() {}, end() {} }
  inbox.wait({ on() {} }, res, 'w1')
  assert.equal(inbox.seen, true)
  assert.equal(inbox.listening, true)
  inbox.close()
})
