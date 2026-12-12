import { mergeDiscovery, normalizeDiscovery, validateDiscovery, withScreen } from '../../domain/discovery/model.js'
import { SCREEN_DRAFTERS, chooseDrafters, stageState } from '../../domain/discovery/stages.js'

// Screens drafted by sub-agents: one per screen on the model tier the user chose, then one
// reviewer a tier up over all of them. Claude writes the screen list and the shared stylesheet
// itself first, so the screens share one design; the sub-agents fill in the mockups.

const load = ({ repo }) => normalizeDiscovery(repo.readDoc('discovery', {}))

const OPTIONS = Object.entries(SCREEN_DRAFTERS).map(([value, { label }]) => ({ value, label }))

const MOCKUP_RULES = `- The mockup is the page's HTML (the body's content): semantic markup (header, nav, main, form, table…) with realistic sample data, not "lorem ipsum". Show the states that matter (an empty list, an error under a field).
- Style it only with the classes in the shared stylesheet (mockupCss). If you need one it lacks, use the closest one and say so in your report; do not change the stylesheet.
- Markup and CSS only: no scripts or on… handlers, nothing loaded from outside; draw images, charts and QR codes as styled boxes with a label.
- Links and buttons that go to another screen carry data-screen="<its id>".`

function drafterPrompt(d, screen) {
  const apis = new Map(d.apis.map((a) => [a.id, `${a.method} ${a.path}`]))
  const calls = screen.calls.map((c) => apis.get(c) || c).join(', ') || 'none'
  return `You are drafting one screen of an app as an HTML mockup on the Codeflow canvas.
Screen ${screen.id}: "${screen.name}". ${screen.purpose} It calls: ${calls}.

1. codeflow_discovery({ op: "read" }): read the problem, the user journeys this screen is part of, the endpoints it calls (their request and response), the entities, the other screens (ids and names) and the shared stylesheet (mockupCss).
2. Draft the mockup:
${MOCKUP_RULES}
3. Save only your screen: codeflow_discovery({ op: "screen", screen: { id: "${screen.id}", mockup } }). Do not change other screens, the stylesheet or anything else. Fix any problem the result reports for your screen.

Report back in 2–4 lines: what is on the screen, classes you missed in the stylesheet, open questions.`
}

function reviewerPrompt(d) {
  return `You review the HTML mockups of all ${d.screens.length} screens of an app on the Codeflow canvas, drafted by other agents, one screen each.

1. codeflow_discovery({ op: "read" }): the problem, requirements, user journeys, endpoints, entities, the screens with their mockups, and the shared stylesheet (mockupCss).
2. Check every screen, and the screens together:
   - it does what its purpose and the journeys through it need; every journey step that shows something has a screen;
   - it shows only data its endpoints return, and every action on it has an endpoint;
   - the screens are consistent: the same header and navigation, the same classes for the same things, only classes from the stylesheet;
   - links between screens (data-screen) follow the journeys and point at screens that exist;
   - the states that matter are there (empty, error, signed out);
   - markup and CSS only: no scripts, handlers or anything loaded from outside.
3. Fix small problems yourself: codeflow_discovery({ op: "screen", screen: { id, mockup } }) for one screen; codeflow_discovery({ op: "write", discovery: { mockupCss } }) only to add a class several screens need.

Report back, kept short: per screen "ok", "fixed: <what>" or "redo: <notes for its drafter>"; then problems across screens.`
}

const AFTER = (reviewer) =>
  `When every drafter has reported: spawn the reviewer on model "${reviewer}" with its prompt. For each screen it marks "redo", rerun that screen's drafter once, with its prompt plus the reviewer's notes. Then tell the user in one short canvas chat message: the screens drafted, what the review changed, and questions left. They review the screens on the board and ask for changes there.`

// Step 1 (no drafters chosen): the question to put to the user.
// Step 2 (their choice): a prompt per screen still without a mockup (or the screens named),
// and the reviewer's prompt, each with its model.
export function planScreenAgents(ctx, { drafters, screens: only } = {}) {
  const d = load(ctx)
  if (stageState(d, 'screens') === 'off') throw new Error('The user has not asked for screens yet.')
  const choice = drafters || d.stages.screens.drafters
  if (!choice)
    return {
      ask: {
        how: 'Ask the user in one call of your question tool (plain text if you have none). Mark no option as recommended, and do not answer for them. Then call op screen_agents again with drafters.',
        question: 'Who should draft the screens? One sub-agent per screen, then a review of all of them on a model one tier up.',
        options: OPTIONS,
      },
    }
  if (drafters) {
    chooseDrafters(d, drafters)
    ctx.repo.writeDoc('discovery', d)
  }
  if (choice === 'self') return { drafters: choice, run: 'Draft the mockups yourself, as the discovery guide describes.' }
  if (!d.screens.length || !d.mockupCss.trim())
    return { drafters: choice, first: 'Write the screen list yourself first (op write with screens: id, name, purpose, calls, no mockups) and the shared stylesheet (mockupCss), then call op screen_agents again.' }
  const { agent, reviewer } = SCREEN_DRAFTERS[choice]
  const todo = d.screens.filter((s) => (only?.length ? only.includes(s.id) : !s.mockup.trim()))
  if (!todo.length) return { drafters: choice, note: 'Every screen has a mockup. Pass screens: [ids] to redraft some of them.', reviewer: { name: 'review-screens', model: reviewer, prompt: reviewerPrompt(d) } }
  return {
    drafters: choice,
    run: `Spawn one sub-agent per entry in agents, in parallel, every one on model "${agent}" (the Agent tool's model parameter) with its prompt as given.`,
    agents: todo.map((s) => ({ name: `screen-${s.id}`, model: agent, screen: s.id, prompt: drafterPrompt(d, s) })),
    reviewer: { name: 'review-screens', model: reviewer, prompt: reviewerPrompt(d) },
    after: AFTER(reviewer),
  }
}

// One screen saved on its own (a drafter or the reviewer): the others stay as they are.
export function writeScreen(ctx, { screen }) {
  const cur = load(ctx)
  const next = mergeDiscovery(cur, { screens: withScreen(cur, screen) })
  ctx.repo.writeDoc('discovery', next)
  const saved = next.screens.find((s) => s.id === screen.id)
  return { ok: true, screen: screen.id, problems: validateDiscovery(next).filter((p) => p.includes(`"${saved.name}"`)) }
}
