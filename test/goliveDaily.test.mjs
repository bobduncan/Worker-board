// The daily run of the go-live script's own test (one check, 2026-11-30): when it is due, what it found, its fix step
// (src/goliveDaily.mjs, src/goliveDailySteps.mjs), and how land.ps1 asks for them (tools/landing.mjs). The script itself:
// test/landScriptFull.test.mjs.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { DAILY_TRIES, OWED_MS, dailyDue, dailyLines, dailyOfMain, dailyOfRerun, dailyOwed } from '../src/goliveDaily.mjs'
import { dailyStepsPass } from '../src/goliveDailySteps.mjs'
import { LAND_TEST } from '../src/goliveFiles.mjs'
import { gateVerdict } from '../src/landing.mjs'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
/** A local moment of 2026-12 (the day is the PC's own). */
const local = (day, hour = 12, minute = 0) => new Date(2026, 11, day, hour, minute).getTime()
const DAY = '2026-12-01'
const line = (day, result, over = {}) => JSON.stringify({
  at: new Date(local(Number(day.slice(8)))).toISOString(), branch: 'b1-x', head: 'abcdef0123456789', result: 'landed', gateLog: 'C:\\logs\\x.log',
  daily: { day, file: LAND_TEST, own: false, result, why: 'why', cases: [], open: [], ...over },
})
const text = (...lines) => `${lines.join('\n')}\n`

