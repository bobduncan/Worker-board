// B1670 (chat 1's review): one rule for comparing a branch name: trimmed and lower-case; one that names no branch (null) by the one
// no-branch rule (B1833: src/work/noBranch.mjs). Used where a step's Branch is matched with a landings line's branch
// (src/work/holderTimers.mjs, src/goliveDaily.mjs, src/redStep.mjs).
import { isNoBranch } from './work/noBranch.mjs'

/** The key of a branch name, or null when it names none. PURE. */
export function branchKey(value) {
  // Any value is a name as its text (a number too, as before B1833); the one rule then says whether it names a branch.
  const text = String(value ?? '')
  return isNoBranch(text) ? null : text.trim().toLowerCase()
}
