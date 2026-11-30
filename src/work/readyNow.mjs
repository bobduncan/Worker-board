// B1598 (X93): the ready list made from a store, in one place for the state's build (state.mjs, through reconcile.mjs) and the
// hand-over decided from the kept state (keptDecide.mjs, which reads the store anew but not the goal map nor the product plan). What
// the list needs beside the store's items is `inputs`, the plain facts the state keeps for it (`state.readyInputs`): the focus goal and
// the goals under it, the backup focus and its goals, the product plan's standards, the follow-up minutes and whether steps beyond
// the focus go out by themselves. The routing's holds are read from the items themselves (`routing` the settings' routing). PURE.

import { HAND_OUT_DEFAULTS, readyList } from './handOut.mjs'
import { routingHolds } from './routing/assignments.mjs'
import { standardHold } from './standardHold.mjs'

const MIN = 60_000

/** The follow-up time of the hand-out (`followUpMinutes` of the settings): 0 and up, the default where it is not a number. */
export const followUpMsOf = minutes => Math.max(0, Number.isFinite(minutes) ? minutes : HAND_OUT_DEFAULTS.followUpMinutes) * MIN

/** The facts the ready list takes beside the items, out of `inputs`; `list` the items as a list (the routing reads each). */
export function readyArgsOf(inputs, list, routing) {
  const standards = Array.isArray(inputs?.standards) ? inputs.standards : []
  return {
    focus: inputs?.focus ?? null,
    focusGoals: Array.isArray(inputs?.focusGoals) ? inputs.focusGoals : [],
    backup: inputs?.backup ?? null,
    backupGoals: Array.isArray(inputs?.backupGoals) ? inputs.backupGoals : [],
    standardHold: item => standardHold(item, standards),
    routingHeld: routingHolds(list, routing),
  }
}

/** The ready list (handOut.mjs `readyList`: `{ ready, held }`) of the store's `items` (a Map by id), as the state's build makes it. */
export function readyNow(items, inputs, { now, prefix = '', routing } = {}) {
  return readyList(items, { now, prefix, ...readyArgsOf(inputs, [...items.values()], routing), followUpMs: followUpMsOf(inputs?.followUpMinutes), beyondFocus: inputs?.beyondFocus === true })
}