async function inFolder(work) {
  const dir = mkdtempSync(join(os.tmpdir(), 'golive-daily-'))
  try {
    return await work(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// Mutants: a red or a refused go-live's verdict does not count, yesterday's does, a try without a verdict counts as one, no limit of
// tries, or one more or fewer, the day by UTC, a line that cannot be read ends the reading.
test('the daily run is due until a go-live of that local day has its verdict, green or red, also a refused one; not after three tries without one; again after midnight', () => {
  assert.deepEqual(dailyDue('', local(1)), { day: DAY, due: true, tries: 0 })
  assert.deepEqual(dailyDue(undefined, local(1)).due, true, 'no go-live yet')
  for (const result of ['green', 'red']) {
    assert.equal(dailyDue(text(line(DAY, result)), local(1, 23, 59)).due, false, result)
    assert.equal(dailyDue(text(line(DAY, result)), local(2, 0, 0)).due, true, 'after midnight')
    assert.equal(dailyDue(text(line(DAY, 'none'), line(DAY, result)), local(1)).due, false)
  }
  const refused = JSON.stringify({ ...JSON.parse(line(DAY, 'green')), result: 'refused' })
  assert.equal(dailyDue(text(refused), local(1)).due, false, 'a refused go-live has its verdict too')
  const none = line(DAY, 'none')
  assert.equal(DAILY_TRIES, 3)
  assert.deepEqual([1, 2, 3, 4].map(tries => dailyDue(text(...Array(tries).fill(none)), local(1))).map(one => [one.tries, one.due]), [[1, true], [2, true], [3, false], [4, false]])
  assert.equal(dailyDue(text(none, none, none), local(2)).due, true, 'another day')
  // Just after midnight and just before it, the local day decides, whatever UTC says.
  assert.deepEqual([dailyDue('', local(1, 0, 1)).day, dailyDue('', local(1, 23, 59)).day], [DAY, DAY])
  // Lines without a daily run (older go-lives, the second of a day), or that nobody can read.
  const other = [JSON.stringify({ at: '2026-12-01T10:00:00Z', result: 'landed' }), JSON.stringify({ daily: null }), 'null', '{"daily":{"day":"2026-12-01","res', JSON.stringify({ daily: { day: DAY, result: 'odd' } })]
  assert.deepEqual(dailyLines(text(...other)), [])
  assert.equal(dailyDue(text(...other, none, none), local(1)).tries, 2)
})

const RUNS = `go-live check: runs ${LAND_TEST} (the daily run)`
const summary = fail => `ℹ tests 9\nℹ fail ${fail}\n`
const failing = (...files) => `✖ failing tests:\n\n${files.map(file => `test at ${file}:3:1\n✖ a case (1ms)\n  AssertionError: no\n`).join('\n')}`
/** dailyOfMain of a main run whose output is `output`. */
const afterMain = (output, { changed = ['src/wake.mjs'], open = [], exit = 1 } = {}) => dailyOfMain({ day: DAY, changed, output, verdict: gateVerdict(output, 'board', exit), open })

// Mutants: a run that did not start it counts, a stop or a run without a summary is green, its own failure green or a verdict, another
// file's failure its own, own never or always, the open files left out.
test('after the main run: green when it passed, also when other files failed; no verdict when it failed there, when the run was stopped or has no summary; none at all when the run never started it', () => {
  const base = { day: DAY, file: LAND_TEST, own: false, cases: [], open: [] }
  assert.deepEqual(afterMain(`${RUNS}\n${summary(0)}`, { exit: 0 }), { ...base, result: 'green', why: null })
  assert.deepEqual(afterMain(`${RUNS}\n${summary(1)}${failing('test\\other.test.mjs')}`), { ...base, result: 'green', why: null }, 'another file failed')
  for (const name of ['test\\landScriptFull.test.mjs', LAND_TEST, `C:\\gate\\test\\landScriptFull.test.mjs`]) {
    assert.deepEqual(afterMain(`${RUNS}\n${summary(1)}${failing('test\\other.test.mjs', name)}`), { ...base, result: 'none', why: 'it failed in the main run, and was not run again alone' }, name)
  }
  assert.equal(afterMain(`${RUNS}\n${summary(1)}${failing('test\\notlandScriptFull.test.mjs')}`).result, 'green')
  const open = [LAND_TEST, 'test/x.test.mjs']
  const stopped = 'the gate ran longer than 20 minutes after it got its slot and was stopped'
  assert.deepEqual(afterMain(`${RUNS}\n${stopped}\n`, { open, exit: -1 }), { ...base, result: 'none', why: stopped, open })
  assert.deepEqual([afterMain(`${RUNS}\n`, { exit: 0 })].map(one => [one.result, /^no summary line/.test(one.why)]), [['none', true]], 'a run that ended early')
  for (const output of [`${summary(0)}`, `go-live check: leaves out ${LAND_TEST} (it only tests the go-live code, which did not change)\n${summary(0)}`, `a test that says "${RUNS}"\n${summary(0)}`, 'the gate waited longer than 120 minutes for the one-at-a-time slot and was stopped']) {
    assert.equal(afterMain(output, { exit: 0 }), null, output)
  }
  // The change touches what the file tests, or nobody can tell: it counts like any other file.
  for (const changed of [['tools/land.ps1'], [LAND_TEST], ['fixtures/land/x.txt'], null]) assert.equal(afterMain(`${RUNS}\n${summary(0)}`, { changed, exit: 0 }).own, true, String(changed))
})

// Mutants: green kept as none, a stop or a run that counted nothing red, the cases or open files left out, another file's cases.
test('after its rerun alone: green; red with its failed cases, also when they timed out; no verdict when it was stopped or counted no failed test', () => {
  const daily = afterMain(`${RUNS}\n${summary(1)}${failing('test\\landScriptFull.test.mjs')}`)
  const rerun = (output, { exit = 1, ...over } = {}) => dailyOfRerun({ daily, output, verdict: gateVerdict(output, 'board', exit), ...over })
  assert.deepEqual(rerun(summary(0), { exit: 0 }), { ...daily, result: 'green', why: null })
  const events = [
    { at: 'fail', file: `C:\\gate\\test\\landScriptFull.test.mjs`, case: ['group', 'a case'] }, { at: 'fail', file: 'C:\\gate\\test\\other.test.mjs', case: ['not its'] }, { at: 'summary', tests: 9 },
  ].map(one => JSON.stringify(one)).join('\n')
  assert.deepEqual(rerun(`${summary(1)}${failing('test\\landScriptFull.test.mjs')}`, { events }), { ...daily, result: 'red', why: 'it failed again alone', cases: [['group', 'a case']] })
  assert.deepEqual([rerun(`${summary(2)}${failing('x').replace('AssertionError: no', 'test timed out after 10 ms')}`)].map(one => [one.result, one.cases]), [['red', []]], 'a timeout is a failure too')
  const stopped = 'the gate ran longer than 20 minutes (all reruns together) after it got its slot and was stopped'
  assert.deepEqual(rerun(`${summary(1)}\n${stopped}`, { open: [LAND_TEST], events }), { ...daily, result: 'none', why: stopped, open: [LAND_TEST] })
  assert.equal(rerun('', {}).result, 'none', 'it counted nothing')
  assert.equal(rerun(summary(0), { exit: 5 }).result, 'none', 'it counted no failed test, but its command failed')
})

// Mutants: an own red owed, a green or a try owed, two tries or four owed, a day with a verdict owed, an old one owed, the cases or the
// open files left out of the step.
test('what is owed a step: a red the change is not to blame for, with its cases, and a day with three tries and no verdict, with the open files; nothing older than a week', () => {
  const keys = (...lines) => dailyOwed(text(...lines), local(2)).map(one => one.key)
  assert.deepEqual(keys(line(DAY, 'green'), line(DAY, 'none')), [])
  assert.deepEqual(keys(line(DAY, 'red', { own: true })), [], 'the change is to blame: its refusal says it')
  assert.deepEqual(keys(line(DAY, 'red')), [`red ${DAY}`])
  const none = line(DAY, 'none', { open: [LAND_TEST, 'test/a.test.mjs'] })
  assert.deepEqual(keys(none, none), [])
  assert.deepEqual(keys(none, none, none), [`none ${DAY}`])
  assert.deepEqual(keys(none, none, none, line(DAY, 'green')), [], 'it has a verdict after all')
  assert.deepEqual(keys(none, none, line('2026-11-30', 'none')), [], 'two days')
  assert.deepEqual(dailyOwed(text(line(DAY, 'red')), local(1) + OWED_MS - 1).length, 1)
  assert.deepEqual(dailyOwed(text(line(DAY, 'red')), local(1) + OWED_MS), [])
  const [red] = dailyOwed(text(line(DAY, 'red', { cases: [['group', 'a case'], ['alone']] })), local(1))
  assert.deepEqual(red.files, [LAND_TEST])
  const step = red.step()
  assert.equal(step.title, `Daily check: ${LAND_TEST} failed`)
  assert.match(step.text[0], /^Description: test\/landScriptFull\.test\.mjs failed in its daily run of 2026-12-01 and again alone, in the go-live of b1-x \(abcdef01\) at /)
  assert.deepEqual(step.text.slice(1), ["Failed cases: 'group > a case', 'alone'.", 'Log: C:\\logs\\x.log.'])
  assert.equal(dailyOwed(text(line(DAY, 'red')), local(1))[0].step().text[1], 'Failed cases: none named.')
  const tries = dailyOwed(text(none, none, line(DAY, 'none')), local(1))[0].step()
  assert.equal(tries.title, `Daily check: ${LAND_TEST} gave no verdict`)
  assert.match(tries.text[0], /gave no verdict on 2026-12-01, in 3 tries: /)
  assert.equal(tries.text[1], `Files still open when a run was stopped: ${LAND_TEST}, test/a.test.mjs.`)
})

// Mutants: no step, two steps, one beside an open step, the open step's title not found again, a missing file that throws.
test('the board files each once: not twice, not beside an open step of the daily check, also not once that one is closed; a later red files its own; no landings file: nothing', () => inFolder(async (dir) => {
  const landings = join(dir, 'landings.jsonl')
  const filed = join(dir, 'filed.json')
  const made = []
  const store = (...items) => ({ ok: true, exists: true, items: new Map(items.map((one, n) => [`B${n + 1}`, one])), activities: [{ letter: 'H', name: 'All the time', goals: [] }] })
  const item = (title, state, words = LAND_TEST) => ({ head: new Map([['Title', title], ['State', state]]), sections: new Map([['Text', [words]]]) })
  const pass = (read = store()) => dailyStepsPass({
    landings, filed, now: local(2), say: words => assert.fail(words), read: async () => read,
    make: async (call) => {
      made.push(call)
      return { ok: true, result: { id: `B${900 + made.length}` } }
    },
  })
  assert.deepEqual(await pass(), [])
  writeFileSync(landings, text(line('2026-11-30', 'red')))
  const first = await pass()
  assert.deepEqual(first, ['B901'])
  assert.deepEqual([made[0].title, made[0].priority], [`Daily check: ${LAND_TEST} failed`, 'fix'])
  assert.match(made[0].text.at(-1), /^Filed by the board itself/)
  assert.deepEqual(await pass(), [], 'once')
  const open = item(made[0].title, 'refined')
  writeFileSync(landings, text(line('2026-11-30', 'red'), line(DAY, 'red')))
  assert.deepEqual(await pass(store(open)), [], 'an open step names it')
  assert.deepEqual(await pass(store(item(made[0].title, 'done'))), [], 'the same red files none once that one is closed')
  writeFileSync(landings, text(line('2026-11-30', 'red'), line(DAY, 'red'), line('2026-12-02', 'red')))
  assert.deepEqual(await pass(store(item(made[0].title, 'done'), item('Another step', 'refined'))), ['B902'])
}))

// Mutants: a command that writes no file, or keeps the last one; an unread change that is no change; a stop's open files or quiet time
// left out, the rerun's own file not named; the fields left out of the landings line.
test('the real commands land.ps1 uses: daily-due, daily-main, daily-rerun and stop-kind, and log-line puts what they wrote in the landings line', () => inFolder((dir) => {
  const at = name => join(dir, name)
  const ask = (...args) => {
    const ran = spawnSync(process.execPath, [join(ROOT, 'tools', 'landing.mjs'), ...args], { encoding: 'utf8', windowsHide: true })
    assert.equal(ran.status, 0, ran.stderr)
    return JSON.parse(ran.stdout)
  }
  assert.equal(ask('daily-due', '--log', at('gone.jsonl')).due, true)
  writeFileSync(at('changed'), 'src/wake.mjs\r\ntest/own.test.mjs\r\n')
  writeFileSync(at('main.log'), `${RUNS}\n${summary(1)}${failing('test\\landScriptFull.test.mjs')}`)
  const main = ask('daily-main', '--day', DAY, '--changed', at('changed'), '--file', at('main.log'), '--exit', '1', '--out', at('daily.json'))
  assert.deepEqual([main.result, main.own], ['none', false])
  assert.deepEqual(JSON.parse(readFileSync(at('daily.json'), 'utf8')), main)
  assert.equal(ask('daily-main', '--day', DAY, '--changed', at('gone'), '--file', at('main.log'), '--exit', '1', '--out', at('unread.json')).own, true, 'an unread change')
  writeFileSync(at('alone.log'), summary(1))
  writeFileSync(at('events'), JSON.stringify({ at: 'fail', file: LAND_TEST, case: ['a case'] }))
  const red = ask('daily-rerun', '--daily', at('daily.json'), '--file', at('alone.log'), '--exit', '1', '--events', at('events'))
  assert.deepEqual([red.result, red.cases], ['red', [['a case']]])
  assert.deepEqual(JSON.parse(readFileSync(at('daily.json'), 'utf8')), red)
  writeFileSync(at('none.log'), summary(0))
  assert.equal(ask('daily-main', '--day', DAY, '--changed', at('changed'), '--file', at('none.log'), '--exit', '0', '--out', at('not.json')), null)
  assert.equal(existsSync(at('not.json')), false)

  writeFileSync(at('stopped'), JSON.stringify({ open: [{ file: 'test/own.test.mjs', tests: [] }], quietMs: 299_999 }))
  const stop = (run, by, stopped, ...more) => ask('stop-kind', '--run', run, '--by', by, '--changed', at('changed'), '--stopped', stopped, '--out', at('stop.json'), ...more)
  assert.deepEqual([stop('main', 'limit', at('stopped'))].map(one => [one.kind, one.open, one.quietMin, one.file]), [['could-not-check', ['test/own.test.mjs'], 4, null]])
  writeFileSync(at('stopped'), JSON.stringify({ open: [{ file: 'test/own.test.mjs', tests: [] }], quietMs: 300_000 }))
  assert.equal(stop('main', 'limit', at('stopped')).kind, 'own-gate')
  assert.equal(stop('rerun', 'limit', at('stopped'), '--test', 'test\\own.test.mjs').kind, 'could-not-check')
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
