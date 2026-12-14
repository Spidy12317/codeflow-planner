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
2. **Requirements** (in the pieces of "Drafting a stage card by card" below, not one big `write`):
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
     - `storage`: `retention` (`30 days` | `1 year` | `7 years` | `forever`), `recordsPerUser`
       (records each user creates a month), `files` (`none` | `some` | `heavy`),
       `fileMBPerUser` (MB of files per user a month, when it stores files). Storage is worked
       out once the data model exists.
     - `security`: three lines the user confirms or rejects: who signs in and how, what data
       is sensitive, whether it is regulated (GDPR, HIPAA, PCI…). Each `{ text, status: "open" }`.
     - `custom`: your own tiles. Whenever you spot a non-functional concern the fixed tiles
       don't cover and that would change the design (offline use, real-time updates, data
       residency, accessibility, i18n, audit logging, third-party rate limits…), add one,
       **at any stage** (also while drafting the API, data model or design). Each
       `{ title` (short), `ask` (the question), `why` (what it changes in the design),
       `options` (2–4 choices when it is a choice; omit for free text), `answer` (your
       suggestion), `status: "open" }`. Only real ones for this project: no generic padding.
       Send only the new or changed tiles (keep `id` on updates); tiles you leave out stay.
       The user confirms, changes or rejects ("not relevant") each; open ones block approval
       like the fixed tiles. Adding one reopens Requirements (later stages stay, flagged for
       review): tell the user what you added and why. Reference its `id` in `drivenBy`.
   - `constraints` and `outOfScope`: what limits the design and what it won't do.
   - `assumptions`: other gaps you filled (stack, hosting…), as claims to confirm or reject.
   - `appDecisions`: the decision log of **what the app does or is capable of** (not the
     technical choices of the High-level design `decisions`): "short codes are base62, 7
     characters", "links expire after 30 days", "anonymous users can create links", "the
     frontend is a React SPA". `{ title, choice, why?, stage }` (`stage` = the stage it
     concerns). Every question the user answers lands here by itself, confirmed, with its
     stage and question id; changing or clearing the answer updates or removes it, so don't
     copy answers in. Add your own here for every default you pick while drafting (any stage):
     they arrive open, and the user confirms (✓) or rejects (✕) each on the board; open ones
     block Requirements like assumptions. Use `assumptions` for claims about the world,
     `appDecisions` for what the app will do. `drivenBy` in a design decision may name one.
   - `questions`: only what you can't sensibly assume and that changes the design, each with
     `why` and 2–4 `options` when it's a choice. At most ~6 per stage. **Set `stage` to the
     stage the question concerns** (an endpoint question is `api`, a table question `data`,
     a hosting question `design`): it shows in that stage's column and blocks that stage's
     approval, not Requirements'. Without `stage` it belongs to Requirements.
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
     - one `architecture` diagram: the **infrastructure view**, the deployable pieces and
       managed services with their technology, where they run and how they connect, starting
       at the clients (no person actors; see Diagrams). Sized from the estimates
       (req/s, latency, availability). If the design has no gateway / load balancer, WAF
       or CDN, say why in a `decisions` entry. The logical "how a request moves" view belongs
       in the `overall` flows.
     - a `journey` for **every person-actor**, one per goal they have (an actor usually has
       several: "Shorten a link", "See click counts"). Set `actor` (its id or name). It is the
       person's steps toward the goal and what they see, not the system's internals.
     - a system flow (`overall`) for **every must-have feature**: the system's steps for it
       (checks, decisions, stores touched), with `covers` listing the requirement ids it
       handles. Not just the most important path: creating, changing and deleting count too.
     - `context` and `data` when they help.
     `read` lists the journeys and system flows still missing.
   - `decisions`: each major choice (`title`, `choice`, the `options` weighed, `why`,
     `drivenBy`: the requirement ids, NFR keys or custom tile ids behind it, e.g. "scale", "availability").
   - `risks`: per key component, `failure` (what happens when it fails), `mitigation`,
     `impact` high | medium | low.
