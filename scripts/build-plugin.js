#!/usr/bin/env node
// Assembles the installable Claude Code plugin in plugin/ (after vite build + esbuild):
//   plugin/.claude-plugin/plugin.json   manifest
//   plugin/.mcp.json                    the codeflow MCP server (bundled, no node_modules needed)
//   plugin/hooks/hooks.json             Stop hook: the canvas watcher that wakes Claude with canvas messages
//   plugin/skills/codeflow/SKILL.md     the /codeflow command = the core protocol, instructions/codeflow.md
//   plugin/instructions/codeflow.md     same text, returned by codeflow_open + the MCP prompt
//   plugin/instructions/topics/*.md     the guides codeflow_guide serves on demand
//   plugin/build/, plugin/dist/         server bundle + canvas (written by the build steps)
import fs from 'node:fs'
import path from 'node:path'

const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'))
const out = path.resolve('plugin')
const write = (rel, text) => {
  fs.mkdirSync(path.dirname(path.join(out, rel)), { recursive: true })
  fs.writeFileSync(path.join(out, rel), text)
}
const instructions = fs.readFileSync('instructions/codeflow.md', 'utf8')

write(
  '.claude-plugin/plugin.json',
  JSON.stringify(
    {
      name: 'codeflow',
      version: pkg.version,
      description: 'Plan code changes on a visual canvas: code flows, UML class diagram with SOLID checks, and a sub-agent execution plan. One canvas per session, stored in <repo>/.codeflow.',
    },
    null,
    2,
  ) + '\n',
)
write('.mcp.json', JSON.stringify({ mcpServers: { codeflow: { command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/build/mcp.js'] } } }, null, 2) + '\n')
// After every turn, wait in the background for canvas messages; exit 2 wakes Claude with them.
const watcher = { type: 'command', command: 'node "${CLAUDE_PLUGIN_ROOT}/build/canvas-watch.js"', asyncRewake: true, timeout: 86400 }
write('hooks/hooks.json', JSON.stringify({ hooks: { Stop: [{ hooks: [watcher] }] } }, null, 2) + '\n')
write('instructions/codeflow.md', instructions)
// Start the guides afresh so a renamed or removed one does not linger in the build.
fs.rmSync(path.join(out, 'instructions/topics'), { recursive: true, force: true })
for (const f of fs.readdirSync('instructions/topics')) write(`instructions/topics/${f}`, fs.readFileSync(path.join('instructions/topics', f), 'utf8'))
write(
  'skills/codeflow/SKILL.md',
  `---
name: codeflow
description: Open this repo's Codeflow canvas (<repo>/.codeflow) and plan, review and implement changes on it. Creates the plan if missing (Clean Architecture by default for new projects), refreshes flows from the code, shows UML/SOLID findings, and runs a sub-agent execution plan when asked.
argument-hint: "[what you want to plan or do]"
---

Use the codeflow MCP tools and follow this protocol. Start with step 1 now, using your current
working directory as the repo root, and pass \`protocol: false\` to codeflow_open (you have it
below). If the user passed a request with the command, carry it out after opening; if they
passed none, do only step 1 and wait for them (on a new project, ask what they want to build in
the canvas chat; never assume an idea or start drafting): $ARGUMENTS

${instructions}`,
)
console.log(`plugin/ assembled (v${pkg.version})`)
