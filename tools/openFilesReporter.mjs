// F39 (2026-11-21): a second reporter of node --test (tools/test.mjs gives it a file of its own): one JSON line per test file and per
// test as it is taken up (`dequeue`) and as it ends (`complete`), so the stall watchdog can name the files still open when a run
// hangs (on 2026-11-21 taskWindowPage.test.mjs hung inside a test for an hour and nothing said which file it was).
// 2026-11-30: and a `fail` line per failed case, with its full name (the groups around it too, which the log's list of failures leaves
// out; F132: `late` when node itself timed it out or cancelled it, else `place` and `same` when it is sure what failed, or `unsure` with why not,
// src/failureMark.mjs; and `hook`, which hook failed), or per file that failed outside any case (`case` null), and one `summary` line when the run ends (src/testEvents.mjs reads
// them). F132: each of these two kinds of line has the name of its run (`run`), so lines of two runs are never taken for one. A group or parent that failed only for a case in it is none, and neither is a todo. node --test gives these in the order of
// the files, so a file's may come after its `end` line (they wait for the files before it), and a stopped run may lack some.
// 2026-12-01 (the core review of the comparison with main): once a case has failed, node sends no failure of the file itself, so this
// tells three more as one. An error after its test or after all tests is only a diagnostic. A process that ended by a signal or with a
// code other than 1 has that in its end. And one that ended early in any other way (on Windows a kill and process.exit(1) have the code
// of a failed test, and process.exit(0) none) began tests, but sent no summary of its own. That last one shows only when the whole run
// ends: node may hold back what a file sent. F117: such a line has `why` (`late`, `end`, `early`), which a failure node told itself has not.
// A file that sent no test of its own has one too (`none`): node calls it green, also when its process ended before it sent anything.
// Not in a run that can leave cases out (leavesCasesOut): there such a file says nothing. And only for a file that node would call green:
// when a group's hook or body fails, node never puts its cases in the queue, but it does tell that failure.
import { randomBytes } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { basename, resolve } from 'node:path'

import { failureMark } from '../src/failureMark.mjs'
import { failureKind } from '../src/landing.mjs'

/** Which hook failed ("before", "afterEach" ...), or undefined: node's own words, only of its own type of failure. */
const hookOf = ({ failureType, message } = {}) => (failureType === 'hookFailed' ? /^failed running (\w+) hook$/.exec(String(message))?.[1] : undefined)

/** node's words (its internal/test_runner/harness) for an error after its test, or after all of them. */
const LATE_ERROR = /\bgenerated asynchronous activity after the test ended\. This activity created the error /
/** Whether a file's end says that its process ended by a signal, or with a code other than that of a failed test. */
const endedBadly = ({ exitCode, signal } = {}) => typeof signal === 'string' || (Number.isInteger(exitCode) && exitCode !== 1)

/** node's options that can leave cases out of a run (24.19.0). --test-shard is none: it leaves out whole files, and those never start. */
const LEAVES_CASES_OUT = ['--test-name-pattern', '--test-skip-pattern', '--test-only', '--experimental-test-tag-filter']
/**
 * F117: whether a run with these words on node's command line can leave cases out. The one rule for that. Only the command line counts: a
 * filter in NODE_OPTIONS could make a go-live green with hardly any test, so there a file that sends none is named. PURE.
 */
export const leavesCasesOut = words => words.some(word => LEAVES_CASES_OUT.includes(word.split('=')[0].replaceAll('_', '-')))

/** The reporter as node --test loads it: without a list of the run's files. */
export default async function * openFilesReporter(source) {
  yield * reporting(source, null)
}

/**
 * F129: the reporter for a run that knows its files (tools/orderedRun.mjs gives it the list): when the run ends, a listed file that node never
 * mentioned is `none`, so a file that never started is named and red like one that sent no test, never green by being left out.
 */
export const listedReporter = (listed) => async function * listedFilesReporter(source) {
  yield * reporting(source, listed)
}

