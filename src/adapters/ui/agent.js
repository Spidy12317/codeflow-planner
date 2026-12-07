import { useEffect, useState } from 'react'
import { linkStatus, subscribe } from './events.js'

// Which agent owns this canvas (Claude, Codex, Cursor, Antigravity…; from the MCP client's
// name) and how canvas messages reach it. linked: the agent can be woken by a canvas message
// (Claude Code's plugin hook); otherwise it reads them only when told to "check the canvas".
// Messages keep author "claude" in threads.json for any agent; only the wording changes.

export function useLink() {
  const [link, setLink] = useState(linkStatus)
  useEffect(() => subscribe('link', setLink), [])
  return link
}

// The agent's name inside a sentence, and at its start.
export const agentName = (link) => link.agent || 'the agent'
export const AgentName = (link) => link.agent || 'The agent'

// Author label for a thread message.
export const who = (author, link) => (author === 'claude' ? link.agent || 'Agent' : 'You')

// → [tone, label, description] for the link dot.
export function linkLabel(connection, link) {
  const a = agentName(link)
  const A = AgentName(link)
  if (connection === 'ended') return ['ended', 'Session ended', `The ${link.agent || 'agent'} session that owned this canvas is over. Open Codeflow again from your agent to continue.`]
  if (link.listening) return ['on', `${A} is listening`, `Your message reaches ${a} right away, even when it is idle.`]
  if (link.linked) return ['busy', `${A} reads it next`, `${A} is working. It reads your message when its current turn ends.`]
  return ['off', 'Not linked', `${A} can't see canvas messages by itself. After you send one, tell ${a} "check the canvas" where you talk to it.`]
}

// One line under a composer: when the agent will see what you write.
export function deliveryHint(link) {
  const A = AgentName(link)
  return link.linked
    ? `${A} gets this right away while it's listening (green dot on the chat button); otherwise when its current turn ends.`
    : `${A} doesn't see canvas messages by itself: after you write, tell it "check the canvas".`
}
