import { CORE_STAGES, STAGE_LABEL, holdsImplementation, stageState } from './stages.js'

// The sidebar's "Start implementation" button: when it is enabled, what it says is left, and
// the chat message it sends to Claude.

const list = (xs) => (xs.length < 2 ? xs[0] : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`)

// { ready, hint }: ready once every core stage is approved (and the screens too when the user
// chose screens first); otherwise the hint names what is left.
export function implementationGate(d) {
  const left = CORE_STAGES.filter((s) => stageState(d, s) !== 'approved').map((s) => STAGE_LABEL[s])
  if (left.length) return { ready: false, hint: `Approve ${list(left)} first` }
  if (holdsImplementation(d)) return { ready: false, hint: `Approve ${STAGE_LABEL.screens} first (you chose screens first)` }
  return { ready: true, hint: '' }
}

export const startMessage = (hasFlows) =>
  hasFlows
    ? 'Discovery is done. Start implementation: flows already exist, so check them against the discovery (every must requirement and endpoint covered) and fix the gaps instead of redrafting them, then follow the plan protocol: flows approved (by me, or by you in auto mode), scaffold if the project is new, then the execution plan.'
    : 'Discovery is done. Start implementation: draft the flows from the discovery, then follow the plan protocol (my approval of the flows, or yours in auto mode, then scaffold and the execution plan).'
