# Codeflow guide: Discovery (system design before any flow)

A new project starts with a discovery, shown to the user as the **Discovery** view; in an
existing repo, start one only when the user asks to brainstorm or scope a new feature
(`codeflow_discovery({ op: "write" })` reveals it). No flow is drafted until the discovery is
approved.

Discovery follows system-design steps, as **stages the user approves one at a time**. Each is a
column on the board:

1. **Requirements**: the problem statement, actors, functional requirements derived from the
   problem, and the non-functional questions.
2. **API**: the endpoints.
3. **Data model**: entities, fields, relations.
4. **High-level design**: architecture and other diagrams, decisions, risks.
5. **Screens**: HTML mockups of the UI, only when the user asks for them (`op: "screens"`),
   never on your own, even when the project has a UI.

Draft one stage, settle it with the user, have it approved, then draft the next. `write` refuses
a stage whose previous stage isn't approved. `read` returns each stage's state (`draft`,
`approved`, `review`: approved but something it is built from changed, `locked`, `off`), the
current `stage`, what it is `missing` (yours to fill), what is `open` (the user's to answer),
the `estimates` and `next`.

## Working on the board, not in forms

The user reacts to what you draft: they click options, confirm (✓) or reject (✕), and edit in
place. So draft everything you sensibly can, make gaps into suggestions or assumptions they can
confirm, and ask questions only for what changes the design and can't be assumed.

1. **Listen first.** The idea comes from the user, usually in the canvas chat. Until they have
   described it, draft nothing and assume nothing: ask once there
   (`codeflow_messages({ op: "reply", view: "chat", text })`) and wait for the answer. Once
   they have, don't interrogate: take their description and draft.
2. **Requirements** in one `write`:
   - `goal`: the problem statement, one or two sentences: what it solves and for whom.
   - `actors`: who and what uses it: `kind: "person"` (default) for people and roles, `"system"`
     for other systems. Split people by what they do ("Visitor", "Link owner"), not "user".
   - `requirements`: the functional requirements, derived from the problem: one feature each,
     `must` / `should` / `could` (only true essentials `must`). A `latencyMs` suggestion on each.
   - `nfr`: suggest an answer to every non-functional question; the user confirms or changes
     each tile:
     - `scale`: `users` (target users), `activeShare` (0–1 active on a typical day),
       `requestsPerUser` (per active user a day), `peakFactor` (peak ÷ average). From these
       the board works out requests per second and shows the working.
     - `readWrite`: `read-heavy` | `balanced` | `write-heavy`.
     - `durability`: `critical` (data that must never be lost) and `lossy` (safe to lose),
       lists of plain names ("payments", "view counts").
     - `availability`: `99%` | `99.9%` | `99.95%` | `99.99%`.
     - latency: `latencyMs` on each functional requirement (100, 300, 1000, 3000…).
     - `cost`: what it may cost to run, in words ("Under $100 / month").
     - `storage`: `retention` (`30 days` | `1 year` | `7 years` | `forever`), `recordsPerUser`
       (records each user creates a month), `files` (`none` | `some` | `heavy`),
       `fileMBPerUser` (MB of files per user a month, when it stores files). Storage is worked
       out once the data model exists.
     - `security`: three lines the user confirms or rejects: who signs in and how, what data
       is sensitive, whether it is regulated (GDPR, HIPAA, PCI…). Each `{ text, status: "open" }`.
   - `constraints` and `outOfScope`: what limits the design and what it won't do.
   - `assumptions`: other gaps you filled (stack, hosting…), as claims to confirm or reject.
   - `questions`: only what you can't sensibly assume and that changes the design, each with
     `why` and 2–4 `options` when it's a choice. At most ~6 per stage; `stage` says which.
3. **API**, once requirements are approved: `apis`, one per endpoint: `method`, `path`,
   `summary` in plain words, `serves` (ids of the requirements it implements; every `must`
   feature needs one), `auth` (from the security answers), `request` / `response` as short
   shapes ("{ room, start, end }"). Keep it to what the features need.
4. **Data model**, once the API is approved: `entities` with `fields` (`name`, `type` such as
   uuid, string, text, int, decimal, bool, timestamp, json, enum; `key: "pk" | "fk"`, `ref` to
   the entity a foreign key points at), `store` (where it lives: "Postgres", "Redis", "S3"),
   `durability` from the user's answer; `relations` (`from`, `to`, `kind`: 1-1 | 1-n | n-n).
   Choose stores from the read/write profile, durability and scale.
5. **High-level design**, once the data model is approved:
   - `diagrams`, each with a different job:
     - one `architecture` diagram: what the system is made of and **who uses which part**.
       Sized from the estimates (req/s, latency, availability, cost).
     - a `journey` for **every person-actor**, one per goal they have (an actor usually has
       several: "Shorten a link", "See click counts"). Set `actor` (its id or name). It is the
       person's steps toward the goal and what they see, not the system's internals.
     - a system flow (`overall`) for **every must-have feature**: the system's steps for it
       (checks, decisions, stores touched), with `covers` listing the requirement ids it
       handles. Not just the most important path: creating, changing and deleting count too.
     - `context` and `data` when they help.
     `read` lists the journeys and system flows still missing.
   - `decisions`: each major choice (`title`, `choice`, the `options` weighed, `why`,
     `drivenBy`: the requirement ids or NFR keys behind it, e.g. "scale", "availability").
   - `risks`: per key component, `failure` (what happens when it fails), `mitigation`,
     `impact` high | medium | low.
6. **Screens**, only after the user asks. On the board they choose the order with the request;
   when they ask in chat, ask them first: "Start the backend now and work on the screens
   alongside, or settle the screens first and then build?" and "Who drafts them: sub-agents on
   Haiku reviewed by Sonnet, sub-agents on Sonnet reviewed by Opus, or you?" Then
   `op: "screens"` with their `order` and `drafters` (`low`, `medium` or `self`):
   - `backend-first`: implement the backend now (flows, scaffold, code as usual) and draft the
     screens alongside; build the web pages only once the screens are approved.
   - `screens-first`: draft and settle the screens before anything is implemented; scaffolding
     is refused until the user approves them.
   Then `write` the `screens`, one per page a person sees, covering every journey step that
   shows something: `name`, `purpose`, `calls` (endpoint ids), and `mockup`, plus one shared
   `mockupCss` for all of them. **With sub-agents** (`drafters` `low` or `medium`): write the
   screen list (no mockups) and `mockupCss` yourself, so the screens share one design, then
   `op: "screen_agents"`: it returns one prompt per screen and a reviewer prompt, each with its
   model. Spawn the drafters in parallel on their model, then the reviewer, and follow its
   `after`. Never pick the model yourself; without `drafters` it returns the question to ask.
   Later redrafts: `op: "screen_agents"` with `screens: [ids]`. A single screen is saved with
   `op: "screen"` (`{ id, mockup }`), which leaves the others as they are.
   The mockups:
   - `mockup` is the page's HTML (the body's content): semantic markup (`header`, `nav`,
     `main`, `form`, `table`…) with class names, and realistic sample data (real-looking
     URLs, names, counts), not "lorem ipsum". Show the important states where they matter
     (an empty list, an error under a field) as part of the page or as a separate screen.
   - Markup and CSS only: no scripts or `on…` handlers, nothing loaded from outside (no
     remote images, fonts or stylesheets); draw images, charts and QR codes as styled boxes
     with a label. Links and buttons that go to another screen carry `data-screen="<id>"`,
     so the user can click through the screens on the board.
   - `mockupCss` is the app's stylesheet from the start: a few CSS variables for colours and
     spacing, then the classes the mockups use. Keep it plain and consistent; it becomes the
     real stylesheet.
   - The user asks for changes on a screen; it reaches you as a message on that screen ("A
     change on screen <id>: …"). Rewrite that screen's `mockup` (same id; and `mockupCss` if
     the change is a style), reply in its thread in a sentence or two, and keep the other
     screens consistent with it.
   - When the screens are approved, the web pages are built **from the mockups**, not designed
     again: with plain HTML, the mockups and `mockupCss` become the page files and the
     stylesheet, wired to the real endpoints; with a framework, turn them into components that
     keep the same structure, classes and styles. Say in the flows which screen a page comes
     from.

