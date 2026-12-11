// The daily run of the go-live script's own test (one check, 2026-11-30): when it is due, what it found, its fix step and where the board
// files that (src/goliveDaily.mjs, src/goliveDailySteps.mjs), and how land.ps1 asks for them (tools/landing.mjs). The script itself:
// test/landScriptFull.test.mjs.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { writesModeOf } from '../src/cpuTopology.mjs'
import { branchKey } from '../src/branchKey.mjs'
import { DAILY_TRIES, OWED_MS, dailyDue, dailyLines, dailyOf, dailyOwed, newestLanded, ownDaily } from '../src/goliveDaily.mjs'
import { DAILY_FIRST_MS, DAILY_LOOK_MS, DAILY_STALE_MS, dailyStepsPass, startDailySteps } from '../src/goliveDailySteps.mjs'
import { excusedOwed } from '../src/goliveExcused.mjs'
import { LAND_TEST } from '../src/goliveFiles.mjs'
import { gateVerdict } from '../src/landing.mjs'
import { readJson } from '../src/redStep.mjs'
import { workApi } from '../src/work/api.mjs'
import { migrateBacklog } from '../src/work/migrate.mjs'
import { readStore, writeStore } from '../src/work/store.mjs'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
/** A local moment of 2026-12 (the day is the PC's own). */
const local = (day, hour = 12, minute = 0) => new Date(2026, 11, day, hour, minute).getTime()
const DAY = '2026-12-01'
const line = (day, result, over = {}, more = {}) => JSON.stringify({
  at: new Date(local(Number(day.slice(8)))).toISOString(), branch: 'b1-x', head: 'abcdef0123456789', result: 'landed', gateLog: 'C:\\logs\\x.log', ...more,
  daily: { day, file: LAND_TEST, own: false, result, why: 'why', cases: [], open: [], log: null, ...over },
})
const text = (...lines) => `${lines.join('\n')}\n`
const due = (lines, now, changed = ['src/wake.mjs']) => dailyDue({ text: lines, changed, now })

