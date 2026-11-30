// S9 (the PC plan, the person's choice of 2026-11-25 21:2x): the big suite runs every test file of main when the PC is idle, at least
// every 4 hours and once each night; a red run names the go-lives since the last green one, the board files a fix step for it once, and
// its files run in the light check until two green runs in a row. src/bigSuite.mjs, src/bigSuitePass.mjs, tools/big-suite.mjs.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  EVERY_MS, GO_LIVES_NAMED, IDLE_LABEL, ORDINARY_LABEL, SAME_COMMIT_EXTRA, SETTLE_MS, STALE_MS, bigRunQueued, dueNow, fixStepOf, giveBackRunner, goLivesIn, labelFor, nightStart,
  readJson, recordRun, stateFiles, statusLines, touchRunner,
} from '../src/bigSuite.mjs'
import { BIG_SUITE_LOOK_MS, BIG_SUITE_STALE_MS, LATE_LOOK_MS, NOT_RUN_STEP_AFTER, RETRY_MS, bigSuitePass, owedOf } from '../src/bigSuitePass.mjs'
import { BIG_RUN_MAX_MS, RERUNS_MAX, RERUN_LABEL, RUNNER_CODE, RUNS_NOW, STOPPED, bigSuiteSteps, gaveWayOf, passedFiles, playOnce, repoTestPath, runLimited, runner, runsNowOf, slotRun, stalledFiles, stillWaits, testedCommit, verdictOf, waitsInRoom } from '../tools/big-suite.mjs'
import * as tool from '../tools/one-at-a-time.mjs'
import { runTests, stopTree } from '../tools/test.mjs'

const HOUR = 60 * 60 * 1000
const local = (day, hours, minutes = 0) => new Date(2026, 10, day, hours, minutes).getTime()
const iso = ms => new Date(ms).toISOString()
const HELPER = fileURLToPath(new URL('../tools/one-at-a-time.mjs', import.meta.url))

test('S9: a big run is due with no run yet, at the night run (from 01:00, none started since), and an hour after the last start while main moved', () => {
  const now = local(26, 1, 30)
  assert.equal(nightStart(now), local(26, 1, 0))
  assert.equal(dueNow({ results: { lastStart: iso(local(25, 23)), last: { commit: 'a', outcome: 'passed' } }, mainHead: 'a', now }), 'the night run')
  const day = local(26, 14)
  const green = { commit: 'a', outcome: 'passed' }
  assert.equal(dueNow({ results: { lastStart: iso(day - 30 * 60000), last: green }, mainHead: 'b', now: day }), null, 'main moved half an hour after the last start: not yet (no run after every landing)')
  assert.equal(dueNow({ results: { lastStart: iso(day - HOUR), last: green }, mainHead: 'b', now: day }), 'main moved')
  assert.equal(dueNow({ results: { lastStart: iso(day - 4 * HOUR), last: green }, mainHead: 'b', now: day }), 'every 4 hours')
  assert.equal(dueNow({ results: { lastStart: iso(day - 5 * HOUR), last: green }, mainHead: 'a', now: day }), null, 'nothing new and green: no run')
  assert.equal(dueNow({ results: { lastStart: iso(day - 2 * HOUR), last: { commit: 'a', outcome: 'failed' } }, mainHead: 'a', now: day }), null, 'F95: a red commit is not run again every hour')
  assert.equal(dueNow({ results: {}, mainHead: 'a', now: day }), 'no run yet')
  assert.equal(SETTLE_MS, HOUR)
})

test('S9: a run waits for an idle PC until 4 hours after the last start (the night run until 05:00); past that, and with no run yet, it is ordinary', () => {
  const day = local(26, 14)
  assert.deepEqual(labelFor({ results: { lastStart: iso(day - HOUR) }, now: day }), { label: IDLE_LABEL, idleUntil: day + 3 * HOUR }, 'a daytime run waits for an idle PC (core review)')
  assert.equal(labelFor({ results: { lastStart: iso(day - 5 * HOUR) }, now: day }).label, ORDINARY_LABEL)
  assert.equal(labelFor({ results: {}, now: day }).label, ORDINARY_LABEL, 'no run yet: no waiting')
  const night = local(26, 2)
  assert.deepEqual(labelFor({ results: { lastStart: iso(local(25, 22)) }, now: night }), { label: ORDINARY_LABEL, idleUntil: local(26, 2) }, 'the 4 hours since 22:00 ended at 02:00, before 05:00')
  assert.deepEqual(labelFor({ results: { lastStart: iso(local(26, 0, 30)) }, now: local(26, 1, 30) }), { label: IDLE_LABEL, idleUntil: local(26, 4, 30) })
  assert.deepEqual(labelFor({ results: { lastStart: iso(local(25, 23, 30)) }, now: local(26, 1, 30) }), { label: IDLE_LABEL, idleUntil: local(26, 3, 30) })
  assert.equal(labelFor({ results: { lastStart: iso(local(25, 23)) }, now: local(26, 5, 30) }).label, ORDINARY_LABEL)
  assert.equal(EVERY_MS, 4 * HOUR)
})

test('S9: a red run puts its files on probation and starts their counts anew; two green runs in a row take a file off; a run that could not run keeps the last result', () => {
  const red = recordRun({ lastGreen: 'g1' }, { commit: 'r1', outcome: 'failed', at: iso(local(26, 10)), seconds: 9, failed: ['test/a.test.mjs'] })
  assert.equal(red.last.outcome, 'failed')
  assert.equal(red.redSince, 'r1')
  assert.deepEqual(Object.keys(red.probation), ['test/a.test.mjs'])
  const green1 = recordRun(red, { commit: 'g2', outcome: 'passed', at: iso(local(26, 11)), seconds: 9 })
  assert.equal(green1.probation['test/a.test.mjs'].greens, 1)
  assert.equal(green1.lastGreen, 'g2')
  assert.equal(green1.lastGreenAt, iso(local(26, 11)))
  assert.equal(green1.redSince, null)
  // F95 (2026-11-30): a red run of another file keeps the count (before, it started every count anew, and no file ever left probation)
  const greens = results => Object.fromEntries(Object.entries(results.probation).map(([file, held]) => [file, held.greens]))
  const red2 = recordRun(green1, { commit: 'r2', outcome: 'failed', at: iso(local(26, 12)), seconds: 9, failed: ['test/b.test.mjs'] })
  assert.deepEqual(greens(red2), { 'test/a.test.mjs': 1, 'test/b.test.mjs': 0 })
  // the file's own red breaks its "in a row": its count starts anew
  assert.deepEqual(greens(recordRun(green1, { commit: 'r3', outcome: 'failed', at: iso(local(26, 12)), seconds: 9, failed: ['test/a.test.mjs'] })), { 'test/a.test.mjs': 0 })
  const twice = recordRun(recordRun(red2, { commit: 'g3', outcome: 'passed', at: iso(local(26, 13)) }), { commit: 'g4', outcome: 'passed', at: iso(local(26, 14)) })
  assert.deepEqual(twice.probation, {})
  const notRun = recordRun(green1, { commit: 'x', outcome: 'could not run', at: iso(local(26, 12)), seconds: 1, why: 'stopped' })
  assert.equal(notRun.last.commit, 'g2')
  assert.equal(notRun.lastTry.commit, 'x')
  assert.equal(notRun.lastStart, iso(local(26, 12)))
})

