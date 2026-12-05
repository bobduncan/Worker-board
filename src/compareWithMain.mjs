// A go-live is not refused for a test that also fails on main (2026-11-30). The person settled the rule: "we check the test suite only
// once? if its green fine, if its red, only then can we compare with main right?" Brief: .claude/overview/briefs/compare-with-main.md.
// This is the decision, all of it: land.ps1 asks it after each run and does what it says. Nothing here reads a stored result: main's run
// is made at that moment, on the commit the branch was checked against.

import { RUNNER_FILES, asRepoPath } from './goliveFiles.mjs'
import { stopKind } from './runStop.mjs'
import { readRun } from './testEvents.mjs'

/** At most this many failing cases are named in a line; the log has them all. */
const NAMED = 5

/** A failing case's full name in words: the groups around it, then its own. PURE. */
export const caseName = parts => parts.join(' > ')

/** Failing cases in words: each name in quotes, at most NAMED of them, once each. PURE. */
export function caseNames(cases) {
  const names = [...new Set(cases.map(caseName))]
  return `${names.slice(0, NAMED).map(name => `'${name}'`).join(', ')}${names.length > NAMED ? ` and ${names.length - NAMED} more` : ''}`
}

/**
 * Why a test file that failed again alone is never compared with main, or null when it may be. Then today's rule stays: the second red
 * refuses, with no run on main and no last try. `file` is its repository path. `changed` is every path the change adds, edits, moves
 * (the old one and the new one) or removes, null when nobody can tell. `guards` is the guard tests (src/guardFiles.mjs), null when the
 * list cannot be read. For the whole go-live:
 * - the change touches what runs or judges the tests (RUNNER_FILES);
 * - it touches any file under test/ or fixtures/ that is no test file: a helper or fixture, which any test may import or read by path.
 * For the file itself: the change adds or edits it, or it is a guard test. When unsure, it is never compared. PURE.
 */
