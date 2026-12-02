// What a test run did, from the lines of its own reporter (tools/openFilesReporter.mjs), never from the log (2026-11-30). The log's
// list of failures has no names of groups, and a line added to it would change what its other readers make of it.

/**
 * How many tests, groups and test files have got done so far, by the reporter's lines. node --test tells of each at once, also while it
 * holds back the output of the file, so a slow file that still gets its tests done counts as at work. A `late` end does not count: its
 * test ended only because its timeout or its parent cancelled it. PURE.
 */
export function endings(text) {
  let count = 0
  for (const line of String(text ?? '').split('\n')) {
    try {
      const one = JSON.parse(line)
      if (one?.at === 'end' && one.late !== true) count += 1
    } catch {
      // a line that is still being written, or that a stop cut off
    }
  }
  return count
}

/** F117: why a test file failed as a whole, in words (ownFailures). */
export const WHOLE_WHY = Object.freeze({
  late: 'an error after its test, or after all its tests',
  end: 'its process ended by a signal, or with another code than a failed test has',
  early: 'its process ended before its tests did (it sent no summary of its own)',
  none: 'it sent no test of its own (it has none, or only groups without any, or its process ended before it sent one)',
})

/**
 * F117: the test files that failed as a whole though node's own list of failures may not say so, from the reporter's lines: `[{ file, why }]`,
 * `why` `late` (an error after its test or after all of them), `end` (its process ended by a signal or with another code), `early` (before
 * its tests did) or `none` (it sent no test of its own). PURE.
 */
export function ownFailures(text) {
  const found = []
  for (const line of String(text ?? '').split('\n')) {
    try {
      const one = JSON.parse(line)
      if (one?.at === 'fail' && one.case === null && typeof one.why === 'string') found.push({ file: String(one.file), why: one.why })
    } catch {
      // a line that is still being written, or that a stop cut off
    }
  }
  return found
}

/**
 * B1752: the guard files that may run once more alone: a guard run (the reporter's lines `text`) that ended by itself with no failing case
 * anywhere, whose every failure is a test file that failed as a whole (ownFailures: its process ended badly, an error after its tests; or a file failure with no reason of its own, as code 1 gives), and
 * whose log names exactly those files (`named`, from src/landing.mjs gateVerdict's `files`). `[{ file, why }]` (`file` as the log names it,
 * with "/"; `why` in words, WHOLE_WHY); none when anything else failed, the run did not end, or the two lists differ. A failing case or a run cut off has no rerun (a file that could not be loaded is rerun once, and fails again): that is the one rule of land.ps1's guard stage. PURE.
 */
const CODE_WHY = 'its process ended with the code of a failed test after its tests, or it could not be loaded'
export function wholeOnly(text, named) {
  const path = one => String(one).replace(/\\/g, '/').replace(/^\.?\//, '')
  const run = readRun(text)
  // A file that failed as a whole with no reason of its own (its process ended with code 1, as a failed test's does, after its tests) is one too.
  const whole = [...ownFailures(text), ...String(text ?? '').split(String.fromCharCode(10)).flatMap(line => {
    try {
      const one = JSON.parse(line)
      return one?.at === 'fail' && one.case === null && typeof one.why !== 'string' ? [{ file: String(one.file), why: CODE_WHY }] : []
    } catch {
      return [] // a line that is still being written, or that a stop cut off
    }
  })]
  const wanted = [...new Set((named ?? []).map(path))]
  if (!run.ended || run.cases.length > 0 || whole.length === 0 || wanted.length === 0) return []
  const same = one => wanted.find(file => path(one).toLowerCase() === file.toLowerCase() || path(one).toLowerCase().endsWith(`/${file.toLowerCase()}`))
  const found = new Map()
  for (const one of whole) {
    const file = same(one.file)
    if (file === undefined) return []
    found.set(file, WHOLE_WHY[one.why] ?? one.why)
  }
  return found.size === wanted.length ? wanted.map(file => ({ file, why: found.get(file) })) : []
}

/**
 * What a run did, from its reporter's lines `text` (one JSON line each; a line cut off by a stop is passed over):
 * `{ ended, tests, cases, late, fileFailed, elsewhere }`.
 * - `ended`: the run ended by itself (its summary line is there, the last thing node --test says); a stalled, stopped or killed run did not.
 * - `tests`: how many tests it ran, by that summary (null without one).
 * - `cases`: the cases that failed, each as its full name: the names of the groups around it, then its own (`['group', 'case']`). One
 *   that failed twice under the same full name is there twice.
 * - `late`: for each of `cases`, in the same order, whether it only timed out or was cancelled.
 * - `fileFailed`: a file itself failed, outside any case (it could not be loaded, its process ended early, it had an error after its tests, or it
 *   sent no test).
 * - `elsewhere`: for a run of the test file `file` alone: something failed in another file too. node gives a case the file that calls
 *   test(), so one that a helper defines has the helper's. The path is matched by its end ("/" or "\"), so a repository path finds
 *   the reporter's whole path. Without `file` always false.
 * PURE.
 */
export function readRun(text, file = null) {
  const run = { ended: false, tests: null, cases: [], late: [], fileFailed: false, elsewhere: false }
  const path = one => String(one).replace(/\\/g, '/').toLowerCase()
  const wanted = file === null ? null : path(file).replace(/^\.?\//, '')
  for (const line of String(text ?? '').split('\n')) {
    let one
    try {
      one = JSON.parse(line)
    } catch {
      continue
    }
    if (one?.at === 'summary') {
      run.ended = true
      run.tests = Number.isInteger(one.tests) ? one.tests : null
    }
    if (one?.at !== 'fail') continue
    if (wanted !== null && path(one.file) !== wanted && !path(one.file).endsWith(`/${wanted}`)) run.elsewhere = true
    if (Array.isArray(one.case)) {
      run.cases.push(one.case.map(String))
      run.late.push(one.late === true)
    } else run.fileFailed = true
  }
  return run
}
