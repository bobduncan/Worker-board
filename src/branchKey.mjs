// B1670 (chat 1's review): one rule for comparing a branch name: trimmed and lower-case; empty, "none" and "-" name no branch (null).
// Used where a step's Branch is matched with a landings line's branch (src/work/holderTimers.mjs, src/goliveDaily.mjs, src/redStep.mjs).

/** The key of a branch name, or null when it names none. PURE. */
export function branchKey(value) {
  const branch = String(value ?? '').trim().toLowerCase()
  return branch === '' || branch === 'none' || branch === '-' ? null : branch
}