## Diagrams

- `architecture`: an `actor` node per actor, each with an arrow to the part it uses first,
  labelled with what it does there ("opens a short link", "creates and manages links"), never
  "uses"; then the parts left to right in the order a request reaches them
  (`system`/`process` → `store`/`queue`/`cache`/`external`), arrows labelled with what
  passes. The board puts the actors in their own column and lets the user trace each one
  through the system; `read` reports actors with no arrow or a vague one.
- `context`: the system as one `system` node with `actor` and `external` nodes around it.
- `overall` (a system flow): one feature from the request to the outcome (`start`,
  `process`, `decision`, `end`), ~6–12 nodes; `covers` = the requirement ids it handles.
- `data`: where data comes from, which `process` changes it and which `store` keeps it.
- `journey`: one actor and one goal, `actor` → steps → outcome; title it with the goal and
  set `actor`.
- **Plain words**: labels say what happens or what something is, in everyday words ("Save the
  booking", "Booking store"). No file, function, class, table or variable names, no paths;
  put those in the node's `desc` (shown on hover). Known product names are fine ("Postgres",
  "Stripe"). `read` / `write` report labels that read like code as problems; fix them.
- `style`: `swimlane` when work passes between two or more parties (every node gets `lane`),
  `sequence` when the point is the order of calls between services (edges in time order,
  `reply: true` for returns, ~12 messages), `flow` (default) otherwise. Context, data and
  architecture diagrams use `flow`.

