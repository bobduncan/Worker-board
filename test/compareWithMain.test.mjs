// A go-live is not refused for a test that also fails on main (2026-11-30, the person's rule; src/compareWithMain.mjs): the decision and
// what is never excused. test/testEvents.test.mjs has the real runs the failed cases come from.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { join, posix } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { caseNames, excusedNote, neverCompared, nextStep, runResult, sameFailures } from '../src/compareWithMain.mjs'
import { LAND_GLOBS, RUNNER_FILES, testFiles } from '../src/goliveFiles.mjs'
import { guardFiles } from '../src/guardFiles.mjs'
import { gateVerdict } from '../src/landing.mjs'
import { stopKind } from '../src/runStop.mjs'
import { removeDir } from './tempDir.mjs'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const FILE = 'test/x.test.mjs'
const A = ['group', 'a']
const B = ['group', 'b']
/** Where a sure failure was, and the hash of its message and values. */
const mark = (place = '10:5', values = 0) => ({ place, same: String(values).padStart(64, '0') })
/**
 * A run that failed `cases` of `tests` and ended by itself. By the case's place in it: `late` those that node ended, `unsure` why nobody can tell what
 * failed, `marks` the place and values of a sure one (all the same unless given). `over` changes the result, `run` what the reporter wrote.
 */
const red = (cases, { tests = 10, late = [], unsure = {}, marks = {}, run = {}, ...over } = {}) => ({
  ok: false, stop: null, ownOpen: false, cause: 'tests',
  run: {
    ended: true, whole: true, tests, cases, late: cases.map((_, at) => late.includes(at)), unsure: cases.map((_, at) => unsure[at] ?? null),
    marks: cases.map((_, at) => (late.includes(at) || unsure[at] !== undefined ? null : marks[at] ?? mark())), hooks: cases.map(() => null), fileFailed: false, elsewhere: false, ...run,
  },
  ...over,
})
const GREEN = { ok: true, stop: null, run: { ended: true, whole: true, tests: 10, cases: [], late: [], unsure: [], marks: [], hooks: [], fileFailed: false, elsewhere: false } }
const stepOf = input => nextStep(input).step

// Mutants: a green rerun compared too, no run on main, one shared case is enough, the last try skipped or given twice, its red passes,
// its green refuses, main's cases refused for failing more, main green excuses.
test('the rule: a green rerun passes; a red one runs on main; all its cases failing there too excuse it, however many more main fails; anything else gives one last try, whose green passes and whose red refuses with the cases and what main said', () => {
  assert.equal(stepOf({ alone: GREEN }), 'pass')
  assert.deepEqual(nextStep({ alone: red([A]) }), { step: 'run-main', why: 'it failed again alone', cases: [A], kind: null })
  for (const main of [red([A]), red([B, A])]) assert.deepEqual(nextStep({ alone: red([A]), main }), { step: 'excused', why: 'each case that failed also fails on main', cases: [A], kind: null })
  assert.equal(stepOf({ alone: red([A, B]), main: red([B, A]) }), 'excused')
  // One of two also fails there, other cases only, and a green main.
  for (const [alone, main, why] of [
    [red([A, B]), red([A]), /^main does not fail 'group > b' \(it fails 'group > a'\)$/],
    [red([A]), red([B]), /^main does not fail 'group > a' \(it fails 'group > b'\)$/],
    [red([A]), GREEN, /^it passes on main$/],
  ]) {
    const asked = nextStep({ alone, main })
    assert.equal(asked.step, 'last-try')
    assert.match(asked.why, why)
    assert.equal(stepOf({ alone, main, last: GREEN }), 'pass')
    const refused = nextStep({ alone, main, last: red([B]) })
    assert.deepEqual([refused.step, refused.kind, refused.cases], ['refused', 'own-gate', [B]], 'the cases of the last try')
    assert.ok(refused.why.startsWith('it failed again alone and in the last try; ') && refused.why.endsWith(asked.why), refused.why)
  }
  // What the last try says is never compared: the same failures as main's then still refuse.
  assert.equal(stepOf({ alone: red([A, B]), main: red([A]), last: red([A]) }), 'refused')
  // As part A of P3 has it: once a run alone failed for its tests, it is the change's own; each failing for the PC (timeouts), the PC's.
  const pc = { cause: 'pc' }
  const kinds = [[{}, pc], [pc, {}], [pc, pc]].map(([alone, last]) => nextStep({ alone: red([A], alone), main: GREEN, last: red([A], last) }).kind)
  assert.deepEqual(kinds, ['own-gate', 'own-gate', 'pc-fault'])
  assert.equal(nextStep({ never: 'it is a guard test', alone: red([A], pc) }).kind, 'pc-fault')
  // A last try that names no case: the ones of the rerun alone are named.
  assert.deepEqual(nextStep({ alone: red([A]), main: GREEN, last: red([]) }).cases, [A])
})

// Mutants: groups left out, names joined, the error text or order compared, a set in place of the counts.
test('a case is its full name with the groups around it, and one that failed twice under the same name must fail twice on main', () => {
  const same = (alone, main) => sameFailures({ alone: red(alone), main: red(main) }).same
  assert.equal(same([['one', 'case']], [['two', 'case']]), false, 'the same name in two groups')
  assert.equal(same([['case']], [['one', 'case']]), false)
  assert.equal(same([['a > b']], [['a', 'b']]), false, 'a name with the sign that words join by')
  assert.equal(same([A, A], [A]), false)
  assert.equal(same([A, A], [A, B, A]), true)
  assert.equal(same([A], [A, A]), true)
})

// F117. Mutants (src/landing.mjs): a run of 0 tests counts as green, or as the PC's failure.
test('F117: a run of 0 tests is no pass: alone or as the last try it counts against the change, and on main it excuses nothing', () => {
  const summary = 'ℹ tests 0\nℹ suites 1\nℹ pass 0\nℹ fail 0\nℹ cancelled 0\n'
  const none = runResult({ verdict: gateVerdict(summary, 'board', 0), events: '{"at":"summary","run":"r","tests":0}\n', file: FILE, open: [], changed: [] })
  const asked = nextStep({ alone: none })
  assert.deepEqual([asked.step, asked.why], ['last-try', 'not compared with main: the rerun alone names no failing case'])
  for (const last of [none, red([A])]) assert.deepEqual([nextStep({ alone: none, last })].map(one => [one.step, one.kind]), [['refused', 'own-gate']])
  assert.equal(nextStep({ alone: none, last: GREEN }).step, 'pass')
  assert.deepEqual([nextStep({ alone: red([A]), main: none, last: none })].map(one => [one.step, one.kind]), [['refused', 'own-gate']])
  const onMain = nextStep({ alone: red([A]), main: none })
  assert.deepEqual([onMain.step, onMain.why], ['last-try', "it could not be compared with main: main's run names no failing case"])
})

