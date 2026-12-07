import { answerQuestion, briefReadiness, decideAssumption, mergeBrief, normalizeBrief, validateBrief } from '../../domain/brief/model.js'

const load = ({ repo }) => normalizeBrief(repo.readDoc('brief', {}))

// What Claude does next, from the brief's state and the project's auto mode.
function next(brief, ready, auto) {
  if (ready.approved) return `Brief approved. Read codeflow_guide("planning") and draft the flows from it.${auto ? ' Auto mode is on: after the self-review, approve the flows yourself and go on to scaffold and implement without waiting for a review.' : ' Then wait for the user to review them on the canvas.'}`
  if (ready.missing.length) return `Fill the gaps (${ready.missing.join(', ')}) with op write, or ask about them as questions.`
  if (ready.openQuestions.length || ready.openAssumptions.length) return 'Ask the user the open questions in chat (they can also answer on the canvas) and record chat answers with op answer / assume. Do not draft flows yet.'
  return 'Everything is settled. Ask the user to approve the brief (Approve on the canvas, or say so in chat → op approve).'
}

const report = (ctx, brief) => {
  const ready = briefReadiness(brief)
  const auto = !!ctx.repo.readProject().auto
  return { status: brief.status, ...ready, problems: validateBrief(brief), auto, next: next(brief, ready, auto) }
}

// The brief and what it still needs.
export function readBrief(ctx) {
  const brief = load(ctx)
  return { brief, ...report(ctx, brief) }
}

// Replace the brief (Claude's draft). Keeps the user's answers and assumption decisions.
export function writeBrief(ctx, incoming) {
  const brief = mergeBrief(load(ctx), incoming)
  ctx.repo.writeDoc('brief', brief)
  return { ok: true, ...report(ctx, brief) }
}

// Record answers the user gave in chat.
export function answerBrief(ctx, { questionId, answer }) {
  if (!answer?.trim()) throw new Error('answer needs text')
  const brief = load(ctx)
  answerQuestion(brief, questionId, answer)
  ctx.repo.writeDoc('brief', brief)
  return { ok: true, ...report(ctx, brief) }
}

export function decideBriefAssumption(ctx, { assumptionId, status, note }) {
  const brief = load(ctx)
  decideAssumption(brief, assumptionId, status, note)
  ctx.repo.writeDoc('brief', brief)
  return { ok: true, ...report(ctx, brief) }
}

// The user approved in chat. Open points are reported, not blocking: it is the user's call.
export function approveBrief(ctx) {
  const brief = load(ctx)
  brief.status = 'approved'
  ctx.repo.writeDoc('brief', brief)
  return { ok: true, ...report(ctx, brief) }
}

// Bring the Discovery view (the brief) to the front on the canvas (it is always in the activity bar).
export function revealBrief(ctx) {
  const brief = load(ctx)
  brief.visible = true
  ctx.repo.writeDoc('brief', brief)
  return { ok: true }
}