test('S9: a gate hears of a red run, the probation, a run that could not run (also read back from the file) and a big suite with no green run for 8 hours', () => {
  const now = local(26, 15)
  const red = recordRun({ lastGreen: 'g1', lastGreenAt: iso(now - HOUR) }, { commit: 'r1', outcome: 'failed', at: iso(now - 30 * 60000), failed: ['test/a.test.mjs'] })
  assert.match(statusLines(red, now).join('\n'), /^big suite: RED on main at r1 \(last green: g1\): test\/a\.test\.mjs$/m)
  assert.match(statusLines(red, now).join('\n'), /on probation in the light check: test\/a\.test\.mjs/)
  const dir = mkdtempSync(join(os.tmpdir(), 'big-status-'))
  try {
    const file = join(dir, 'results.json')
    writeFileSync(file, JSON.stringify(recordRun({ ...red, lastGreenAt: iso(now - HOUR) }, { commit: 'x', outcome: 'could not run', at: iso(now), why: 'stopped' })))
    assert.match(statusLines(readJson(file), now).join('\n'), /could not run main at x \(stopped\)/, 'read back from the file, not the same object')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
  const green = recordRun({}, { commit: 'g', outcome: 'passed', at: iso(now - HOUR) })
  assert.deepEqual(statusLines(green, now), [])
  assert.match(statusLines(green, now - HOUR + STALE_MS + HOUR).join('\n'), /^big suite: no green run for 9 hours; the light checks leave the slow test files to it$/m)
  assert.match(statusLines({}, now).join('\n'), /^big suite: no run yet; /m)
  assert.equal(STALE_MS, 8 * HOUR)
})

test('S9: a red run names the go-lives since the last green run (at most 20), and its fix step says the files, the flaky ones, the go-lives and the run in the log', () => {
  const landings = [
    { result: 'landed', branch: 'b1-old', by: 'Worker 1', after: 'c1' },
    { result: 'refused', branch: 'b2-no', by: 'Worker 2', after: 'c3' },
    { result: 'landed', branch: 'b3-new', by: 'Worker 3', after: 'c3' },
    { result: 'landed', branch: 'b4-new', by: 'chat 2', after: 'c4' },
  ]
  const goLives = goLivesIn(landings, new Set(['c3', 'c4', 'cx']))
  assert.deepEqual(goLives.map(one => one.branch), ['b3-new', 'b4-new'])
  const step = fixStepOf({ run: { commit: 'c4abcdef', failed: ['test/a.test.mjs'], flaky: ['test/z.test.mjs'], at: 'T' }, lastGreen: 'c1abcdef', goLives, log: 'L' })
  assert.equal(step.title, 'Big suite red on main at c4abcde: 1 test file(s) fail')
  const text = step.text.join('\n')
  assert.match(text, /each failing file failed again when run alone/)
  assert.match(text, /Failing files: test\/a\.test\.mjs\./)
  assert.match(text, /Passed alone \(not counted\): test\/z\.test\.mjs\./)
  assert.match(text, /Go-lives since the last green run \(c1abcde\): b3-new \(Worker 3, c3\); b4-new \(chat 2, c4\)\./)
  assert.match(text, /Log: L, the run of T\.$/m)
  const many = Array.from({ length: 30 }, (_, i) => ({ result: 'landed', branch: `b${i}`, by: 'W', after: `c${i}` }))
  const first = fixStepOf({ run: { commit: 'c9', failed: [], at: 'T' }, lastGreen: null, goLives: many, log: 'L' }).text.join('\n')
  assert.match(first, /Go-lives with no green run before it: b10 \(W, c10\);.* \(and 10 older\)\./)
  assert.equal(GO_LIVES_NAMED, 20)
})

test('S9, core review: a failing file is a repository path whatever node printed: backslashes on Windows, a whole path in the run\'s worktree', () => {
  const folder = 'C:\\Users\\x\\AppData\\Local\\Temp\\board-big-suite-abc'
  assert.equal(repoTestPath('test\\carryTwoPc.test.mjs'), 'test/carryTwoPc.test.mjs')
  assert.equal(repoTestPath(`${folder}\\test\\work\\lists.test.mjs`, folder), 'test/work/lists.test.mjs')
  assert.equal(repoTestPath('C:/Elsewhere/test/a.test.mjs'), 'test/a.test.mjs')
  const output = `✖ failing tests:\ntest at test\\carryTwoPc.test.mjs:219:1\n  location: '${folder}\\test\\work\\lists.test.mjs:3:1'\nℹ tests 3\nℹ fail 2\n`
  assert.deepEqual(verdictOf(output, 1, folder).failed, ['test/carryTwoPc.test.mjs', 'test/work/lists.test.mjs'])
  // and the light check finds it on probation (the real b1277 shape)
  const results = recordRun({}, { commit: 'c', outcome: 'failed', at: iso(1), failed: verdictOf(output, 1, folder).failed })
  assert.ok(results.probation['test/carryTwoPc.test.mjs'] !== undefined)
})

test('S9: a big run\'s verdict: stopped at the hold cap is "could not run", never red; a stall is red with its open files; the failing files named', () => {
  assert.deepEqual(verdictOf('ℹ tests 3\nℹ fail 0\n', 0), { outcome: 'passed', failed: [], why: null })
  assert.equal(verdictOf('anything', STOPPED).outcome, 'could not run')
  assert.equal(verdictOf('one-at-a-time: idle:big-suite ran longer than 120 minutes and was stopped\n', 1).outcome, 'could not run')
  const failed = verdictOf('✖ failing tests:\ntest at test/a.test.mjs:3:1\nℹ tests 3\nℹ fail 1\n', 1)
  assert.deepEqual([failed.outcome, failed.failed], ['failed', ['test/a.test.mjs']])
  const stall = 'stalled: no test output for 15 minutes; files still open: test/b.test.mjs (waits), test\\c.test.mjs (x)'
  assert.deepEqual(stalledFiles(stall), ['test/b.test.mjs', 'test/c.test.mjs'])
  assert.deepEqual(verdictOf(`${stall}\n`, 1).failed, ['test/b.test.mjs', 'test/c.test.mjs'])
  // B1575: the files that failed before the stall are named apart, never the open ones twice.
  const before = verdictOf(`${stall}\nfailed before the stall: test/a.test.mjs, test/b.test.mjs\n`, 1)
  assert.deepEqual([before.failed, before.stalled, before.before], [['test/b.test.mjs', 'test/c.test.mjs', 'test/a.test.mjs'], ['test/b.test.mjs', 'test/c.test.mjs'], ['test/a.test.mjs']])
  assert.equal(verdictOf('could not start\n', 127).outcome, 'could not run')
})

const world = () => {
  const dir = mkdtempSync(join(os.tmpdir(), 'big-suite-'))
  const lock = join(dir, 'heavy.lock')
  return { dir, lock, files: stateFiles(lock) }
}
// B1573: a big run says the commit it tested once it has its slot (the fakes test main's head, c1abcdef0000).
const TESTED = 'big suite: tests main at c1abcdef0000\n'
const GREEN = `${TESTED}ℹ tests 1\nℹ fail 0\n`
const red = (...files) => `${TESTED}✖ failing tests:\n${files.map(file => `test at ${file}:1:1`).join('\n')}\nℹ tests 9\nℹ fail ${files.length}\n`
const fakeSteps = (calls, over = {}) => ({
  mainHead: () => 'c1abcdef0000',
  prepare: (folder, commit) => calls.push(`prepare ${commit}`),
  run: async (folder, label, { only = [] } = {}) => { calls.push(`run ${label}${only.length > 0 ? ` ${only.join(' ')}` : ''}`); return { code: 0, output: GREEN } },
  cleanUp: () => calls.push('cleanUp'),
  ...over,
})
const ours = (files, startedAt = Date.now()) => writeFileSync(files.runner, JSON.stringify({ pid: process.pid, startedAt: iso(startedAt) }))

test('S9: one big run plays main\'s head, records it and cleans up; an idle run still waiting past its time is started anew as ordinary', async () => {
  const { dir, files } = world()
  try {
    ours(files, Date.now() - 5 * HOUR)
    const calls = []
    const run = await playOnce({ files, steps: fakeSteps(calls) })
    assert.equal(run.outcome, 'passed')
    assert.deepEqual(calls, ['prepare c1abcdef0000', `run ${ORDINARY_LABEL}`, 'cleanUp'])
    assert.equal(readJson(files.results).last.commit, 'c1abcdef0000')
    writeFileSync(files.results, JSON.stringify({ last: { at: iso(Date.now() - HOUR), commit: 'c0' }, lastStart: iso(Date.now() - HOUR) }))
    const labels = []
    let clock = Date.now()
    const upgraded = await playOnce({
      files, now: () => clock,
      steps: fakeSteps([], {
        run: async (folder, label, { upgrade }) => {
          labels.push(label)
          if (label === IDLE_LABEL) {
            clock += 4 * HOUR
            assert.equal(upgrade(), true)
            return { code: null, output: '', upgraded: true }
          }
          return { code: 0, output: GREEN }
        },
      }),
    })
    assert.deepEqual(labels, [IDLE_LABEL, ORDINARY_LABEL])
    assert.equal(upgraded.label, ORDINARY_LABEL)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('S9, core review: each failing file runs again alone once; one that passes alone is flaky (no red), one that fails again is red', async () => {
  const { dir, files } = world()
  try {
    ours(files)
    const calls = []
    const steps = fakeSteps(calls, {
      run: async (folder, label, { only = [] } = {}) => {
        calls.push(`run ${label}${only.length > 0 ? ` ${only.join(' ')}` : ''}`)
        if (only.length === 0) return { code: 1, output: red('test\\flaky.test.mjs', 'test/broken.test.mjs') }
        return only[0] === 'test/flaky.test.mjs' ? { code: 0, output: GREEN } : { code: 1, output: red('test/broken.test.mjs') }
      },
    })
    const run = await playOnce({ files, steps })
    assert.deepEqual(calls, ['prepare c1abcdef0000', `run ${ORDINARY_LABEL}`, `run ${RERUN_LABEL} test/flaky.test.mjs`, `run ${RERUN_LABEL} test/broken.test.mjs`, 'cleanUp'])
    assert.deepEqual([run.outcome, run.failed, run.flaky], ['failed', ['test/broken.test.mjs'], ['test/flaky.test.mjs']])
    assert.deepEqual(Object.keys(readJson(files.results).probation), ['test/broken.test.mjs'])
    // all of them pass alone: green, with the flaky ones said
    const calm = await playOnce({ files, steps: fakeSteps([], { run: async (folder, label, { only = [] } = {}) => (only.length === 0 ? { code: 1, output: red('test/a.test.mjs') } : { code: 0, output: GREEN }) }) })
    assert.deepEqual([calm.outcome, calm.flaky], ['passed', ['test/a.test.mjs']])
    assert.match(calm.why, /1 file\(s\) failed in the full run and passed alone/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// B1575, the real case: the big run of 2093e58 (2026-11-27, 15:42) stalled with landScript.test.mjs open at its top level after the
// carry, F24b and sweep files had failed; it reran nothing, so those were hidden. Mutants: the stall kept out of the rerun (old
// `!verdict.stalled`), the open file rerun too, a stall whose reruns all pass counted green, `stalled` dropped from the record.
test('B1575: a stalled big run reruns alone the files that failed before the stall; the open ones stay red, not rerun, kept apart in the record', async () => {
  const { dir, files } = world()
  try {
    ours(files)
    const stall = (open, before) => `${TESTED}✖ a set of 5,200 files (247769.3128ms)\n\nstalled: no test output for 15 minutes; files still open: ${open}\n${before ? `failed before the stall: ${before}\n` : ''}`
    const calls = []
    const steps = fakeSteps(calls, {
      run: async (folder, label, { only = [] } = {}) => {
        calls.push(`run ${label}${only.length > 0 ? ` ${only.join(' ')}` : ''}`)
        if (only.length === 0) return { code: 1, output: stall('test/landScript.test.mjs (at its top level)', 'test/carryGit.test.mjs, test\\cpuStartIdle.test.mjs, test/landScript.test.mjs') }
        return only[0] === 'test/carryGit.test.mjs' ? { code: 0, output: GREEN } : { code: 1, output: red(only[0]) }
      },
    })
    const run = await playOnce({ files, steps })
    assert.deepEqual(calls, ['prepare c1abcdef0000', `run ${ORDINARY_LABEL}`, `run ${RERUN_LABEL} test/carryGit.test.mjs`, `run ${RERUN_LABEL} test/cpuStartIdle.test.mjs`, 'cleanUp'])
    assert.deepEqual([run.outcome, run.failed, run.flaky, run.stalled], ['failed', ['test/landScript.test.mjs', 'test/cpuStartIdle.test.mjs'], ['test/carryGit.test.mjs'], ['test/landScript.test.mjs']])
    assert.equal(run.before, undefined, 'the rerun list is no part of the record')
    const last = readJson(files.results).last
    assert.deepEqual([last.failed, last.stalled, last.flaky], [run.failed, ['test/landScript.test.mjs'], ['test/carryGit.test.mjs']])
    assert.deepEqual(Object.keys(readJson(files.results).probation).sort(), ['test/cpuStartIdle.test.mjs', 'test/landScript.test.mjs'])
    // Every file rerun passes: a stall is still red, with its open file.
    const still = await playOnce({ files, steps: fakeSteps([], { run: async (folder, label, { only = [] } = {}) => (only.length === 0 ? { code: 1, output: stall('test/landScript.test.mjs (at its top level)', 'test/carryGit.test.mjs') } : { code: 0, output: GREEN }) }) })
    assert.deepEqual([still.outcome, still.failed, still.flaky], ['failed', ['test/landScript.test.mjs'], ['test/carryGit.test.mjs']])
    // A stall that named no open file and whose reruns pass is red too (with no file to put on probation).
    const blind = await playOnce({ files, steps: fakeSteps([], { run: async (folder, label, { only = [] } = {}) => (only.length === 0 ? { code: 1, output: stall('none named', 'test/carryGit.test.mjs') } : { code: 0, output: GREEN }) }) })
    assert.deepEqual([blind.outcome, blind.failed, blind.stalled], ['failed', [], []])
    // A stall with nothing failed before it: no rerun at all.
    const lone = []
    const quiet = await playOnce({ files, steps: fakeSteps(lone, { run: async (folder, label, { only = [] } = {}) => { lone.push(only.join(' ')); return { code: 1, output: stall('test/landScript.test.mjs (at its top level)', null) } } }) })
    assert.deepEqual([quiet.outcome, quiet.failed, lone], ['failed', ['test/landScript.test.mjs'], ['prepare c1abcdef0000', '', 'cleanUp']])
    // Chat 1's review: a rerun that could not run (the hold cap) after a stall stays red; the stall is no "could not run" and its
    // open file goes on probation (mutant: the throw kept for stalls).
    writeFileSync(files.results, JSON.stringify({ last: { commit: 'c0', outcome: 'passed', at: iso(Date.now() - HOUR) }, lastGreen: 'c0' }))
    const capped = await playOnce({ files, steps: fakeSteps([], { run: async (folder, label, { only = [] } = {}) => (only.length === 0 ? { code: 1, output: stall('test/landScript.test.mjs (at its top level)', 'test/carryGit.test.mjs') } : { code: STOPPED, output: '' }) }) })
    assert.deepEqual([capped.outcome, capped.failed], ['failed', ['test/landScript.test.mjs', 'test/carryGit.test.mjs']])
    const after = readJson(files.results)
    assert.deepEqual([after.last.outcome, Object.keys(after.probation).sort()], ['failed', ['test/carryGit.test.mjs', 'test/landScript.test.mjs']])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('B1575: the fix step of a stalled run says per file whether it was rerun: left open (not rerun), or failed again alone', () => {
  const both = fixStepOf({ run: { commit: 'c4abcdef', failed: ['test/landScript.test.mjs', 'test/a.test.mjs'], stalled: ['test/landScript.test.mjs'], at: 'T' }, lastGreen: null, goLives: [], log: 'L' }).text
  assert.match(both[0], /failed on main at c4abcde, in a run that stalled: the files it left open were not rerun, the others failed again when run alone\./)
  assert.ok(both.includes('Left open in a stalled run (not rerun): test/landScript.test.mjs.'), both.join('\n'))
  assert.ok(both.includes('Failed again when run alone: test/a.test.mjs.'), both.join('\n'))
  // The board files only the files no open step names (bigSuitePass): the stalled file alone.
  const open = fixStepOf({ run: { commit: 'c4abcdef', failed: ['test/landScript.test.mjs'], stalled: ['test/landScript.test.mjs', 'test/b.test.mjs'], at: 'T' }, lastGreen: null, goLives: [], log: 'L' }).text
  assert.match(open[0], /in a run that stalled: the files it left open were not rerun\./)
  assert.ok(open.includes('Left open in a stalled run (not rerun): test/landScript.test.mjs.'))
  assert.ok(!open.some(line => line.startsWith('Failed again when run alone')))
  // A stall that named no open file says it stalled (chat 1's nit).
  const blind = fixStepOf({ run: { commit: 'c4abcdef', failed: [], stalled: [], why: 'the test run stalled (stalled: no test output for 15 minutes; files still open: none named)', at: 'T' }, lastGreen: null, goLives: [], log: 'L' }).text
  assert.match(blind[0], /in a run that stalled with no open file named \(see the log\)\./)
  // No stall: the line as before.
  const plain = fixStepOf({ run: { commit: 'c4abcdef', failed: ['test/a.test.mjs'], at: 'T' }, lastGreen: null, goLives: [], log: 'L' }).text
  assert.match(plain[0], /failed on main at c4abcde, and each failing file failed again when run alone\./)
  assert.ok(!plain.some(line => /stalled run/.test(line)))
})

test('S9: a runner whose file another took over keeps its hands off: at every phase it stops, records nothing, and removes its folder only when the new runner plays another commit', async () => {
  const { dir, files } = world()
  const taken = { pid: process.pid + 1, startedAt: iso(Date.now()) }
  const take = () => writeFileSync(files.runner, JSON.stringify(taken))
  const cases = [
    ['during prepare', { prepare: (folder, commit, calls) => { calls.push('prepare'); take() } }, ['prepare']],
    ['during the run', { run: async (folder, label, opts, calls) => { calls.push('run'); take(); return { code: 0, output: GREEN } } }, ['prepare', 'run']],
    ['during the rerun alone', {
      run: async (folder, label, { only = [] } = {}, calls) => {
        calls.push(only.length === 0 ? 'run' : 'rerun')
        if (only.length === 0) return { code: 1, output: red('test/a.test.mjs', 'test/b.test.mjs') }
        take()
        return { code: 1, output: red(only[0]) }
      },
    }, ['prepare', 'run', 'rerun']],
  ]
  try {
    for (const [name, over, want] of cases) {
      for (const mainMoved of [false, true]) {
        ours(files)
        rmSync(files.results, { force: true })
        const calls = []
        const steps = fakeSteps(calls, {
          mainHead: (() => { let n = 0; return () => (n++ === 0 || !mainMoved ? 'c1abcdef0000' : 'c2abcdef0000') })(),
          prepare: over.prepare ? (folder, commit) => over.prepare(folder, commit, calls) : () => calls.push('prepare'),
          ...(over.run ? { run: (folder, label, opts) => over.run(folder, label, opts, calls) } : { run: async () => { calls.push('run'); return { code: 0, output: GREEN } } }),
        })
        assert.equal(await playOnce({ files, steps }), null, name)
        assert.deepEqual(calls, mainMoved ? [...want, 'cleanUp'] : want, `${name}, main ${mainMoved ? 'moved' : 'the same'}`)
        assert.deepEqual(readJson(files.results), {}, `${name}: nothing recorded`)
        assert.equal(giveBackRunner(files.runner), false)
        assert.deepEqual(readJson(files.runner), taken)
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('S9: runner() sweeps what a killed runner left, and leaves a runner past 3 hours alone while its big run waits in the idle room', async () => {
  const { dir, lock, files } = world()
  const sleeper = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore', windowsHide: true })
  const was = os.getPriority(0)
  try {
    const old = { pid: sleeper.pid, startedAt: iso(Date.now() - 4 * HOUR) }
    writeFileSync(files.runner, JSON.stringify(old))
    mkdirSync(tool.idleRoomOf(lock))
    const ticket = join(tool.idleRoomOf(lock), `000000000000001-${String(sleeper.pid).padStart(8, '0')}.json`)
    writeFileSync(ticket, JSON.stringify({ pid: sleeper.pid, label: IDLE_LABEL, cwd: join(os.tmpdir(), 'board-big-suite-c1abcdef0'), startedAt: iso(Date.now()), idle: true, order: 2, beat: iso(Date.now()) }))
    const calls = []
    assert.equal(await runner('C:/not-a-repo', { ...process.env, HEAVY_RUN_LOCK: lock }, fakeSteps(calls, { sweep: () => calls.push('sweep') })), null)
    assert.deepEqual(calls, [])
    assert.deepEqual(readJson(files.runner), old)
    // without its run in the queue the old runner is dead: this one sweeps first, then plays
    rmSync(ticket)
    const played = []
    const run = await runner('C:/not-a-repo', { ...process.env, HEAVY_RUN_LOCK: lock }, fakeSteps(played, { sweep: () => played.push('sweep') }))
    assert.equal(run.outcome, 'passed')
    assert.deepEqual(played.slice(0, 2), ['sweep', 'prepare c1abcdef0000'])
    assert.equal(existsSync(files.runner), false, 'its own file given back')
  } finally {
    try { os.setPriority(0, was) } catch { /* keeps it */ }
    sleeper.kill()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('S9: a big run is queued when a live ticket or slot of a big run\'s folder is there: the idle room, the queue and the slots; never another folder\'s or a dead one', async () => {
  const { dir, lock } = world()
  const sleeper = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore', windowsHide: true })
  try {
    const big = { pid: sleeper.pid, label: IDLE_LABEL, cwd: join(os.tmpdir(), 'board-big-suite-c1'), startedAt: iso(Date.now()) }
    assert.equal(bigRunQueued(lock, tool), false)
    for (const folder of [tool.idleRoomOf(lock), tool.settleRoomOf(lock), `${lock}.queue`]) {
      mkdirSync(folder, { recursive: true })
      const file = join(folder, '000000000000001-00000001.json')
      writeFileSync(file, JSON.stringify({ ...big, cwd: join(os.tmpdir(), 'elsewhere') }))
      assert.equal(bigRunQueued(lock, tool), false, `another folder's run in ${folder}`)
      writeFileSync(file, JSON.stringify({ ...big, pid: 999999 }))
      assert.equal(bigRunQueued(lock, tool, () => false), false, `a dead run in ${folder}`)
      writeFileSync(file, JSON.stringify(big))
      assert.equal(bigRunQueued(lock, tool), true, `a big run in ${folder}`)
      rmSync(file)
    }
    writeFileSync(lock, JSON.stringify({ ...big, label: ORDINARY_LABEL }))
    assert.equal(bigRunQueued(lock, tool), true, 'a big run holding the slot')
  } finally {
    sleeper.kill()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('S9: the "runs now" line the runner watches for is the one one-at-a-time writes when a run takes its slot', () => {
  const { dir, lock } = world()
  try {
    const { NODE_TEST_CONTEXT: _context, HEAVY_RUN_HELD: _held, HEAVY_RUN_FIRST: _first, HEAVY_RUN_PRIORITY: _priority, HEAVY_RUN_MASK: _mask, HEAVY_RUN_CORES: _cores, ...plain } = process.env
    const ran = spawnSync(process.execPath, [HELPER, IDLE_LABEL, '--', 'node', '-e', '0'], { encoding: 'utf8', windowsHide: true, env: { ...plain, HEAVY_RUN_LOCK: lock, HEAVY_RUN_POLL_MS: '50' } })
    assert.equal(ran.status, 0, ran.stderr)
    assert.match(ran.stderr, RUNS_NOW)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('S9, the real case (Windows): a big run\'s worktree gets the node_modules junction, and its clean-up removes the junction first, leaves its target whole and removes the worktree', { skip: process.platform !== 'win32' && 'junctions are Windows\'' }, () => {
  const { dir, lock } = world()
  const repo = join(dir, 'repo')
  try {
    mkdirSync(join(repo, 'node_modules', 'happy-dom'), { recursive: true })
    writeFileSync(join(repo, 'node_modules', 'happy-dom', 'marker.txt'), 'keep me')
    writeFileSync(join(repo, 'a.txt'), 'a')
    writeFileSync(join(repo, '.gitignore'), 'node_modules\n')
    const git = (...args) => spawnSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true })
    assert.equal(git('init', '-q', '-b', 'main').status, 0)
    git('add', '-A')
    assert.equal(git('-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'one').status, 0)
    const steps = bigSuiteSteps(repo, { ...process.env, HEAVY_RUN_LOCK: lock })
    const commit = steps.mainHead()
    const folder = join(dir, 'board-big-suite-run')
    steps.prepare(folder, commit)
    assert.equal(readFileSync(join(folder, 'node_modules', 'happy-dom', 'marker.txt'), 'utf8'), 'keep me', 'the junction reaches the checkout\'s node_modules')
    steps.cleanUp(folder)
    assert.equal(existsSync(folder), false, 'the worktree is gone')
    assert.equal(readFileSync(join(repo, 'node_modules', 'happy-dom', 'marker.txt'), 'utf8'), 'keep me', 'the target of the junction is whole')
    assert.doesNotMatch(git('worktree', 'list').stdout, /board-big-suite-run/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('S9: the board\'s pass files a red streak\'s fix step once, as a board fix with its go-lives; filing and starting are apart; a run starts only when due, main is known and no big run lives', async () => {
  const { dir, lock, files } = world()
  try {
    const landings = join(dir, 'landings.jsonl')
    writeFileSync(landings, [{ result: 'landed', branch: 'b9-x', by: 'Worker 9', after: 'c2' }].map(one => JSON.stringify(one)).join('\n'))
    const filed = join(dir, 'filed.json')
    // a fixed afternoon, so the night run never comes in (core review: a real clock between 01:00 and 06:00 made this red)
    const now = local(26, 14)
    writeFileSync(files.results, JSON.stringify(recordRun({ lastGreen: 'c1' }, { commit: 'c2', outcome: 'failed', at: iso(now - 30 * 60000), seconds: 9, failed: ['test/a.test.mjs'] })))
    const made = []
    const started = []
    let make = async call => { made.push(call); return { ok: true, result: { id: `B90${made.length}` } } }
    let read = async () => ({ items: new Map(), activities: [{ name: 'Board' }] })
    let head = 'c2'
    const pass = (at = now) => bigSuitePass({
      lock, tool, landings, filed, now: at, mainHead: async () => head, commitsBetween: async (from) => new Set(from === 'c1' ? ['c2', 'c3'] : []),
      start: () => started.push(1), make: call => make(call), read: () => read(),
    })
    const first = await pass()
    assert.equal(first.filed, 'B901')
    assert.equal(made[0].priority, 'fix')
    assert.equal(made[0].activity, 'Board')
    assert.match(made[0].text.join('\n'), /b9-x \(Worker 9, c2\)/)
    assert.match(made[0].text.join('\n'), /Filed by the board itself/)
    assert.equal(readJson(filed)['red c2 test/a.test.mjs'].id, 'B901')
    assert.equal(first.started, null, 'ran half an hour ago: nothing due')
    await pass()
    assert.equal(made.length, 1, 'filed once')
    // the same red streak on the next commit, the same file: no second step (core review: one step per red streak)
    writeFileSync(files.results, JSON.stringify(recordRun(readJson(files.results), { commit: 'c3', outcome: 'failed', at: iso(now - 20 * 60000), failed: ['test/a.test.mjs'] })))
    await pass()
    assert.equal(made.length, 1, 'one step per streak')
    // another file fails in the streak: a new step is owed; a store that cannot be read files nothing, and a due run still starts
    writeFileSync(files.results, JSON.stringify(recordRun(readJson(files.results), { commit: 'c3', outcome: 'failed', at: iso(now - 10 * 60000), failed: ['test/a.test.mjs', 'test/b.test.mjs'] })))
    read = async () => { throw new Error('the store is held') }
    const held = await pass(now + 2 * HOUR)
    assert.equal(held.filed, null)
    assert.equal(held.started, 'main moved', 'filing and starting are apart')
    assert.deepEqual(Object.keys(readJson(filed)), ['red c2 test/a.test.mjs'], 'no pending mark left behind')
    read = async () => ({ items: new Map(), activities: [{ name: 'Board' }] })
    // a make that throws takes its mark away, and the next pass files it
    make = async () => { throw new Error('the work API is down') }
    await pass()
    assert.deepEqual(Object.keys(readJson(filed)), ['red c2 test/a.test.mjs'])
    make = async call => { made.push(call); return { ok: true, result: { id: `B90${made.length}` } } }
    assert.equal((await pass()).filed, 'B902')
    // a runner alive or no main known: nothing starts
    writeFileSync(files.runner, JSON.stringify({ pid: process.pid, startedAt: iso(now + 4 * HOUR) }))
    assert.equal((await pass(now + 4 * HOUR)).started, null)
    rmSync(files.runner)
    head = null
    assert.equal((await pass(now + 4 * HOUR)).started, null, 'no main known: no runner that would only stop')
    head = 'c3'
    assert.equal((await pass(now + 4 * HOUR)).started, null, 'F95: the same red commit is not run again')
    head = 'c4'
    assert.equal((await pass(now + 4 * HOUR)).started, 'every 4 hours')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('S9, core review: a big suite that could not run three times in a row gets one fix step', async () => {
  const { dir, lock, files } = world()
  try {
    const filed = join(dir, 'filed.json')
    let results = recordRun({}, { commit: 'g', outcome: 'passed', at: iso(local(26, 8)) })
    for (const hour of [9, 10]) results = recordRun(results, { commit: 'x', outcome: 'could not run', at: iso(local(26, hour)), why: 'stopped' })
    writeFileSync(files.results, JSON.stringify(results))
    const made = []
    const pass = (at = local(26, 12)) => bigSuitePass({
      lock, tool, landings: join(dir, 'none.jsonl'), filed, now: at, mainHead: async () => 'x', commitsBetween: async () => new Set(),
      start: () => {}, make: async call => { made.push(call); return { ok: true, result: { id: 'B7' } } }, read: async () => ({ items: new Map(), activities: [{ name: 'Board' }] }),
    })
    await pass()
    assert.equal(made.length, 0, 'two in a row: no step yet')
    writeFileSync(files.results, JSON.stringify(recordRun(results, { commit: 'x', outcome: 'could not run', at: iso(local(26, 11)), why: 'stopped' })))
    await pass()
    await pass()
    // filed once for the streak, also hours later
    await pass(local(26, 16))
    assert.equal(made.length, 1)
    assert.equal(made[0].title, 'Big suite could not run 3 times in a row')
    assert.equal(made[0].priority, 'fix')
    assert.deepEqual(owedOf(readJson(files.results), {}).map(one => one.key), [`not run since ${iso(local(26, 9))}`])
    assert.equal(NOT_RUN_STEP_AFTER, 3)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('S9: the board starts the big suite only on the PC\'s first board, never a board in the temporary folder, and land.ps1 says its word at the gate\'s start', () => {
  const server = readFileSync(new URL('../server.mjs', import.meta.url), 'utf8')
  assert.match(server, /const runsBigSuite = !isDemo && !isShowOnly && historyFrom === undefined\s*&& !resolve\(HERE\)\.toLowerCase\(\)\.startsWith\(resolve\(tmpdir\(\)\)\.toLowerCase\(\)\)\s*&& \(config\.bigSuite \?\? \(firstBoard !== null/)
  assert.match(server, /setInterval\(lookAtBigSuite, BIG_SUITE_LOOK_MS\)/)
  const land = readFileSync(new URL('../tools/land.ps1', import.meta.url), 'utf8')
  assert.match(land, /\$bigTool = Join-Path \$mainDir 'tools\\big-suite\.mjs'/)
  assert.match(land, /Invoke-Native \$node @\(\$bigTool, '--status', '--quiet'\)/)
})

// The second core review (2026-11-26).
test('S9, core review, the real case: steps.run starts one-at-a-time with test.mjs and the files asked, writes the log, and says when it took its slot', { timeout: 60_000 }, async () => {
  const { dir, lock, files } = world()
  try {
    const folder = join(dir, 'board-big-suite-real')
    mkdirSync(join(folder, 'tools'), { recursive: true })
    writeFileSync(join(folder, 'tools', 'one-at-a-time.mjs'), readFileSync(HELPER, 'utf8'))
    writeFileSync(join(folder, 'tools', 'test.mjs'), "console.log('files: ' + process.argv.slice(2).join(' '))\nconsole.log('ℹ tests 1')\nconsole.log('ℹ fail 0')\n")
    const { NODE_TEST_CONTEXT: _context, HEAVY_RUN_HELD: _held, HEAVY_RUN_FIRST: _first, HEAVY_RUN_PRIORITY: _priority, HEAVY_RUN_MASK: _mask, HEAVY_RUN_CORES: _cores, ...plain } = process.env
    const steps = bigSuiteSteps(dir, { ...plain, HEAVY_RUN_LOCK: lock, HEAVY_RUN_POLL_MS: '50' })
    const before = Date.now()
    const ran = await steps.run(folder, RERUN_LABEL, { upgrade: () => false, only: ['test/x.test.mjs'] })
    assert.equal(ran.code, 0, ran.output)
    assert.match(ran.output, /^files: test\/x\.test\.mjs$/m)
    assert.equal(verdictOf(ran.output, ran.code, folder).outcome, 'passed')
    assert.ok(ran.ranAt >= before, 'the moment it took its slot')
    assert.match(readFileSync(files.log, 'utf8'), new RegExp(`===== big suite ${RERUN_LABEL} in .*board-big-suite-real at `))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

/** P4: a big run's folder with the real helper and `lines` as its tools/test.mjs; the env of a run beside no live board or lock. */
function bigWorld(lines) {
  const { dir, lock } = world()
  const folder = join(dir, 'board-big-suite-real')
  mkdirSync(join(folder, 'tools'), { recursive: true })
  writeFileSync(join(folder, 'tools', 'one-at-a-time.mjs'), readFileSync(HELPER, 'utf8'))
  writeFileSync(join(folder, 'tools', 'test.mjs'), lines.join('\n'))
  // A PC of its own with no board on it, so the folder sweep (it fails closed without the list) may run.
  const home = join(dir, 'pc')
  mkdirSync(home, { recursive: true })
  writeFileSync(join(home, 'boards.json'), JSON.stringify({ boards: [] }))
  const { NODE_TEST_CONTEXT: _context, HEAVY_RUN_HELD: _held, HEAVY_RUN_FIRST: _first, HEAVY_RUN_PRIORITY: _priority, HEAVY_RUN_MASK: _mask, HEAVY_RUN_CORES: _cores, HEAVY_RUN_YIELD: _yield, HEAVY_RUN_MARK: _mark, ...plain } = process.env
  const env = { ...plain, HEAVY_RUN_LOCK: lock, HEAVY_RUN_POLL_MS: '50', HEAVY_RUN_SETTLE_MS: '200', WORKER_BOARD_HOME: home }
  return { dir, lock, folder, env, marks: join(folder, 'tools', 'starts.txt') }
}
const untilFile = async (file, check = () => true) => {
  for (const end = Date.now() + 30_000; Date.now() < end && !(existsSync(file) && check(readFileSync(file, 'utf8')));) await new Promise(done => setTimeout(done, 50))
}
const aGate = env => spawnSync(process.execPath, [HELPER, 'gate', '--', 'node', '-e', 'setTimeout(() => {}, 300)'], { encoding: 'utf8', windowsHide: true, env: { ...env, HEAVY_RUN_FIRST: '1' } })

test('P4, the real case: a big run that holds the slot gives way to a gate, starts over after it, and its verdict and its start are the new run\'s', { timeout: 60_000 }, async () => {
  assert.match(ORDINARY_LABEL, /^yield:/, 'an overdue big run waits as an ordinary run that gives way')
  assert.match(RERUN_LABEL, /^yield:/, 'so does the rerun alone of a failing file')
  // The first start says half of a red run and runs on; the second passes at once.
  const { dir, folder, env, marks } = bigWorld([
    "import { appendFileSync, readFileSync } from 'node:fs'",
    "const marks = new URL('starts.txt', import.meta.url)",
    "appendFileSync(marks, 'x')",
    "if (readFileSync(marks, 'utf8').length === 1) { console.log('✖ half of a run that was stopped'); console.log('ℹ fail 3'); setTimeout(() => {}, 60000) }",
    "else { console.log('ℹ tests 1'); console.log('ℹ fail 0') }",
  ])
  try {
    const steps = bigSuiteSteps(dir, env)
    // The idle one gives way too: every big run is started with HEAVY_RUN_YIELD (a plain idle run keeps its slot, core review 7).
    const running = steps.run(folder, IDLE_LABEL, { upgrade: () => false })
    await untilFile(marks, text => text.length === 1)
    const gateCame = Date.now()
    const gate = aGate(env)
    assert.equal(gate.status, 0, gate.stderr)
    const ran = await running
    assert.equal(ran.code, 0, ran.output)
    assert.equal(readFileSync(marks, 'utf8').length, 2, 'the suite started over after the gate')
    assert.doesNotMatch(ran.output, /half of a run|fail 3/, 'nothing of the stopped half')
    assert.equal(verdictOf(ran.output, ran.code, folder).outcome, 'passed')
    assert.ok(ran.ranAt > gateCame, 'the run counts from its new start')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('B1567: steps.run hands the suite no board marks: a board starts it from its own process, and a keeper under test would read WORKER_BOARD_CHILD as its own', { timeout: 60_000 }, async () => {
  const { dir, lock } = world()
  try {
    const folder = join(dir, 'board-big-suite-env')
    mkdirSync(join(folder, 'tools'), { recursive: true })
    writeFileSync(join(folder, 'tools', 'one-at-a-time.mjs'), readFileSync(HELPER, 'utf8'))
    writeFileSync(join(folder, 'tools', 'test.mjs'), "console.log('marks: ' + ['WORKER_BOARD_CHILD', 'WORKER_BOARD_KEY', 'WORKER_BOARD_TOKEN'].map(name => String(process.env[name])).join(' '))\nconsole.log('kept: ' + process.env.B1567_KEPT)\nconsole.log('ℹ fail 0')\n")
    const { NODE_TEST_CONTEXT: _context, HEAVY_RUN_HELD: _held, HEAVY_RUN_FIRST: _first, ...plain } = process.env
    const steps = bigSuiteSteps(dir, { ...plain, HEAVY_RUN_LOCK: lock, HEAVY_RUN_POLL_MS: '50', WORKER_BOARD_CHILD: '1', WORKER_BOARD_KEY: 'k'.repeat(32), WORKER_BOARD_TOKEN: 'a'.repeat(64), B1567_KEPT: 'yes' })
    const ran = await steps.run(folder, RERUN_LABEL, { upgrade: () => false, only: ['test/x.test.mjs'] })
    assert.equal(ran.code, 0, ran.output)
    assert.match(ran.output, /^marks: undefined undefined undefined$/m)
    assert.match(ran.output, /^kept: yes$/m, 'the rest of the env goes on')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('P4, core review 5: only this run\'s own lines count, by its mark: a failing test that quotes a helper\'s "gives way" or "runs now" words keeps the run red', { timeout: 60_000 }, async () => {
  const mark = 'ab12cd34ef567890'
  const gave = `one-at-a-time: yield:big-suite gives way to a gate (its command starts over at its next turn) [${mark}]\n`
  assert.equal([...gave.matchAll(gaveWayOf(mark))].length, 1)
  assert.equal([...`  ${gave}`.matchAll(gaveWayOf(mark))].length, 0, 'only at the start of a line')
  assert.equal([...gave.replace(mark, '0123456789abcdef').matchAll(gaveWayOf(mark))].length, 0, 'another run\'s mark is not this run\'s')
  assert.equal([...gave.replace(` [${mark}]`, '').matchAll(gaveWayOf(mark))].length, 0, 'the words alone are no give-way')
  assert.match(`one-at-a-time: yield:big-suite runs now (waited 3 s) [${mark}]\n`, runsNowOf(mark))
  assert.doesNotMatch('one-at-a-time: yield:big-suite runs now (waited 3 s)\n', runsNowOf(mark))
  // The real case: a red run whose failure text quotes those words (as the P4 queue tests do when they fail), after the summary, where
  // node 24 prints its "failing tests" list.
  const { dir, folder, env } = bigWorld([
    "console.log('ℹ tests 9')",
    "console.log('ℹ fail 1')",
    "console.log('✖ failing tests:')",
    "console.log('test at test\\\\a.test.mjs:1:1')",
    "console.log('one-at-a-time: yield:x gives way to a gate (its command starts over at its next turn)')",
    "console.log('one-at-a-time: yield:x runs now (waited 1 s)')",
    'process.exitCode = 1',
  ])
  try {
    const ran = await bigSuiteSteps(dir, env).run(folder, ORDINARY_LABEL, { upgrade: () => false })
    assert.equal(verdictOf(ran.output, ran.code, folder).outcome, 'failed', ran.output)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('P4, core review 6: at a give-way what the stopped half started outside its tree inside the folder (a keeper a test made through WMI) is ended', { timeout: 90_000, skip: process.platform !== 'win32' && 'WMI is Windows\'' }, async () => {
  // The first start makes a stand-in keeper through WMI (its parent is WMI's, outside the run's tree), with the folder in its command
  // line, and runs on; the second passes at once.
  const { dir, folder, env, marks } = bigWorld([
    "import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'",
    "import { spawnSync } from 'node:child_process'",
    "import { dirname, join } from 'node:path'",
    "import { fileURLToPath } from 'node:url'",
    "const folder = dirname(dirname(fileURLToPath(import.meta.url)))",
    "const marks = join(folder, 'tools', 'starts.txt')",
    "appendFileSync(marks, 'x')",
    "if (readFileSync(marks, 'utf8').length === 1) {",
    "  const line = `\"${process.execPath}\" -e \"setTimeout(() => {}, 60000)\" \"${join(folder, 'keeper')}\"`",
    // Hidden, as src/keeperStart.mjs starts the real keeper (ShowWindow 0): a WMI start without it opens a visible console window.
    "  const made = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', '$class = Get-CimClass -ClassName Win32_ProcessStartup; $startup = New-CimInstance -CimClass $class -ClientOnly -Property @{ ShowWindow = [uint16]0 }; $r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $env:KEEPER_LINE; ProcessStartupInformation = $startup }; [Console]::Out.WriteLine($r.ProcessId)'], { encoding: 'utf8', windowsHide: true, env: { ...process.env, KEEPER_LINE: line } })",
    "  writeFileSync(join(folder, 'keeper.pid'), made.stdout.trim())",
    "  setTimeout(() => {}, 60000)",
    "} else { console.log('ℹ tests 1'); console.log('ℹ fail 0') }",
  ])
  const keeperFile = join(folder, 'keeper.pid')
  let keeper = NaN
  try {
    const running = bigSuiteSteps(dir, env).run(folder, ORDINARY_LABEL, { upgrade: () => false })
    await untilFile(keeperFile, text => /^\d+$/.test(text.trim()))
    keeper = Number(readFileSync(keeperFile, 'utf8').trim())
    assert.ok(tool.pidRuns(keeper), 'the stand-in keeper runs')
    assert.equal(aGate(env).status, 0)
    const ran = await running
    assert.equal(ran.code, 0, ran.output)
    assert.equal(readFileSync(marks, 'utf8').length, 2)
    assert.equal(tool.pidRuns(keeper), false, 'the keeper the stopped half made is gone')
  } finally {
    if (Number.isInteger(keeper) && tool.pidRuns(keeper)) process.kill(keeper)
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }
})

test('S9, core review: at most RERUNS_MAX failing files run again alone (the rest stay red), and a run counts from when it took its slot', async () => {
  const { dir, files } = world()
  try {
    ours(files)
    const failing = Array.from({ length: RERUNS_MAX + 2 }, (_, i) => `test/f${i}.test.mjs`)
    const calls = []
    const ranAt = Date.now() - 2 * HOUR
    const run = await playOnce({
      files,
      steps: fakeSteps(calls, {
        run: async (folder, label, { only = [] } = {}) => {
          calls.push(only.length === 0 ? 'run' : 'rerun')
          return only.length === 0 ? { code: 1, output: red(...failing), ranAt } : { code: 0, output: GREEN, ranAt: Date.now() }
        },
      }),
    })
    assert.equal(calls.filter(one => one === 'rerun').length, RERUNS_MAX)
    assert.deepEqual(run.failed, failing.slice(RERUNS_MAX))
    assert.equal(run.flaky.length, RERUNS_MAX)
    assert.equal(run.at, iso(ranAt), 'the run counts from its slot, not from the runner\'s start')
    assert.equal(RERUNS_MAX, 10)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('S9, core review: a rerun alone counts as a queued big run, and no runner starts beside a queued big run, also one whose runner died', async () => {
  const { dir, lock, files } = world()
  const sleeper = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore', windowsHide: true })
  const was = os.getPriority(0)
  try {
    writeFileSync(lock, JSON.stringify({ pid: sleeper.pid, label: RERUN_LABEL, cwd: join(os.tmpdir(), 'board-big-suite-c1'), startedAt: iso(Date.now()) }))
    assert.equal(bigRunQueued(lock, tool), true)
    // no runner file at all (its runner died): this one does not start, and sweeps nothing
    const calls = []
    assert.equal(await runner('C:/not-a-repo', { ...process.env, HEAVY_RUN_LOCK: lock }, fakeSteps(calls, { sweep: () => calls.push('sweep') })), null)
    assert.deepEqual(calls, [])
    assert.equal(existsSync(files.runner), false)
  } finally {
    try { os.setPriority(0, was) } catch { /* keeps it */ }
    sleeper.kill()
    rmSync(dir, { recursive: true, force: true })
  }
})

// The verifier's round (2026-11-26).
test('S9, verifier: a run that took its slot after midnight is that night\'s run; no second night run after it', () => {
  const green = { commit: 'a', outcome: 'passed' }
  assert.equal(dueNow({ results: { lastStart: iso(local(26, 0, 55)), last: green }, mainHead: 'a', now: local(26, 1, 30) }), null)
  assert.equal(dueNow({ results: { lastStart: iso(local(25, 23, 55)), last: green }, mainHead: 'a', now: local(26, 1, 30) }), 'the night run')
  assert.equal(labelFor({ results: { lastStart: iso(local(26, 0, 55)) }, now: local(26, 1, 30) }).idleUntil, local(26, 4, 55), 'no 05:00 limit once the night run ran')
})

test('S9, verifier: a big run\'s ticket with an old beat (a killed run\'s, its pid maybe reused) is no queued run', () => {
  const { dir, lock } = world()
  try {
    mkdirSync(tool.idleRoomOf(lock))
    const ticket = join(tool.idleRoomOf(lock), '000000000000001-00000001.json')
    const big = { pid: process.pid, label: IDLE_LABEL, cwd: join(os.tmpdir(), 'board-big-suite-c1'), startedAt: iso(Date.now()) }
    writeFileSync(ticket, JSON.stringify({ ...big, beat: iso(Date.now() - 6 * 60000) }))
    assert.equal(bigRunQueued(lock, tool), false)
    writeFileSync(ticket, JSON.stringify({ ...big, beat: iso(Date.now()) }))
    assert.equal(bigRunQueued(lock, tool), true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('S9, verifier: an overdue idle run is stopped only while its ticket waits in the idle room; a room that cannot be read counts as waiting', () => {
  const { dir } = world()
  try {
    const room = join(dir, 'room')
    const folder = join(dir, 'board-big-suite-x')
    assert.equal(waitsInRoom(room, IDLE_LABEL, folder), true, 'no room to read')
    mkdirSync(room)
    assert.equal(waitsInRoom(room, IDLE_LABEL, folder), false, 'an empty room: it has left it (it took its slot)')
    writeFileSync(join(room, 'a.json'), JSON.stringify({ label: IDLE_LABEL, cwd: join(dir, 'board-big-suite-other') }))
    assert.equal(waitsInRoom(room, IDLE_LABEL, folder), false, 'another folder\'s ticket')
    writeFileSync(join(room, 'b.json'), JSON.stringify({ label: IDLE_LABEL, cwd: folder }))
    assert.equal(waitsInRoom(room, IDLE_LABEL, folder), true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('S9, verifier: a rerun alone that could not run makes the big run "could not run", and only test files are run again alone', async () => {
  const { dir, files } = world()
  try {
    ours(files)
    const run = await playOnce({ files, steps: fakeSteps([], { run: async (folder, label, { only = [] } = {}) => (only.length === 0 ? { code: 1, output: red('test/a.test.mjs') } : { code: STOPPED, output: '' }) }) })
    assert.equal(run.outcome, 'could not run')
    assert.match(run.why, /the rerun alone of test\/a\.test\.mjs could not run/)
    const helper = verdictOf("✖ failing tests:\n  location: 'C:/x/src/helper.mjs:3:1'\ntest at test/a.test.mjs:1:1\nℹ tests 2\nℹ fail 2\n", 1)
    assert.deepEqual(helper.failed, ['test/a.test.mjs'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('S9, verifier, the real case (Windows): the sweep removes a killed run\'s worktree junction first and a folder git no longer knows, leaving the junction\'s target whole', { skip: process.platform !== 'win32' && 'junctions are Windows\'' }, () => {
  const { dir, lock } = world()
  const repo = join(dir, 'repo')
  const temp = join(dir, 'temp')
  try {
    mkdirSync(join(repo, 'node_modules', 'happy-dom'), { recursive: true })
    mkdirSync(temp)
    writeFileSync(join(repo, 'node_modules', 'happy-dom', 'marker.txt'), 'keep me')
    writeFileSync(join(repo, '.gitignore'), 'node_modules\n')
    const git = (...args) => spawnSync('git', ['-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8', windowsHide: true })
    git('init', '-q', '-b', 'main')
    git('add', '-A')
    assert.equal(git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'one').status, 0)
    const steps = bigSuiteSteps(repo, { ...process.env, HEAVY_RUN_LOCK: lock })
    const left = join(temp, 'board-big-suite-left')
    steps.prepare(left, steps.mainHead())
    // a folder git no longer knows (its entry pruned), with a junction in it as well
    const stray = join(temp, 'board-big-suite-stray')
    mkdirSync(stray)
    assert.equal(spawnSync('cmd.exe', ['/c', 'mklink', '/J', join(stray, 'node_modules'), join(repo, 'node_modules')], { windowsHide: true }).status, 0)
    writeFileSync(join(stray, 'half.txt'), 'x')
    const other = join(temp, 'not-ours')
    mkdirSync(other)
    steps.sweep(temp)
    assert.equal(existsSync(left), false)
    assert.equal(existsSync(stray), false)
    assert.equal(existsSync(other), true, 'only board-big-suite- folders')
    assert.equal(readFileSync(join(repo, 'node_modules', 'happy-dom', 'marker.txt'), 'utf8'), 'keep me')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('S9, verifier: one step per red streak and file: a shrinking set files nothing, a file an open big-suite step names gets none, a could-not-run streak after a red run is filed', async () => {
  const { dir, lock, files } = world()
  try {
    const filed = join(dir, 'filed.json')
    const now = local(26, 14)
    const made = []
    const openStep = new Map([['B1', { head: new Map([['Title', 'Big suite red on main at c0: 1 test file(s) fail'], ['State', 'in progress']]), sections: new Map([['Text', ['Failing files: test/c.test.mjs.']]]) }]])
    const pass = () => bigSuitePass({
      lock, tool, landings: join(dir, 'none.jsonl'), filed, now, mainHead: async () => null, commitsBetween: async () => new Set(),
      start: () => {}, make: async call => { made.push(call); return { ok: true, result: { id: `B${made.length + 1}` } } },
      read: async () => ({ items: openStep, activities: [{ name: 'Board' }] }),
    })
    let results = recordRun({ lastGreen: 'g' }, { commit: 'r1', outcome: 'failed', at: iso(now - 3 * HOUR), failed: ['test/a.test.mjs', 'test/b.test.mjs', 'test/c.test.mjs'] })
    writeFileSync(files.results, JSON.stringify(results))
    await pass()
    assert.equal(made.length, 1)
    assert.match(made[0].text.join('\n'), /Failing files: test\/a\.test\.mjs, test\/b\.test\.mjs\./, 'c is named by an open step already')
    results = recordRun(results, { commit: 'r2', outcome: 'failed', at: iso(now - 2 * HOUR), failed: ['test/a.test.mjs'] })
    writeFileSync(files.results, JSON.stringify(results))
    await pass()
    assert.equal(made.length, 1, 'b fixed: the set shrank, nothing new')
    for (const hour of [1.5, 1, 0.5]) results = recordRun(results, { commit: 'x', outcome: 'could not run', at: iso(now - hour * HOUR), why: 'stopped' })
    writeFileSync(files.results, JSON.stringify(results))
    await pass()
    assert.equal(made.length, 2)
    assert.equal(made[1].title, 'Big suite could not run 3 times in a row', 'filed after a red run as well')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('S9, verifier: a refused filing is said and tried again only after RETRY_MS; a filing cut off by a stop (its pending mark) waits as long, then is tried again', async () => {
  const { dir, lock, files } = world()
  try {
    const filed = join(dir, 'filed.json')
    const said = []
    let answer = { ok: false, status: 403, why: 'not allowed' }
    const calls = []
    const pass = at => bigSuitePass({
      lock, tool, landings: join(dir, 'none.jsonl'), filed, now: at, mainHead: async () => null, commitsBetween: async () => new Set(),
      start: () => {}, make: async call => { calls.push(call); return answer }, read: async () => ({ items: new Map(), activities: [{ name: 'Board' }] }), say: line => said.push(line),
    })
    const now = local(26, 14)
    writeFileSync(files.results, JSON.stringify(recordRun({}, { commit: 'r1', outcome: 'failed', at: iso(now - HOUR), failed: ['test/a.test.mjs'] })))
    await pass(now)
    assert.equal(calls.length, 1)
    assert.match(said.join('\n'), /refused its fix step .*: not allowed/)
    await pass(now + 10 * 60000)
    assert.equal(calls.length, 1, 'not again within the hour')
    answer = { ok: true, result: { id: 'B5' } }
    assert.equal((await pass(now + RETRY_MS + 1)).filed, 'B5')
    // a pending mark left by a stop: waits RETRY_MS, then filed
    const key = 'red r2 test/b.test.mjs'
    writeFileSync(files.results, JSON.stringify(recordRun({}, { commit: 'r2', outcome: 'failed', at: iso(now), failed: ['test/b.test.mjs'] })))
    writeFileSync(filed, JSON.stringify({ [key]: { pending: true, at: iso(now), streak: 'red r2', files: ['test/b.test.mjs'] } }))
    calls.length = 0
    await pass(now + 30 * 60000)
    assert.equal(calls.length, 0)
    await pass(now + RETRY_MS + 1)
    assert.equal(calls.length, 1)
    assert.equal(readJson(filed)[key].id, 'B5')
    assert.equal(RETRY_MS, HOUR)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('S9, verifier: the server\'s pass is one at a time with a hung time above its look', () => {
  const server = readFileSync(new URL('../server.mjs', import.meta.url), 'utf8')
  assert.match(server, /const lookAtBigSuite = \(\) => loops\.single\('big-suite'/)
  assert.match(server, /\}, \{ staleMs: BIG_SUITE_STALE_MS \}\)\n\s*setInterval\(lookAtBigSuite, BIG_SUITE_LOOK_MS\)/)
  assert.ok(BIG_SUITE_STALE_MS > 10 * 60000)
})

test('B1573 (X264): a run queued at main A that gets its slot after main moved to B tests, records and reruns B; main unmoved records A; a run naming no commit could not run', async () => {
  const { dir, files } = world()
  const A = 'a1a1a1a1a1a1'
  const B = 'b2b2b2b2b2b2'
  try {
    ours(files)
    const calls = []
    const moved = await playOnce({
      files,
      steps: fakeSteps(calls, {
        mainHead: (() => { let n = 0; return () => (n++ === 0 ? A : B) })(),
        prepare: (folder, commit) => calls.push(`prepare ${commit}`),
        run: async (folder, label, { only = [], slot = false } = {}) => {
          calls.push(`run ${only.length > 0 ? only.join(' ') : label}${slot ? ' in its slot' : ''}`)
          if (only.length > 0) return { code: 1, output: `✖ failing tests:\ntest at ${only[0]}:1:1\nℹ tests 1\nℹ fail 1\n` }
          return { code: 1, output: `big suite: tests main at ${B}\n✖ failing tests:\ntest at test/a.test.mjs:1:1\nℹ tests 9\nℹ fail 1\n` }
        },
      }),
    })
    assert.deepEqual(calls, [`prepare ${A}`, `run ${ORDINARY_LABEL} in its slot`, 'run test/a.test.mjs', 'cleanUp'], 'the folder is made at A; only the big run checks out in its slot, the rerun alone stays on what it tested')
    assert.equal(moved.commit, B)
    const results = readJson(files.results)
    assert.equal(results.last.commit, B, 'the record names the commit tested, not the one queued')
    assert.equal(results.redSince, B)
    assert.equal(results.probation['test/a.test.mjs'].commit, B)
    // a green run of B: lastGreen is B
    const green = await playOnce({ files, steps: fakeSteps([], { mainHead: () => A, run: async () => ({ code: 0, output: `big suite: tests main at ${B}\nℹ tests 1\nℹ fail 0\n` }) }) })
    assert.deepEqual([green.outcome, readJson(files.results).lastGreen], ['passed', B])
    // main unmoved: A, as before
    const same = await playOnce({ files, steps: fakeSteps([], { mainHead: () => A, run: async () => ({ code: 0, output: `big suite: tests main at ${A}\nℹ tests 1\nℹ fail 0\n` }) }) })
    assert.equal(readJson(files.results).last.commit, A)
    assert.equal(same.commit, A)
    // a green summary with no line naming the commit: never a green of the queued commit
    const blind = await playOnce({ files, steps: fakeSteps([], { mainHead: () => B, run: async () => ({ code: 0, output: 'ℹ tests 1\nℹ fail 0\n' }) }) })
    assert.equal(blind.outcome, 'could not run')
    assert.match(blind.why, /named no commit it tested/)
    assert.equal(readJson(files.results).lastGreen, A, 'the last green stays the one before')
    assert.equal(testedCommit('one-at-a-time: x runs now\nbig suite: tests main at 0123456789abcdef0123456789abcdef01234567\n'), '0123456789abcdef0123456789abcdef01234567')
    assert.equal(testedCommit('no line'), null)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('B1573, the real case (Windows): a worktree made at A runs in its slot at main\'s newest B, junction whole, and its clean-up removes the junction first', { skip: process.platform !== 'win32' && 'junctions are Windows\'', timeout: 60_000 }, async () => {
  const { dir, lock } = world()
  const repo = join(dir, 'repo')
  try {
    mkdirSync(join(repo, 'node_modules', 'happy-dom'), { recursive: true })
    mkdirSync(join(repo, 'tools'), { recursive: true })
    writeFileSync(join(repo, 'node_modules', 'happy-dom', 'marker.txt'), 'keep me')
    writeFileSync(join(repo, '.gitignore'), 'node_modules\n')
    writeFileSync(join(repo, 'tools', 'one-at-a-time.mjs'), readFileSync(HELPER, 'utf8'))
    const testFile = version => `import { readFileSync } from 'node:fs'\nconsole.log('version ${version}')\nconsole.log('junction: ' + readFileSync('node_modules/happy-dom/marker.txt', 'utf8'))\nconsole.log('ℹ tests 1')\nconsole.log('ℹ fail 0')\n`
    const git = (...args) => spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8', windowsHide: true })
    const commit = (version) => {
      writeFileSync(join(repo, 'tools', 'test.mjs'), testFile(version))
      git('add', '-A')
      assert.equal(git('commit', '-q', '-m', version).status, 0)
    }
    assert.equal(git('init', '-q', '-b', 'main').status, 0)
    commit('A')
    const { NODE_TEST_CONTEXT: _context, HEAVY_RUN_HELD: _held, HEAVY_RUN_FIRST: _first, HEAVY_RUN_PRIORITY: _priority, HEAVY_RUN_MASK: _mask, HEAVY_RUN_CORES: _cores, ...plain } = process.env
    const steps = bigSuiteSteps(repo, { ...plain, HEAVY_RUN_LOCK: lock, HEAVY_RUN_POLL_MS: '50' })
    const A = steps.mainHead()
    const folder = join(dir, 'board-big-suite-slot')
    steps.prepare(folder, A)
    // main moves while the run waits for the PC
    commit('B')
    const B = steps.mainHead()
    assert.notEqual(A, B)
    const ran = await steps.run(folder, ORDINARY_LABEL, { upgrade: () => false, slot: true })
    assert.equal(ran.code, 0, ran.output)
    assert.equal(testedCommit(ran.output), B, ran.output)
    assert.match(ran.output, /^version B$/m, 'the tests of B ran')
    assert.match(ran.output, /^junction: keep me$/m, 'the junction still reaches the checkout\'s node_modules')
    assert.equal(verdictOf(ran.output, ran.code, folder).outcome, 'passed')
    assert.equal(spawnSync('git', ['rev-parse', 'HEAD'], { cwd: folder, encoding: 'utf8', windowsHide: true }).stdout.trim(), B)
    // a rerun alone keeps B, also when main moved again meanwhile
    commit('C')
    const again = await steps.run(folder, RERUN_LABEL, { upgrade: () => false, only: ['test/x.test.mjs'] })
    assert.match(again.output, /^version B$/m)
    // main unreadable: no line, so the run could not run
    const said = []
    assert.equal(await slotRun(join(dir, 'no-repo'), folder, ['node', '-e', '0'], line => said.push(line)), 127)
    assert.equal(testedCommit(said.join('\n')), null)
    steps.cleanUp(folder)
    assert.equal(existsSync(folder), false, 'the worktree is gone')
    assert.equal(readFileSync(join(repo, 'node_modules', 'happy-dom', 'marker.txt'), 'utf8'), 'keep me', 'the target of the junction is whole')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('P4 with B1573 (chat 1\'s re-check, 2026-11-27): the tested commit is the last "tests main at" line with the run\'s mark; a quoted line, another run\'s or one without the mark never counts', () => {
  const mark = 'ab12cd34ef567890'
  const A = 'a'.repeat(40)
  const B = 'b'.repeat(40)
  const line = (commit, with_ = mark) => `big suite: tests main at ${commit}${with_ ? ` [${with_}]` : ''}\n`
  assert.equal(testedCommit(line(A) + 'one-at-a-time: x runs now\n' + line(B), mark), B, 'a missed give-way line: the newest half counts')
  assert.equal(testedCommit(line(A, null), mark), null, 'a test that quotes the words without the mark')
  assert.equal(testedCommit(line(A, '0123456789abcdef'), mark), null, 'another run\'s mark')
  assert.equal(testedCommit(`  ${line(A)}`, mark), null, 'only at the start of a line')
  assert.equal(testedCommit(line(A).replace('\n', '\r\n'), mark), A, 'Windows line ends')
  assert.equal(testedCommit(line(A, null)), A, 'no mark asked: the plain line (the fakes, an old run)')
  assert.equal(testedCommit(line(A)), A, 'no mark asked: a marked line too')
})

test('P4 with B1573 (chat 1, 2026-11-27), the real case (Windows): a big run in its slot at A gives way to a gate, main moves to B meanwhile, and the run starts over with --slot: it tests, says and records B', { skip: process.platform !== 'win32' && 'junctions are Windows\'', timeout: 90_000 }, async () => {
  const { dir, env } = bigWorld([])
  const repo = join(dir, 'repo')
  const starts = join(dir, 'starts.txt')
  try {
    mkdirSync(join(repo, 'node_modules', 'happy-dom'), { recursive: true })
    mkdirSync(join(repo, 'tools'), { recursive: true })
    writeFileSync(join(repo, 'node_modules', 'happy-dom', 'marker.txt'), 'keep me')
    writeFileSync(join(repo, '.gitignore'), 'node_modules\n')
    writeFileSync(join(repo, 'tools', 'one-at-a-time.mjs'), readFileSync(HELPER, 'utf8'))
    // A says half of a red run and holds the slot; B passes at once.
    const testFile = version => version === 'A'
      ? "import { appendFileSync } from 'node:fs'\nappendFileSync(process.env.P4_STARTS, 'A')\nconsole.log('version A')\nconsole.log('ℹ fail 3')\nsetTimeout(() => {}, 60000)\n"
      : "import { appendFileSync } from 'node:fs'\nappendFileSync(process.env.P4_STARTS, 'B')\nconsole.log('version B')\nconsole.log('ℹ tests 1')\nconsole.log('ℹ fail 0')\n"
    const git = (...args) => spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8', windowsHide: true })
    const commit = (version) => {
      writeFileSync(join(repo, 'tools', 'test.mjs'), testFile(version))
      git('add', '-A')
      assert.equal(git('commit', '-q', '-m', version).status, 0)
    }
    assert.equal(git('init', '-q', '-b', 'main').status, 0)
    commit('A')
    const steps = bigSuiteSteps(repo, { ...env, P4_STARTS: starts })
    const A = steps.mainHead()
    const folder = join(dir, 'board-big-suite-slot')
    steps.prepare(folder, A)
    const running = steps.run(folder, ORDINARY_LABEL, { upgrade: () => false, slot: true })
    await untilFile(starts, text => text === 'A')
    // main moves while the run holds the slot; then a gate comes
    commit('B')
    const B = steps.mainHead()
    assert.notEqual(A, B)
    assert.equal(aGate(env).status, 0)
    const ran = await running
    assert.equal(ran.code, 0, ran.output)
    assert.equal(readFileSync(starts, 'utf8'), 'AB', 'it gave way at A and started over at B')
    assert.equal(testedCommit(ran.output, ran.mark), B, ran.output)
    assert.match(ran.output, new RegExp(`^big suite: tests main at ${B} \\[${ran.mark}\\]\\r?$`, 'm'), 'the line carries the run\'s own mark')
    assert.doesNotMatch(ran.output, /version A|fail 3|tests main at [0-9a-f]+\s[\s\S]*tests main at/, 'nothing of the stopped half, one tested commit')
    assert.equal(verdictOf(ran.output, ran.code, folder).outcome, 'passed')
    assert.equal(spawnSync('git', ['rev-parse', 'HEAD'], { cwd: folder, encoding: 'utf8', windowsHide: true }).stdout.trim(), B)
    steps.cleanUp(folder)
    assert.equal(existsSync(folder), false, 'the worktree is gone')
    assert.equal(readFileSync(join(repo, 'node_modules', 'happy-dom', 'marker.txt'), 'utf8'), 'keep me', 'the target of the junction is whole')
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }
})

test('P4 follow-up (B1579, 2026-11-28): a runner whose queue code main changed ends while it waits: at the idle run\'s restart as ordinary (no second run), and when its run says it was ended waiting; it says so and its folder goes', async () => {
  const { dir, files } = world()
  try {
    // The live case: queued at 12:43 on a commit before P4 went live (13:34); main changed the queue code before the 14:04 restart.
    writeFileSync(files.results, JSON.stringify({ last: { at: iso(Date.now() - HOUR), commit: 'c0' }, lastStart: iso(Date.now() - HOUR) }))
    ours(files)
    let clock = Date.now()
    let head = 'c1abcdef0000'
    const calls = []
    const moved = []
    const restarted = await playOnce({
      files, now: () => clock,
      steps: fakeSteps(calls, {
        mainHead: () => head,
        codeMoved: (commit) => { moved.push(commit); return head !== commit },
        run: async (folder, label, { upgrade }) => {
          calls.push(`run ${label}`)
          clock += 4 * HOUR
          head = 'c2p4live000'
          assert.equal(upgrade(), true)
          return { code: null, output: '', upgraded: true }
        },
      }),
    })
    assert.equal(restarted, null, 'nothing ran')
    assert.deepEqual(calls, ['prepare c1abcdef0000', `run ${IDLE_LABEL}`, 'cleanUp'], 'no restart as ordinary on the old code; the folder goes')
    assert.ok(moved.every((one) => one === 'c1abcdef0000'), 'judged against the commit it queued on')
    assert.match(readFileSync(files.log, 'utf8'), /^big suite: main changed the queue code since c1abcdef0: this runner ends while it waits; the board starts one on the new code$/m)
    // Chat 1's review: no loop. The fresh runner the board starts next makes its folder at main's new head, so it queues with the new
    // queue tool, is not ended for it, and runs (as ordinary at once: the ended runner recorded no start, so the run is overdue).
    const fresh = []
    clock = Date.now() + 4 * HOUR
    const next = await playOnce({
      files, now: () => clock,
      steps: fakeSteps(fresh, {
        mainHead: () => head,
        codeMoved: (commit) => { moved.push(commit); return head !== commit },
        run: async (folder, label, { stale }) => {
          fresh.push(`run ${label} in ${folder.slice(-9)}`)
          assert.equal(stale(), false, 'the fresh runner\'s own look finds its code current')
          return { code: 0, output: GREEN }
        },
      }),
    })
    assert.deepEqual(fresh, ['prepare c2p4live000', `run ${ORDINARY_LABEL} in ${'c2p4live000'.slice(0, 9)}`, 'cleanUp'], 'the fresh runner queues on the new main and runs')
    assert.equal(next.outcome, 'passed')
    assert.equal(moved.at(-1), 'c2p4live000', 'judged against its own commit, the new main')
    // A run that was ended waiting (its ticket still in the queue) ends the runner too, with no verdict recorded.
    const before = readFileSync(files.results, 'utf8')
    const calls2 = []
    const waited = await playOnce({ files, steps: fakeSteps(calls2, { mainHead: () => 'c1abcdef0000', codeMoved: () => false, run: async (folder, label) => { calls2.push(`run ${label}`); return { code: null, output: '', stale: true } } }) })
    assert.equal(waited, null)
    assert.equal(readFileSync(files.results, 'utf8'), before, 'no record of a run that never ran')
    assert.equal(calls2.length, 2, 'one queued run, no second')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('P4 follow-up, real git: codeMoved says yes only when main changed the queue or runner code since the commit (another file: no; a commit git does not know: no)', () => {
  const { dir, lock } = world()
  const repo = join(dir, 'repo')
  try {
    mkdirSync(join(repo, 'tools'), { recursive: true })
    mkdirSync(join(repo, 'src'), { recursive: true })
    for (const file of [...RUNNER_CODE, 'tools/other.mjs']) writeFileSync(join(repo, file), '// one\n')
    const git = (...args) => spawnSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true })
    const commit = (message) => assert.equal(git('-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', 'commit', '-q', '-am', message).status, 0)
    assert.equal(git('init', '-q', '-b', 'main').status, 0)
    git('add', '-A')
    commit('one')
    const steps = bigSuiteSteps(repo, { ...process.env, HEAVY_RUN_LOCK: lock })
    const queued = steps.mainHead()
    assert.equal(steps.codeMoved(queued), false, 'main is the commit')
    writeFileSync(join(repo, 'tools', 'other.mjs'), '// two\n')
    commit('another file')
    assert.equal(steps.codeMoved(queued), false, 'a file the runner does not run')
    for (const file of RUNNER_CODE) {
      writeFileSync(join(repo, file), `// changed ${file}\n`)
      commit(file)
      assert.equal(steps.codeMoved(queued), true, file)
      assert.equal(steps.codeMoved(steps.mainHead()), false)
    }
    assert.equal(steps.codeMoved('0123456789abcdef0123456789abcdef01234567'), false, 'a commit git does not know')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// F95, the real case: the run of 2026-11-30 08:41:41Z spanned a sleep (08:57:40-13:02:24Z), stalled with landScript open, and the
// PC's restart cut off carryTwoPc's rerun alone: both went on probation and every count went back to 0. Mutants: the sleep not looked
// at (today), a slept stall red, its reruns run anyway, `lastStart` moved, a could-not-run counted, `last` replaced.
test('F95, the real case: a run that a sleep stalled or cut off counts for nothing: no red, no reset, no could-not-run, and it is still due; without the sleep the same run is red', async () => {
  const { dir, files } = world()
  const HELD = { since: iso(local(27, 12)), commit: 'r0', greens: 1 }
  const before = {
    lastStart: iso(Date.now() - 6 * HOUR), last: { commit: 'c0', outcome: 'passed', at: iso(Date.now() - 6 * HOUR) }, lastTry: { commit: 'c0', outcome: 'passed' }, lastGreen: 'c0',
    couldNotRun: null, notRunInRow: 2, notRunSince: iso(local(28, 9)), redSince: null, probation: { 'test/startBoard.test.mjs': HELD },
  }
  const SLEPT = 244 * 60 * 1000
  const stalled = `${TESTED}✖ two PCs (480663.2336ms)\n\nstalled: no test output for 15 minutes; files still open: test/landScript.test.mjs (F39: two landings)\nfailed before the stall: test/carryTwoPc.test.mjs\n`
  const play = async (answer) => {
    ours(files)
    writeFileSync(files.results, JSON.stringify(before))
    const calls = []
    const run = await playOnce({ files, steps: fakeSteps(calls, { run: async (folder, label, { only = [] } = {}) => { calls.push(only.join(' ')); return answer(only) } }) })
    return { run, calls, after: readJson(files.results) }
  }
  try {
    const full = { 'a stall': { code: 1, output: stalled }, 'a cut-off': { code: 1, output: TESTED }, 'a red with no file named': { code: 1, output: `${TESTED}ℹ tests 9\nℹ fail 1\n` } }
    for (const [what, ended] of Object.entries(full)) {
      const { run, calls, after } = await play(() => ({ ...ended, slept: SLEPT }))
      assert.equal(run.outcome, 'slept', `${what}: ${run.why}`)
      assert.match(run.why, /^the PC slept 244 min during it: /)
      assert.deepEqual(calls, ['prepare c1abcdef0000', '', 'cleanUp'], `${what}: no rerun alone, it counts for nothing whatever they say`)
      assert.deepEqual({ ...after, lastTry: null }, { ...before, lastTry: null }, `${what}: nothing but the last try changed`)
      assert.equal(after.lastTry.outcome, 'slept')
      const endedAt = Date.parse(after.lastTry.at) + after.lastTry.seconds * 1000
      assert.equal(dueNow({ results: after, mainHead: 'c1abcdef0000', now: endedAt + HOUR - 1 }), null, 'not at once (chat 1\'s review: such runs would follow each other)')
      assert.equal(dueNow({ results: { ...after, lastStart: undefined }, mainHead: 'c1abcdef0000', now: endedAt + HOUR - 1 }), null, 'nor as the first run')
      assert.notEqual(dueNow({ results: after, mainHead: 'c1abcdef0000', now: endedAt + HOUR }), null, 'still due, an hour after it ended')
      assert.ok(statusLines(after).some(line => /^big suite: its run of main at c1abcde counts for nothing \(the PC slept 244 min/.test(line)), 'a gate hears why')
      assert.equal(owedOf(after, {}).length, 0, 'no fix step')
    }
    // The same stall without a sleep is red as before, and so is its file that could not be run again alone (B1575).
    const awake = await play(only => (only.length === 0 ? { code: 1, output: stalled, slept: 0 } : { code: 1, output: '', slept: 0 }))
    assert.deepEqual([awake.run.outcome, awake.run.failed], ['failed', ['test/landScript.test.mjs', 'test/carryTwoPc.test.mjs']])
    assert.deepEqual(Object.keys(awake.after.probation).sort(), ['test/carryTwoPc.test.mjs', 'test/landScript.test.mjs', 'test/startBoard.test.mjs'])
    const cut = await play(() => ({ code: 1, output: '', slept: 0 }))
    assert.deepEqual([cut.run.outcome, cut.after.notRunInRow], ['could not run', 3])
    // A green run is green, also one that slept.
    const green = await play(() => ({ code: 0, output: GREEN, slept: SLEPT }))
    assert.equal(green.run.outcome, 'passed')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('F95: after a full run that slept, a file that fails again alone awake is red; one whose rerun slept too, or more failing files than run again alone, make it count for nothing', async () => {
  const { dir, files } = world()
  const play = async (fullFiles, alone) => {
    ours(files)
    rmSync(files.results, { force: true })
    const calls = []
    const run = await playOnce({ files, steps: fakeSteps(calls, { run: async (folder, label, { only = [] } = {}) => { calls.push(only.join(' ')); return only.length === 0 ? { code: 1, output: red(...fullFiles), slept: 10 * 60000 } : alone(only[0]) } }) })
    return { run, calls: calls.filter(one => one.startsWith('test/')) }
  }
  try {
    const real = await play(['test/a.test.mjs', 'test/b.test.mjs'], file => (file === 'test/a.test.mjs' ? { code: 0, output: GREEN, slept: 60000 } : { code: 1, output: red(file), slept: 0 }))
    assert.deepEqual([real.run.outcome, real.run.failed, real.run.flaky], ['failed', ['test/b.test.mjs'], ['test/a.test.mjs']], 'a rerun that passes is a pass, also one that slept')
    const again = await play(['test/a.test.mjs', 'test/b.test.mjs'], () => ({ code: 1, output: red('test/a.test.mjs'), slept: 3 * 60000 }))
    assert.equal(again.run.outcome, 'slept')
    assert.match(again.run.why, /^the PC slept 13 min during it: the rerun alone of test\/a\.test\.mjs: /)
    assert.deepEqual(again.calls, ['test/a.test.mjs'], 'no more reruns')
    assert.deepEqual(readJson(files.results).probation ?? {}, {})
    const many = Array.from({ length: RERUNS_MAX + 1 }, (_, n) => `test/f${n}.test.mjs`)
    const lots = await play(many, file => ({ code: 1, output: red(file), slept: 0 }))
    assert.deepEqual([lots.run.outcome, lots.calls], ['slept', []])
    // A rerun that slept after a full run that did not: the same.
    ours(files)
    const late = await playOnce({ files, steps: fakeSteps([], { run: async (folder, label, { only = [] } = {}) => (only.length === 0 ? { code: 1, output: red('test/a.test.mjs'), slept: 0 } : { code: STOPPED, output: '', slept: 5 * 60000 }) }) })
    assert.equal(late.outcome, 'slept')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('F95, the real case: steps.run says how long the PC slept since it took its slot, never the sleep it waited through', { timeout: 60_000 }, async () => {
  const { dir, folder, env } = bigWorld(["import { writeFileSync } from 'node:fs'", "process.on('exit', () => writeFileSync('done.txt', ''))"])
  try {
    // The second read is the first output's (the "runs now" line): three hours before the slot. The five hours after it come once the
    // tests are done, with no output left: only the read at the run's end sees them.
    let reads = 0
    let asleep = 0
    let woke = false
    const now = () => {
      reads += 1
      if (reads === 2) asleep += 3 * HOUR
      if (!woke && existsSync(join(folder, 'done.txt'))) {
        woke = true
        asleep += 5 * HOUR
      }
      return Date.now() + asleep
    }
    const ran = await bigSuiteSteps(dir, env).run(folder, RERUN_LABEL, { upgrade: () => false, only: ['test/x.test.mjs'], now })
    assert.equal(ran.code, 0, ran.output)
    assert.ok(ran.slept > 4.9 * HOUR && ran.slept < 5.1 * HOUR, `${ran.slept / HOUR} h`)
    const awake = await bigSuiteSteps(dir, env).run(folder, RERUN_LABEL, { upgrade: () => false, only: ['test/x.test.mjs'] })
    assert.equal(awake.slept, 0, 'no sleep')
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
})

// F95, chat 1: mutants: any file on probation is a reason, no limit, the limit kept for the next commit, a run that could not run or
// that came from a red one not counted, the red commit's hourly rerun back.
test('F95: the same commit runs again only for a file with one green that needs its second, at most twice, an hour after the last start: a file that always fails gives no extra run', () => {
  const day = local(26, 9)
  const due = (results, hours, mainHead = 'a') => dueNow({ results, mainHead, now: Date.parse(results.lastStart) + hours * HOUR })
  const run = (results, over) => recordRun(results, { commit: 'a', outcome: 'failed', at: iso(Date.parse(results.lastStart ?? iso(day - HOUR)) + HOUR), failed: ['test/bad.test.mjs'], ...over })
  // A file that always fails: no extra run, whatever the hour, until main moves.
  const alone = run({})
  assert.deepEqual([due(alone, 1), due(alone, 3), due(alone, 9)], [null, null, null])
  assert.equal(due(alone, 1, 'b'), 'main moved')
  // Beside it, a file that passes in this red run has its first green: one extra run gives it its second, and then there is no more.
  const first = run({ probation: { 'test/slow.test.mjs': { greens: 0 } } }, { passed: ['test/slow.test.mjs'] })
  assert.deepEqual([due(first, 0.9), due(first, 1), due(first, 4)], [null, 'a second green', 'every 4 hours'])
  const second = run(first, { passed: ['test/slow.test.mjs'] })
  assert.deepEqual(Object.keys(second.probation), ['test/bad.test.mjs'], 'it left probation, although the other file failed again')
  assert.equal(due(second, 5), null)
  // A green run gives a first green too.
  const green = run({ probation: { 'test/slow.test.mjs': { greens: 0 } } }, { outcome: 'passed', failed: [] })
  assert.equal(due(green, 1), 'a second green')
  // At most twice extra, also when the file never gets its green and when a run could not run; main's next commit starts anew.
  const again = run(first, { passed: [] })
  assert.equal(due(again, 1), 'a second green')
  const twice = run(again, { outcome: 'could not run', failed: [] })
  assert.equal(SAME_COMMIT_EXTRA, 2)
  assert.equal(due(twice, 5), null)
  assert.equal(due(twice, 1, 'b'), 'main moved')
  const next = run(twice, { commit: 'b', passed: [] })
  assert.equal(due(next, 1, 'b'), 'a second green')
  // A run that slept waits an hour from its end, not its start: this one ended half an hour ago.
  const slept = { ...alone, lastStart: iso(day - 9 * HOUR), lastTry: { outcome: 'slept', at: iso(day - 1.5 * HOUR), seconds: 3600 } }
  assert.deepEqual([dueNow({ results: slept, mainHead: 'b', now: day }), dueNow({ results: slept, mainHead: 'b', now: day + HOUR / 2 })], [null, 'every 4 hours'])
  // The night run goes on as before.
  assert.equal(dueNow({ results: alone, mainHead: 'a', now: local(27, 1, 30) }), 'the night run')
})

test('F95, chat 1: a red run gives a green to each probation file its own results show as passed or flaky; the failed ones start anew; one that never started, was still open or was not checked keeps its count', () => {
  const held = greens => ({ since: iso(local(25, 9)), commit: 'r0', greens })
  const before = { probation: { pass0: held(0), pass1: held(1), flaky0: held(0), never1: held(1), open1: held(1), late1: held(1), bad1: held(1), lied1: held(1) } }
  const run = { commit: 'r1', outcome: 'failed', at: iso(local(26, 9)), failed: ['bad1', 'late1', 'lateNew', 'lied1'], flaky: ['flaky0'], unchecked: ['late1', 'lateNew'], passed: ['pass0', 'pass1', 'lied1'] }
  const greens = results => Object.fromEntries(Object.entries(results.probation).map(([file, one]) => [file, one.greens]))
  const after = recordRun(before, run)
  assert.deepEqual(greens(after), { pass0: 1, flaky0: 1, never1: 1, open1: 1, late1: 1, bad1: 0, lied1: 0, lateNew: 0 })
  assert.equal(after.probation.late1.commit, 'r0', 'its entry stays as it was')
  // Chat 1's review: after a stall no file gets a green, flaky or not, also when the stall names no open file.
  for (const stalled of [['open1', 'openNew'], []]) {
    const hung = recordRun(before, { ...run, failed: [...run.failed, ...stalled], stalled, unchecked: [...run.unchecked, ...stalled] })
    assert.deepEqual(greens(hung), { pass0: 0, pass1: 1, flaky0: 0, never1: 1, open1: 1, late1: 1, bad1: 0, lied1: 0, lateNew: 0, ...(stalled.length > 0 ? { openNew: 0 } : {}) })
  }
  // A file the tested commit no longer has leaves probation, after a red run and a green one; never by a run that says nothing.
  assert.equal('never1' in recordRun(before, { ...run, gone: ['never1'] }).probation, false)
  assert.deepEqual(greens(recordRun(before, { ...run, outcome: 'passed', failed: [], gone: ['never1', 'pass0'] })), { flaky0: 1 })
  for (const outcome of ['slept', 'could not run']) assert.equal('never1' in recordRun(before, { ...run, outcome, gone: ['never1'] }).probation, true, outcome)
  assert.equal(after.probation.bad1.commit, 'r1')
  assert.equal(after.last.passed, undefined, 'never in the record: hundreds of names')
  // A red run that names no file cannot say which one failed: no count moves.
  assert.deepEqual(greens(recordRun(before, { ...run, failed: [], unchecked: [], flaky: [] })), greens(before))
})

test('F95: a run\'s own last lines show which files passed: those with a time, less the ones its reporter saw fail; without both, none', async () => {
  const lines = ['test files by time (seconds), 1 files:', '    9.0  test/quoted.test.mjs', 'test files that failed: none', '', 'ℹ fail 1', '', 'test files by time (seconds), 3 files:', '  780.2  test/carryTwoPc.test.mjs', '    6.2  test/work/b.test.mjs', '    0.1  test/c.test.mjs', 'test files that failed: test/carryTwoPc.test.mjs', '']
  assert.deepEqual(passedFiles(lines.join('\r\n')), ['test/work/b.test.mjs', 'test/c.test.mjs'], 'the last list, never one a test quotes')
  assert.deepEqual(passedFiles(lines.slice(0, -2).join('\n')), [], 'no word on which failed')
  assert.deepEqual(passedFiles('ℹ fail 0\n'), [])
  // Through a whole run: a red run's other files get their green, past the limit of reruns a file keeps its count.
  const { dir, files } = world()
  try {
    ours(files)
    const many = Array.from({ length: RERUNS_MAX + 1 }, (_, n) => `test/f${n}.test.mjs`)
    writeFileSync(files.results, JSON.stringify({ probation: { 'test/good.test.mjs': { greens: 0 }, [many.at(-1)]: { greens: 1 }, 'test/absent.test.mjs': { greens: 1 } } }))
    const times = [...many, 'test/good.test.mjs'].map(file => `    1.0  ${file}`).join('\n')
    const run = await playOnce({ files, steps: fakeSteps([], { run: async (folder, label, { only = [] } = {}) => (only.length === 0 ? { code: 1, output: `${red(...many)}\ntest files by time (seconds), ${many.length + 1} files:\n${times}\ntest files that failed: ${many.join(', ')}\n` } : { code: 1, output: red(only[0]) }) }) })
    assert.equal(run.outcome, 'failed')
    const { probation, last } = readJson(files.results)
    assert.deepEqual([probation['test/good.test.mjs'].greens, probation[many.at(-1)].greens, probation['test/absent.test.mjs'].greens, probation[many[0]].greens], [1, 1, 1, 0])
    assert.equal(JSON.stringify(last).includes('test/good.test.mjs'), false)
    // A stall: its open file keeps its count, also when nothing runs again alone, and no file gets a green.
    ours(files)
    writeFileSync(files.results, JSON.stringify({ probation: { 'test/open.test.mjs': { greens: 1 }, 'test/good.test.mjs': { greens: 0 } } }))
    await playOnce({ files, steps: fakeSteps([], { run: async () => ({ code: 1, output: `${TESTED}stalled: no test output for 15 minutes; files still open: test/open.test.mjs (at its top level)\n\ntest files by time (seconds), 1 files:\n    1.0  test/good.test.mjs\ntest files that failed: none\n` }) }) })
    const stalled = readJson(files.results)
    assert.deepEqual([stalled.last.outcome, stalled.probation['test/open.test.mjs'].greens, stalled.probation['test/good.test.mjs'].greens], ['failed', 1, 0])
    // The files the tested commit no longer has: asked of the run's folder, before it goes, and only by a run that ended.
    const asked = []
    const played = async (answer) => {
      ours(files)
      writeFileSync(files.results, JSON.stringify({ probation: { 'test/old.test.mjs': { greens: 1 }, 'test/good.test.mjs': { greens: 0 } } }))
      const order = []
      await playOnce({ files, steps: fakeSteps(order, { run: async () => answer, missing: (folder, names) => { asked.push(names); order.push('missing'); return ['test/old.test.mjs'] } }) })
      return { order, held: Object.keys(readJson(files.results).probation) }
    }
    const green = await played({ code: 0, output: GREEN })
    assert.deepEqual([asked, green.order.slice(-2), green.held], [[['test/old.test.mjs', 'test/good.test.mjs']], ['missing', 'cleanUp'], ['test/good.test.mjs']])
    assert.deepEqual((await played({ code: 1, output: '' })).held, ['test/old.test.mjs', 'test/good.test.mjs'], 'a run that could not run asks nothing')
    assert.equal(asked.length, 1)
    const tested = join(dir, 'tested')
    const { missing } = bigSuiteSteps(dir)
    assert.deepEqual(missing(tested, ['test/x.test.mjs']), [], 'no folder to tell by')
    mkdirSync(join(tested, 'test'), { recursive: true })
    writeFileSync(join(tested, 'test', 'x.test.mjs'), '')
    assert.deepEqual(missing(tested, ['test/x.test.mjs', 'test/y.test.mjs']), ['test/y.test.mjs'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

/** F95: the board's pass as it was on 2026-11-29 (edfaac6e), with its own big-suite code (only where steps are filed is today's). */
async function oldPass(dir) {
  const src = join(dir, 'old-src')
  mkdirSync(src, { recursive: true })
  for (const name of ['bigSuitePass', 'bigSuite', 'lightCheck']) {
    const shown = spawnSync('git', ['show', `edfaac6e:src/${name}.mjs`], { cwd: fileURLToPath(new URL('..', import.meta.url)), encoding: 'utf8', windowsHide: true, maxBuffer: 16 * 1024 * 1024 })
    assert.equal(shown.status, 0, shown.stderr)
    writeFileSync(join(src, `${name}.mjs`), shown.stdout.replace("'./bugs.mjs'", JSON.stringify(new URL('../src/bugs.mjs', import.meta.url).href)))
  }
  return (await import(pathToFileURL(join(src, 'bigSuitePass.mjs')).href)).bigSuitePass
}
/** How many runners `pass` starts with a due run in `dir`. */
async function startsBy(pass, { dir, lock }, over = {}) {
  let started = 0
  await pass({
    lock, tool, landings: join(dir, 'landings.jsonl'), filed: join(dir, 'filed.json'), mainHead: async () => 'b', commitsBetween: async () => new Set(),
    start: () => { started += 1 }, make: async () => null, read: async () => ({ items: new Map(), activities: [] }), ...over,
  })
  return started
}

// The real case: the runners of 2026-11-29 started at 10:33, 13:42, 16:53 and 20:05Z, each over a run that settled after a give-way.
test('F95, replayed on the old code (edfaac6e): a real run settles after it gave way to a gate, its runner past 3 hours: the old pass starts a second runner, the new one does not; once the run is gone it does', { timeout: 120_000 }, async () => {
  const { dir, lock, folder, env, marks } = bigWorld(["import { appendFileSync } from 'node:fs'", "appendFileSync('tools/starts.txt', 'start\\n')", 'setTimeout(() => {}, 100000)'])
  const run = spawn(process.execPath, [join(folder, 'tools', 'one-at-a-time.mjs'), ORDINARY_LABEL, '--', 'node', 'tools/test.mjs'], { cwd: folder, env: { ...env, HEAVY_RUN_YIELD: '1', HEAVY_RUN_SETTLE_MS: '100000' }, stdio: 'ignore', windowsHide: true })
  try {
    await untilFile(marks)
    assert.equal(existsSync(marks), true, 'the big run holds the slot')
    assert.equal(aGate(env).status, 0, 'a gate came and went')
    const settles = () => (existsSync(tool.settleRoomOf(lock)) ? readdirSync(tool.settleRoomOf(lock)).filter(name => name.endsWith(`-${String(run.pid).padStart(8, '0')}.json`)) : [])
    for (const end = Date.now() + 30_000; Date.now() < end && settles().length === 0;) await new Promise(done => setTimeout(done, 50))
    assert.equal(settles().length, 1, 'its ticket waits in the settle room')
    const files = stateFiles(lock)
    const old = await oldPass(dir)
    writeFileSync(files.results, JSON.stringify({ lastStart: iso(Date.now() - 5 * HOUR), last: { commit: 'a', outcome: 'passed' } }))
    writeFileSync(files.runner, JSON.stringify({ pid: process.pid, startedAt: iso(Date.now() - 2.9 * HOUR) }))
    assert.deepEqual([await startsBy(old, { dir, lock }), await startsBy(bigSuitePass, { dir, lock })], [0, 0], 'before the 3 hours are over')
    writeFileSync(files.runner, JSON.stringify({ pid: process.pid, startedAt: iso(Date.now() - 3 * HOUR - 9 * 60000) }))
    assert.equal(await startsBy(old, { dir, lock }), 1, 'the old code: a second runner beside the run that settles')
    assert.equal(await startsBy(bigSuitePass, { dir, lock }), 0, 'the new code: the run is there')
    assert.equal(settles().length, 1, 'it still settles')
    stopTree(run)
    for (const end = Date.now() + 30_000; Date.now() < end && bigRunQueued(lock, tool);) await new Promise(done => setTimeout(done, 100))
    assert.equal(await startsBy(bigSuitePass, { dir, lock }), 1, 'the run is gone: a new one starts')
  } finally {
    stopTree(run)
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }
})

// The real case: the PC woke at 07:57:24Z on 2026-11-30, and a new runner started at 07:57:40Z.
test('F95, replayed on the old code (edfaac6e): at the first look after a sleep every beat is old: the old pass starts a second runner, the new one starts nothing; at its next look it sees the run beat, or starts one when it does not; never two such looks in a row', async () => {
  const { dir, lock, files } = world()
  const sleeper = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore', windowsHide: true })
  try {
    const woke = Date.parse('2026-11-30T07:57:40Z')
    const asleep = Date.parse('2026-11-29T23:02:12Z')
    const ticket = join(tool.idleRoomOf(lock), `000000000000001-${String(sleeper.pid).padStart(8, '0')}.json`)
    mkdirSync(tool.idleRoomOf(lock))
    const beats = at => writeFileSync(ticket, JSON.stringify({ pid: sleeper.pid, label: IDLE_LABEL, cwd: join(os.tmpdir(), 'board-big-suite-edfaac6ee'), startedAt: iso(asleep - HOUR), idle: true, order: 2, beat: iso(at) }))
    beats(asleep)
    writeFileSync(files.results, JSON.stringify({ lastStart: iso(asleep - 5 * HOUR), last: { commit: 'a', outcome: 'passed' } }))
    writeFileSync(files.runner, JSON.stringify({ pid: sleeper.pid, startedAt: iso(asleep - 3 * HOUR) }))
    assert.equal(await startsBy(await oldPass(dir), { dir, lock }, { now: woke }), 1, 'the old code: a second runner at the wake')
    const said = []
    const looks = { at: asleep - 60000 }
    const look = (at, kept = looks) => startsBy(bigSuitePass, { dir, lock }, { now: at, looks: kept, say: line => said.push(line) })
    assert.equal(await look(woke), 0, 'the new code: nothing at the wake')
    assert.match(said.join('\n'), /the first look after a sleep starts nothing/)
    beats(woke + 9.5 * 60000)
    assert.equal(await look(woke + BIG_SUITE_LOOK_MS), 0, 'the next look: the run beats')
    // A ticket that does not beat by then is no run (its process id was used again).
    beats(asleep)
    assert.equal(await look(woke + 2 * BIG_SUITE_LOOK_MS), 1)
    // A look on time is none after a sleep; of two a little late in a row (a slow board) the second starts one.
    assert.equal(await look(woke, { at: woke - BIG_SUITE_LOOK_MS - LATE_LOOK_MS }), 1)
    const late = { at: woke - BIG_SUITE_LOOK_MS - LATE_LOOK_MS - 1 }
    assert.equal(await look(woke, late), 0)
    assert.equal(await look(woke + BIG_SUITE_LOOK_MS + LATE_LOOK_MS + 1, late), 1)
    // Chat 1's review: a look later than a stale beat's age always starts nothing.
    assert.equal(await look(woke, { at: asleep - 60000 }), 0, 'a board that started before the sleep and has not looked yet')
    assert.equal(await look(woke, { at: asleep - 60000, woke: true }), 0, 'the look before the sleep was a little late')
    const twice = { at: asleep - 60000 }
    assert.deepEqual([await look(woke, twice), await look(woke + 5 * HOUR, twice)], [0, 0], 'two sleeps with no look on time between')
    assert.equal(await look(woke, { at: woke - BIG_SUITE_LOOK_MS - tool.BEAT_STALE_MS, woke: true }), 1, 'a beat that old is not stale yet')
    assert.equal(await look(woke, { at: woke - BIG_SUITE_LOOK_MS - tool.BEAT_STALE_MS - 1, woke: true }), 0)
    const server = readFileSync(new URL('../server.mjs', import.meta.url), 'utf8')
    assert.match(server, /const bigSuiteLooks = \{ at: Date\.now\(\) \}\r?\n[\s\S]{0,200}const lookAtBigSuite = /, 'kept between the board\'s passes, from the board\'s start')
    assert.match(server, /await bigSuitePass\(\{[\s\S]{0,250}looks: bigSuiteLooks,/)
  } finally {
    sleeper.kill()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('F95: a run that settles after a give-way still waits, so a runner whose queue code main changed ends there too; without a settle room it does not wait there', () => {
  const { dir, lock } = world()
  try {
    const folder = join(dir, 'board-big-suite-c1')
    for (const room of [tool.idleRoomOf(lock), `${lock}.queue`]) mkdirSync(room)
    assert.equal(stillWaits(lock, ORDINARY_LABEL, folder), false, 'no settle room yet')
    for (const room of [tool.settleRoomOf(lock), tool.idleRoomOf(lock), `${lock}.queue`]) {
      mkdirSync(room, { recursive: true })
      const ticket = join(room, '000000000000001-00000001.json')
      writeFileSync(ticket, JSON.stringify({ pid: 1, label: ORDINARY_LABEL, cwd: folder }))
      assert.equal(stillWaits(lock, ORDINARY_LABEL, folder), true, room)
      assert.equal(stillWaits(lock, ORDINARY_LABEL, join(dir, 'another')), false)
      rmSync(ticket)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// Chat 1 (2026-11-30): 60 minutes awake a hold. Mutants: no limit, the wall clock, HEAVY_RUN_MAX_MS for it, the tree left running,
// another code, the limit on the full run or on the reruns alone only, the line not said.
test('F95: a big run and a rerun alone hold their slot at most 60 minutes awake: past it the tests end with what they started, the run "could not run" and says why; a sleep does not count, gaps just under the threshold do', { timeout: 120_000 }, async () => {
  assert.equal(BIG_RUN_MAX_MS, 60 * 60 * 1000)
  const folder = mkdtempSync(join(os.tmpdir(), 'big-limit-'))
  try {
    const said = []
    const node = code => [process.execPath, '-e', code]
    const play = (code, over) => runLimited(node(code), { folder, say: line => said.push(line), env: { ...process.env, WORKER_BOARD_HOME: join(folder, 'no-boards') }, ...over })
    assert.equal(await play('process.exit(3)'), 3, 'its own code')
    // A sleep of five hours while it runs, with a limit of one.
    let reads = 0
    assert.equal(await play('setTimeout(() => process.exit(4), 1500)', { lookMs: 50, now: () => { reads += 1; return Date.now() + (reads > 5 ? 5 * HOUR : 0) } }), 4)
    assert.ok(reads > 6, 'read after the sleep')
    assert.deepEqual(said, [])
    // Looks just under the threshold: 60 minutes pass in 31 of them.
    let busy = 0
    const step = tool.sleepGapOf(50) - 1
    assert.equal(await play('setTimeout(() => {}, 60000)', { lookMs: 50, now: () => { busy += 1; return busy * step } }), STOPPED)
    assert.ok(busy >= 30 && busy <= 35, `stopped at read ${busy}`)
    assert.deepEqual(said, ['big suite: stopped after 60 minutes awake, its limit', 'big suite: still open at its limit: none named'])
    assert.deepEqual(verdictOf(`${said.join('\n')}\n`, STOPPED), { outcome: 'could not run', failed: [], why: 'stopped after 60 minutes awake, its limit; files still open: none named', limit: true })
    const many = verdictOf(`${said[0]}\nbig suite: still open at its limit: ${'test/a.test.mjs (a case), '.repeat(40)}\n`, STOPPED).why
    assert.ok(many.length < 500 && many.endsWith('...'), 'the record has the first of them, the log all')
    assert.equal(verdictOf('', STOPPED).limit, undefined)
    assert.match(verdictOf('', STOPPED).why, /hold cap/)
  } finally {
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
})

test('F95, the real case: steps.run\'s rerun alone and the slot mode stop at the limit inside their slot: the slot is free, what they started is gone, no limit of the queue\'s own is set, and three such runs in a row get the step', { timeout: 120_000 }, async () => {
  const hang = [
    "import { spawn } from 'node:child_process'", "import { writeFileSync } from 'node:fs'",
    "const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 100000)'], { stdio: 'ignore', windowsHide: true })",
    "writeFileSync('child.pid', String(child.pid))",
    // Outside the tree too (its launcher ends), in the run's folder: how a test's board started through WMI looks.
    "const launcher = \"const { spawn } = require('node:child_process'); const one = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 100000)', process.cwd()], { detached: true, stdio: 'ignore', windowsHide: true }); one.unref(); require('node:fs').writeFileSync('outside.pid', String(one.pid))\"",
    "spawn(process.execPath, ['-e', launcher], { stdio: 'ignore', windowsHide: true })",
    "console.log(`limits: ${process.env.HEAVY_RUN_MAX_MS ?? 'none'} ${process.env.BIG_SUITE_MAX_MS ?? 'none'}`)",
    'setTimeout(() => {}, 100000)',
  ]
  const { dir, lock, folder, env } = bigWorld(hang)
  let other = null
  const gone = async (pid, ms = 10_000) => {
    for (const end = Date.now() + ms; Date.now() < end; await new Promise(done => setTimeout(done, 100))) {
      try { process.kill(pid, 0) } catch { return true }
    }
    return false
  }
  try {
    const { HEAVY_RUN_MAX_MS: _max, ...plain } = env
    // Another run in a slot of its own, of two.
    const elsewhere = join(dir, 'elsewhere')
    mkdirSync(elsewhere)
    other = spawn(process.execPath, [HELPER, 'other', '--', 'node', '-e', 'setTimeout(() => {}, 100000)'], { cwd: elsewhere, env: { ...plain, HEAVY_RUN_SLOTS: '2' }, stdio: 'ignore', windowsHide: true })
    await untilFile(lock)
    const holds = JSON.parse(readFileSync(lock, 'utf8'))
    assert.deepEqual([holds.label, holds.pid], ['other', other.pid])
    const ran = await bigSuiteSteps(dir, { ...plain, HEAVY_RUN_SLOTS: '2', BIG_SUITE_MAX_MS: '5000' }).run(folder, RERUN_LABEL, { upgrade: () => false, only: ['test/x.test.mjs'] })
    assert.equal(ran.code, STOPPED, ran.output)
    assert.match(ran.output, /^limits: none none$/m, 'the tests see neither limit')
    assert.deepEqual(verdictOf(ran.output, ran.code, folder), { outcome: 'could not run', failed: [], why: 'stopped after 5 seconds awake, its limit; files still open: none named', limit: true })
    assert.equal(existsSync(tool.slotPath(lock, 2)), false, 'its slot is free')
    const still = JSON.parse(readFileSync(lock, 'utf8'))
    assert.deepEqual([still.label, still.pid, still.since], ['other', other.pid, holds.since], 'the other run keeps its slot')
    assert.equal(await gone(other.pid, 500), false, 'and runs on')
    for (const name of ['child.pid', ...(process.platform === 'win32' ? ['outside.pid'] : [])]) assert.equal(await gone(Number(readFileSync(join(folder, name), 'utf8'))), true, `what the tests started ended: ${name}`)
    // The slot mode, in a real repository's worktree.
    const repo = join(dir, 'repo')
    const work = join(dir, 'board-big-suite-slot')
    mkdirSync(repo)
    const git = (...args) => assert.equal(spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8', windowsHide: true }).status, 0, args.join(' '))
    git('init', '-q', '-b', 'main')
    git('commit', '-q', '--allow-empty', '-m', 'main')
    git('worktree', 'add', '-q', '--detach', work)
    const said = []
    assert.equal(await slotRun(repo, work, [process.execPath, '-e', 'setTimeout(() => {}, 100000)'], line => said.push(line), '', { maxMs: 1000, env: plain }), STOPPED)
    assert.match(said.join('\n'), /^big suite: tests main at [0-9a-f]{40}\nbig suite: stopped after 1 seconds awake, its limit\nbig suite: still open at its limit: none named$/)
    // The slot mode takes the command line's limit too (the queue's own, by which a waiting run judges other holders, is never set: above).
    const source = readFileSync(new URL('../tools/big-suite.mjs', import.meta.url), 'utf8')
    assert.match(source, /slotRun\(argv\[1\], process\.cwd\(\), [^\n]+, undefined, mark, limits\)/)
    let results = {}
    for (const hour of [9, 10, 11]) results = recordRun(results, { commit: 'a', outcome: 'could not run', at: iso(local(26, hour)), why: 'stopped after 60 minutes awake, its limit' })
    assert.deepEqual(owedOf(results, {}).map(one => one.kind), ['not run'])
    assert.ok(statusLines(results).some(line => /could not run main at a \(stopped after 60 minutes awake, its limit\)/.test(line)))
  } finally {
    if (other !== null) stopTree(other)
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }
})

// Chat 1's review of 4021a47c: four runs stopped at their limit after a gap of 160 s were `slept` each time: due again at once, with no
// step. Mutants: the limit not looked at for the full run, for a rerun alone, the sum of the sleeps back in the catch.
test('F95: a run stopped at its own limit "could not run", also when it slept, and so does one whose rerun alone hit it: its start moves, and three in a row get the step', async () => {
  const { dir, files } = world()
  const LIMIT = 'big suite: stopped after 60 minutes awake, its limit\nbig suite: still open at its limit: test/a.test.mjs (at its top level)\n'
  const GAP = 160 * 1000
  const play = (answer) => {
    ours(files)
    return playOnce({ files, steps: fakeSteps([], { run: async (folder, label, { only = [] } = {}) => answer(only) }) })
  }
  try {
    writeFileSync(files.results, JSON.stringify({ lastStart: iso(Date.now() - 5 * HOUR), last: { commit: 'c0', outcome: 'passed' } }))
    for (const count of [1, 2, 3]) {
      const run = await play(() => ({ code: STOPPED, output: `${TESTED}${LIMIT}`, slept: GAP }))
      assert.deepEqual([run.outcome, run.why], ['could not run', 'stopped after 60 minutes awake, its limit; files still open: test/a.test.mjs (at its top level)'])
      const results = readJson(files.results)
      assert.deepEqual([results.notRunInRow, results.lastStart], [count, run.at])
      assert.equal(dueNow({ results, mainHead: 'c9', now: Date.parse(run.at) + HOUR / 2 }), null, 'the hour after its start holds')
    }
    assert.deepEqual(owedOf(readJson(files.results), {}).map(one => one.kind), ['not run'])
    // A full run that slept and ended red: a rerun alone that hits its limit, awake or not, is no sleep either; nor one that cannot start.
    for (const [alone, why] of [[{ code: STOPPED, output: LIMIT, slept: 0 }, /its limit/], [{ code: STOPPED, output: LIMIT, slept: GAP }, /its limit/], [{ code: 127, output: '', slept: 0 }, /could not run/]]) {
      rmSync(files.results, { force: true })
      const run = await play(only => (only.length === 0 ? { code: 1, output: red('test/a.test.mjs'), slept: GAP } : alone))
      assert.deepEqual([run.outcome, readJson(files.results).notRunInRow], ['could not run', 1])
      assert.match(run.why, why)
    }
    // The queue's own cap, and a run that names no commit, are still `slept` after a sleep.
    for (const answer of [{ code: STOPPED, output: TESTED, slept: GAP }, { code: 0, output: GREEN.replace(TESTED, ''), slept: GAP }]) assert.equal((await play(() => answer)).outcome, 'slept')
    assert.equal((await play(() => ({ code: 0, output: GREEN.replace(TESTED, ''), slept: 0 }))).outcome, 'could not run')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('F95, the real case: at its limit a run names the files still open, before the stall watchdog would; no run a test starts gets the reporter\'s file, and it is gone afterwards', { timeout: 60_000 }, async () => {
  const folder = mkdtempSync(join(os.tmpdir(), 'big-open-'))
  try {
    writeFileSync(join(folder, 'ends.test.mjs'), "import test from 'node:test'\ntest('ends', () => {})\n")
    writeFileSync(join(folder, 'hangs.test.mjs'), "import { writeFileSync } from 'node:fs'\nwriteFileSync('seen.txt', process.env.TEST_EVENTS_FILE ?? 'none')\nsetInterval(() => {}, 1000)\nawait new Promise(() => {})\n")
    const { NODE_TEST_CONTEXT: _context, HEAVY_RUN_HELD: _held, HEAVY_RUN_PRIORITY: _priority, HEAVY_RUN_MASK: _mask, HEAVY_RUN_CORES: _cores, ...plain } = process.env
    const own = fileURLToPath(new URL('../tools/', import.meta.url))
    const ran = spawnSync(process.execPath, [join(own, 'big-suite.mjs'), '--alone', '--', process.execPath, join(own, 'test.mjs'), 'ends.test.mjs', 'hangs.test.mjs'], { cwd: folder, encoding: 'utf8', windowsHide: true, timeout: 50_000, env: { ...plain, BIG_SUITE_MAX_MS: '8000', TEMP: folder, TMP: folder, TMPDIR: folder, WORKER_BOARD_HOME: join(folder, 'no-boards') } })
    assert.equal(ran.status, STOPPED, ran.stdout + ran.stderr)
    assert.match(ran.stdout, /^big suite: stopped after 8 seconds awake, its limit\r?\nbig suite: still open at its limit: hangs\.test\.mjs \(at its top level\)\r?$/m)
    assert.equal(readFileSync(join(folder, 'seen.txt'), 'utf8'), 'none')
    assert.deepEqual(readdirSync(folder).filter(name => name.startsWith('big-suite-open-')), [])
    assert.equal(verdictOf(ran.stdout, ran.status).why, 'stopped after 8 seconds awake, its limit; files still open: hangs.test.mjs (at its top level)')
  } finally {
    rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }
})

// Chat 1's review: node --test sends the end of b-fails at once, but holds its failure back behind a-hangs; its time then looked like a pass.
test('F95, the real case: a file that fails after one that hangs gets no green from the stalled run, and neither does one that passes; a run that ends says which failed', { timeout: 120_000 }, async () => {
  const { dir, files } = world()
  try {
    const folder = join(dir, 'run')
    mkdirSync(join(folder, 'test'), { recursive: true })
    const hang = join(folder, 'test', 'a-hangs.test.mjs')
    writeFileSync(hang, 'setInterval(() => {}, 1000)\nawait new Promise(() => {})\n')
    writeFileSync(join(folder, 'test', 'b-fails.test.mjs'), "import assert from 'node:assert'\nimport test from 'node:test'\ntest('b', () => assert.equal(1, 2))\n")
    writeFileSync(join(folder, 'test', 'c-passes.test.mjs'), "import test from 'node:test'\ntest('c', () => {})\n")
    const { NODE_TEST_CONTEXT: _context, HEAVY_RUN_PRIORITY: _priority, ...env } = process.env
    const play = async () => {
      let text = ''
      const out = { write: (chunk) => { text += String(chunk); return true } }
      const start = (program, args, options) => spawn(program, args, { ...options, env })
      const code = await runTests({ files: ['test/**/*.test.mjs'], cores: 8, start, setPriority: () => {}, timeoutMs: 60_000, stallMs: 10_000, watchMs: 250, out, err: out, cwd: folder, env: { ...env, WORKER_BOARD_HOME: join(dir, 'no-boards') } })
      return { code, text }
    }
    const names = ['test/a-hangs.test.mjs', 'test/b-fails.test.mjs', 'test/c-passes.test.mjs']
    const stalled = await play()
    assert.match(stalled.text, /^stalled: .*files still open: test\/a-hangs\.test\.mjs/m)
    for (const name of names.slice(1)) assert.match(stalled.text, new RegExp(`^ +\\d+\\.\\d {2}${name}$`, 'm'), `${name} ended`)
    ours(files)
    writeFileSync(files.results, JSON.stringify({ probation: Object.fromEntries(names.map(name => [name, { greens: 1 }])) }))
    const run = await playOnce({ files, steps: fakeSteps([], { run: async () => ({ code: stalled.code, output: `${TESTED}${stalled.text}`, slept: 0 }) }) })
    assert.equal(run.outcome, 'failed')
    assert.deepEqual(Object.fromEntries(Object.entries(readJson(files.results).probation).map(([name, held]) => [name, held.greens])), Object.fromEntries(names.map(name => [name, 1])))
    // Without the hang the run ends, and says which file failed.
    rmSync(hang)
    const ended = await play()
    assert.equal(ended.code, 1)
    assert.match(ended.text, /^test files that failed: test\/b-fails\.test\.mjs$/m)
    assert.deepEqual(passedFiles(ended.text), ['test/c-passes.test.mjs'])
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }
})