// The core review: on a slow PC a case that timed out on main says nothing of main's code (gateVerdict's `cause`, the reporter's `late`). Mutants: the
// causes not looked at, looked at the other way round, both `pc` not compared; a late case on main stands for any, or for none; one that
// failed on main stands for no late one; a failed case takes the place of a late one first; each of the three words left out, or said of another case.
test('a run on main that failed only for the PC excuses no failure of the tests, and a case that timed out or was cancelled there only one that did here too; what failed for real on main excuses either', () => {
  const pc = { cause: 'pc' }
  const only = nextStep({ alone: red([A]), main: red([A], pc) })
  assert.deepEqual([only.step, only.why], ['last-try', "it could not be compared with main: main's run failed only for the PC (timeouts or cancelled tests)"])
  assert.equal(stepOf({ alone: red([A], pc), main: red([A], pc) }), 'excused', 'one that always times out, here and there')
  assert.equal(stepOf({ alone: red([A], pc), main: red([A]) }), 'excused', 'it fails for real on main')
  // Mixed runs: both failed for their tests too.
  const same = (alone, main) => sameFailures({ alone: red(...alone), main: red(...main) })
  const C = ['c']
  assert.deepEqual(same([[A, C]], [[A, C], { late: [0] }]), { same: false, why: "on main 'group > a' only timed out or got cancelled" })
  assert.equal(same([[A, C], { late: [0] }], [[A, C], { late: [0] }]).same, true)
  assert.equal(same([[A, C], { late: [0] }], [[A, C]]).same, true)
  // The same name twice: each stands for one, and the one that failed for real is not spent on the late one.
  assert.equal(same([[A, A], { late: [0] }], [[A, A], { late: [1] }]).same, true)
  assert.equal(same([[A, A]], [[A, A], { late: [1] }]).same, false)
  // The words name each part, and "only" only where nothing of that name failed for real on main.
  for (const [alone, main, why] of [
    [[[A, B]], [[B]], "main does not fail 'group > a' (it fails 'group > b')"],
    [[[A, B]], [[A, C], { late: [0] }], "main does not fail 'group > b' (it fails 'group > a', 'c'); on main 'group > a' only timed out or got cancelled"],
    [[[A, A]], [[A, A], { late: [1] }], "main has the same failure of 'group > a' less often"],
    [[[A, A]], [[A]], "main has the same failure of 'group > a' less often"],
    [[[A, A, B, C]], [[A, B], { late: [1] }], "main does not fail 'c' (it fails 'group > a', 'group > b'); on main 'group > b' only timed out or got cancelled; main has the same failure of 'group > a' less often"],
    [[[A], { late: [0] }], [[B]], "main does not fail 'group > a' (it fails 'group > b')"],
  ]) assert.deepEqual(same(alone, main), { same: false, why })
})

// F132: what may be excused, cell by cell. Mutants: each kind of failure taken for another on either side, the place or the values not compared,
// a failure here that nobody can tell excused by main's sure one, a late one on main takes the place of a sure one.
const WHY = ['limit', 'skipped', 'other', 'place', 'values', 'unreadable']
const KINDS = {
  late: { late: [0] }, ...Object.fromEntries(WHY.map(why => [`unsure (${why})`, { unsure: { 0: why } }])),
  sure: {}, 'in another place': { marks: { 0: mark('11:5') } }, 'called from another place': { marks: { 0: mark('10:5 < 20:3') } }, 'with other values': { marks: { 0: mark('10:5', 1) } },
}
test('F132: a late failure of the change is excused by any failure of that case on main, and any other one only by the very same failure there: both sure, in the same place and with the same values', () => {
  for (const [here, over] of Object.entries(KINDS)) {
    for (const [there, other] of Object.entries(KINDS)) {
      const asked = sameFailures({ alone: red([A], over), main: red([A], other) })
      assert.equal(asked.same, here === 'late' || (here === there && !here.startsWith('unsure')), `${here} here, ${there} on main`)
      assert.equal(stepOf({ alone: red([A], over), main: red([A], other) }), asked.same ? 'excused' : 'last-try')
    }
  }
  // The same failure of another case is another one.
  assert.equal(sameFailures({ alone: red([A]), main: red([B]) }).same, false)
})

// Every pair of up to 2 failures here and 3 on main, against a matching of its own (each order of main's tried). Mutants: a late one takes what a
// sure one needs, whichever comes first; one on main stands for two here; the place or the values left out of the key.
test('F132: each failure on main stands for one here, and the rule finds the pairs whenever there are any, in every order', () => {
  const ONE = [A, B].flatMap(parts => ['late', 'unsure (other)', 'sure', 'in another place', 'with other values'].map(kind => ({ parts, kind })))
  const upTo = most => (most === 0 ? [[]] : [...upTo(most - 1), ...upTo(most - 1).filter(list => list.length === most - 1).flatMap(list => ONE.map(one => [...list, one]))])
  const runOf = list => red(list.map(one => one.parts), {
    late: list.flatMap((one, at) => (one.kind === 'late' ? [at] : [])),
    unsure: Object.fromEntries(list.flatMap((one, at) => (one.kind === 'unsure (other)' ? [[at, 'other']] : []))),
    marks: Object.fromEntries(list.flatMap((one, at) => (KINDS[one.kind].marks ? [[at, KINDS[one.kind].marks[0]]] : []))),
  })
  const stands = (here, there) => here.parts === there.parts && (here.kind === 'late' || (here.kind === there.kind && here.kind !== 'unsure (other)'))
  const all = (here, there) => here.length === 0 || there.some((one, at) => stands(here[0], one) && all(here.slice(1), there.toSpliced(at, 1)))
  const runs = list => list.filter(one => one.length > 0).map(one => ({ list: one, run: runOf(one) }))
  const [alones, mains] = [runs(upTo(2)), runs(upTo(3))]
  let [pairs, excused] = [0, 0]
  for (const alone of alones) {
    for (const main of mains) {
      const { same } = sameFailures({ alone: alone.run, main: main.run })
      if (same !== all(alone.list, main.list)) assert.fail(`${JSON.stringify(alone.list)} against ${JSON.stringify(main.list)}: ${same}`)
      pairs += 1
      if (same) excused += 1
    }
  }
  assert.deepEqual([pairs, excused > 1000], [110 * 1110, true], `${excused} excused`)
})

