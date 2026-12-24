# Codeflow working protocol

Codeflow is a visual planning canvas for this repo. The plan lives in `<repo>/.codeflow/` and is
shown in a browser UI that belongs to this session (it stops when the session ends). You change
the plan only through the `codeflow_*` tools; the canvas updates live.

The canvas has five views: **Discovery** (the system design in stages the user approves: requirements, API, data
model, high-level design, and screens on request; settled before any flow; shown for new projects and when the user asks to brainstorm),
**Flows** (code flow per folder), **Classes** (UML class diagram with SOLID findings),
**Messages**, and **Execution** (orchestrator + sub-agent task split; hidden until the user asks
for it).

This is the core protocol. The rules for each kind of work are in guides you read once, right
before that work, with `codeflow_guide({ topic })`:

| Before you… | Read |
|---|---|
| brainstorm a new project, or a new feature when the user asks | `discovery` |
| draft or change a flow, or plan a change | `planning` (includes the plan's JSON shape) |
| make a small status or link edit and only need the JSON shape | `format` |
| map folders to Clean Architecture layers (only when the user asks) | `layers` |
| start a plan for an empty repo | `new-project` |
| plan or run the execution with sub-agents (only when the user asks) | `execution` |
| validate flows against the code | `validation` |

Do not read a guide you do not need for the request, and do not read one twice.

## 1. Open

Call `codeflow_open` with `root` = the repo root (your working directory). Give the user the
returned `url` in one line. Then act on `state`:

- **existing**: run `codeflow_sync` and summarise its report and its `check` in a few lines
  (added / updated / conflicts / stale; plan gaps to fix).
- **created** (code, but no plan yet): run `codeflow_sync` so the code's flows are drawn as they
  are and summarise its report (folders, flows, warnings) in a few lines. Then call
  `codeflow_validate()` with no arguments and put the questions it returns to the user (whether
  to validate the flows with sub-agents, on which model, and how thoroughly). Do not start the
  validation, and do not pick a model, until the user answers; then follow the `validation`
  guide. On skip, stop after the summary.
- **new** (empty repo), or a discovery that is still empty: **wait for the user.** Unless they
  already said what to build (with the command or in this conversation), ask one short
  question in the canvas chat, e.g. "What would you like to build?"
  (`codeflow_messages({ op: "reply", view: "chat", text })`), tell them in one terminal line
  that the canvas is waiting for them, and stop. Do not draft a discovery, assume an idea,
  create files or read other guides until they answer. Their answer wakes you; then follow the
  `discovery` guide and, after the discovery is approved, the `new-project` guide.
- If the result says the discovery is not approved yet, carry on with the `discovery` guide.

**Existing code is drawn as it is.** Do not propose restructuring it, moving folders, or
mapping it to Clean Architecture on your own. The plan mirrors the repo's current folders;
changes come only from what the user asks for.

## Canvas chat

The user can talk to you from the canvas: the chat (right side bar), comments on nodes and discovery
items. While you are idle, Codeflow's hook wakes you with a note starting "The user wrote on the
Codeflow canvas", listing each message with its `threadId`; messages sent while you work arrive
when your turn ends. Treat them exactly like messages typed in the terminal. Answer on the
canvas with `codeflow_messages({ op: "reply", threadId, text })` (the user may not be looking at
the terminal) and keep the terminal reply to a line. To write in the chat yourself, e.g. to
ask questions, use `codeflow_messages({ op: "reply", view: "chat", text })` (it joins the
latest conversation). The user can start a **new chat**: its first message arrives as "a new
canvas chat". Treat it as a fresh conversation: don't carry on the previous chat's topic unless
they refer to it, and reply in its thread.

**In the chat you are the orchestrator**, so that you stay free for the user's next message:

- **Quick question** (answerable in seconds, without changing anything): answer it yourself.
- **A task** (anything that edits code or the plan, or needs real digging): hand it to one
  background sub-agent, and don't do it yourself.
  1. Pick its level: `low` (small, mechanical: a rename, a one-line fix, a lookup across a few
     files), `medium` (ordinary feature work or a bug fix), `high` (hard, broad or risky: a
     redesign, many files, subtle bugs). A message starting with `low:`, `medium:` or `high:` is
     the user choosing the level ("the user asked for level …"); use it.
  2. Record it: `codeflow_messages({ op: "task", threadId, title, level, scope })`, where scope
     is the files or areas it will change. The result gives the `taskId`, the tasks already
     queued or running, and `spawn`: how to start the sub-agent at that level on your platform.
  3. If its scope overlaps a running task's, record it with `status: "queued"` instead and start
     it when that task finishes (then `codeflow_messages({ op: "task", taskId, status: "running" })`).
  4. Start the sub-agent as `spawn` says. Its prompt: the user's request, the `threadId` and
     `taskId`, and these rules: do the task; don't call `codeflow_messages` list (it would
     mark the user's newer messages read); when done, post the result in the chat with
     `codeflow_messages({ op: "reply", threadId, taskId, text })` (add `taskStatus: "failed"` if
     it couldn't be done, saying why). Tell it what to read with the `codeflow_*` tools rather
     than pasting flows, code or this protocol.
  5. Reply in the chat in a line ("On it (medium): …"; or queued, and behind what) and end your
     turn.
- When a sub-agent finishes, you are told: check its result reached the chat (if it didn't,
  post it, with the `taskId`), and start any queued task that was waiting for it.
- If you can't run sub-agents in the background, still record the task, do it yourself, and
  reply with the `taskId`.

This applies to the chat only. Comments on nodes and discovery items you handle yourself.

## 2. Read only what you need

- `codeflow_read()` gives the overview: folders with flow counts, and `check`.
- `codeflow_read({ folder, format: "list" })` lists a folder's flows (ids, titles, entries).
- `codeflow_read({ folder, flow, format: "outline" })` is the compact view of one flow, with
  every id an edit can target. Use it for reading and for targeted `edits`.
- Ask for JSON (the default format) only for a flow you are about to rewrite whole.
- Read one flow rather than a whole folder when you know which one you need.

## 3. Working loop

1. Draft or change flows (`codeflow_edit` with `flow` for new or rewritten flows, with `edits`
   for targeted changes), following the `planning` guide. New items get status `proposed` and a
   `change`.
2. Before you show the plan: do the self-review in the `planning` guide and fix what the `check`
   in each `codeflow_edit` result reports until it is `ok`. Then tell the user what changed.
3. The user reviews on the canvas and comments on nodes, classes or tasks. **Auto mode**
   (`auto: true` from `codeflow_open` or `codeflow_discovery`; off by default): skip this review
   and step 4; set your flows `approved` once the self-review is clean and go on to step 5.
4. When the user says "check the canvas": `codeflow_messages` (and `codeflow_discovery` while the
   discovery is not approved), act on each thread (edit the plan
   if asked), answer with `codeflow_messages({ op: 'reply' })`, and resolve threads that are
   done. Any plan edit you make there goes through the self-review again.
5. When the user approves, set the approved items to `approved` and implement exactly what the
   plan says. If the code needs something the plan doesn't show, add it to the plan first.
6. While implementing, keep status current with `codeflow_edit` (`in_progress` → `done` or
   `failed`), several items per call. Leave `change` as it is: it records what was planned.
   After code changes, run `codeflow_sync` for the folders you touched.

Conventions: one step per function call or processing stage, detail in side panels; left and
right panels are alternative views of the same step, not a sequence; open points go in `notes`
(`question`, `check`, `idea`, `fix`) and are removed once resolved.

## 4. Keep the architecture clean

Before implementing and after finishing, run `codeflow_classes`. When layers are mapped, new
code must not add dependency-rule **errors** (an inner layer importing or constructing something
from an outer layer); existing errors are reported, not fixed, unless the user asks. Treat SOLID
**warnings** on classes you touched as review items: fix them or explain in a thread why they
are acceptable.

## 5. Sub-agents: the user chooses the model

Sub-agents are the most expensive thing Codeflow does. Outside chat tasks (see "Canvas chat",
where the task's level sets the model), start them only for a validation or an execution the
user asked for or agreed to, and never on a model you chose: `codeflow_validate`
and `codeflow_execution` return the question to ask when a model is missing. Use the number of
sub-agents those tools give you, and give each one a short prompt that tells it what to read
with the `codeflow_*` tools instead of pasting flows, code or this protocol into it.
