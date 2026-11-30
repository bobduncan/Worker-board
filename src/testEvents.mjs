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

/**
 * What a run did to `file` (or, without one, to all its files), from its reporter's lines `text` (one JSON line each; a line cut off by
 * a stop is passed over): `{ ended, tests, cases, fileFailed }`.
 * - `ended`: the run ended by itself (its summary line is there, the last thing node --test says); a stalled, stopped or killed run did not.
 * - `tests`: how many tests it ran, by that summary (null without one; the whole run's, so it says something of `file` in a run of it alone).
 * - `cases`: the cases that failed, each as its full name: the names of the groups around it, then its own (`['group', 'case']`). One
 *   that failed twice under the same full name is there twice.
 * - `fileFailed`: the file itself failed, outside any case (it could not be loaded, or its process ended early).
 * `file` is matched by its path's end ("/" or "\"), so a repository path finds the reporter's whole path. PURE.
 */
export function readRun(text, file = null) {
  const run = { ended: false, tests: null, cases: [], fileFailed: false }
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
    if (wanted !== null && path(one.file) !== wanted && !path(one.file).endsWith(`/${wanted}`)) continue
    if (Array.isArray(one.case)) run.cases.push(one.case.map(String))
    else run.fileFailed = true
  }
  return run
}