// Mutants: each of the words left out or said of another kind, the reason of the other side, two reasons said as one, a name said twice.
test('F132: what main cannot excuse is said of each case in plain words: another place, other words or values, no assertion, a time limit, skipped, not readable, here or on main', () => {
  const same = (alone, main) => sameFailures({ alone: red(...alone), main: red(...main) })
  const words = {
    limit: 'with words of a time limit', skipped: 'after it had skipped itself', other: 'with something else than an assertion', place: 'in a place that cannot be read',
    values: 'with values that cannot be compared', unreadable: 'with an error that is too big or cannot be read',
  }
  assert.deepEqual(Object.keys(words), WHY)
  for (const [why, said] of Object.entries(words)) {
    assert.equal(same([[A]], [[A], { unsure: { 0: why } }]).why, `on main 'group > a' failed ${said}, so nobody can tell whether it is the same failure`)
    assert.equal(same([[A], { unsure: { 0: why } }], [[A]]).why, `here 'group > a' failed ${said}, so nobody can tell whether it is main's failure`)
    assert.equal(same([[A], { unsure: { 0: why } }], [[A], { unsure: { 0: why } }]).why, `'group > a' failed ${said}, here and on main, so main excuses nothing`)
  }
  assert.equal(same([[A]], [[A], { unsure: { 0: 'a reason of later' } }]).why, `on main 'group > a' failed ${words.unreadable}, so nobody can tell whether it is the same failure`)
  const LESS = "main has the same failure of 'group > a' less often"
  for (const [alone, main, why] of [
    [[[A]], [[A], { marks: { 0: mark('11:5') } }], "on main 'group > a' failed in another place"],
    [[[A]], [[A], { marks: { 0: mark('10:5', 1) } }], "on main 'group > a' failed in the same place, but with another message or other values"],
    [[[A]], [[A, A], { marks: { 0: mark('11:5'), 1: mark('10:5', 1) } }], "on main 'group > a' failed in the same place, but with another message or other values"],
    [[[A]], [[A, A], { marks: { 0: mark('11:5') }, unsure: { 1: 'limit' } }], "on main 'group > a' failed in another place"],
    [[[A]], [[A, A], { late: [0], unsure: { 1: 'limit' } }], "on main 'group > a' failed with words of a time limit, so nobody can tell whether it is the same failure"],
    [[[A]], [[A, A, A], { unsure: { 0: 'other', 1: 'limit', 2: 'other' } }], "on main 'group > a' failed with something else than an assertion and with words of a time limit, so nobody can tell whether it is the same failure"],
    [[[A], { unsure: { 0: 'other' } }], [[A], { unsure: { 0: 'limit' } }], "'group > a' failed with something else than an assertion here and with words of a time limit on main, so main excuses nothing"],
    [[[A], { unsure: { 0: 'limit' } }], [[A], { late: [0] }], "on main 'group > a' only timed out or got cancelled"],
    [[[A, A]], [[A]], LESS], [[[A, A]], [[A, A], { late: [1] }], LESS], [[[A, A]], [[A, A], { marks: { 1: mark('11:5') } }], LESS],
    [[[A, A], { late: [0, 1] }], [[A]], "main fails 'group > a' less often"],
    [[[A, A], { unsure: { 0: 'other' } }], [[A, A], { unsure: { 1: 'other' } }], "here 'group > a' failed with something else than an assertion, so nobody can tell whether it is main's failure"],
    [[[A, B, ['c']], { unsure: { 0: 'limit' } }], [[A, B], { unsure: { 0: 'limit', 1: 'skipped' } }], "main does not fail 'c' (it fails 'group > a', 'group > b'); on main 'group > b' failed after it had skipped itself, so nobody can tell whether it is the same failure; 'group > a' failed with words of a time limit, here and on main, so main excuses nothing"],
    [[[A, B]], [[A, B], { unsure: { 0: 'other', 1: 'other' } }], "on main 'group > a', 'group > b' failed with something else than an assertion, so nobody can tell whether it is the same failure"],
  ]) assert.equal(same(alone, main).why, why)
})

// Chat 1: nobody must try such a case again for a fault of the PC. Mutants: the advice in the note of a green last try, in the words before the last try,
// for a case that is unsure on one side only, or left out of the refusal; another case's name in it.
test('F132: only a refusal after a red last try says that a case which nobody can tell here nor on main has to be fixed, as no other try mends it; the note of a green one keeps only the fact', () => {
  const FACT = "'group > a' failed with words of a time limit, here and on main, so main excuses nothing"
  const ADVICE = "; that is no fault of the PC that another try mends: the test of 'group > a', or what it tests or waits for, has to be fixed first"
  const both = { alone: red([A], { unsure: { 0: 'limit' } }), main: red([A, B], { unsure: { 0: 'limit' } }) }
  assert.deepEqual([nextStep(both).step, nextStep(both).why], ['last-try', FACT])
  const passed = nextStep({ ...both, last: GREEN })
  assert.deepEqual([passed.step, passed.why], ['pass', `it passed in the last try (${FACT})`])
  const refused = nextStep({ ...both, last: red([A], { unsure: { 0: 'limit' } }) })
  assert.deepEqual([refused.step, refused.kind, refused.cases, refused.why], ['refused', 'own-gate', [A], `it failed again alone and in the last try; ${FACT}${ADVICE}`])
  const other = nextStep({ alone: red([A, ['c']], { unsure: { 0: 'limit' } }), main: both.main, last: red([A]) })
  assert.equal(other.why, `it failed again alone and in the last try; main does not fail 'c' (it fails 'group > a', 'group > b'); ${FACT}${ADVICE}`)
  for (const [alone, main] of [[{ unsure: { 0: 'limit' } }, {}], [{}, { unsure: { 0: 'limit' } }], [{ unsure: { 0: 'limit' } }, { late: [0] }]]) {
    assert.doesNotMatch(nextStep({ alone: red([A], alone), main: red([A], main), last: red([A]) }).why, /no fault of the PC/)
  }
})

// F132. Mutants: each of these taken for the PC's, a run that is not whole compared, its words left out.
test("F132: a run that ended by itself failed for the PC only when its whole lines have nothing but cases that node timed out or cancelled, and its log no failure but the code 1", () => {
  const line = one => JSON.stringify(one)
  const fail = (over = {}) => line({ at: 'fail', run: 'r', file: `C:\\gate\\${FILE.replace('/', '\\')}`, case: A, late: true, ...over })
  const summary = line({ at: 'summary', run: 'r', tests: 3 })
  const CODE = { ok: false, why: 'the command ended with code 1', cause: 'pc', code: 1 }
  const causeOf = (lines, verdict = CODE) => runResult({ verdict, events: lines === null ? undefined : lines.join('\n'), file: FILE, open: [], changed: [] }).cause
  assert.equal(causeOf([fail(), fail({ case: B }), summary]), 'pc')
  for (const [what, lines, verdict] of [
    ['no lines at all (the file is missing)', null], ['an empty file', ['']], ['cut off before its summary', [fail()]], ['its summary cut off', [fail(), summary.slice(0, 20)]],
    ['a line cut off in the middle', [fail(), fail().slice(0, 25), summary]], ['lines of before F132', [fail({ run: undefined }), line({ at: 'summary', tests: 3 })]],
    ['a line of another run', [fail({ run: 'other' }), summary]], ["another run's summary after its own", [fail(), summary, line({ at: 'summary', run: 'other', tests: 3 })]],
    ['no failure in its lines, though the code is 1', [summary]],
    ['a sure one beside it', [fail(), fail({ late: undefined, ...mark() }), summary]], ['an unsure one beside it', [fail(), fail({ late: undefined, unsure: 'limit' }), summary]],
    ['one of no kind beside it', [fail(), fail({ late: undefined }), summary]],
    ['a hook that failed', [fail(), fail({ late: undefined, hook: 'before' }), summary]], ['a hook that timed out', [fail(), fail({ late: undefined, unsure: 'limit', hook: 'before' }), summary]],
    ['a file that failed as a whole', [fail(), fail({ case: null, late: undefined, why: 'early' }), summary]], ['a failure in another file', [fail(), fail({ file: 'C:\\gate\\test\\helper.mjs' }), summary]],
    ['another code than failed tests have', [fail(), summary], { ...CODE, code: 7 }], ['no code at all', [fail(), summary], { ok: false, why: 'x', cause: 'pc' }],
    ['a log that counts a failed test', [fail(), summary], { ok: false, why: 'the summary says fail 1', cause: 'tests' }],
    ['the same, with words of a time limit only', [fail(), summary], { ok: false, why: 'the summary says fail 1', cause: 'tests', unsure: true }],
    ['a log without its summary', [fail(), summary], { ok: false, why: 'no summary line in the output', cause: 'pc' }],
  ]) assert.equal(causeOf(lines, verdict), 'tests', what)
  // What stopped the run says so itself, whatever its lines are.
  for (const stop of ['stall', 'limit', 'queue']) for (const lines of [null, [fail()], [fail({ late: undefined }), summary]]) assert.equal(causeOf(lines, { ok: false, why: 'x', cause: 'pc', stop }), 'pc', stop)
  assert.equal(causeOf([summary], { ok: true, why: null }), null)
  // Such lines excuse nothing and are excused by nothing: neither run can be compared.
  const broken = { run: { whole: false } }
  for (const [input, why] of [
    [{ alone: red([A], broken) }, "not compared with main: the rerun alone's own lines are not all of one whole run"],
    [{ alone: red([A]), main: red([A], broken) }, "it could not be compared with main: main's run's own lines are not all of one whole run"],
  ]) assert.deepEqual([nextStep(input).step, nextStep(input).why], ['last-try', why])
})