async function inFolder(work) {
  const dir = mkdtempSync(join(os.tmpdir(), 'golive-daily-'))
  try {
    return await work(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// Mutants: a red or a refused go-live's verdict does not count, yesterday's does, a try without a verdict counts as one, no limit of
// tries, or one more or fewer, the day by UTC, a line that cannot be read ends the reading, own never or always.
test('the daily run is due until a go-live of that local day has its verdict, green or red, also a refused one; not after three tries without one; again after midnight', () => {
  assert.deepEqual(due('', local(1)), { day: DAY, file: LAND_TEST, due: true, tries: 0, own: false })
  assert.deepEqual(due(undefined, local(1)).due, true, 'no go-live yet')
  for (const result of ['green', 'red']) {
    assert.equal(due(text(line(DAY, result)), local(1, 23, 59)).due, false, result)
    assert.equal(due(text(line(DAY, result)), local(2, 0, 0)).due, true, 'after midnight')
    assert.equal(due(text(line(DAY, 'none'), line(DAY, result)), local(1)).due, false)
    assert.equal(due(text(line(DAY, result, {}, { result: 'refused' })), local(1)).due, false, 'its mod check refused it: the verdict stands')
  }
  const none = line(DAY, 'none')
  assert.equal(DAILY_TRIES, 3)
  assert.deepEqual([1, 2, 3, 4].map(tries => due(text(...Array(tries).fill(none)), local(1))).map(one => [one.tries, one.due]), [[1, true], [2, true], [3, false], [4, false]])
  assert.equal(due(text(none, none, none), local(2)).due, true, 'another day')
  // Just after midnight and just before it, the local day decides, whatever UTC says.
  assert.deepEqual([due('', local(1, 0, 1)).day, due('', local(1, 23, 59)).day], [DAY, DAY])
  // Lines without a daily run (older go-lives, the second of a day), or that nobody can read.
  const other = [JSON.stringify({ at: '2026-12-01T10:00:00Z', result: 'landed' }), JSON.stringify({ daily: null }), 'null', '{"daily":{"day":"2026-12-01","res', JSON.stringify({ daily: { day: DAY, result: 'odd' } })]
  assert.deepEqual(dailyLines(text(...other)), [])
  assert.equal(due(text(...other, none, none), local(1)).tries, 2)
  // The change touches what the file tests, or nobody can tell: the file is in its main run.
  for (const changed of [['tools/land.ps1'], [LAND_TEST], ['fixtures/land/x.txt'], null]) assert.equal(due('', local(1), changed).own, true, String(changed))
})

// Mutants: an own result of a refused go-live counts as the verdict or as a try, a landed one does not.
test('an own result of a go-live that did not land is no verdict of the day and no try; one that landed is the verdict', () => {
  for (const result of ['refused', 'rolled-back', 'rollback-failed']) {
    for (const own of ['green', 'red', 'none']) {
      assert.deepEqual([due(text(line(DAY, own, { own: true }, { result })), local(1))].map(one => [one.due, one.tries]), [[true, 0]], `${own} of a go-live that was ${result}`)
    }
  }
  assert.equal(due(text(line(DAY, 'green', { own: true })), local(1)).due, false)
})

const summary = fail => `ℹ tests 9\nℹ fail ${fail}\n`

// Mutants: words that quote its line count, a main run that left it out counts, or the other way round; one that was excused is green, or any
// excused file takes the green away.
test('a go-live whose own change touches it and whose gate passed has it green, when its main run did run it', () => {
  const runs = `go-live check: 665 of 665 test files\ngo-live check: runs ${LAND_TEST} (tools/land.ps1 changed)\n${summary(0)}`
  assert.deepEqual(ownDaily({ day: DAY, output: runs }), { day: DAY, file: LAND_TEST, own: true, result: 'green', why: null, cases: [], open: [], log: null })
  assert.equal(ownDaily({ day: DAY, output: runs.replace(/\n/g, '\r\n') }).result, 'green')
  // Excused, as it fails on main too: it did not pass, so the day has no verdict, and the next go-live runs it by itself.
  const excused = file => ({ file, cases: [['c']], main: MAIN })
  assert.equal(ownDaily({ day: DAY, output: runs, excused: [excused('test/a.test.mjs'), excused(LAND_TEST)] }), null)
  assert.equal(ownDaily({ day: DAY, output: runs, excused: [excused('test/a.test.mjs')] }).result, 'green')
  for (const output of [summary(0), `go-live check: leaves out ${LAND_TEST} (it only tests the go-live code, which did not change)\n`, `a test that says "go-live check: runs ${LAND_TEST} (x)"\n`]) {
    assert.equal(ownDaily({ day: DAY, output }), null, output)
  }
})

// Mutants: green kept as none, a stop or a run that counted nothing red, the cases (also one a helper defines), the open files or the log left out,
// why left out.
test('the daily run by itself: green; red with its failed cases, also when they timed out; no verdict when it stalled, ran out of time or counted no failed test', () => {
  const run = (output, { exit = 1, ...over } = {}) => dailyOf({ day: DAY, output, log: 'C:\\logs\\x.log.daily', verdict: gateVerdict(output, 'board', exit), ...over })
  const base = { day: DAY, file: LAND_TEST, own: false, cases: [], open: [], log: 'C:\\logs\\x.log.daily' }
  assert.deepEqual(run(summary(0), { exit: 0, open: [LAND_TEST] }), { ...base, result: 'green', why: null })
  const events = [
    { at: 'fail', file: 'C:\\gate\\test\\landScriptFull.test.mjs', case: ['group', 'a case'] }, { at: 'fail', file: 'C:\\gate\\test\\helper.mjs', case: ["a helper's"] }, { at: 'summary', tests: 9 },
  ].map(one => JSON.stringify(one)).join('\n')
  assert.deepEqual(run(summary(1), { events, open: [LAND_TEST] }), { ...base, result: 'red', why: 'the summary says fail 1', cases: [['group', 'a case'], ["a helper's"]] })
  const late = `${summary(2)}✖ failing tests:\n\ntest at x:3:1\n✖ a case (1ms)\n  test timed out after 10 ms\n`
  assert.deepEqual([run(late)].map(one => [one.result, one.cases]), [['red', []]], 'a timeout is a failure too')
  for (const stopped of ['the gate ran longer than 10 minutes after it got its slot and was stopped', 'stalled: no test output for 15 minutes; files still open: none named', 'the gate waited longer than 120 minutes for the one-at-a-time slot and was stopped']) {
    const found = run(`${summary(1)}\n${stopped}\n`, { open: [LAND_TEST], events })
    assert.deepEqual([found.result, found.cases, found.open, found.why.includes(stopped)], ['none', [], [LAND_TEST], true])
  }
  assert.equal(run('').result, 'none', 'it counted nothing')
  // F117, the core review: a file that failed as a whole is red the first time, also when no test failed, with why. Never in a run that was stopped or
  // that the PC failed. Mutants: no verdict as before, red without why, why in words that nobody reads, red for a PC's failure too.
  const whole = `${summary(0)}\ntest files that failed as a whole: 1\ntest at test\\landScriptFull.test.mjs:1:1\n✖ test\\landScriptFull.test.mjs\n  why\n`
  const early = `${JSON.stringify({ at: 'fail', file: 'C:\\gate\\test\\landScriptFull.test.mjs', case: null, why: 'early' })}\n{"at":"summary","tests":9}\n`
  const EARLY = 'its process ended before its tests did (it sent no summary of its own)'
  assert.deepEqual(run(whole, { events: early, open: [LAND_TEST] }), { ...base, result: 'red', why: '1 test file(s) failed as a whole', whole: [EARLY] })
  assert.deepEqual([run(`${whole}\nstalled: no test output for 15 minutes; files still open: none named\n`, { events: early })].map(one => [one.result, one.whole]), [['none', undefined]])
  assert.deepEqual([run(summary(0), { exit: 5, events: early })].map(one => [one.result, one.whole]), [['none', undefined]])
  // F117: a run of 0 tests is no verdict, so it is tried again: never green, and never red.
  assert.deepEqual([run(summary(0).replace('tests 9', 'tests 0'), { exit: 0 })].map(one => [one.result, one.why]), [['none', 'the summary says tests 0']])
  assert.equal(run(summary(0), { exit: 5 }).result, 'none', 'it counted no failed test, but its command failed')
})

// F132: node's summary counts no failed hook of a group, so the run's own lines say it. Mutants: no verdict as before, which hook or its case left out, a hook
// that timed out is no red, red for what node only timed out or cancelled, for lines that are not whole, in a stopped run, or without a failure.
test('F132: a hook that failed makes the daily run red, though the log counts no failed test, and its line says which hook', () => {
  const line = one => JSON.stringify({ run: 'r', ...one })
  const FILE = 'C:\\gate\\test\\landScriptFull.test.mjs'
  const fail = (name, over = {}) => line({ at: 'fail', file: FILE, case: [name], ...over })
  const end = line({ at: 'summary', tests: 9 })
  const run = (lines, output = summary(0), exit = 1) => dailyOf({ day: DAY, output, log: 'C:\\logs\\x.log.daily', verdict: gateVerdict(output, 'board', exit), events: lines.join('\n'), open: [LAND_TEST] })
  const base = { day: DAY, file: LAND_TEST, own: false, open: [], log: 'C:\\logs\\x.log.daily', result: 'red' }
  for (const unsure of [undefined, true]) {
    const before = run([fail('never ran', { late: true }), fail('group', { hook: 'before', unsure }), end])
    assert.deepEqual(before, { ...base, cases: [['never ran'], ['group']], why: "the log counts no failed test, but the before hook of 'group' failed", hooks: ["the before hook of 'group'"] })
  }
  const two = run([fail('one', { hook: 'after' }), fail('two', { hook: 'afterEach' }), end], summary(1))
  assert.deepEqual([two.result, two.why, two.hooks], ['red', "the summary says fail 1; the after hook of 'one' and the afterEach hook of 'two' failed", ["the after hook of 'one'", "the afterEach hook of 'two'"]])
  const other = run([fail('not a hook'), end])
  assert.deepEqual([other.result, other.why, other.hooks], ['red', "the log counts no failed test, but 'not a hook' failed", undefined])
  assert.equal(run([fail('one', { hook: 'after' }), end], summary(0), 7).result, 'red', 'with any code')
  for (const [what, lines, output, exit] of [
    ['only what node timed out or cancelled', [fail('a', { late: true }), end]], ['no failure', [end]], ['no lines', []], ['cut off', [fail('group', { hook: 'before' })]],
    ['lines of another run', [fail('group', { hook: 'before', run: 'other' }), end]], ['a line cut off', [fail('group', { hook: 'before' }), fail('x').slice(0, 20), end]],
    ['a stopped run', [fail('group', { hook: 'before' }), end], `${summary(0)}\nstalled: no test output for 15 minutes; files still open: none named\n`],
    ['no summary in its log', [fail('group', { hook: 'before' }), end], ''],
  ]) {
    // What is said to be open is of a stop alone (F135): a look of a run that ended by itself may have written down that its file was open.
    assert.deepEqual([run(lines, output, exit)].map(one => [one.result, one.hooks, one.open]), [['none', undefined, what === 'a stopped run' ? [LAND_TEST] : []]], what)
  }
  assert.equal(run([fail('group', { hook: 'before' }), end], summary(0), 0).result, 'green', 'its code is 0: the go-live goes by that')
  // The step of it says it too.
  const [owed] = dailyOwed(`${JSON.stringify({ at: '2026-11-30T12:00:00.000Z', head: 'abcdef0123', branch: 'b', result: 'landed', daily: { ...run([fail('group', { hook: 'before' }), end]), day: '2026-11-30' } })}\n`, Date.parse('2026-11-30T13:00:00.000Z'))
  assert.deepEqual(owed.step().text.slice(1, 4), ['Failed cases:', "- 'group'", "A hook failed: the before hook of 'group'."])
  for (const wrong of ['before', null, [7, null]]) {
    const [one] = dailyOwed(`${JSON.stringify({ at: '2026-11-30T12:00:00.000Z', head: 'abcdef0123', branch: 'b', result: 'landed', daily: { ...base, day: '2026-11-30', cases: [], why: 'x', hooks: wrong } })}\n`, Date.parse('2026-11-30T13:00:00.000Z'))
    assert.equal(one.step().text.some(text => text.startsWith('A hook failed')), false, JSON.stringify(wrong))
  }
})

// Mutants: an own red owed, a green or a try owed, two tries or four owed, a day with a verdict owed, an old one owed, the cases, the
// open files or its own log left out of the step, a line end in a name kept, a long name not cut, an own result that did not land
// counts, or one that landed does not.
test('what is owed a step: a red the change is not to blame for, with its cases, and a day with three tries and no verdict, with the open files; nothing older than a week', () => {
  const keys = (...lines) => dailyOwed(text(...lines), local(2)).map(one => one.key)
  assert.deepEqual(keys(line(DAY, 'green'), line(DAY, 'none')), [])
  assert.deepEqual(keys(line(DAY, 'red', { own: true })), [], 'the change is to blame')
  assert.deepEqual(keys(line(DAY, 'red')), [`red ${DAY}`])
  const none = line(DAY, 'none', { open: [LAND_TEST, 'test/a.test.mjs'], log: 'C:\\logs\\x.log.daily' })
  assert.deepEqual(keys(none, none), [])
  assert.deepEqual(keys(none, none, none), [`none ${DAY}`])
  assert.deepEqual(keys(none, none, none, line(DAY, 'green')), [], 'it has a verdict after all')
  assert.deepEqual(keys(none, none, line('2026-11-30', 'none')), [], 'two days')
  // An own result counts for both alike: only when its go-live landed (the second check: a refused own green hid the step).
  for (const result of ['refused', 'rolled-back']) {
    const own = line(DAY, 'green', { own: true }, { result })
    assert.deepEqual([due(text(own, none, none, none), local(1))].map(one => [one.due, one.tries]), [[false, 3]], result)
    assert.deepEqual(keys(own, none, none, none), [`none ${DAY}`], result)
    assert.deepEqual(keys(line(DAY, 'none', { own: true }, { result }), none, none), [], 'an own one that did not land is no try')
  }
  assert.deepEqual(keys(line(DAY, 'green', { own: true }), none, none, none), [], 'it landed: the verdict of the day')
  assert.deepEqual(dailyOwed(text(line(DAY, 'red')), local(1) + OWED_MS - 1).length, 1)
  assert.deepEqual(dailyOwed(text(line(DAY, 'red')), local(1) + OWED_MS), [])
  const long = 'x'.repeat(3000)
  const [red] = dailyOwed(text(line(DAY, 'red', { cases: [['group', 'a case'], ['two\n  lines'], [long]], log: 'C:\\logs\\x.log.daily' })), local(1))
  assert.deepEqual(red.files, [LAND_TEST])
  const step = red.step()
  assert.equal(step.title, `Daily check: ${LAND_TEST} failed`)
  assert.match(step.text[0], /^Description: test\/landScriptFull\.test\.mjs failed in its daily run of 2026-12-01, in the go-live of b1-x \(abcdef01\) at /)
  assert.deepEqual(step.text.slice(1), ['Failed cases:', "- 'group > a case'", "- 'two lines'", `- '${'x'.repeat(1000)}'`, 'Log: C:\\logs\\x.log.daily.'])
  assert.deepEqual(dailyOwed(text(line(DAY, 'red')), local(1))[0].step().text.slice(1), ['Failed cases: none named.', 'Log: C:\\logs\\x.log.'])
  // F117, the core review: why the file failed as a whole is in the step's words, and only an open step with those words says this red.
  const EARLY = 'its process ended before its tests did (it sent no summary of its own)'
  const [whole] = dailyOwed(text(line(DAY, 'red', { whole: [EARLY] })), local(1))
  assert.deepEqual(whole.step().text.slice(1), ['Failed cases: none named.', `The file failed as a whole: ${EARLY}.`, 'Log: C:\\logs\\x.log.'])
  assert.deepEqual([whole.key, whole.covers.names], [`red ${DAY}`, [EARLY]])
  assert.deepEqual(dailyOwed(text(line(DAY, 'red', { cases: [['a case']], whole: [EARLY] })), local(1))[0].covers.names, ["'a case'", EARLY])
  for (const wrong of ['early', null, [7, null]]) assert.deepEqual(dailyOwed(text(line(DAY, 'red', { whole: wrong })), local(1))[0].covers.names, [], JSON.stringify(wrong))
  const tries = dailyOwed(text(none, none, line(DAY, 'none')), local(1))[0].step()
  assert.equal(tries.title, `Daily check: ${LAND_TEST} gave no verdict`)
  assert.match(tries.text[0], /gave no verdict on 2026-12-01, in 3 tries: /)
  assert.deepEqual(tries.text.slice(1), [`Files still open when a run was stopped: ${LAND_TEST}, test/a.test.mjs.`, 'Logs: C:\\logs\\x.log.daily, C:\\logs\\x.log.daily, C:\\logs\\x.log.'])
})

const PERSON_BACKLOG = '# Backlog\n\n## Board work #focus\n- [ ] B1 A step of the board\n'

/**
 * B1758: the store flushes each file it writes to disk (src/write.mjs writeNew; test/write.test.mjs tests that flush). In these tests the flush
 * was what grew with load: 84 flushes over their nine stores (12, 33 and 39 per test), 9.7 ms each alone and up to 1.5 s each with a
 * second run on two cores (measured 2026-12-02); in a queue job beside another run the file took 107 s, not 3 s, and two tests ran out
 * of their 30 s. These tests ask which
 * steps a pass files, not whether a file reached the disk: so their stores get a file system that skips the flush and counts it.
 * The proof's queue job (logs/b1758-proof.log, the file twice at once on two cores, 5 rounds): the slowest of the three went from
 * 976 ms at most to 371 ms at most, and a flushing neighbour no longer slows them.
 */
const flushes = { skipped: 0, real: 0 }
const noFlush = {
  readFile, writeFile, rename, rm, mkdir, readdir, stat,
  open: async (...args) => {
    const handle = await open(...args)
    return new Proxy(handle, { get: (target, key) => key === 'sync' ? async () => { flushes.skipped += 1 } : (typeof target[key] === 'function' ? target[key].bind(target) : target[key]) })
  },
}

/**
 * inFolder for a test with real stores: afterwards no flush reached the disk, and the stores did write (the flushes they skipped).
 * Failing would look like "flushes that reached the disk" above 0: a store written or changed without noFlush again.
 */
async function inStoreFolder(work) {
  const probe = await open(fileURLToPath(import.meta.url))
  const FileHandle = Object.getPrototypeOf(probe)
  await probe.close()
  const sync = FileHandle.sync
  FileHandle.sync = function (...args) {
    flushes.real += 1
    return sync.apply(this, args)
  }
  Object.assign(flushes, { skipped: 0, real: 0 })
  try {
    await inFolder(work)
  } finally {
    FileHandle.sync = sync
  }
  assert.equal(flushes.real, 0, 'flushes that reached the disk')
  assert.ok(flushes.skipped > 0, 'the stores wrote nothing')
}

/** The board's pass over the real work API and a store of its own: `{ pass, steps, set }`. */
async function realStore(dir) {
  const work = join(dir, 'work')
  await writeStore(work, migrateBacklog(PERSON_BACKLOG, { now: local(1) }), noFlush, { now: local(1) })
  const landings = join(dir, 'landings.jsonl')
  const said = []
  const ctx = { dir: work, fs: noFlush, now: local(2), prefix: '', roleOf: () => null, freeChats: new Set(), as: 'person' }
  const steps = async () => [...(await readStore(work, noFlush)).items.entries()].filter(([, one]) => /^(?:Daily check|Also fails on main): /.test(one.head.get('Title') ?? ''))
  return {
    said, steps, text: async id => [...(await readStore(work, noFlush)).items.get(id).sections.values()].flat().join('\n'),
    pass: (...lines) => {
      if (lines.length > 0) writeFileSync(landings, text(...lines))
      return dailyStepsPass({ landings, filed: join(dir, 'filed.json'), now: local(2), say: words => said.push(words), read: () => readStore(work, noFlush), make: call => workApi(call, ctx) })
    },
    filed: () => readJson(join(dir, 'filed.json')),
  }
}

// Mutants: a missing landings file throws, no step, two steps, a second step beside an open red one of the same case, case B covered by case A's step, one case of two
// enough, the cases not in the text, the open step's title not found again.
test('the real work API and store: a red files one step and no second; the same case beside its open step files none; another case, or one case more, files its own', { timeout: 30_000 }, () => inStoreFolder(async (dir) => {
  const store = await realStore(dir)
  assert.deepEqual(await store.pass(), [], 'no go-live yet, so no landings file')
  const red = (day, ...cases) => line(day, 'red', { cases })
  const [first] = [line('2026-11-28', 'green'), red('2026-11-29', ['group', 'case A'])]
  const one = red('2026-11-29', ['group', 'case A'])
  const made = await store.pass(first, one)
  assert.deepEqual([made.length, store.said], [1, []], JSON.stringify(store.filed()))
  assert.match(await store.text(made[0]), /- 'group > case A'/)
  const [[, item]] = await store.steps()
  assert.deepEqual([item.head.get('Title'), item.head.get('Priority'), item.head.get('State')], [`Daily check: ${LAND_TEST} failed`, 'fix', 'new'])
  assert.deepEqual(await store.pass(first, one), [], 'once')
  const same = red('2026-11-30', ['group', 'case A'])
  assert.deepEqual(await store.pass(one, same), [], 'its step is open')
  assert.equal(store.filed()['red 2026-11-30'].covered, true)
  const other = red('2026-12-01', ['group', 'case B'])
  const second = await store.pass(one, same, other)
  assert.equal(second.length, 1, "case B has no step beside case A's")
  assert.match(await store.text(second[0]), /- 'group > case B'/)
  const both = red('2026-12-02', ['group', 'case A'], ['group', 'case C'])
  assert.equal((await store.pass(one, same, other, both)).length, 1, 'case C is in no open step')
  assert.equal((await store.steps()).length, 3)
  assert.deepEqual(await store.pass(one, same, other, both), [])
}))

// Mutants: a step that gave no verdict covers a red with a case or without one, a red one does not cover a day without one, one in review covers a red, a red
// without a named case files beside an open red one, several days' results in one pass get one step.
test('a red is never said by a step that gave no verdict, nor by one in review; a red step says a day without a verdict; a pass that finds several days files each case', { timeout: 30_000 }, () => inStoreFolder(async (dir) => {
  const at = name => {
    const folder = join(dir, name)
    mkdirSync(folder)
    return realStore(folder)
  }
  const red = (day, ...cases) => line(day, 'red', { cases })
  const tries = day => Array(3).fill(line(day, 'none'))
  // No verdict first, then a red: the reviewers' replay.
  const first = await at('first')
  assert.equal((await first.pass(...tries('2026-11-29'))).length, 1)
  assert.equal((await first.pass(...tries('2026-11-29'), red('2026-11-30', ['case A']))).length, 1)
  assert.deepEqual((await first.steps()).map(([, one]) => one.head.get('Title')).sort(), [`Daily check: ${LAND_TEST} failed`, `Daily check: ${LAND_TEST} gave no verdict`])
  // A red first, then a day without a verdict, and then a red that names no case.
  const second = await at('second')
  assert.equal((await second.pass(red('2026-11-29', ['case A']))).length, 1)
  assert.deepEqual(await second.pass(red('2026-11-29', ['case A']), ...tries('2026-11-30')), [])
  assert.deepEqual(await second.pass(red('2026-11-29', ['case A']), ...tries('2026-11-30'), red('2026-12-01')), [], 'any open red step says a red without a case')
  // A step without a verdict says no red, also not one that names no case.
  const bare = await at('bare')
  assert.equal((await bare.pass(...tries('2026-11-29'))).length, 1)
  assert.equal((await bare.pass(...tries('2026-11-29'), red('2026-11-30'))).length, 1, 'only a red step says a red')
  // Two days at once (the board was off): each has its own case.
  const third = await at('third')
  assert.equal((await third.pass(red('2026-11-29', ['case A']), red('2026-11-30', ['case B']), red('2026-12-01', ['case A']))).length, 2)
  // In review (made-up store: no state machine to walk): its fix may be live, so a new red shows that it did not hold.
  for (const [state, files] of [['review', ['B9']], ['in progress', []], ['done', ['B9']]]) {
    const step = { head: new Map([['Title', `Daily check: ${LAND_TEST} failed`], ['State', state]]), sections: new Map([['Text', [LAND_TEST, "- 'case A'"]]]) }
    const folder = join(dir, `state-${state}`)
    mkdirSync(folder)
    writeFileSync(join(folder, 'landings.jsonl'), text(red(DAY, ['case A'])))
    const made = await dailyStepsPass({
      landings: join(folder, 'landings.jsonl'), filed: join(folder, 'filed.json'), now: local(2), say: words => assert.fail(words),
      read: async () => ({ items: new Map([['B1', step]]), activities: [{ name: 'Board' }] }), make: async () => ({ ok: true, result: { id: 'B9' } }),
    })
    assert.deepEqual(made, files, state)
  }
}))

/**
 * B1670, remark 3 (chat 1's review of one check, 2026-11-30): a red step in review or done also says a red from before its fix went live.
 * The red is the go-live of 2026-12-01 at 12:00 (a daily run, or a test that also fails on main). A step's Branch landed 8 minutes after it
 * (its fix: the red is from before it), or 10 minutes before it (the fix did not hold), and so on. Mutants: no live rule; a refused go-live
 * counts; the Branch's oldest go-live in place of its newest; a red after the fix is covered; done is not covered; a dropped step covers;
 * a step with no Branch, or one that never landed, covers; the cases are not asked; the excused kind has no rule.
 */
const landing = (branch, minutes, over = {}) => JSON.stringify({ at: new Date(local(1, 12, minutes)).toISOString(), branch, head: '0123456789abcdef', result: 'landed', gateLog: 'C:\\logs\\f.log', daily: null, ...over })
const A_RED = line(DAY, 'red', { cases: [['case A']] })
const excusedRed = () => landedWith(DAY, [['test/a.test.mjs', ['group', 'case A']]], { at: new Date(local(1, 12, 0)).toISOString() })
const kinds = () => [
  ['daily', A_RED, `Daily check: ${LAND_TEST} failed`, [LAND_TEST, "- 'case A'"]],
  ['excused', excusedRed(), 'Also fails on main: test/a.test.mjs', ['test/a.test.mjs', "- 'group > case A'"]],
]
test('a red step in review or done says a red from before its fix went live, by the newest go-live of its Branch; not one after it, nor a dropped step', { timeout: 30_000 }, () => inFolder(async (dir) => {
  let count = 0
  const made = async (kind, state, { branch = 'b-fix', landings = [], extra = [] }) => {
    const [name, red, title, lines] = kinds().find(one => one[0] === kind)
    const step = { head: new Map([['Title', title], ['State', state], ...(branch === null ? [] : [['Branch', branch]])]), sections: new Map([['Text', [...lines, ...extra]]]) }
    const folder = join(dir, `live-${count += 1}-${name}`)
    mkdirSync(folder)
    writeFileSync(join(folder, 'landings.jsonl'), text(red, ...landings))
    return dailyStepsPass({
      landings: join(folder, 'landings.jsonl'), filed: join(folder, 'filed.json'), now: local(2), say: words => assert.fail(words),
      read: async () => ({ items: new Map([['B1', step]]), activities: [{ name: 'Board' }] }), make: async () => ({ ok: true, result: { id: 'B9' } }),
    })
  }
  assert.deepEqual([...newestLanded(text(landing('b-a', 5), landing('b-a', 9), landing('b-a', 7), landing('b-b', 3), landing('b-c', 4, { result: 'refused' }), landing('', 4), '{"at":"x","branch":"b-d","result":"landed"}'))], [['b-a', local(1, 12, 9)], ['b-b', local(1, 12, 3)]])
  for (const kind of ['daily', 'excused']) {
    for (const state of ['review', 'done']) {
      const label = `${kind} ${state}`
      assert.deepEqual(await made(kind, state, { landings: [landing('b-fix', 8)] }), [], `${label}: its fix went live 8 minutes after the red`)
      assert.deepEqual(await made(kind, state, { landings: [landing('b-other', 1), landing('b-fix', 8), landing('b-other', 20)] }), [], `${label}: the other branches' go-lives change nothing`)
      assert.deepEqual(await made(kind, state, { landings: [landing('b-fix', -10)] }), ['B9'], `${label}: its fix went live before the red: it did not hold`)
      assert.deepEqual(await made(kind, state, { landings: [landing('b-fix', 0)] }), ['B9'], `${label}: at the very moment of the red is not after it`)
      assert.deepEqual(await made(kind, state, { landings: [landing('b-fix', -10), landing('b-fix', 8)] }), [], `${label}: the newest go-live of the Branch counts, not the oldest`)
      assert.deepEqual(await made(kind, state, { landings: [landing('b-fix', 8), landing('b-fix', -10)] }), [], `${label}: in any order`)
      assert.deepEqual(await made(kind, state, { landings: [landing('b-fix', 8, { result: 'refused' })] }), ['B9'], `${label}: a refused go-live changed nothing`)
      assert.deepEqual(await made(kind, state, { landings: [landing('b-fix', 8, { result: 'rolled back' })] }), ['B9'], `${label}: nor a rolled back one`)
      assert.deepEqual(await made(kind, state, { landings: [] }), ['B9'], `${label}: no go-live of its Branch`)
      assert.deepEqual(await made(kind, state, { branch: null, landings: [landing('b-fix', 8), landing('', 8)] }), ['B9'], `${label}: a step with no Branch`)
      assert.deepEqual(await made(kind, state, { branch: '', landings: [landing('', 8)] }), ['B9'], `${label}: an empty Branch`)
      // One rule for a branch's name (src/branchKey.mjs, as the holder timers match it): any case, spaces around; none, "-" and empty name no branch.
      assert.deepEqual(await made(kind, state, { branch: ' B-Fix ', landings: [landing('b-FIX', 8)] }), [], `${label}: a Branch in other case`)
      for (const none of ['none', 'None', '-']) assert.deepEqual(await made(kind, state, { branch: none, landings: [landing(none, 8)] }), ['B9'], `${label}: Branch ${none} is no branch`)
    }
    assert.deepEqual(await made(kind, 'dropped', { landings: [landing('b-fix', 8)] }), ['B9'], `${kind}: a dropped step covers none`)
    for (const state of ['in progress', 'refined']) assert.deepEqual(await made(kind, state, { landings: [landing('b-fix', -10)] }), [], `${kind} ${state}: open as before`)
  }
  // A red with one more case than the step names is not said by it, fix live or not.
  const more = line(DAY, 'red', { cases: [['case A'], ['case B']] })
  const folder = join(dir, 'more-cases')
  mkdirSync(folder)
  writeFileSync(join(folder, 'landings.jsonl'), text(more, landing('b-fix', 8)))
  const step = { head: new Map([['Title', `Daily check: ${LAND_TEST} failed`], ['State', 'review'], ['Branch', 'b-fix']]), sections: new Map([['Text', [LAND_TEST, "- 'case A'"]]]) }
  const ids = await dailyStepsPass({
    landings: join(folder, 'landings.jsonl'), filed: join(folder, 'filed.json'), now: local(2), say: words => assert.fail(words),
    read: async () => ({ items: new Map([['B1', step]]), activities: [{ name: 'Board' }] }), make: async () => ({ ok: true, result: { id: 'B9' } }),
  })
  assert.deepEqual(ids, ['B9'], 'one case more')
}))

const MAIN = '1234567890abcdef'
/** The landings line of a go-live with red tests that also fail on main: `[file, ...cases]` each. */
const landedWith = (day, excused, over = {}) => JSON.stringify({
  at: new Date(local(Number(day.slice(8)))).toISOString(), branch: 'b2-y', head: 'fedcba9876543210', result: 'landed', gateLog: 'C:\\logs\\y.log', daily: null,
  excused: excused.map(([file, ...cases]) => ({ file, cases, main: MAIN })), ...over,
})

// Mutants: a refused or rolled-back go-live owes one too, an old one, one key for the whole go-live or for the file, the cases, the go-live, a commit
// or the log left out, a line nobody can read throws, the daily run's rule not used (title, cases, in review).
test('what a test that also fails on main owes: a step for each such file of a go-live that landed, with its cases, the go-live, both commits and the log; nothing for another result, or older than a week', () => {
  const lands = landedWith(DAY, [['test/a.test.mjs', ['group', 'case A'], ['case\nB']], ['test/b.test.mjs', ['case C']]])
  const owed = excusedOwed(text('{"excused":', 'null', '{}', landedWith(DAY, [], { excused: [null, { file: 7 }] }), lands), local(2))
  const at = JSON.parse(lands).at
  assert.deepEqual(owed.map(one => [one.key, one.files]), [[`excused ${at} test/a.test.mjs`, ['test/a.test.mjs']], [`excused ${at} test/b.test.mjs`, ['test/b.test.mjs']]])
  assert.deepEqual({ ...owed[0].covers, live: undefined }, { title: /^(?:Daily check: \S+ failed$|Also fails on main: )/, names: ["'group > case A'", "'case B'"], closed: ['review'], live: undefined })
  assert.equal(owed[0].covers.live.at, Date.parse(at), 'B1670: the red is from the time of its go-live')
  const { title, text: words } = owed[0].step()
  assert.equal(title, 'Also fails on main: test/a.test.mjs')
  assert.deepEqual(words, [
    `Description: test/a.test.mjs failed in the go-live of b2-y (fedcba98) at ${at}, and again when it ran alone. Each case that failed also fails on main 12345678, the code before that change, so the change was not refused for it.`,
    'Failed cases:', "- 'group > case A'", "- 'case B'", 'Log: C:\\logs\\y.log.',
  ])
  for (const result of ['refused', 'rolled-back', 'rollback-failed']) assert.deepEqual(excusedOwed(text(landedWith(DAY, [['test/a.test.mjs', ['case A']]], { result })), local(2)), [], result)
  for (const [ms, length] of [[OWED_MS - 1, 1], [OWED_MS, 0]]) assert.equal(excusedOwed(text(landedWith(DAY, [['test/a.test.mjs', ['case A']]])), local(1) + ms).length, length)
})

// Mutants: not filed, filed twice, covered by the step of another case, one without a verdict or one in review, not by the other kind's step; only one
// of the two kinds filed in a pass; another word of who filed it.
test('the real work API and store: an excused file gets one step and no second, also after another go-live with the same red; another case gets its own; a daily step of the same file and case says it, and the other way round, but never one without a verdict', { timeout: 30_000 }, () => inStoreFolder(async (dir) => {
  const at = name => {
    const folder = join(dir, name)
    mkdirSync(folder)
    return realStore(folder)
  }
  const A = ['test/a.test.mjs', ['group', 'case A']]
  const store = await at('one')
  const made = await store.pass(landedWith('2026-11-29', [A]))
  assert.deepEqual([made.length, store.said], [1, []])
  assert.match(await store.text(made[0]), /Filed by the board itself \(a go-live ran the failed test on main\), not by the person\./)
  const [[, item]] = await store.steps()
  assert.deepEqual([item.head.get('Title'), item.head.get('Priority')], ['Also fails on main: test/a.test.mjs', 'fix'])
  assert.deepEqual(await store.pass(landedWith('2026-11-29', [A])), [], 'once')
  assert.deepEqual(await store.pass(landedWith('2026-11-29', [A]), landedWith('2026-11-30', [A])), [], 'its step is open')
  assert.equal((await store.pass(landedWith('2026-12-01', [['test/a.test.mjs', ['group', 'case A'], ['case B']]]))).length, 1, 'case B is in no open step')
  // The same file and case gets one step, whichever kind comes first; other cases get their own, both kinds in one pass.
  const daily = line('2026-11-29', 'red', { cases: [['case A']] })
  const excused = landedWith('2026-11-30', [[LAND_TEST, ['case A']]])
  const titles = async one => (await one.steps()).map(([, step]) => step.head.get('Title')).sort()
  const dailyFirst = await at('daily-first')
  assert.deepEqual([(await dailyFirst.pass(daily)).length, (await dailyFirst.pass(daily, excused)).length], [1, 0])
  assert.deepEqual(await titles(dailyFirst), [`Daily check: ${LAND_TEST} failed`])
  const excusedFirst = await at('excused-first')
  assert.deepEqual([(await excusedFirst.pass(excused)).length, (await excusedFirst.pass(daily, excused)).length], [1, 0])
  assert.deepEqual(await titles(excusedFirst), [`Also fails on main: ${LAND_TEST}`])
  const both = await at('both')
  assert.equal((await both.pass(daily, landedWith('2026-11-30', [[LAND_TEST, ['case B']]]))).length, 2)
  assert.deepEqual(await titles(both), [`Also fails on main: ${LAND_TEST}`, `Daily check: ${LAND_TEST} failed`])
  const none = await at('none')
  assert.equal((await none.pass(...Array(3).fill(line('2026-11-29', 'none')))).length, 1)
  assert.equal((await none.pass(...Array(3).fill(line('2026-11-29', 'none')), landedWith('2026-11-30', [[LAND_TEST]]))).length, 1, 'a step without a verdict says no red')
  // As for the daily run: a step in review never says it.
  for (const [state, files] of [['review', ['B9']], ['in progress', []]]) {
    const step = { head: new Map([['Title', 'Also fails on main: test/a.test.mjs'], ['State', state]]), sections: new Map([['Text', ['test/a.test.mjs', "- 'group > case A'"]]]) }
    const folder = join(dir, `state-${state}`)
    mkdirSync(folder)
    writeFileSync(join(folder, 'landings.jsonl'), text(landedWith(DAY, [A])))
    const filed = await dailyStepsPass({
      landings: join(folder, 'landings.jsonl'), filed: join(folder, 'filed.json'), now: local(2), say: words => assert.fail(words),
      read: async () => ({ items: new Map([['B1', step]]), activities: [{ name: 'Board' }] }), make: async () => ({ ok: true, result: { id: 'B9' } }),
    })
    assert.deepEqual(filed, files, state)
  }
}))

// Mutants: no first look, no interval or another one, the interval without the first look, a plain run in place of loops.single, no stale limit, the loops not asked, a look while it closes,
// started on another board, another data folder or file, the page not refreshed, or refreshed after a look that made nothing.
test('the board starts the pass: one at a time, where its loops run, a minute after its start and then every two minutes, with its own data folder, and only on the person\'s board', { timeout: 30_000 }, () => inFolder(async (dir) => {
  const data = join(dir, 'data')
  mkdirSync(data)
  writeFileSync(join(data, 'landings.jsonl'), text(line(DAY, 'red', { cases: [['case A']] })))
  const seen = { singles: [], after: [], every: [], made: 0, changed: 0, owns: true, closing: false }
  const parts = {
    runs: true, dataDir: data, now: () => local(2), say: words => assert.fail(words),
    loops: { single: async (name, fn, options) => { seen.singles.push([name, options]); await fn() }, run: () => assert.fail('a plain run lets two passes go at once') },
    ownsLoops: async () => seen.owns, isClosing: () => seen.closing, changed: () => { seen.changed += 1 },
    read: async () => ({ items: new Map(), activities: [{ name: 'Board' }] }),
    make: async () => { seen.made += 1; return { ok: true, result: { id: 'B1' } } },
    after: (first, ms) => seen.after.push([first, ms]), every: (look, ms) => seen.every.push([look, ms]),
  }
  const look = startDailySteps(parts)
  assert.deepEqual([seen.after.length, seen.after[0][1], seen.every], [1, DAILY_FIRST_MS, []])
  assert.deepEqual([DAILY_FIRST_MS, DAILY_LOOK_MS], [60 * 1000, 2 * 60 * 1000])
  assert.ok(DAILY_STALE_MS > DAILY_LOOK_MS)
  assert.equal(seen.made, 0, 'nothing before its first look')
  seen.owns = false
  await seen.after[0][0]()
  assert.deepEqual([seen.singles.length, seen.every], [1, [[look, DAILY_LOOK_MS]]], 'the first look, and then the others')
  assert.deepEqual([seen.made, seen.changed], [0, 0], 'another process runs the loops')
  seen.owns = true
  seen.closing = true
  await look()
  assert.equal(seen.singles.length, 1, 'a board that closes looks no more')
  seen.closing = false
  await look()
  assert.deepEqual([seen.made, seen.changed], [1, 1])
  assert.deepEqual(readJson(join(data, 'golive-daily-filed.json'))[`red ${DAY}`].id, 'B1')
  await look()
  assert.deepEqual([seen.made, seen.changed], [1, 1], 'a look that makes nothing refreshes nothing')
  assert.deepEqual(seen.singles, Array(3).fill(['golive-daily', { staleMs: DAILY_STALE_MS }]))
  // On any other board nothing starts, also when its data folder has a red line (a trial copy of the same folder).
  seen.after.length = 0
  seen.every.length = 0
  assert.equal(startDailySteps({ ...parts, runs: false, loops: { single: () => assert.fail('no look') } }), null)
  assert.deepEqual([seen.after, seen.every], [[], []])
  // What the server gives it, and which board that is: the person's, never a trial copy, a demo, a show-only board or a second one.
  const server = readFileSync(join(ROOT, 'server.mjs'), 'utf8').replace(/\r\n/g, '\n')
  assert.equal(server.split('startDailySteps({').length, 2, 'started once')
  const call = server.slice(server.indexOf('startDailySteps({'), server.indexOf('\n  })\n', server.indexOf('startDailySteps({')))
  for (const part of ["runs: lineRuns && workWriters !== null,", "dataDir: join(HERE, 'data'),", 'loops, ownsLoops, now: clock,', 'isClosing: () => isClosing,', "make: call => workAction(call, 'person'), read: () => readStore(workDir),", 'readState.reset()']) {
    assert.ok(call.includes(part), part)
  }
  assert.match(server, /^ {2}const lineRuns = writesModeOf\(\{ config, isDemo, isShowOnly, historyFrom \}\) && workDir !== null$/m)
  const person = { platform: 'win32', config: { heavyModeWriter: true, project: 'p' }, isDemo: false, isShowOnly: false, historyFrom: undefined, env: {} }
  assert.equal(writesModeOf(person), true)
  for (const over of [{ config: { project: 'p' } }, { isDemo: true }, { isShowOnly: true }, { historyFrom: 'C:\\x' }]) assert.equal(writesModeOf({ ...person, ...over }), false, JSON.stringify(over))
}))

// The core review's replay, on a made-up clock: every go-live restarts the board, so in a row of them it never came to a look ten minutes after
// its start. Mutants: the first look after ten minutes, or none.
test('in a row of go-lives the board still looks: a red line is covered while its step is open, though the board starts again before its first look and the step then goes to review', { timeout: 30_000 }, () => inFolder(async (dir) => {
  const A = ['test/a.test.mjs', ['case A']]
  const step = { head: new Map([['Title', 'Also fails on main: test/a.test.mjs'], ['State', 'in line']]), sections: new Map([['Text', ['test/a.test.mjs', "- 'case A'"]]]) }
  const made = []
  let clock = 0
  let timers = []
  const start = () => {
    timers = []
    startDailySteps({
      runs: true, dataDir: dir, now: () => local(2), say: words => assert.fail(words), ownsLoops: async () => true,
      loops: { single: (_name, fn) => fn() }, read: async () => ({ items: new Map([['B1', step]]), activities: [{ name: 'Board' }] }),
      make: async (call) => { made.push(call.title); return { ok: true, result: { id: 'B2' } } },
      after: (fn, ms) => timers.push({ fn, at: clock + ms }), every: (fn, ms) => timers.push({ fn, at: clock + ms, ms }),
    })
  }
  const MIN = 60_000
  /** Lets the time go by, and runs each timer that comes up. */
  const pass = async (ms) => {
    for (const end = clock + ms; ;) {
      const next = timers.filter(one => one.at <= end).sort((a, b) => a.at - b.at)[0]
      if (next === undefined) {
        clock = end
        return
      }
      clock = next.at
      if (next.ms === undefined) timers.splice(timers.indexOf(next), 1)
      else next.at += next.ms
      await next.fn()
    }
  }
  start()
  await pass(10_000)
  writeFileSync(join(dir, 'landings.jsonl'), text(landedWith(DAY, [A])))
  // Another start before the first look; then the step's own fix goes live, which is the next start.
  await pass(40_000)
  start()
  await pass(7 * MIN)
  start()
  step.head.set('State', 'review')
  await pass(30 * MIN)
  assert.deepEqual([made, readJson(join(dir, 'golive-daily-filed.json'))[`excused ${JSON.parse(landedWith(DAY, [A])).at} test/a.test.mjs`].covered], [[], true])
}))

// Mutants: a command that writes no file, or keeps the last one; an unread change that is no change; a stop's open files or quiet time
// left out, the rerun's own file not named; the fields left out of the landings line.
test('the real commands land.ps1 uses: daily-due, daily-own, daily-run and stop-kind, and log-line puts what they wrote in the landings line', { timeout: 60_000 }, () => inFolder((dir) => {
  const at = name => join(dir, name)
  const ask = (...args) => {
    const ran = spawnSync(process.execPath, [join(ROOT, 'tools', 'landing.mjs'), ...args], { encoding: 'utf8', windowsHide: true })
    assert.equal(ran.status, 0, ran.stderr)
    return JSON.parse(ran.stdout)
  }
  writeFileSync(at('changed'), 'src/wake.mjs\r\ntest/own.test.mjs\r\n')
  assert.deepEqual([ask('daily-due', '--log', at('gone.jsonl'), '--changed', at('changed'))].map(one => [one.due, one.own, one.file]), [[true, false, LAND_TEST]])
  assert.equal(ask('daily-due', '--log', at('gone.jsonl'), '--changed', at('gone')).own, true, 'an unread change')
  writeFileSync(at('gate.log'), `go-live check: runs ${LAND_TEST} (tools/land.ps1 changed)\n${summary(0)}`)
  const own = ask('daily-own', '--day', DAY, '--file', at('gate.log'), '--out', at('own.json'))
  assert.deepEqual([own.own, own.result], [true, 'green'])
  assert.deepEqual(JSON.parse(readFileSync(at('own.json'), 'utf8')), own)
  writeFileSync(at('other.log'), summary(0))
  assert.equal(ask('daily-own', '--day', DAY, '--file', at('other.log'), '--out', at('not.json')), null)
  for (const [file, result] of [[LAND_TEST, null], ['test/a.test.mjs', 'green']]) {
    writeFileSync(at('reruns.json'), JSON.stringify({ excused: [{ file, cases: [['c']], main: MAIN }], lastTry: [], failing: [] }))
    assert.equal(ask('daily-own', '--day', DAY, '--file', at('gate.log'), '--reruns', at('reruns.json'), '--out', at('excused.json'))?.result ?? null, result, file)
  }
  assert.equal(existsSync(at('not.json')), false)
  writeFileSync(at('x.log.daily'), summary(1))
  writeFileSync(at('events'), JSON.stringify({ at: 'fail', file: LAND_TEST, case: ['a case'] }))
  const red = ask('daily-run', '--day', DAY, '--file', at('x.log.daily'), '--exit', '1', '--events', at('events'), '--stopped', at('gone'), '--out', at('daily.json'))
  assert.deepEqual([red.result, red.cases, red.log], ['red', [['a case']], at('x.log.daily')])
  assert.deepEqual(JSON.parse(readFileSync(at('daily.json'), 'utf8')), red)
  writeFileSync(at('stopped'), JSON.stringify({ open: [{ file: LAND_TEST, tests: ['a case'] }], quietMs: 0 }))
  writeFileSync(at('stop.log'), 'the gate ran longer than 10 minutes after it got its slot and was stopped\n')
  const none = ask('daily-run', '--day', DAY, '--file', at('stop.log'), '--exit', '-1', '--events', at('gone'), '--stopped', at('stopped'), '--out', at('none.json'))
  assert.deepEqual([none.result, none.open], ['none', [LAND_TEST]])

  writeFileSync(at('stopped'), JSON.stringify({ open: [{ file: 'test/own.test.mjs', tests: [] }], quietMs: 299_999 }))
  const stop = (run, by, stopped, ...more) => ask('stop-kind', '--run', run, '--by', by, '--changed', at('changed'), '--stopped', stopped, '--out', at('stop.json'), ...more)
  assert.deepEqual([stop('main', 'limit', at('stopped'))].map(one => [one.kind, one.open, one.quietMin, one.file]), [['could-not-check', ['test/own.test.mjs'], 4, null]])
  writeFileSync(at('stopped'), JSON.stringify({ open: [{ file: 'test/own.test.mjs', tests: [] }], quietMs: 300_000 }))
  assert.equal(stop('main', 'limit', at('stopped')).kind, 'own-gate')
  assert.equal(stop('rerun', 'limit', at('stopped'), '--test', 'test\\own.test.mjs').kind, 'could-not-check')
  // B1768: the words of an age measured at the read reach the refusal.
  writeFileSync(at('stopped'), JSON.stringify({ open: [{ file: 'test/own.test.mjs', tests: [] }], quietMs: null, oldLook: 'read' }))
  assert.match(stop('main', 'limit', at('stopped')).why, /measured when it was read, as no time of the stop was given$/)
  writeFileSync(at('stopped'), JSON.stringify({ open: [{ file: 'test/own.test.mjs', tests: [] }], quietMs: 300_000 }))
  const rerun = stop('rerun', 'stall', at('gone'), '--test', 'test\\own.test.mjs')
  assert.deepEqual([rerun.kind, rerun.open, rerun.file, rerun.quietMin], ['own-gate', ['test/own.test.mjs'], 'test/own.test.mjs', null], 'its own file was the open one')
  assert.equal(ask('stop-kind', '--run', 'main', '--by', 'stall', '--changed', at('gone'), '--stopped', at('stopped'), '--out', at('stop.json')).kind, 'could-not-check', 'an unread change')
  assert.deepEqual([stop('mod', 'limit', at('gone'))].map(one => [one.kind, one.open]), [['could-not-check', []]])

  writeFileSync(at('fields'), JSON.stringify({ at: 'A', by: 'b', branch: 'c', head: 'h', before: 'b', result: 'refused', stage: 'could-not-check', why: 'w' }))
  const { run, by, file, open, quietMin } = rerun
  writeFileSync(at('stop.json'), JSON.stringify({ run, by, file, open, quietMin }))
  const logged = ask('log-line', '--file', at('landings.jsonl'), '--fields', at('fields'), '--stop', at('stop.json'), '--daily', at('daily.json'))
  assert.deepEqual([logged.kind, logged.stop, logged.daily], ['could-not-check', { run: 'rerun', by: 'stall', file: 'test/own.test.mjs', open: ['test/own.test.mjs'], quietMin: null }, red])
  const plain = ask('log-line', '--file', at('landings.jsonl'), '--fields', at('fields'))
  assert.deepEqual([plain.stop, plain.daily], [null, null])
}))

test('B1670: one key for a branch name (the copies aside: test/awakeClock.test.mjs F95)', () => {
  assert.deepEqual([' B-Fix ', 'b-fix', 'None', ' - ', '', null, undefined, 7].map(branchKey), ['b-fix', 'b-fix', null, null, null, null, null, '7'])
})
