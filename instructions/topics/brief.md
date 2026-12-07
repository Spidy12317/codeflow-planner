# Codeflow guide: the brief (Discovery view; brainstorm before any flow)

A new project starts with a brief, shown to the user as the **Discovery** view (call it that
when you talk to them); in an existing repo, start one only when
the user asks to brainstorm or scope a new feature (`codeflow_brief({ op: "write" })` reveals
it). No flow is drafted until the brief is approved.

1. **Listen first.** The idea usually arrives in the canvas chat. If the user hasn't described
   it, ask in the chat (`codeflow_messages({ op: "reply", view: "chat", text })`). Don't
   interrogate: take their description and draft.
2. **Draft the whole brief** in one `codeflow_brief({ op: "write", brief })`:
   - `goal`: one or two sentences: what it achieves and for whom.
   - `actors`: who and what uses it (people, other systems).
   - `requirements`: functional and non-functional (performance, security, scale, cost…),
     each `must` / `should` / `could`. Mark only true essentials `must`.
   - `assumptions`: every gap you filled yourself (stack, auth, hosting, data volume, users…),
     stated as a claim the user can confirm or reject. Make them, rather than asking about
     everything.
   - `constraints` and `outOfScope`: what limits the design and what it won't do.
   - `questions`: only what you can't sensibly assume and that changes the design. Each with
     `why` (what it changes) and 2–4 `options` when the answer is a choice. At most ~6.
   - `diagrams`, one of each `kind`:
     - `context`: the system as one `system` node, with `actor` and `external` nodes around
       it; arrows say what passes between them.
     - `overall`: the main path from the user's action to the outcome (`start`, `process`,
       `decision`, `end` nodes); keep it to ~6–12 nodes.
     - `data`: where data comes from, which `process` changes it and which `store` keeps it;
       label every arrow with the data.
     - `journey`: one diagram per main user goal, a short `actor` → steps → outcome path
       (title it with the goal).
     - **Plain words**: diagrams are for non-technical readers too. Labels describe what
       happens or what something is, in everyday words: "Pull out the page pairs", "Save the
       results", "Report storage", arrows "the report", "a yes/no answer". No file, function,
       class, table or variable names, no paths or code formatting; put those in the node's
       `desc` (shown on hover). Product names people know are fine ("SharePoint", "Email").
       `read` / `write` report labels that read like code as problems; fix them.
     - `style` per diagram (how it's drawn): `swimlane` when work passes between two or more
       actors/systems (a lane per party, every node gets `lane`, optional `lanes` fixes the
       order; good for the overall flow and journeys with hand-offs); `sequence` when the point
       is the order of calls and responses between services or APIs (nodes are the participants
       left to right, edges the messages in time order, `reply: true` for returns; good for an
       integration-heavy overall flow; keep to ~12 messages); `flow` (default) for single-party
       flows. Context and data diagrams always use `flow`.
   - Keep item text short: actors, constraints and out-of-scope show as bullet lists, so one
     line each; questions, assumptions and requirements are tiles, so one idea per item.
3. **Ask in the chat too.** Tell the user the brief is ready and put the open questions to them
   in one numbered message, in the canvas chat when they wrote from there (otherwise in the
   terminal). They can answer there or in the Discovery view's answer boxes. Record answers given
   in a message with `op: "answer"` (`questionId`, `answer`) and assumption decisions with
   `op: "assume"`. When they say they're done or ask you to check the canvas, `op: "read"`
   picks up what they answered in the Discovery view.
   **Keep ids on updates**: the user may move frames and diagram boxes on the board, and their
   places are saved by id. When you rewrite the brief, keep the `id` of every diagram, node,
   question, assumption and requirement that still exists, so nothing jumps; new items get new
   ids. The board only moves something the user placed if it would overlap.
4. **Fold answers in.** Answers and rejected assumptions (their `note` says what's true
   instead) change the brief: rewrite the affected requirements, assumptions and diagrams with
   another `write`, and ask new questions only if an answer opened one. `write` keeps the user's
   answers and decisions but needs a new approval.
   **Follow-ups**: the user can ask about a question on its tile; it reaches you as a canvas
   message on that question ("a follow-up on brief question <id>"). Answer in its thread with
   `codeflow_messages({ op: "reply", threadId, text })` in 1–3 short sentences about that
   question only: the reply sits on a small tile. Anything bigger (you rescoped the brief, other
   questions changed) goes in one short message in the canvas chat (`view: "chat"`), not here. If it shows the question or its options
   were unclear or incomplete, rewrite them with another `write` (keep the question's id).
5. **Approval.** When `op: "read"` shows it settled, ask the user to approve (Approve on the
   canvas, or `op: "approve"` when they approve in chat). Open points don't block approval:
   that's the user's call. Never approve it yourself.
6. **Then flows.** Read `codeflow_guide("planning")` (and `new-project` for an empty repo) and
   draft the flows from the approved brief: every `must` requirement should be covered by a
   flow. `read` also returns `auto`:
   - **auto off** (default): the user reviews the flows on the canvas as usual.
   - **auto on**: after your self-review with a clean `check`, set the flows `approved`
     yourself, scaffold (new project) and implement without waiting, keeping statuses current.
     Stop and ask only for something the brief doesn't settle, a failure you can't fix, or a
     sub-agent model (always the user's choice).
   Turn auto mode on or off with `codeflow_project({ auto })` only when the user asks.

Brief shape for `op: "write"` (ids optional on new items; keep existing ids):
`{ title?, goal, actors: [{ id?, name, desc? }], requirements: [{ id?, kind?: functional|non-functional, text, priority?: must|should|could }], assumptions: [{ id?, text, status?: open|confirmed|rejected, note? }], constraints: [{ id?, text }], outOfScope: [{ id?, text }], questions: [{ id?, text, why?, options?: [string], answer? }], diagrams: [{ id?, kind: overall|context|data|journey, style?: flow|swimlane|sequence, title?, lanes?: [string], nodes: [{ id, label, type?: actor|system|process|store|external|decision|start|end, desc?, lane? }], edges: [{ from, to, label?, reply? }] }] }`