// The core review: a helper may define a case, and its failure has the helper's path. Mutants: those failures left out, or compared.
test('a failure from another file than the test file cannot be compared, in either run', () => {
  const elsewhere = { run: { elsewhere: true } }
  for (const [input, why] of [
    [{ alone: red([A], elsewhere) }, 'not compared with main: the rerun alone failed in another file too (a helper that defines a test)'],
    [{ alone: red([A]), main: red([A], elsewhere) }, "it could not be compared with main: main's run failed in another file too (a helper that defines a test)"],
  ]) assert.deepEqual([nextStep(input).step, nextStep(input).why], ['last-try', why])
})

// Mutants: main's run made all the same, each of these compared after all, refused at once, or the refusal without the reason.
test("a rerun alone that cannot be compared gets the last try at once, without a run on main, which could change nothing: it did not end by itself, failed outside any case, names no failing case or no count; the refusal says why it was not compared", () => {
  for (const [alone, why] of [
    [red([A], { run: { ended: false } }), 'the rerun alone did not end by itself'],
    [{ ok: false, cause: 'tests', run: null }, 'the rerun alone did not end by itself'],
    [red([A], { run: { fileFailed: true } }), 'the rerun alone failed outside any case (it could not be loaded, its process ended early, it had an error after its tests, or it sent no test)'],
    [red([]), 'the rerun alone names no failing case'],
    [red([A], { tests: null }), 'the rerun alone does not say how many tests it ran'],
  ]) {
    const asked = nextStep({ alone })
    assert.deepEqual([asked.step, asked.why], ['last-try', `not compared with main: ${why}`])
    assert.equal(stepOf({ alone, last: GREEN }), 'pass')
    const refused = nextStep({ alone, last: red([B]) })
    assert.deepEqual([refused.step, refused.kind, refused.cases], ['refused', 'own-gate', [B]])
    assert.equal(refused.why, `it failed again alone and in the last try; not compared with main: ${why}`)
    assert.equal(stepOf({ alone, last: red([B], { stop: 'time' }) }), 'could-not-check')
    assert.equal(nextStep({ never: 'it is a guard test', alone }).step, 'refused', 'never compared: no last try')
  }
})