export function neverCompared({ file, changed, guards }) {
  if (!Array.isArray(changed)) return 'the change could not be read'
  if (!Array.isArray(guards)) return 'the list of guard tests could not be read'
  const same = one => asRepoPath(one).toLowerCase()
  const paths = changed.map(same)
  const runner = RUNNER_FILES.find(one => paths.includes(same(one)))
  if (runner !== undefined) return `the change touches ${runner}, which runs or judges the tests`
  const helper = paths.find(one => /^(?:test|fixtures)\//.test(one) && !one.endsWith('.test.mjs'))
  if (helper !== undefined) return `the change touches ${helper}, which any test may use`
  if (paths.includes(same(file))) return 'the change adds or edits this test file'
  return guards.map(same).includes(same(file)) ? 'it is a guard test' : null
}

/** Why a run that did not pass cannot be compared (`whose` names it), or null: it ended by itself and named the cases that failed. PURE. */
function notComparable(one, whose) {
  if (typeof one.error === 'string') return one.error
  if (one.stop !== null && one.stop !== undefined) return `${whose} was stopped`
  if (one.run?.ended !== true) return `${whose} did not end by itself`
  if (one.run.whole !== true) return `${whose}'s own lines are not all of one whole run`
  if (one.run.fileFailed) return `${whose} failed outside any case (it could not be loaded, its process ended early, it had an error after its tests, or it sent no test)`
  if (one.run.elsewhere) return `${whose} failed in another file too (a helper that defines a test)`
  if (one.run.cases.length === 0) return `${whose} names no failing case`
  return Number.isInteger(one.run.tests) ? null : `${whose} does not say how many tests it ran`
}

/** Why nobody can tell what failed (`unsure` of src/failureMark.mjs), as it stands after "failed". */
const UNSURE = Object.freeze({
  limit: 'with words of a time limit',
  skipped: 'after it had skipped itself',
  other: 'with something else than an assertion',
  place: 'in a place that cannot be read',
  values: 'with values that cannot be compared',
  unreadable: 'with an error that is too big or cannot be read',
})
/** The place of `both` (sameFailures) among what is said. */
const BOTH = 6

/**
 * Whether every case that failed in the change's rerun alone (which can be compared: nextStep asks first) also fails on main:
 * `{ same: true }`, or `{ same: false, why }` when main passes, fails otherwise, or cannot be compared. A case is its full name, the groups
 * around it too. Each failure on main stands for one here, so a case that failed twice must do so at least as often on main.
 * A rerun that ran fewer tests than main's run cannot be compared (chat 1): a change that makes tests disappear could hide behind an
 * old failure.
 * What only timed out or was cancelled says nothing of the code (the core review: a slow PC during main's run must not excuse a real
 * failure). So a run on main that failed only for the PC (its `cause`) is not compared with a rerun that failed for its tests.
 * F132: in any other two runs a late failure here is excused by any failure of that case on main, and any other one only by the very same
 * failure there: both sure (src/failureMark.mjs), in the same place and with the same values. Those go first, as a late one takes any that is
 * left. `why` says of each case what main's run said, and `both` names those that nobody can tell here nor on main. PURE.
 */
export function sameFailures({ alone, main }) {
  if (main.ok === true) return { same: false, why: 'it passes on main' }
  const unsure = notComparable(main, "main's run")
  if (unsure !== null) return { same: false, why: `it could not be compared with main: ${unsure}` }
  if (alone.run.tests < main.run.tests) {
    return { same: false, why: `it could not be compared with main: the rerun alone ran ${alone.run.tests} test(s), main's run ${main.run.tests}` }
  }
  if (alone.cause === 'tests' && main.cause !== 'tests') {
    return { same: false, why: "it could not be compared with main: main's run failed only for the PC (timeouts or cancelled tests)" }
  }
  // A name may hold any character, so the parts are compared as JSON, never joined.
  const failuresOf = ({ run }) => run.cases.map((parts, at) => ({ parts, name: JSON.stringify(parts), late: run.late[at], mark: run.marks[at], how: UNSURE[run.unsure[at]] ?? UNSURE.unreadable }))
  const isSame = (one, other) => one.mark !== null && other.mark !== null && one.mark.place === other.mark.place && one.mark.same === other.mark.same
  const [here, there] = [alone, main].map(failuresOf)
  const left = [...there]
  const takes = (one) => {
    const at = left.findIndex(other => other.name === one.name && (one.late || isSame(one, other)))
    if (at >= 0) left.splice(at, 1)
    return at >= 0
  }
  const excused = new Set([...here.filter(one => !one.late), ...here.filter(one => one.late)].filter(takes))
  if (excused.size === here.length) return { same: true }
  /** What main's run said of one: its place among what is said, and the words before and after its name. */
  const saidOf = (one) => {
    const same = there.filter(other => other.name === one.name)
    const sure = same.filter(other => other.mark !== null)
    const how = [...new Set(same.filter(other => !other.late && other.mark === null).map(other => other.how))].join(' and ')
    if (same.length === 0) return [0, 'main does not fail ', ` (it fails ${caseNames(main.run.cases)})`]
    if (one.late) return [8, 'main fails ', ' less often']
    if (same.every(other => other.late)) return [1, 'on main ', ' only timed out or got cancelled']
    if (one.mark === null && sure.length > 0) return [5, 'here ', ` failed ${one.how}, so nobody can tell whether it is main's failure`]
    if (one.mark === null) return [BOTH, '', ` failed ${one.how}${one.how === how ? ', here and on main' : ` here and ${how} on main`}, so main excuses nothing`]
    if (sure.length === 0) return [2, 'on main ', ` failed ${how}, so nobody can tell whether it is the same failure`]
    if (sure.some(other => isSame(one, other))) return [7, 'main has the same failure of ', ' less often']
    if (sure.some(other => other.mark.place === one.mark.place)) return [4, 'on main ', ' failed in the same place, but with another message or other values']
    return [3, 'on main ', ' failed in another place']
  }
  const said = new Map()
  for (const one of here.filter(each => !excused.has(each))) {
    const words = JSON.stringify(saidOf(one))
    said.set(words, [...(said.get(words) ?? []), one.parts])
  }
  const all = [...said].map(([words, cases]) => [...JSON.parse(words), cases]).sort(([one], [other]) => one - other)
  const both = all.filter(([place]) => place === BOTH).flatMap(([, , , cases]) => cases)
  return { same: false, why: all.map(([, before, after, cases]) => `${before}${caseNames(cases)}${after}`).join('; '), ...(both.length > 0 ? { both: caseNames(both) } : {}) }
}

/**
 * One run of `file` as nextStep takes it. `verdict` is gateVerdict's of that run's own log (src/landing.mjs), `events` its reporter's
 * lines, `open` the files still open when it was stopped and `changed` the change's paths (null when nobody can tell).
 * F132: what stopped the run says its cause itself. A run that ended by itself failed for the PC only when its lines are whole, they have
 * nothing but cases that node itself timed out or cancelled (no file that failed as a whole, none in another file), and its log says the
 * same: no failed test, and node's code for failed ones (1). All else is the tests' failure: also a hook that failed (it is in neither
 * count of the log's summary), a code that no failure explains, and lines that are missing, cut off, old or of another run. PURE.
 */
export function runResult({ verdict, events, file, open, changed }) {
  const stop = verdict.stop === 'limit' ? 'time' : verdict.stop ?? null
  const run = readRun(events, file)
  const lateOnly = verdict.code === 1 && run.whole && run.cases.length > 0 && run.late.every(Boolean) && !run.fileFailed && !run.elsewhere
  const cause = verdict.ok === true ? null : stop === null && !lateOnly ? 'tests' : 'pc'
  const ownOpen = stop === 'stall' && stopKind({ main: false, by: 'stall', open, changed }).kind === 'own-gate'
  return { ok: verdict.ok === true, cause, stop, ownOpen, run }
}

/**
 * What a go-live does next for a test file that failed in its main run: `{ step, why, cases, kind }`, with `stopped` (`alone`, `main`
 * or `last`) when it is because that run was stopped.
 * Each result so far is `{ ok, run, stop, ownOpen, cause, error }`: whether it passed; what its reporter wrote (src/testEvents.mjs readRun
 * of that file); `stop` is `stall` when it hung, `time` when the time for all reruns together was up, `queue` when it never got its
 * slot, or null; `ownOpen`, for a stall,
 * is true when the change touched every file that was still open; `cause` is runResult's: `pc` when the
 * run was stopped, or when node itself timed out or cancelled all that failed and its log counts no failed test, else `tests` (so also for a
 * timed-out subtest of a parent test(), which node counts as failed); `error` says why the run could not be made at all (main's worktree).
 * `alone` is the rerun alone, `main` the run on main's current code, `last` the last try on the change, the last two null until made;
 * `never` is neverCompared's answer. The steps:
 * - `pass`: the file counts as passed (the rerun alone, or the last try, was green);
 * - `run-main`: run it alone on main's current code, then ask again;
 * - `excused`: each case that failed (`cases`) also fails on main: not this change's fault; the file counts as passed and gets a fix step;
 * - `last-try`: run it alone on the change one last time, then ask again (`why`: what main's run said, or why there was none: the rerun
 *   alone cannot be compared, so main's run could change nothing);
 * - `refused`: the change is refused, with `kind` (`own-gate` once a run alone on the change failed for its tests, or hung in the
 *   change's own files only; `pc-fault` when each failed for the PC, or when one of the three runs never got its slot: nothing more
 *   waits for one then), the `cases` that failed last and `why`, which says what main's run said, or why it was not asked;
 * - `could-not-check`: a run on the change hung, or the time was up in any of them (then never "the change failed").
 * PURE.
 */
export function nextStep({ never = null, alone, main = null, last = null }) {
  const casesOf = one => one?.run?.cases ?? []
  const unchecked = (stopped, why) => ({ step: 'could-not-check', why, cases: [], kind: 'could-not-check', stopped })
  const timeUp = (stopped, whose) => unchecked(stopped, `${whose} was stopped: the time for the reruns was up`)
  // A run on the change that was stopped says nothing of the change, unless it hung in the change's own files only (its own hanging test).
  // The time may be up for the files before this one, so that is never the change's fault.
  const stopped = (one, name, whose) => {
    if (one.stop === 'time') return timeUp(name, whose)
    if (one.ownOpen !== true) return unchecked(name, `${whose} hung`)
    return { step: 'refused', why: `${whose} hung, and the change touched every test file that was still open`, cases: [], kind: 'own-gate', stopped: name }
  }
  const isStopped = one => one.stop === 'stall' || one.stop === 'time'
  // `last` is null when the rerun alone decides.
  const refused = why => ({
    step: 'refused',
    why,
    cases: casesOf(last).length > 0 ? casesOf(last) : casesOf(alone),
    kind: [alone, last].some(one => one?.cause === 'tests') ? 'own-gate' : 'pc-fault',
  })
  const noSlot = [['the rerun alone', alone], ["main's run", main], ['the last try', last]].find(([, one]) => one?.stop === 'queue')
  if (noSlot !== undefined) return { step: 'refused', why: `${noSlot[0]} never got its slot`, cases: casesOf(alone), kind: 'pc-fault' }
  if (isStopped(alone)) return stopped(alone, 'alone', 'the rerun alone')
  if (alone.ok === true) return { step: 'pass', why: 'it passed alone', cases: [], kind: null }
  if (never !== null) return refused(`it failed again alone, and it is not compared with main: ${never}`)
  const unsure = notComparable(alone, 'the rerun alone')
  if (unsure === null && main === null) return { step: 'run-main', why: 'it failed again alone', cases: casesOf(alone), kind: null }
  if (unsure === null && main.stop === 'time') return timeUp('main', "main's run")
  const { same, why, both } = unsure === null ? sameFailures({ alone, main }) : { same: false, why: `not compared with main: ${unsure}` }
  if (same) return { step: 'excused', why: 'each case that failed also fails on main', cases: casesOf(alone), kind: null }
  if (last === null) return { step: 'last-try', why, cases: casesOf(alone), kind: null }
  if (isStopped(last)) return stopped(last, 'last', 'the last try')
  if (last.ok === true) return { step: 'pass', why: `it passed in the last try (${why})`, cases: [], kind: null }
  // Only once the last try failed too: nobody must try such a case again for a fault of the PC.
  return refused(`it failed again alone and in the last try; ${why}${both === undefined ? '' : `; that is no fault of the PC that another try mends: the test of ${both}, or what it tests or waits for, has to be fixed first`}`)
}

/** A go-live's note on a file that was excused: "not this change's fault: <file>: '<case>' also fails on main <commit>". PURE. */
export function excusedNote({ file, cases, main }) {
  const names = new Set(cases.map(caseName))
  return `not this change's fault: ${file}: ${caseNames(cases)} also ${names.size === 1 ? 'fails' : 'fail'} on main ${String(main).slice(0, 8)}`
}