6. **Screens**, only after the user asks. On the board they choose the order with the request;
   when they ask in chat, ask them first: "Build the backend alongside the screens once you
   start implementation, or settle the screens first and then build?" and "Who drafts them: sub-agents on
   Haiku reviewed by Sonnet, sub-agents on Sonnet reviewed by Opus, or you?" Then
   `op: "screens"` with their `order` and `drafters` (`low`, `medium` or `self`):
   - `backend-first`: draft the screens now, but implement nothing until the user presses
     **Start implementation** on the sidebar; from then build the backend (flows, scaffold,
     code as usual) while the screens are settled, and the web pages only once the screens
     are approved.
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

- `architecture`: the infrastructure, one node per deployable unit or managed service, each
  with `tech` (name and major version: "PostgreSQL 16", "Redis 7", "FastAPI (uvicorn)",
  "Nginx"). Kinds: `client` (browser, API client, partner system; `mobile` for a phone app),
  `gateway` (gateway, reverse proxy, load balancer), `waf`, `cdn`, `service` (an app server or
  service), `worker` (background job, scheduler, consumer), `database`, `cache`, `queue`,
  `storage` (object storage), `volume` (a persistent disk, with an arrow from what mounts it),
  `external` (third-party service).
  - It starts at the clients: **no `actor` nodes**. Who uses a client goes in its `usedBy`
    (actor names or ids: `["Visitor", "Link owner"]`), shown on the client.
  - `groups` draw the deployment boundaries: `{ id, label, kind: network|host|container|
    cluster|cloud, tech?, parent? }`, and a node sits in one with `group`. Draw what really
    runs where: the compose project, VPC or cluster (`network`/`cloud`/`cluster`), each
    container inside it (`parent`), the service in its container and an in-process worker
    (scheduler, background task) in the **same** container group as its service.
  - Label each arrow with the protocol and host:port when known, short: "HTTP :8000",
    "SQL postgres:5432", "RESP redis:6379", "HTTPS · Bearer JWT", "mount".
  - **Keep it spacious and uncluttered**: node names short (≤3 words), `tech` lines brief
    ("PostgreSQL 16", not a sentence), arrow labels a few characters. Prefer fewer, clearer
    arrows: skip the obvious ones (every service to the logs) and draw what carries the design.
    Group with boundaries instead of crowding; split a very big system into a second diagram.
  The board lays it out by itself: clients on top, then the edge, the services, the data
  stores and volumes; externals to the side. `read` reports non-client nodes without `tech`,
  clients with no arrow, actor nodes, `usedBy` naming an unknown actor, unknown groups and
  group loops, and an architecture drawn only with `process`/`system` nodes.
- `context`: the system as one `system` node with `actor` and `external` nodes around it.
- `overall` (a system flow): one feature from the request to the outcome (`start`,
  `process`, `decision`, `end`), ~6–12 nodes; `covers` = the requirement ids it handles.
- `data`: where data comes from, which `process` changes it and which `store` keeps it.
- `journey`: one actor and one goal, `actor` → steps → outcome; title it with the goal and
  set `actor`.
- **Plain words**: labels say what happens or what something is, in everyday words ("Save the
  booking", "Booking store"). No file, function, class, table or variable names, no paths;
  put those in the node's `desc` (shown on hover). Known product names are fine ("Postgres",
  "Stripe"). `architecture` nodes are the exception: they name their technology and versions
  (in `tech`) and their arrows name protocols and ports. `read` / `write` report labels that read like code as problems; fix them.
- `style`: `swimlane` when work passes between two or more parties (every node gets `lane`),
  `sequence` when the point is the order of calls between services (edges in time order,
  `reply: true` for returns, ~12 messages), `flow` (default) otherwise. Context, data and
  architecture diagrams use `flow`.

## Drafting a stage card by card

Drafting a whole stage takes a while, and the user is waiting. So draft it in several small
`write` calls, in the board's reading order, each with `partial: true`: every card appears as
soon as it is written, and the user can read and answer the early ones while you draft the
rest. Don't think the whole stage through first and then send it.

