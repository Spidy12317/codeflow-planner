// The MCP client's name → the agent's display name, and whether Codeflow's plugin hook can wake
// it with canvas messages (only Claude Code runs plugin Stop hooks). Others: name only, or none.
const AGENTS = [
  [/claude-code|claude code/i, 'Claude', true],
  [/claude/i, 'Claude'],
  [/codex/i, 'Codex'],
  [/cursor/i, 'Cursor'],
  [/antigravity/i, 'Antigravity'],
  [/gemini/i, 'Gemini'],
  [/windsurf/i, 'Windsurf'],
]
export function agentOf(clientName = '') {
  const hit = AGENTS.find(([re]) => re.test(clientName))
  return hit ? { name: hit[1], wakes: !!hit[2] } : { name: null, wakes: false }
}

// How an agent runs a chat task's sub-agent at a level (domain/plan/chatTasks.js LEVELS).
// Agents with a known mapping get a model name; any other agent gets the tier in words and
// picks its own model for it. Agents that can't start background sub-agents do the task.
const TIERS = {
  Claude: { low: 'haiku', medium: 'sonnet', high: 'opus' },
}
const TIER_WORDS = { low: 'fastest, cheapest', medium: 'balanced', high: 'most capable' }
export function spawnHint(agentName, level) {
  const model = TIERS[agentName]?.[level] || null
  return {
    model,
    how: model
      ? `Start one background sub-agent on model "${model}" (Claude Code: Agent tool with model "${model}" and run_in_background: true).`
      : `Start one background sub-agent on your ${TIER_WORDS[level]} model. If you can't run sub-agents in the background, do the task yourself.`,
  }
}
