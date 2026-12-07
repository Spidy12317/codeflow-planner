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
