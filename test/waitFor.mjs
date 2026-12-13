// B1905: the integration tests' wait for something that will happen, in place of a fixed wait: it ends as soon as the thing is
// there, and fails after the time the fixed wait took. It looks at once, then after 0.1 s, the gap doubling to at most 1 s.
// A wait that proves something does NOT happen stays fixed (a poll would pass at once): test/fixedWaits.test.mjs holds that rule.
// `waitFor` uses nothing but its own words, so a page script can carry it as text (test/pauseTruthPicture.mjs); the pass wait below is for tests of a board copy only.
import assert from 'node:assert/strict'

/** What `check` answers once it is truthy; throws `Not within N s: <what>` when it was not by `within` ms (one last look then). */
export async function waitFor(check, what, within) {
  const end = Date.now() + within
  for (let gap = 100; ; gap = Math.min(gap * 2, 1000)) {
    const isLast = Date.now() >= end
    const found = await check()
    if (found) return found
    if (isLast) throw new Error(`Not within ${within / 1000} s: ${what}`)
    await new Promise(done => setTimeout(done, Math.max(0, Math.min(gap, end - Date.now()))))
  }
}

// B1907: the wait for one whole pass of a loop of the board, in place of a fixed wait that is "a pass and a bit": a test that proves
// something does NOT happen (no word twice, nothing handed out) is only sure once a pass that would have done it has run AFTER the test
// acted. It needs the state's `loops.passes` (src/loops.mjs `passes`; the board copy's /api/state): `markPass` before the test acts,
// `waitForPass` after it. A run that began before the mark read the old data and never counts, also when runs overlap, and a run that
// failed never counts; the loop's pass interval is the board's own (a test copy shortens it by its env: WORKER_BOARD_TICK_MS for the
// look, a refresh of 5 s at the least for the reconcile pass), so a pass the board never makes ends in the timeout.

/** What the state `read()` says of each of the loops `loops` now: the mark to give `waitForPass`, taken BEFORE the test acts.
 * The counts are the board PROCESS's: the mark holds the process (`since`), and a wait that finds another process (a restart between) counts any ok run of it. */
export async function markPass(read, ...loops) {
  const state = await read()
  return loops.map(loop => ({ loop, started: state?.loops?.passes?.[loop]?.started ?? 0, since: state?.loops?.since ?? null }))
}

/** Ends once, for every marked loop, a run that began after the mark has ended ok; throws `Not within N s: ...` naming the loop and its last error. */
export async function waitForPass(read, marks, within) {
  for (const mark of marks) {
    let seen = null
    let from = mark.started
    try {
      await waitFor(async () => {
        const state = await read()
        seen = state?.loops?.passes?.[mark.loop] ?? null
        // A new process (a restart after the mark) began after the mark: every run it counts began after it.
        from = (state?.loops?.since ?? null) === mark.since ? mark.started : 0
        return seen !== null && seen.okRun > from
      }, `a run of the loop ${mark.loop} that began after the mark ended ok`, within)
    } catch (error) {
      // An assertion, so a mutant that breaks the pass (a state without it, a run never counted) is caught by it, not by a typing error.
      assert.fail(`${error.message} (runs begun ${seen?.started ?? 'none'}, at the mark ${from}; ended ${seen?.ended ?? 'none'}; last error: ${seen?.lastError ?? 'none'})`)
    }
  }
}

/** A reader of the /api/state of the board copy at `base` (http://127.0.0.1:<port>), for `markPass` and `waitForPass`; a new board process is a new reader. */
export function stateReader(base) {
  let token = null
  return async () => {
    token ??= /[0-9a-f]{64}/.exec(await fetch(`${base}/`).then(reply => reply.text()))?.[0]
    return fetch(`${base}/api/state`, { headers: { 'X-Board-Token': token } }).then(reply => reply.json())
  }
}