// Mutants: each of these compared after all, or refused at once with no last try.
test("a run on main that cannot be compared gives the last try: it did not end by itself, failed outside any case, names no failing case or no count, ran more tests than the rerun alone, hung, or could not be made", () => {
  const cases = [
    [red([A]), red([A], { run: { ended: false } }), /main's run did not end by itself/],
    [red([A]), red([A], { run: { fileFailed: true } }), /main's run failed outside any case/],
    [red([A]), red([]), /main's run names no failing case/],
    [red([A]), red([A], { tests: null }), /main's run does not say how many tests it ran/],
    [red([A]), red([A], { stop: 'stall' }), /main's run was stopped/],
    [red([A]), { ok: false, error: "main's worktree could not be made: disk full" }, /main's worktree could not be made: disk full$/],
    [red([A]), { ok: false, run: null }, /main's run did not end by itself/],
    [red([A], { tests: 9 }), red([A]), /the rerun alone ran 9 test\(s\), main's run 10$/],
  ]
  for (const [alone, main, why] of cases) {
    const asked = nextStep({ alone, main })
    assert.deepEqual([asked.step, asked.why.startsWith('it could not be compared with main: ')], ['last-try', true], asked.why)
    assert.match(asked.why, why)
    assert.equal(stepOf({ alone, main, last: red([A]) }), 'refused')
    assert.equal(stepOf({ alone, main, last: GREEN }), 'pass')
  }
  assert.equal(stepOf({ alone: red([A], { tests: 11 }), main: red([A]) }), 'excused', 'more tests than on main may be compared')
})

// Mutants: a stop of the change's run refuses, the time on main gives a last try, a stall on main stops the go-live, its own hanging
// test is not its own fault, or also when only the time was up, a stopped run that says ok passes.
test('a run on the change that hangs is could-not-check, or own-gate when the change touched every open file; the end of the time is always could-not-check, on main too', () => {
  for (const stop of ['stall', 'time']) {
    for (const input of [{ alone: red([A], { stop }) }, { alone: { ...GREEN, stop } }, { alone: red([A]), main: GREEN, last: red([A], { stop }) }, { never: 'it is a guard test', alone: red([A], { stop }) }]) {
      const asked = nextStep(input)
      assert.deepEqual([asked.step, asked.kind, asked.cases], ['could-not-check', 'could-not-check', []])
      assert.match(asked.why, stop === 'time' ? /was stopped: the time for the reruns was up$/ : /^the (?:rerun alone|last try) hung$/)
    }
    const own = { stop, ownOpen: true }
    for (const input of [{ alone: red([], own) }, { alone: red([A]), main: GREEN, last: red([], own) }]) {
      const { step, kind, cases } = nextStep(input)
      assert.deepEqual([step, kind, cases], stop === 'stall' ? ['refused', 'own-gate', []] : ['could-not-check', 'could-not-check', []])
    }
  }
  assert.deepEqual([stepOf({ alone: red([A]), main: red([A], { stop: 'time' }) }), stepOf({ alone: red([A]), main: red([A], { stop: 'time', ownOpen: true }) })], ['could-not-check', 'could-not-check'])
  assert.equal(stepOf({ alone: red([A], { ownOpen: true }) }), 'run-main', 'a run that ended has no open file')
})

// Mutants: a last try after it, own-gate after a rerun that failed its own tests, the wait on main compared as a run that did not end, each of
// the three runs left out, the words of another run.
test("a run that never got its slot is the PC's, in each of the three runs, and nothing more waits for one; a rerun that failed its own tests before it changes nothing", () => {
  const queue = { ok: false, cause: 'pc', stop: 'queue', run: null }
  for (const [input, whose, cases] of [
    [{ alone: queue }, 'the rerun alone', []],
    [{ never: 'it is a guard test', alone: queue }, 'the rerun alone', []],
    [{ alone: red([A]), main: queue }, "main's run", [A]],
    [{ alone: red([A]), main: GREEN, last: queue }, 'the last try', [A]],
    [{ alone: red([]), last: queue }, 'the last try', []],
  ]) assert.deepEqual(nextStep(input), { step: 'refused', why: `${whose} never got its slot`, cases, kind: 'pc-fault' })
})

// Mutants: no name, another run's name, a name for a run that was not stopped or on main's stall, and for a wait that ran out.
test('an answer because a run was stopped says which one, and its kind is the one stopKind gives for that run', () => {
  const time = { stop: 'time' }
  for (const [input, stopped] of [
    [{ alone: red([], { stop: 'stall' }) }, 'alone'], [{ alone: red([], time) }, 'alone'], [{ alone: red([A]), main: red([], time) }, 'main'],
    [{ alone: red([A]), main: GREEN, last: red([], { stop: 'stall' }) }, 'last'], [{ alone: red([A]), main: GREEN, last: red([], time) }, 'last'],
    [{ alone: red([], { stop: 'stall', ownOpen: true }) }, 'alone'],
  ]) assert.equal(nextStep(input).stopped, stopped)
  for (const input of [{ alone: GREEN }, { alone: red([A]) }, { alone: red([A]), main: red([], { stop: 'stall' }) }, { alone: red([A]), main: GREEN, last: red([A]) }, { alone: { ...red([]), stop: 'queue' } }]) {
    assert.equal(nextStep(input).stopped, undefined)
  }
  for (const [by, changed] of [['stall', [FILE]], ['stall', []], ['limit', [FILE]], ['limit', []]]) {
    const alone = runResult({ verdict: { ok: false, why: 'stopped', stop: by, cause: 'pc' }, events: '', file: FILE, open: [FILE], changed })
    assert.equal(nextStep({ alone }).kind, stopKind({ main: false, by, open: [FILE], changed }).kind, `${by} ${changed}`)
  }
})

// Mutants: limit not read as the time, ownOpen after a limit, or with another open file, another file's cases left out, the cause left out, a green
// run red.
test('a run as nextStep takes it: its verdict, what its reporter wrote, and whether it hung in the change\'s own files only', () => {
  const verdict = (over = {}) => ({ ok: false, why: 'x', cause: 'pc', ...over })
  const fail = (file, name, over) => JSON.stringify({ at: 'fail', run: 'r', file: `C:\\land-gate-0a\\${file.replace('/', '\\')}`, case: ['group', name], ...over })
  const lines = [fail(FILE, 'a', mark()), fail(FILE, 'b', { late: true }), JSON.stringify({ at: 'summary', run: 'r', tests: 7 })]
  const events = lines.join('\n')
  const result = (over = {}) => runResult({ verdict: verdict({ cause: 'tests' }), events, file: FILE, open: [], changed: [], ...over })
  const run = { ended: true, whole: true, tests: 7, cases: [A, B], late: [false, true], unsure: [null, null], marks: [mark(), null], hooks: [null, null], fileFailed: false, elsewhere: false }
  assert.deepEqual(result(), { ok: false, cause: 'tests', stop: null, ownOpen: false, run })
  const helper = result({ events: [fail('test/helper.mjs', 'c'), ...lines].join('\n') }).run
  assert.deepEqual(helper, { ...run, cases: [['group', 'c'], A, B], late: [false, false, true], unsure: ['unreadable', null, null], marks: [null, mark(), null], hooks: [null, null, null], elsewhere: true }, 'every failure counts, and one from elsewhere is told')
  assert.deepEqual([result({ verdict: { ok: true, why: null } }).ok, result({ verdict: { ok: true, why: null } }).cause], [true, null])
  const stops = ['limit', 'stall', 'queue'].map(stop => result({ verdict: verdict({ stop }), open: [FILE], changed: [FILE] }))
  assert.deepEqual(stops.map(one => [one.stop, one.ownOpen]), [['time', false], ['stall', true], ['queue', false]])
  for (const [open, changed] of [[[FILE, 'test/other.test.mjs'], [FILE]], [[FILE], []], [[], [FILE]], [[FILE], null]]) {
    assert.equal(result({ verdict: verdict({ stop: 'stall' }), open, changed }).ownOpen, false, JSON.stringify([open, changed]))
  }
})

// The real commands land.ps1 asks. Mutants: a note before the answer is final, no note, a note that takes the place of the one before, the last
// try's result left out or turned, another commit, the guard list or the change not read, an unread run that throws, the error not kept.
test("the real commands: run-result writes a run, rerun-step answers with nextStep's words, and what the landings line needs is kept for every file", { timeout: 60_000 }, async () => {
  const dir = mkdtempSync(join(os.tmpdir(), 'compare-main-'))
  try {
    const at = name => join(dir, name)
    const write = (name, text) => {
      writeFileSync(at(name), text)
      return at(name)
    }
    const ask = (...args) => {
      const ran = spawnSync(process.execPath, [join(ROOT, 'tools', 'landing.mjs'), ...args], { encoding: 'utf8', windowsHide: true })
      return { status: ran.status, said: ran.stdout === '' ? null : JSON.parse(ran.stdout), err: ran.stderr }
    }
    const changed = write('changed.txt', 'src/wake.mjs\r\n')
    const logs = { red: write('red.log', 'ℹ fail 1\n'), green: write('green.log', 'ℹ fail 0\n') }
    const failed = name => JSON.stringify({ at: 'fail', run: 'r', file: FILE, case: ['group', name], ...mark() })
    const result = (name, log, exit, ...cases) => {
      const events = write(`${name}.jsonl`, [...cases.map(failed), JSON.stringify({ at: 'summary', run: 'r', tests: 3 })].join('\n'))
      const ran = ask('run-result', '--test', FILE, '--file', log, '--exit', exit, '--events', events, '--stopped', at('none.json'), '--changed', changed, '--out', at(`${name}.json`))
      assert.equal(ran.status, 0, ran.err)
      const { verdict, ...kept } = ran.said
      assert.deepEqual(JSON.parse(readFileSync(at(`${name}.json`), 'utf8')), kept)
      assert.deepEqual(verdict, gateVerdict(readFileSync(log, 'utf8'), 'board', Number(exit)), "gate-check's own words, so the run is judged once")
      return at(`${name}.json`)
    }
    const alone = result('alone', logs.red, '1', 'a')
    assert.deepEqual(JSON.parse(readFileSync(alone, 'utf8')).run, { ended: true, whole: true, tests: 3, cases: [A], late: [false], unsure: [null], marks: [mark()], hooks: [null], fileFailed: false, elsewhere: false })
    const notes = at('notes.json')
    const commit = 'abcdef0123456789abcdef0123456789abcdef01'
    const step = (file, ...runs) => ask('rerun-step', '--test', file, '--changed', changed, '--root', ROOT, '--commit', commit, '--notes', notes, ...runs)
    const kept = () => JSON.parse(readFileSync(notes, 'utf8'))
    assert.deepEqual(step(FILE, '--alone', alone).said, { step: 'run-main', why: 'it failed again alone', cases: [A], kind: null, names: "'group > a'", note: null })
    assert.equal(existsSync(notes), false, 'nothing is final yet')
    // A name that git quotes, though its quotes for other letters are off: nobody can tell what the change touches.
    write('changed.txt', 'src/wake.mjs\n"fixtures/a\\"b.json"\n')
    assert.match(step('test/q.test.mjs', '--alone', alone).said.why, /the change could not be read$/)
    rmSync(notes)
    write('changed.txt', 'src/wake.mjs\r\n')
    const onMain = result('main', logs.red, '1', 'a', 'b')
    const excused = step('test\\x.test.mjs', '--alone', alone, '--main', onMain).said
    assert.deepEqual([excused.step, excused.note], ['excused', `not this change's fault: ${FILE}: 'group > a' also fails on main abcdef01`])
    assert.deepEqual(kept(), { excused: [{ file: FILE, cases: [A], main: commit }], lastTry: [], failing: [] })
    const passes = result('mainGreen', logs.green, '0')
    assert.equal(step('test/y.test.mjs', '--alone', alone, '--main', passes).said.step, 'last-try')
    assert.deepEqual(kept().lastTry, [])
    assert.equal(step('test/y.test.mjs', '--alone', alone, '--main', passes, '--last', result('lastGreen', logs.green, '0')).said.step, 'pass')
    assert.equal(step('test/z.test.mjs', '--alone', alone, '--main', passes, '--last', result('lastRed', logs.red, '1', 'a')).said.step, 'refused')
    assert.deepEqual(kept(), { excused: [{ file: FILE, cases: [A], main: commit }], lastTry: [{ file: 'test/y.test.mjs', ok: true }, { file: 'test/z.test.mjs', ok: false }], failing: ['test/z.test.mjs'] })
    // Refused without a last try, and passed alone.
    write('changed.txt', 'test/w.test.mjs\n')
    assert.equal(step('test/w.test.mjs', '--alone', alone).said.step, 'refused')
    write('changed.txt', 'src/wake.mjs\r\n')
    assert.equal(step('test/v.test.mjs', '--alone', passes).said.step, 'pass')
    assert.deepEqual([kept().failing, kept().lastTry.length, kept().excused.length], [['test/z.test.mjs', 'test/w.test.mjs'], 2, 1])
    // Main's worktree could not be made, and a result that nobody can read.
    assert.equal(ask('run-result', '--error', "main's worktree could not be made: disk full", '--out', at('error.json')).status, 0)
    assert.match(step(FILE, '--alone', alone, '--main', at('error.json')).said.why, /main's worktree could not be made: disk full$/)
    assert.deepEqual([step(FILE, '--alone', at('gone.json')).said].map(one => [one.step, one.why]), [['last-try', 'not compared with main: its result could not be read']])
    // A run whose result nobody can read never counts as green, as the rerun, on main or in the last try; nor does one that stopped.
    const gone = ['--last', at('gone.json')]
    assert.deepEqual([step(FILE, '--alone', at('gone.json'), ...gone).said.step, step(FILE, '--alone', alone, '--main', passes, ...gone).said.step], ['refused', 'refused'])
    assert.deepEqual([step(FILE, '--alone', alone, '--main', at('gone.json')).said].map(one => [one.step, one.why]), [['last-try', 'it could not be compared with main: its result could not be read']])
    const halted = write('halted.log', 'ℹ fail 0\nthe gate ran longer than 20 minutes after it got its slot and was stopped\n')
    for (const runs of [['--alone', result('halted', halted, '0')], ['--alone', alone, '--main', passes, '--last', result('haltedLast', halted, '0')]]) {
      assert.deepEqual([step(FILE, ...runs).said.step, step(FILE, ...runs).said.kind], ['could-not-check', 'could-not-check'])
    }
    // Never compared: the guard list of --root, and the change.
    const guard = guardFiles(ROOT)[0]
    assert.match(step(guard, '--alone', alone).said.why, /it is a guard test$/)
    write('changed.txt', `${FILE}\n`)
    assert.match(step(FILE, '--alone', alone).said.why, /the change adds or edits this test file$/)
    rmSync(changed)
    assert.match(step(FILE, '--alone', alone).said.why, /the change could not be read$/)
    write('changed.txt', 'src/wake.mjs\n')
    const noList = ask('rerun-step', '--test', FILE, '--changed', changed, '--root', dir, '--commit', commit, '--notes', notes, '--alone', alone).said
    assert.match(noList.why, /the list of guard tests could not be read$/)
    assert.equal(gateVerdict(readFileSync(logs.red, 'utf8'), 'board', 1).cause, 'tests', 'the made-up log reads as a run that failed its tests')
    assert.equal(ask('rerun-step', '--test', FILE).status, 2, 'a wrong call')
  } finally {
    await removeDir(dir)
  }
})

// A log that could not be removed (the run before still holds it) would be gone on with: main's red run would then count as the last
// try's. Mutants: one log for all runs, one events file for all runs, one result for all runs.
test("land.ps1's own Invoke-FileRun: each run has its own log, reporter's lines and result, also when the log of the run before could not be removed", { timeout: 60_000, skip: process.platform !== 'win32' && 'land.ps1 is a Windows PowerShell script' }, async () => {
  const dir = mkdtempSync(join(os.tmpdir(), 'compare-run-'))
  try {
    const land = readFileSync(join(ROOT, 'tools', 'land.ps1'), 'utf8').replace(/\r\n/g, '\n')
    const from = land.indexOf('function Invoke-FileRun(')
    assert.ok(from > 0)
    const harness = join(dir, 'run.ps1')
    writeFileSync(harness, [
      "$ErrorActionPreference = 'Stop'",
      'Set-StrictMode -Version 2.0',
      land.slice(from, land.indexOf('\n}\n', from) + 3),
      `$script:work = '${dir.replace(/'/g, "''")}'`,
      "$script:gateLog = Join-Path $script:work 'gate.log'; $script:changedFile = 'changed'",
      'function Add-Words([string]$Path, [string]$Text) {}',
      'function Add-FileBytes([string]$To, [string]$From) {}',
      "function Get-RunPriority([string]$Path) { return 'p' }",
      'function Get-Said($Json, [string]$Name) { return $null }',
      'function Remove-Item { }',
      "function Invoke-RerunAlone([string]$File, [string]$WorkDir, [string]$Log, [string]$Events) { [System.IO.File]::AppendAllText($Log, \"$WorkDir`n\"); [System.IO.File]::AppendAllText($Events, \"$WorkDir`n\"); return 0 }",
      'function Invoke-Landing([string[]]$Ask) {',
      "  if ($Ask[0] -eq 'run-result') { $at = [array]::IndexOf($Ask, '--file') + 1; $events = [array]::IndexOf($Ask, '--events') + 1; $out = [array]::IndexOf($Ask, '--out') + 1",
      '    [Console]::Out.WriteLine(([System.IO.File]::ReadAllText($Ask[$at]) -replace "`n", ",") + " " + ([System.IO.File]::ReadAllText($Ask[$events]) -replace "`n", ",") + " " + (Split-Path -Leaf $Ask[$out])) }',
      '  return @{ code = 0; json = $null; err = "" }',
      '}',
      "foreach ($one in 'alone', 'main', 'last') { $null = Invoke-FileRun \"a $one\" 'f' $one \"1-$one\" }",
    ].join('\r\n'))
    const { NODE_TEST_CONTEXT: _context, ...env } = process.env
    const ran = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', harness], { encoding: 'utf8', windowsHide: true, env })
    assert.deepEqual(ran.stdout.trim().split(/\r?\n/), ['alone', 'main', 'last'].map(one => `${one}, ${one}, run-1-${one}.json`), ran.stdout + ran.stderr)
  } finally {
    await removeDir(dir)
  }
})

// git deletes through a junction in a worktree it removes (2026-11-07). Mutants: the junction counts as made only after mklink said so, git removes
// the worktree first, the why of mklink lost.
test("land.ps1's own checkouts: a junction whose making timed out may be there all the same, so it goes before git removes the worktree", { timeout: 60_000, skip: process.platform !== 'win32' && 'land.ps1 is a Windows PowerShell script' }, async () => {
  const dir = mkdtempSync(join(os.tmpdir(), 'compare-link-'))
  try {
    const land = readFileSync(join(ROOT, 'tools', 'land.ps1'), 'utf8').replace(/\r\n/g, '\n')
    const fn = (name) => {
      const from = land.indexOf(`function ${name}`)
      assert.ok(from > 0, name)
      return land.slice(from, land.indexOf('\n}\n', from) + 3)
    }
    const harness = join(dir, 'link.ps1')
    writeFileSync(harness, [
      "$ErrorActionPreference = 'Stop'",
      'Set-StrictMode -Version 2.0',
      ...['New-GateCheckout', 'Add-GateCheckout', 'Remove-GateCheckout'].map(fn),
      `$tempRoot = '${dir.replace(/'/g, "''")}'`,
      "$mainDir = 'main'; $nodeModules = Join-Path $tempRoot 'shared'; $nodeModulesMarker = 'marker.txt'; $script:gateLog = 'log'; $script:gateCheckouts = @()",
      "$failAfter = ''",
      '$null = New-Item -ItemType Directory -Path $nodeModules; [System.IO.File]::WriteAllText((Join-Path $nodeModules "marker.txt"), "x")',
      'function Write-Utf8([string]$Path, [string]$Text) { [System.IO.File]::WriteAllText($Path, $Text) }',
      'function Add-Words([string]$Path, [string]$Text) {}',
      'function Say([string]$Text) { [Console]::Out.WriteLine($Text) }',
      'function Git-Line($Result) { return $Result.err }',
      'function Stop-FolderProcesses([string]$Folder) { return @() }',
      'function Get-NodeModulesWhy([string]$When) { return $null }',
      // mklink makes it, but its answer comes too late.
      'function Invoke-Native([string]$File, [string[]]$ArgList, [string]$WorkDir, [int]$TimeoutSec, [string]$RawArgs) {',
      '  cmd.exe /c ($RawArgs.Substring(3)) | Out-Null',
      "  return @{ code = -1; out = ''; err = 'timed out' }",
      '}',
      'function Invoke-Git([string]$Dir, [string[]]$GitArgs) {',
      '  if ($GitArgs[1] -eq "add") { $null = New-Item -ItemType Directory -Path $GitArgs[3] }',
      '  if ($GitArgs[1] -eq "remove") { [Console]::Out.WriteLine("git removes it, with a junction: $(Test-Path -LiteralPath (Join-Path $GitArgs[2] \'node_modules\'))") }',
      "  return @{ code = 0; out = ''; err = '' }",
      '}',
      '$checkout = New-GateCheckout "a worktree"',
      '"not made: $(Add-GateCheckout $checkout \'abc\')"',
      '"there all the same: $(Test-Path -LiteralPath (Join-Path $checkout.path \'node_modules\'))"',
      '"left: $($null -ne (Remove-GateCheckout $checkout))"',
      '"shared: $(Test-Path -LiteralPath (Join-Path $nodeModules \'marker.txt\'))"',
    ].join('\r\n'))
    const { NODE_TEST_CONTEXT: _context, ...env } = process.env
    const ran = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', harness], { encoding: 'utf8', windowsHide: true, env })
    assert.deepEqual(ran.stdout.trim().split(/\r?\n/), [
      'not made: the node_modules junction failed: timed out', 'there all the same: True', 'git removes it, with a junction: False', 'left: False', 'shared: True',
    ], ran.stdout + ran.stderr)
  } finally {
    // Should the test fail, the link goes alone first: never a recursive delete through it.
    for (const name of readdirSync(dir).filter(one => one.startsWith('land-gate-') && !one.endsWith('.owner'))) spawnSync('cmd.exe', ['/d', '/c', 'rmdir', join(dir, name, 'node_modules')], { windowsHide: true })
    await removeDir(dir)
  }
})

// Two red files in one go-live: each is asked by itself, and the first refused one ends it (land.ps1 asks them in order).
test('two red files are asked each by itself: one excused and one refused; a file that is never compared is refused at once with the reason, without a run on main or a last try', () => {
  assert.equal(stepOf({ alone: red([A]), main: red([A]) }), 'excused')
  assert.equal(stepOf({ alone: red([B]), main: GREEN, last: red([B]) }), 'refused')
  const never = nextStep({ never: 'it is a guard test', alone: red([A]) })
  assert.deepEqual(never, { step: 'refused', why: 'it failed again alone, and it is not compared with main: it is a guard test', cases: [A], kind: 'own-gate' })
  assert.equal(stepOf({ never: 'it is a guard test', alone: red([A]), main: red([A]), last: GREEN }), 'refused', 'also when other runs are there')
  assert.equal(stepOf({ never: 'it is a guard test', alone: GREEN }), 'pass')
})

// Mutants: each line of the list left out, a test file taken for a helper, a test file that others edit counted, unsure compared.
test('never compared: a change of what runs or judges the tests, of any other file under test/ or fixtures/, or of the test file itself, and a guard test; when it cannot be told; another edited test file keeps the comparison on', () => {
  const guards = ['test/page.test.mjs']
  const why = (changed, file = FILE) => neverCompared({ file, changed, guards })
  assert.equal(why([]), null)
  assert.equal(why(['src/wake.mjs', 'server.mjs', 'DESIGN.md', 'public/board.js', 'tools/land.ps1.md', 'src/test/helper.mjs', 'testing/x.mjs']), null)
  assert.equal(why(['test/other.test.mjs', 'test/work/other.test.mjs']), null, 'other test files')
  for (const runner of RUNNER_FILES) assert.equal(why(['src/wake.mjs', runner.replace(/\//g, '\\').toUpperCase()]), `the change touches ${runner}, which runs or judges the tests`)
  for (const helper of ['test/landworld.mjs', 'test/work/kit.mjs', 'test/slow.json', 'test/x.test.mjs.bak', 'fixtures/land/gate.mjs', 'fixtures/demo.test.txt']) {
    assert.equal(why(['test/other.test.mjs', helper]), `the change touches ${helper}, which any test may use`)
  }
  assert.equal(why(['.\\test\\X.test.mjs']), 'the change adds or edits this test file')
  assert.equal(why([], String.raw`test\page.test.mjs`), 'it is a guard test')
  assert.equal(neverCompared({ file: FILE, changed: null, guards }), 'the change could not be read')
  assert.equal(neverCompared({ file: FILE, changed: undefined, guards }), 'the change could not be read')
  assert.equal(neverCompared({ file: FILE, changed: [], guards: null }), 'the list of guard tests could not be read')
  // The real guard tests, each of them.
  const real = guardFiles(ROOT)
  assert.ok(real.length >= 5)
  for (const file of real) assert.equal(neverCompared({ file, changed: [], guards: real }), 'it is a guard test')
})

/**
 * The repository paths that the text of `file` names by a fixed relative path: its imports and exports, imports at run time, requires
 * and URLs. Whole-line comments are left out; a path put together at run time is not seen. PURE.
 */
function namedIn(text, file) {
  const code = text.split('\n').filter(line => !/^\s*(?:\/\/|\/?\*)/.test(line)).join('\n')
  const found = code.matchAll(/(?:\bfrom\s*|\bimport\s*|\bimport\(\s*|\brequire\(\s*|\bimport\.meta\.resolve\(\s*|\bnew URL\(\s*)(['"`])(\.\.?\/[^'"`]+)\1/g)
  return [...found].map(one => posix.join(posix.dirname(file), one[2]))
}
/** The repository modules that `file` loads (the ones that are there). */
const loads = file => namedIn(readFileSync(join(ROOT, file), 'utf8'), file).filter(one => /\.m?js$/.test(one) && existsSync(join(ROOT, one)))

// Mutants: a file taken out of the list (each), the list's own file not on it, LAND_GLOBS without it.
test('the list of what runs or judges the tests is whole: each file is there, every module one of them loads is on it, also through another, and so is the list itself; a change of any of them also runs landScriptFull', () => {
  assert.deepEqual(RUNNER_FILES.filter(file => !existsSync(join(ROOT, file))), [])
  assert.equal(new Set(RUNNER_FILES).size, RUNNER_FILES.length)
  // What the brief and chat 1 name; the rest of the list is what these load.
  const named = ['package.json', 'test/guard-files.json', 'tools/test.mjs', 'tools/openFilesReporter.mjs', 'tools/one-at-a-time.mjs', 'tools/land.ps1', 'tools/landing.mjs', 'src/landing.mjs', 'src/testEvents.mjs', 'src/compareWithMain.mjs', 'src/goliveFiles.mjs']
  assert.deepEqual(named.filter(file => !RUNNER_FILES.includes(file)), [])
  const seen = new Set(named)
  for (const file of seen) if (file.endsWith('.mjs')) for (const one of loads(file)) seen.add(one)
  assert.ok(seen.size > named.length, 'the imports are followed')
  assert.deepEqual([...seen].sort(), [...RUNNER_FILES].sort(), 'what they load, and nothing else')
  // A module loaded at run time and one named by a URL are followed too.
  for (const one of ['src/guardFiles.mjs', 'tools/openFilesReporter.mjs']) assert.ok(loads('tools/test.mjs').includes(one), one)
  assert.deepEqual(RUNNER_FILES.filter(file => !LAND_GLOBS.includes(file)), [])
  // No test file is on it: an edited one is handled by itself.
  assert.deepEqual(testFiles(ROOT).filter(file => RUNNER_FILES.includes(file)), [])
})

// A change that only edits other test files keeps the comparison on, so no test may use another test file: editing that one could
// break it, and it would still be compared with main. (An import also ran the other file's cases a second time: keeperStart did
// windowsHide's four, 2026-11-30.) Mutants: each form left out, helpers and fixtures or the folders below not read, the import put back.
test('no test file, helper or fixture imports or names another test file; what they share stands in a helper with no test file name', () => {
  const forms = [
    "import { a } from './o.test.mjs'", "import {\n  a,\n} from './o.test.mjs'", 'import "./o.test.mjs"', "export * from './o.test.mjs'",
    "await import('./o.test.mjs')", "require('./o.test.mjs')", "import.meta.resolve('./o.test.mjs')", "new URL(`./o.test.mjs`, import.meta.url)",
  ]
  for (const form of forms) assert.deepEqual(namedIn(form, 'test/work/x.test.mjs'), ['test/work/o.test.mjs'], form)
  assert.deepEqual(namedIn("import { a } from '../o.test.mjs'", 'test/work/kit.mjs'), ['test/o.test.mjs'])
  assert.deepEqual(namedIn("// as in './o.test.mjs'\n * import { a } from './o.test.mjs'\nconst words = './o.test.mjs'", 'test/x.test.mjs'), [], 'words that load nothing')
  const files = ['test', 'fixtures'].flatMap(dir => readdirSync(join(ROOT, dir), { recursive: true }).map(one => `${dir}/${String(one).replace(/\\/g, '/')}`)).filter(one => /\.[cm]?js$/.test(one))
  assert.deepEqual(testFiles(ROOT).filter(one => !files.includes(one)), [], 'every test file is read')
  for (const one of ['test/unhidden.mjs', 'test/landWorld.mjs', 'fixtures/land/server.mjs']) assert.ok(files.includes(one), one)
  const found = files.flatMap(file => loads(file).filter(one => one.endsWith('.test.mjs')).map(one => `${file} uses ${one}`))
  assert.deepEqual(found, [], `move what they share to a helper (as test/unhidden.mjs):\n${found.join('\n')}`)
})

test('the words: a go-live says whose fault it is not, with each case once, at most five of them', () => {
  assert.equal(excusedNote({ file: FILE, cases: [['name']], main: '5117c95fabc' }), "not this change's fault: test/x.test.mjs: 'name' also fails on main 5117c95f")
  assert.equal(excusedNote({ file: FILE, cases: [A, B, A], main: '5117c95f' }), "not this change's fault: test/x.test.mjs: 'group > a', 'group > b' also fail on main 5117c95f")
  assert.equal(excusedNote({ file: FILE, cases: [A, A], main: '5117c95f' }), "not this change's fault: test/x.test.mjs: 'group > a' also fails on main 5117c95f")
  assert.equal(caseNames(['a', 'b', 'c', 'd', 'e'].map(one => [one])), "'a', 'b', 'c', 'd', 'e'")
  assert.equal(caseNames(['a', 'b', 'c', 'd', 'e', 'f', 'g'].map(one => [one])), "'a', 'b', 'c', 'd', 'e' and 2 more")
})
