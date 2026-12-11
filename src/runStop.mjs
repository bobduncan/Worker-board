// What it means for a change when one of its go-live's test runs was stopped (one check, 2026-11-30): the run hung (no output for 15
// minutes) or ran into its time limit. A stop says "could not check: the PC was slow or a test hung", never "the change failed", unless
// all that still ran was the change's own (chat 1: "a hanging test of its own is its own fault"). Every time here is time awake.

import { asRepoPath } from './goliveFiles.mjs'

/**
 * A main run at its time limit hangs in the files still open only when no test and no test file ended for at least this long. Without
 * it a slow PC that still gets tests of the change's own files done would count as the change's fault: replayed with this limit, the
 * go-live of b1595 (2026-11-30, its landScriptFull took 1236 s) came close to that while its cases still ended. A hang in the main run
 * is mostly found here: the other files take about 6 of its 20 minutes, so 15 minutes without output come after the limit.
 */
export const OWN_QUIET_MS = 5 * 60 * 1000

/**
 * How long no test or test file has ended. Call what this gives at every look, with how many have ended so far (src/testEvents.mjs
 * endings) and the awake clock's time (src/awakeClock.mjs): it answers the milliseconds since it first saw that number. One that ended
 * between two looks counts from the later one, so the answer is at most one look too short, never too long.
 */
export function quietTime() {
  let ended = 0
  let since = 0
  return (count, awakeMs) => {
    if (count !== ended) {
      ended = count
      since = awakeMs
    }
    return awakeMs - since
  }
}

/**
 * What a stopped test run means for the change: `{ kind, why }`, `kind` is `own-gate` or `could-not-check`.
 * `main`: the run of all files, else a rerun alone. `by`: `stall` (no output for 15 minutes) or `limit` (its time was up; the reruns
 * share theirs, so the files before this one may have used it). `open`: the files still open, as repository paths (none when nothing
 * could be read, or for the mod's own check, which has no test files). `changed`: every path the change touches, null when nobody can
 * tell. `quietMs`: how long no test or file had ended by then (quietTime), null when nobody can tell.
 * It is `own-gate` only when there are open files, the change touches each of them, and the run hung: a stall, or the main run's limit
 * after OWN_QUIET_MS without a test or file that ended. `oldLook: 'read'` (tools/test.mjs lookAge, B1768): no time of the stop was
 * given and the last look was old when read, so `quietMs` is unknown; the words say so. PURE.
 */
export function stopKind({ main, by, open, changed, quietMs = null, oldLook = null }) {
  const same = one => asRepoPath(one).toLowerCase()
  const touched = new Set((Array.isArray(changed) ? changed : []).map(same))
  const named = open.length === 0 ? 'none named' : open.map(asRepoPath).join(', ')
  const own = open.length > 0 && open.every(one => touched.has(same(one)))
  const quiet = main === true && by === 'limit' && Number.isFinite(quietMs) && quietMs >= OWN_QUIET_MS
  const aged = main === true && by === 'limit' && oldLook === 'read' ? '; how old the last look was is measured when it was read, as no time of the stop was given' : ''
  if (!own || !(by === 'stall' || quiet)) return { kind: 'could-not-check', why: `could not check: the PC was slow or a test hung; files still open: ${named}${aged}` }
  const after = quiet ? `, and no test or test file had ended for ${Math.floor(quietMs / 60000)} minutes` : ''
  return { kind: 'own-gate', why: `a test of the change hung: the change touches every file still open (${named})${after}` }
}