## Settling a stage

1. **Ask in the chat too.** Tell the user the stage is drafted and put what is open to them in
   one numbered message, in the canvas chat when they wrote from there (otherwise in the
   terminal). They can answer there or on the board. Record answers given in a message:
   questions with `op: "answer"` (`questionId`, `answer`), assumption and security decisions
   with `op: "assume"` (`assumptionId`, `status`, `note?`), non-functional answers with
   `op: "nfr"` (`key`, `value`: for `scale`, `storage`, `durability` an object of the fields
   given; for `latency` `{ requirementId: ms }`; otherwise the value). When they say they're
   done or ask you to check the canvas, `op: "read"` picks up what they did on the board.
2. **Fold answers in.** Answers and rejected assumptions (their `note` says what's true
   instead) change the stage: `write` the affected parts again. Confirmed non-functional
   answers are the user's; `write` keeps them.
   **Keep ids on updates**: the user may move frames and boxes on the board, and their places
   are saved by id. Keep the `id` of everything that still exists; new items get new ids.
   **Send only what changes**: `write` replaces only the parts you send (`apis`, `entities`…),
   so the earlier stages stay as they are. For `questions` and `assumptions`, what the user
   settled stays even if you leave it out: answered questions and confirmed or rejected
   assumptions are kept. So send the new ones plus the open ones you still want; an open one
   you leave out is withdrawn from the board.
   **Follow-ups**: the user can ask about a question on its tile; it reaches you as a canvas
   message on that question ("a message on Discovery item <id>"). Answer in its thread
   with `codeflow_messages({ op: "reply", threadId, text })` in 1–3 short sentences about that
   question only. Anything bigger goes in one short message in the canvas chat
   (`view: "chat"`). If the question or its options were unclear, rewrite them (same id).
   **Corrections**: when the user rejects an assumption or a security line and says what's
   true instead, it comes as a message on that item ('I rejected the assumption "…". What's
   true instead: …. Is that okay?'). Check it against the rest of the discovery: is it
   feasible, does it fit the other answers and approved stages, what does it change? Reply in
   its thread (`codeflow_messages({ op: "reply", threadId, text })`) in 1–3 short sentences:
   that it works and what you'll update, or the concern and what you'd suggest instead. When it
   holds, `write` the item again with the same id, its text now what's true and `status:
   "confirmed"`, and update what it affects (stages that change lose their approval). When it
   doesn't, leave it rejected and let the user answer your concern in the same thread.
3. **Approval.** When `read` shows the stage `settled`, ask the user to approve it (Approve on
   its column, or `op: "approve"` with `stage` when they approve in chat). Open points don't
   block approval: that's the user's call. Never approve a stage yourself. Then draft the next.
   When they approve on the board, a chat message tells you ("Approved Requirements. Go ahead
   with the API."; after the last stage, "… go ahead and draft the flows"): `read`, draft
   what it names, and say in one short chat message what you drafted and what is open. The
   stage shows you working until you have written it or replied in the chat.
4. **Changes to an approved stage.** When the user asks to rework one, `op: "reopen"` it (or
   they press Reopen) and `write` the change. Stages built on it show `review`: check them,
   update them if needed and ask the user to approve them again.

## Then flows

When every core stage is approved, read `codeflow_guide("planning")` (and `new-project` for an
empty repo) and draft the flows from the discovery: every `must` requirement and every
endpoint should be covered by a flow, using the entities and components of the design. `read`
also returns `auto`:
- **auto off** (default): the user reviews the flows on the canvas as usual.
- **auto on**: after your self-review with a clean `check`, set the flows `approved` yourself,
  scaffold (new project) and implement without waiting, keeping statuses current. Stop and ask
  only for something the discovery doesn't settle, a failure you can't fix, or a sub-agent
  model (always the user's choice). Stage approvals are always the user's.
Turn auto mode on or off with `codeflow_project({ auto })` only when the user asks.

## Shape for `op: "write"` (send only the parts you change; ids optional on new items)

```
{ title?, goal, actors: [{ id?, name, desc?, kind?: person|system }],
  requirements: [{ id?, kind?: functional|non-functional, text, priority?: must|should|could, latencyMs? }],
  nfr: { scale?: { users?, activeShare?, requestsPerUser?, peakFactor? }, readWrite?, durability?: { critical?: [string], lossy?: [string] },
         availability?, cost?, storage?: { retention?, recordsPerUser?, files?, fileMBPerUser? }, security?: [{ id?, text, status?, note? }] },
  constraints: [{ id?, text }], outOfScope: [{ id?, text }],
  assumptions: [{ id?, text, status?: open|confirmed|rejected, note? }],
  questions: [{ id?, text, why?, options?: [string], answer?, stage? }],
  apis: [{ id?, method: GET|POST|PUT|PATCH|DELETE, path, summary, serves: [requirementId], auth?, request?, response? }],
  entities: [{ id?, name, desc?, store?, durability?: critical|lossy, fields: [{ name, type, key?: pk|fk, ref? }] }],
  relations: [{ from, to, kind: 1-1|1-n|n-n, label? }],
  diagrams: [{ id?, kind: architecture|context|overall|data|journey, style?: flow|swimlane|sequence, title?, lanes?: [string],
               actor? (journey), covers?: [requirementId] (overall),
               nodes: [{ id, label, type?: actor|system|process|store|queue|cache|external|decision|start|end, desc?, lane? }],
               edges: [{ from, to, label?, reply? }] }],
  decisions: [{ id?, title, choice, options?: [string], why, drivenBy?: [string] }],
  risks: [{ id?, component, failure, mitigation, impact?: high|medium|low }],
  screens: [{ id?, name, purpose, calls: [apiId], mockup, elements?: [string] }], mockupCss }
```
