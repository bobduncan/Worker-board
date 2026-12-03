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
 * `{ ended, whole, tests, cases, late, unsure, marks, hooks, fileFailed, elsewhere }`.
 * - `ended`: the run ended by itself (its summary line is there, the last thing node --test says); a stalled, stopped or killed run did not.
 * - `whole`: F132: these are all the lines of one run: one summary, after every failure, each line can be read, and each failure and the summary
 *   have the same name of their run. Only then do they say what kind its failures are. Lines of before F132 have no such name.
 * - `tests`: how many tests it ran, by that summary (null without one).
 * - `cases`: the cases that failed, each as its full name: the names of the groups around it, then its own (`['group', 'case']`). One
 *   that failed twice under the same full name is there twice.
 * - `late`, `marks`, `unsure`: for each of `cases`, in the same order, what it says of the code, always one of the three (src/failureMark.mjs): node itself
 *   timed it out or cancelled it (true); or it is sure what failed, `{ place, same }`; or nobody can tell, why not. Else false and null.
 *   A line that has no kind, or only half a mark, is `unreadable`.
 * - `hooks`: for each of `cases` which hook failed ("before"), when node says so, else null.
 * - `fileFailed`: a file itself failed, outside any case (it could not be loaded, its process ended early, it had an error after its tests, or it
 *   sent no test).
 * - `elsewhere`: for a run of the test file `file` alone: something failed in another file too. node gives a case the file that calls
 *   test(), so one that a helper defines has the helper's. The path is matched by its end ("/" or "\"), so a repository path finds
 *   the reporter's whole path. Without `file` always false.
 * PURE.
 */
export function readRun(text, file = null) {
  const run = { ended: false, whole: true, tests: null, cases: [], late: [], unsure: [], marks: [], hooks: [], fileFailed: false, elsewhere: false }
  const names = new Set()
  const path = one => String(one).replace(/\\/g, '/').toLowerCase()
  const wanted = file === null ? null : path(file).replace(/^\.?\//, '')
  for (const line of String(text ?? '').split('\n')) {
    if (line.trim() === '') continue
    let one = null
    try {
      one = JSON.parse(line)
    } catch {
      // a line that a stop cut off, or that is none of the reporter's: the run is not whole
    }
    if (typeof one?.at !== 'string') run.whole = false
    if (one?.at === 'summary' || one?.at === 'fail') {
      if (run.ended) run.whole = false
      names.add(one.run)
    }
    if (one?.at === 'summary') {
      run.ended = true
      run.tests = Number.isInteger(one.tests) ? one.tests : null
    }
    if (one?.at !== 'fail') continue
    if (wanted !== null && path(one.file) !== wanted && !path(one.file).endsWith(`/${wanted}`)) run.elsewhere = true
    if (Array.isArray(one.case)) {
      run.cases.push(one.case.map(String))
      // One of the three: late, sure (a whole mark and nothing else), or unsure. A line that does not say is one that nobody can read.
      const late = one.late === true
      const { place, same } = one
      const sure = !late && one.unsure === undefined && typeof place === 'string' && /^(?:[^<>\n]+:)?\d+:\d+(?: < (?:[^<>\n]+:)?\d+:\d+)*$/.test(place) && typeof same === 'string' && /^[0-9a-f]{64}$/.test(same)
      run.late.push(late)
      run.marks.push(sure ? { place, same } : null)
      run.unsure.push(late || sure ? null : typeof one.unsure === 'string' ? one.unsure : 'unreadable')
      run.hooks.push(typeof one.hook === 'string' ? one.hook : null)
    } else run.fileFailed = true
  }
  const [name] = names
  if (!run.ended || names.size !== 1 || typeof name !== 'string' || name === '') run.whole = false
  return run
}
