// F168 (chat 2, 2026-12-12): what a go-live's waits looked like from outside the queue was partly wrong words and partly an older
// copy of the queue. B1643's gate waited 1,390 s behind yield:b1902-load2, run by its worktree's own copy from before B1901's bound;
// F166's rerun "waited 367 s" while the run log says 0 (its words counted from its gate's place). These cases pin the words: a run
// that keeps an earlier place says how long it waited itself, and a waiter names a holder that runs an older copy (the rules mark).
import '../src/gitEnv.mjs' // first (F125)
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after } from 'node:test'
import { fileURLToPath } from 'node:url'
import * as tool from '../tools/one-at-a-time.mjs'
import { readTestQueue } from '../src/testQueue.mjs'
import { periodReport } from '../src/slotsCompare.mjs'

const { RULES_MARK, runLogPath } = tool
const HELPER = fileURLToPath(new URL('../tools/one-at-a-time.mjs', import.meta.url))
const scratch = mkdtempSync(join(tmpdir(), 'queue-rules-test-'))
const running = new Set()
let counter = 0

after(() => {
  for (const child of running) child.kill()
  rmSync(scratch, { recursive: true, force: true })
})

function newLock() {
  const folder = join(scratch, `lock-${++counter}`)
  mkdirSync(folder)
  return join(folder, 'heavy.lock')
}

// As test/oneAtATime.test.mjs: this test's lock, a short poll and say, one slot, no fence, no HEAVY_RUN_HELD or HEAVY_RUN_FIRST of npm test.
function envFor(lock, extra = {}) {
  const { HEAVY_RUN_HELD: _held, HEAVY_RUN_FIRST: _first, HEAVY_RUN_PRIORITY: _priority, HEAVY_RUN_MASK: _mask, HEAVY_RUN_CORES: _cores, HEAVY_RUN_MAX_MS: _maxMs, ...plain } = process.env
  return { ...plain, HEAVY_RUN_LOCK: lock, HEAVY_RUN_POLL_MS: '50', HEAVY_RUN_SAY_MS: '200', HEAVY_RUN_SLOTS: '1', ...extra }
}

function start(lock, label, command, extra = {}) {
  const child = spawn(process.execPath, [HELPER, label, '--', ...command], { env: envFor(lock, extra), stdio: ['ignore', 'pipe', 'pipe'] })
  running.add(child)
  const run = { child, out: '', err: '' }
  child.stdout.on('data', (data) => (run.out += data))
  child.stderr.on('data', (data) => (run.err += data))
  run.done = new Promise((resolve) => child.on('close', (code) => {
    running.delete(child)
    resolve({ code, out: run.out, err: run.err })
  }))
  return run
}

const node = (code) => [process.execPath, '-e', code]

async function until(check, what, ms = 15000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  assert.fail(`timed out waiting for ${typeof what === 'function' ? what() : what}`)
}

/** A holder's lock as a copy writes it while it runs (this test's own process is its live pid), with `more` beside. */
function holderLock(more = {}) {
  const now = new Date().toISOString()
  return { pid: process.pid, label: 'held-run', cwd: 'C:/elsewhere', since: now, ticket: 'x', order: tool.ORDER_MARK, lanes: tool.LANES_MARK, startedAt: now, beat: now, ...more }
}

test('F168, the case of F166\'s rerun: a run that keeps an earlier place (HEAVY_RUN_CAME_AT 20 min ago) says how long it waited itself, and the place it kept', async () => {
  const lock = newLock()
  const result = await start(lock, 'rerun', node('0'), { HEAVY_RUN_FIRST: '1', HEAVY_RUN_CAME_AT: String(Date.now() - 20 * 60_000) }).done
  assert.equal(result.code, 0, result.err)
  const said = result.err.match(/one-at-a-time: rerun runs now \(waited (\d+) s; it kept the place of (\d\d:\d\d) in the line\)/)
  assert.ok(said, `the words of its turn: ${result.err}`)
  assert.ok(Number(said[1]) < 10, `it waited ${said[1]} s by its own clock, not the 1,200 s since its place`)
  const line = JSON.parse(readFileSync(runLogPath({ HEAVY_RUN_LOCK: lock }), 'utf8').trim().split('\n').at(-1))
  assert.ok(line.waitedS < 10, 'the run log says the same')
})