async function * reporting(source, listed) {
  const run = randomBytes(6).toString('hex')
  const all = !leavesCasesOut(process.execArgv)
  // Per file, the names of the tests and groups around the next one, by how deep they are.
  const around = new Map()
  // One key per file: its real path. node gives a file by the path it was started with, and its tests by the real one, so in a folder that
  // is reached through a link they differ.
  const keys = new Map()
  const keyOf = (file) => {
    if (!keys.has(file)) {
      let key = file
      try {
        key = realpathSync.native(file)
      } catch {
        // not there (any more): the path as it was given
      }
      keys.set(file, key)
    }
    return keys.get(file)
  }
  // The test files by their key, each with the path that node gave it. And by that key, the files in which a test or group began, a test was
  // put in the queue, or one failed (not todo), that sent their own summary, and that a line already says failed themselves.
  const files = new Map()
  const [began, tested, failed, summed, told] = [new Set(), new Set(), new Set(), new Set(), new Set()]
  function * ownFailure(key, file, why = undefined) {
    if (told.has(key)) return
    told.add(key)
    yield `${JSON.stringify({ at: 'fail', run, file: files.get(key) ?? file, case: null, why })}\n`
  }
  for await (const { type, data } of source) {
    const file = typeof data?.file === 'string' ? data.file : null
    // The whole run's summary has no file (each file has one of its own too).
    if (type === 'test:summary' && file === null) {
      for (const [one, path] of files) {
        if (began.has(one) && !summed.has(one)) yield * ownFailure(one, path, 'early')
        else if (all && !tested.has(one) && !failed.has(one)) yield * ownFailure(one, path, 'none')
      }
      for (const one of listed ?? []) {
        const path = resolve(one)
        if (!files.has(keyOf(path))) yield * ownFailure(keyOf(path), path, 'none')
      }
    }
    if (type === 'test:summary' && file === null) yield `${JSON.stringify({ at: 'summary', run, tests: data?.counts?.tests ?? null })}\n`
    // node gives a test no file when it finds no caller of test() (one that node itself calls, or made by eval). Nobody can tell whose its failure
    // is, so it is one outside any case: the run is not compared.
    if (file === null && type === 'test:fail' && data.todo === undefined && data.details?.error?.failureType !== 'subtestsFailed') yield `${JSON.stringify({ at: 'fail', run, file, case: null })}\n`
    if (file === null) continue
    // The file itself is the item at nesting 0 that carries the file's own name (the bare name, or the whole path it was given by).
    const isFile = data.nesting === 0 && basename(String(data.name)) === basename(file)
    const key = keyOf(file)
    if (isFile && !files.has(key)) files.set(key, file)
    if (type === 'test:summary') summed.add(key)
    // As it is put in node's queue or taken up: node sends a test's start only with its result, which an early end may cut off.
    if ((type === 'test:enqueue' || type === 'test:dequeue') && !isFile) began.add(key)
    // Also one that is skipped or todo. A group is none: an empty one has no tests, and a skipped one's are never seen. Never by
    // test:dequeue: for one that had to wait its `type` is that of what it is in (node 24.19.0), so a second group says "test".
    if (type === 'test:enqueue' && !isFile && data.type === 'test') tested.add(key)
    if (type === 'test:fail' && !isFile && data.todo === undefined) failed.add(key)
    if (type === 'test:diagnostic' && data.nesting === 0 && LATE_ERROR.test(String(data.message))) yield * ownFailure(key, file, 'late')
    if (isFile && type === 'test:complete' && endedBadly(data.details?.error)) yield * ownFailure(key, file, 'end')
    if (type === 'test:start') around.set(file, [...(around.get(file) ?? []).slice(0, data.nesting), String(data.name)])
    if (type === 'test:fail' && data.todo === undefined && data.details?.error?.failureType !== 'subtestsFailed') {
      if (isFile) yield * ownFailure(key, file)
      else {
        const hook = hookOf(data.details?.error)
        yield `${JSON.stringify({ at: 'fail', run, file, case: [...(around.get(file) ?? []).slice(0, data.nesting), String(data.name)], ...failureMark(data), hook })}\n`
      }
    }
    if (type !== 'test:dequeue' && type !== 'test:complete') continue
    // The end of a test that node timed out or cancelled is `late`: it did not get done, so it is no progress of the run
    // (src/testEvents.mjs endings; a hang ends there too, and with a timer left its file stays open).
    const late = type === 'test:complete' && failureKind({ failureType: data.details?.error?.failureType }) === 'late'
    // P4 (keep the tests fast): a file's end carries how long the file took (its run as a whole), for the log's list of file times.
    const ms = isFile && type === 'test:complete' ? Number(data.details?.duration_ms) : NaN
    yield `${JSON.stringify({ at: type === 'test:dequeue' ? 'start' : 'end', file, test: isFile ? null : String(data.name).slice(0, 120), ...(Number.isFinite(ms) ? { ms } : {}), ...(late ? { late } : {}) })}\n`
  }
}