- **Start**: the first write carries `drafting: "<stage>"` (`requirements`, `api`, `data`,
  `design`). The stage's column then shows "Drafting…" placeholders for the cards not written
  yet. (`op: "drafting"` with `drafting: "<stage>"` marks the start without writing.) After an
  approval on the board the stage is already marked; still send `drafting` on the first write.
- **End**: the last write carries `drafting: "done"` (or `op: "drafting"`, `drafting: "done"`).
  The marks lapse by themselves after a few quiet minutes, or when you reply in the chat, but
  end it yourself. Don't leave a gap of more than a couple of minutes between writes.
- **`partial: true`** merges each list by id instead of replacing it: an item sent replaces the
  one with its id, a new one is added, everything written before stays. So send only the new
  cards, never the earlier ones again. An open question or assumption you don't resend is **not**
  withdrawn. (A write without `partial` replaces whole lists as before; use it to rework a stage
  and withdraw things.) Give new items an `id` you can reuse (`serves`, `calls`, `drivenBy`,
  relations and node ids refer to ids), and keep the id of anything you rewrite.
- **Order and size**, one write each:
  - **Requirements**: (1) `title` + `goal` + `actors`; (2) `requirements` (functional);
    (3) `nfr`: the built-in tiles, then any `custom` ones; (4) `constraints` + `outOfScope`;
    (5) `assumptions` + `appDecisions`; (6) `questions`.
  - **API**: the endpoints grouped by feature, a few per write (3–5).
  - **Data model**: the entities, a few per write, then the `relations`.
  - **High-level design**: the `architecture` diagram first; then each system flow and user
    journey as its own write (`diagrams` with that one diagram); then `decisions`; then `risks`.
  - **Screens**: already one at a time: `op: "screen"` per screen (see Screens).
- A write that changes a stage still takes its approval away, as always. Your own writes never
  reach the user as "I answered on the board" messages, and answers and confirmations the user
  gives on the cards already written are kept by every later write.
- Changing a few things later (folding in answers, a correction) is a normal `write` of just
  those items; add `partial: true` when you resend a few items of a list and want the rest kept.

## Settling a stage

1. **Ask in the chat too.** Tell the user the stage is drafted and put what is open to them in
   one numbered message, in the canvas chat when they wrote from there (otherwise in the
   terminal). They can answer there or on the board. Record answers given in a message:
   questions with `op: "answer"` (`questionId`, `answer`), assumption and security decisions
   with `op: "assume"` (`assumptionId`, `status`, `note?`; also confirms or rejects one of your `appDecisions`), non-functional answers with
   `op: "nfr"` (`key`, `value`: for `scale`, `storage`, `durability` an object of the fields
   given; for `latency` `{ requirementId: ms }`; for a custom tile, its `id` as `key` and the
   answer as text; otherwise the value). A custom tile the user calls not relevant is
   `op: "assume"` with its `id` and `status: "rejected"`. Answers given on
   the board reach you on their own: a few seconds after the user's last edit, one chat message
   lists them ("I answered on the board: • Q q1 '…' → '…' • …"). See step 5.
2. **Fold answers in.** Answers and rejected assumptions (their `note` says what's true
   instead) change the stage: `write` the affected parts again. Confirmed non-functional
   answers are the user's; `write` keeps them.
   **Keep ids on updates**: the user may move frames and boxes on the board, and their places
   are saved by id. Keep the `id` of everything that still exists; new items get new ids.
   **Send only what changes**: `write` replaces only the parts you send (a list sent without
   `partial` replaces that whole list; with `partial: true` it is merged by id) (`apis`, `entities`…),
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
   what it names card by card (see above), and say in one short chat message what you drafted
   and what is open. The stage shows you working (with placeholders for the cards still to
   come) until you end it with `drafting: "done"`, reply in the chat, or stop for a few minutes.
4. **Changes to an approved stage.** When the user asks to rework one, `op: "reopen"` it (or
   they press Reopen) and `write` the change. Stages built on it show `review`: check them,
   update them if needed and ask the user to approve them again.