test('F168: a run that keeps no earlier place says only how long it waited', async () => {
  const result = await start(newLock(), 'plain', node('0')).done
  assert.match(result.err, /one-at-a-time: plain runs now \(waited \d+ s\)/)
  assert.doesNotMatch(result.err, /kept the place/)
})

test('F168: a holder\'s lock and its run-log line carry the rules mark and the path of the copy that runs it', async () => {
  const lock = newLock()
  const run = start(lock, 'marked', node(`process.stdout.write(require('fs').readFileSync(${JSON.stringify(lock)}, 'utf8'))`))
  const result = await run.done
  assert.equal(result.code, 0, result.err)
  const held = JSON.parse(result.out)
  assert.equal(held.rules, RULES_MARK, 'the lock says its rules')
  assert.equal(String(held.script).toLowerCase(), HELPER.toLowerCase(), 'and which copy runs it')
  const line = JSON.parse(readFileSync(runLogPath({ HEAVY_RUN_LOCK: lock }), 'utf8').trim().split('\n').at(-1))
  assert.equal(line.rules, RULES_MARK)
  assert.equal(String(line.script).toLowerCase(), HELPER.toLowerCase(), 'the run log names the copy too')
  assert.ok(Number.isInteger(RULES_MARK) && RULES_MARK >= 1, 'the mark is a whole number, so a lower one is older')
})

test('F168, the case of B1643\'s gate: a waiter names a holder whose lock has no rules mark, or a lower one, as an older copy of the queue', async () => {
  for (const [what, more, older] of [['no mark', {}, true], ['a lower mark', { rules: RULES_MARK - 1 }, true], ['this mark', { rules: RULES_MARK, script: 'C:/copy/one-at-a-time.mjs' }, false]]) {
    const lock = newLock()
    writeFileSync(lock, JSON.stringify(holderLock(more)))
    const run = start(lock, 'waiter', node('0'))
    await until(() => /waiting for held-run in /.test(run.err), () => `the waiter's line (${what}): ${run.err}`)
    rmSync(lock, { force: true })
    const result = await run.done
    assert.equal(result.code, 0, result.err)
    const line = result.err.split('\n').find((one) => one.includes('waiting for held-run'))
    if (older) assert.match(line, /\(since \d\d:\d\d; an older copy of the queue: rules mark (none|\d+), this copy's \d+\)/, `${what}: ${line}`)
    else assert.doesNotMatch(line, /older copy/, `${what}: ${line}`)
  }
})

test('F168: the board\'s readers of the queue read a lock and a run log with the rules mark and the copy as they read them without', () => {
  const lock = newLock()
  const plain = holderLock()
  writeFileSync(lock, JSON.stringify(plain))
  const before = readTestQueue({ tool, env: { HEAVY_RUN_LOCK: lock }, runs: () => true })
  writeFileSync(lock, JSON.stringify({ ...plain, rules: RULES_MARK, script: HELPER }))
  const marked = readTestQueue({ tool, env: { HEAVY_RUN_LOCK: lock }, runs: () => true })
  assert.equal(before.length, 1, 'the holder is read')
  assert.deepEqual(marked, before, 'the test queue on the board: the same rows')
  const at = Date.parse('2026-12-12T03:00:00Z')
  const line = (n, more) => JSON.stringify({ at: new Date(at + n * 60_000).toISOString(), label: `run-${n}`, cwd: 'C:/somewhere', first: n === 0, slots: 2, waitedS: 5, ranS: 120, exit: 0, fence: 'full', stopped: null, ...more })
  const period = { from: new Date(at - 60_000).toISOString(), to: new Date(at + 60 * 60_000).toISOString(), slots: 2 }
  const runsOf = (more) => [0, 1, 2].map((n) => line(n, more)).join('\n')
  assert.deepEqual(periodReport(period, { runsText: runsOf({ rules: RULES_MARK, script: HELPER }) }), periodReport(period, { runsText: runsOf({}) }), 'the slots comparison: the same report')
})