5. **Board answers.** When a chat message starts "I answered on the board:", the user answered
   a question, confirmed or rejected an assumption, security line or custom tile, or set a
   non-functional tile (ids are in the message). Their answer counts as the request to rework.
   `read`, then fold each one in and `write` what it changes: in its own stage and in every
   later stage it affects (endpoints and fields, entities and stores, the architecture diagram,
   decisions, risks with updated `drivenBy`). Stages that change lose approval; if that is an
   approved stage, `reopen` it yourself first. Approved later stages it touches get checked and
   updated and show `review`. Never approve anything yourself. Reply in ONE short canvas chat
   message: what changed per stage and what needs re-approval; if an answer changes nothing,
   say so in one line. An answer that conflicts with an approved decision or another answer
   goes in the reply as a question, not a silent pick. A rejection with a correction also
   arrives in its own thread (step 2 above): answer that there and don't repeat it. When flows
   already exist, say in the reply which ones are affected and offer to redraft them; don't
   redraft unasked. Your own `write`, `answer`, `assume` and `nfr` calls never send this message.

## Then flows

The user may also start this with the sidebar's **Start implementation** button, which arrives as a chat message ("Discovery is done. Start implementation: …"); follow the same steps (if flows already exist, check them rather than redraft).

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

Besides `discovery` (below), `write` takes `partial?: boolean` (merge each list by id instead
of replacing it; keeps drafting going) and `drafting?: "requirements" | "api" | "data" |
"design" | "flows" | "done"` (start drafting that stage, or end it).

```
{ title?, goal, actors: [{ id?, name, desc?, kind?: person|system }],
  requirements: [{ id?, kind?: functional|non-functional, text, priority?: must|should|could, latencyMs? }],
  nfr: { scale?: { users?, activeShare?, requestsPerUser?, peakFactor? }, readWrite?, durability?: { critical?: [string], lossy?: [string] },
         availability?, storage?: { retention?, recordsPerUser?, files?, fileMBPerUser? }, security?: [{ id?, text, status?, note? }],
         custom?: [{ id?, title, ask, why?, options?: [string], answer?, status?: open|confirmed|rejected }] },
  constraints: [{ id?, text }], outOfScope: [{ id?, text }],
  assumptions: [{ id?, text, status?: open|confirmed|rejected, note? }],
  appDecisions: [{ id?, title, choice, why?, stage?: requirements|api|data|design|screens, status?: open|confirmed|rejected }]  (what the app does; answered questions are added automatically),
  questions: [{ id?, text, why?, options?: [string], answer?, stage? (the stage it concerns; default requirements) }],
  apis: [{ id?, method: GET|POST|PUT|PATCH|DELETE, path, summary, serves: [requirementId], auth?, request?, response? }],
  entities: [{ id?, name, desc?, store?, durability?: critical|lossy, fields: [{ name, type, key?: pk|fk, ref? }] }],
  relations: [{ from, to, kind: 1-1|1-n|n-n, label? }],
  diagrams: [{ id?, kind: architecture|context|overall|data|journey, style?: flow|swimlane|sequence, title?, lanes?: [string],
               actor? (journey), covers?: [requirementId] (overall),
               nodes: [{ id, label, type?: actor|system|process|store|queue|cache|external|decision|start|end|client|mobile|gateway|waf|cdn|service|worker|database|storage|volume, tech? (architecture: "PostgreSQL 16"), desc?, lane?, group? (architecture: a group id), usedBy?: string|[string] (architecture clients: actor names or ids) }],
               edges: [{ from, to, label?, reply? }],
               groups?: [{ id, label, kind: network|host|container|cluster|cloud, tech?, parent?: groupId }] (architecture) }],
  decisions: [{ id?, title, choice, options?: [string], why, drivenBy?: [string] }],
  risks: [{ id?, component, failure, mitigation, impact?: high|medium|low }],
  screens: [{ id?, name, purpose, calls: [apiId], mockup, elements?: [string] }], mockupCss }
```
