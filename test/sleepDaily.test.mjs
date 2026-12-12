// F169 (c): the sleep pool's daily measurement (tools/sleepDaily.mjs; src/sleepPool.mjs dueFiles, listTextOf). Once a day, after a landing,
// land.ps1 has main's copy start it hidden and detached; it takes the strict set's files that have no entry, a changed one or one over its
// band, waits in the queue for a quiet PC, measures them alone in a worktree of its own at main's head and writes the list in the data
// folder. These cases: which files are due, when it may start, what it starts and how, and that its worktree goes on every way out.
import '../src/gitEnv.mjs' // first (F125)
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import test from 'node:test'

import { contentHash, dueFiles, listTextOf, SLEEP_DATA, SLEEP_LIST } from '../src/sleepPool.mjs'
import { listPathOf } from '../tools/sleepBound.mjs'
import { DAILY_MOST, LABEL, measureQueued, runDaily, spawnJob, startDaily, startWhy, WAIT_MS } from '../tools/sleepDaily.mjs'
import { waitFor } from './waitFor.mjs'

const HASH = 'a'.repeat(64)
const entry = (file, more = {}) => ({ file, hash: HASH, wallS: 60, cpuS: 6, threads: 0.1, measured: '2026-12-07', measuredAt: '2026-12-07T08:00:00.000Z', band: [55, 65], ...more })
const row = (file, med) => ({ file, med, p10: med * 0.95, p90: med * 1.05, fixed: 0.9 })

test('F169 (c): the due files: of the strict set\'s files of 20 s or more, those with no entry, a changed one or one over its band; longest first, at most six', () => {
  const strict = [row('test/fresh.test.mjs', 90), row('test/none.test.mjs', 40), row('test/changed.test.mjs', 60), row('test/over.test.mjs', 30), row('test/short.test.mjs', 12)]
  const entries = [entry('test/fresh.test.mjs'), entry('test/changed.test.mjs'), entry('test/over.test.mjs')]
  const hashOf = (file) => (file === 'test/changed.test.mjs' ? 'b'.repeat(64) : HASH)
  const drift = new Map([['test/over.test.mjs', { since: '2026-12-10', seconds: 99, limit: 81.25 }]])
  assert.deepEqual(dueFiles({ strict, entries, hashOf, drift }), [
    { file: 'test/changed.test.mjs', why: 'changed' },
    { file: 'test/none.test.mjs', why: 'no entry' },
    { file: 'test/over.test.mjs', why: 'over its band since 2026-12-10' },
  ])
  // A path's case and slashes are one file (the logs write test\\X on Windows).
  assert.deepEqual(dueFiles({ strict: [row('test\\Fresh.test.mjs', 90)], entries, hashOf, drift }), [])
  // At most `most`, the longest first: the biggest saving goes first, the rest roll to the next day.
  const many = Array.from({ length: 9 }, (_, n) => row(`test/f${n}.test.mjs`, 20 + n))
  const due = dueFiles({ strict: many, entries: [], hashOf, drift: new Map() })
  assert.equal(DAILY_MOST, 6)
  assert.deepEqual(due.map((one) => one.file), ['test/f8.test.mjs', 'test/f7.test.mjs', 'test/f6.test.mjs', 'test/f5.test.mjs', 'test/f4.test.mjs', 'test/f3.test.mjs'])
  assert.deepEqual(dueFiles({ strict: many, entries: [], hashOf, drift: new Map(), most: 2 }).length, 2)
})

test('F169 (c): the list is the main checkout\'s data list; without one, for one release, the repo\'s test/sleep-bound.json', () => {
  assert.equal(SLEEP_DATA, 'sleep-bound.json')
  const disk = new Map([[join('D:', 'data', SLEEP_DATA), Buffer.from('{"entries":[]}\n')], [join('R:', SLEEP_LIST), Buffer.from('{"entries":[1]}\n')]])
  const read = (file) => disk.get(file) ?? null
  assert.deepEqual(listTextOf({ data: join('D:', 'data'), repo: 'R:', read }), { text: '{"entries":[]}\n', from: 'data' })
  disk.delete(join('D:', 'data', SLEEP_DATA))
  assert.deepEqual(listTextOf({ data: join('D:', 'data'), repo: 'R:', read }), { text: '{"entries":[1]}\n', from: 'repo' })
  disk.clear()
  assert.deepEqual(listTextOf({ data: join('D:', 'data'), repo: 'R:', read }), { text: null, from: null })
  // No data folder known (no main checkout found): the repo's list straight away.
  disk.set(join('R:', SLEEP_LIST), Buffer.from('{"entries":[2]}\n'))
  assert.deepEqual(listTextOf({ data: null, repo: 'R:', read }), { text: '{"entries":[2]}\n', from: 'repo' })
})

test('F169 (c): it starts once a day, never beside a measurement of its own that still runs', () => {
  const at = Date.parse('2026-12-12T09:00:00Z')
  assert.equal(startWhy({ state: null, today: '2026-12-12', alive: () => false, now: at }), null)
  assert.match(startWhy({ state: { day: '2026-12-12', pid: 7, at }, today: '2026-12-12', alive: () => false, now: at + 1000 }), /^started today already \(\d\d:\d\d\)$/)
  // Yesterday's still waits for a quiet PC: none beside it. Gone, or older than its whole wait and hold: a new one may start.
  const yesterday = { day: '2026-12-11', pid: 7, at: at - 3_600_000 }
  assert.match(startWhy({ state: yesterday, today: '2026-12-12', alive: (pid) => pid === 7, now: at }), /^one still runs \(pid 7 since \d\d:\d\d\)$/)
  assert.equal(startWhy({ state: yesterday, today: '2026-12-12', alive: () => false, now: at }), null)
  assert.equal(startWhy({ state: { ...yesterday, at: at - WAIT_MS - 3 * 3_600_000 }, today: '2026-12-12', alive: () => true, now: at }), null)
  // A state that cannot be read starts it (the safe side: one more measurement).
  assert.equal(startWhy({ state: { nonsense: true }, today: '2026-12-12', alive: () => true, now: at }), null)
})

test('F169 (c): the start: nothing due starts nothing; due files start one job with their names, and the state says so', () => {
  const at = Date.parse('2026-12-12T09:00:00Z')
  const disk = new Map()
  const read = (file) => disk.get(file) ?? null
  const write = (file, text) => disk.set(file, Buffer.from(text))
  const started = []
  const spawn = (job) => {
    started.push(job)
    return 4242
  }
  const board = join('B:', 'board')
  const data = join('B:', 'board', 'data')
  const base = { board, data, temp: join('T:', 'tmp'), now: at, read, write, alive: () => false, spawn }
  // Only a file under 20 s in the strict set: it gains a sleep pool nothing, so nothing is due.
  const none = startDaily({ ...base, strictOf: () => [row('test/short.test.mjs', 12)] })
  assert.deepEqual(none, { started: false, why: 'nothing is due' })
  assert.equal(started.length, 0)
  assert.equal(disk.has(join(data, 'sleep-daily.json')), false, 'nothing due: no day used up')
  const due = startDaily({ ...base, strictOf: () => [row('test/a.test.mjs', 40), row('test/b.test.mjs', 30)] })
  assert.deepEqual(due, { started: true, files: ['test/a.test.mjs', 'test/b.test.mjs'], pid: 4242, log: join(data, 'sleep-daily.log') })
  assert.deepEqual(started, [{ board, data, temp: join('T:', 'tmp'), files: ['test/a.test.mjs', 'test/b.test.mjs'], log: join(data, 'sleep-daily.log') }])
  const state = JSON.parse(disk.get(join(data, 'sleep-daily.json')).toString('utf8'))
  assert.deepEqual(state, { day: '2026-12-12', at, pid: 4242, files: ['test/a.test.mjs', 'test/b.test.mjs'] })
  // The same day again: refused, and it says why.
  assert.match(startDaily({ ...base, strictOf: () => [row('test/a.test.mjs', 40)] }).why, /^started today already/)
  assert.equal(started.length, 1)
})

test('F169 (c): the start reads the entries from the data list (else the repo\'s) and each file\'s hash from the board', () => {
  const at = Date.parse('2026-12-12T09:00:00Z')
  const board = join('B:', 'board')
  const data = join('B:', 'board', 'data')
  const bytes = Buffer.from('A')
  const disk = new Map([[join(board, 'test', 'a.test.mjs'), bytes], [join(data, SLEEP_DATA), Buffer.from(JSON.stringify({ entries: [entry('test/a.test.mjs', { hash: contentHash(bytes) })] }))]])
  const read = (file) => disk.get(file) ?? null
  const base = { board, data, temp: 'T:', now: at, read, write: () => {}, alive: () => false, spawn: () => 1, strictOf: () => [row('test/a.test.mjs', 40)] }
  assert.equal(startDaily(base).started, false)
  disk.set(join(board, 'test', 'a.test.mjs'), Buffer.from('A changed'))
  assert.deepEqual(startDaily(base).files, ['test/a.test.mjs'])
})

test('F169 (c): the job, real git: a worktree at main\'s head with the packages linked, measured there, and removed on every way out, a failure too', async (t) => {
  const root = mkdtempSync(join(os.tmpdir(), 'sleep-daily-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const board = join(root, 'board')
  mkdirSync(join(board, 'node_modules', 'some-package'), { recursive: true })
  writeFileSync(join(board, 'node_modules', 'some-package', 'index.js'), '// kept\n')
  writeFileSync(join(board, '.gitignore'), 'node_modules/\ndata/\n')
  writeFileSync(join(board, 'a.txt'), 'main\n')
  const git = (...args) => {
    const run = spawnSync('git', ['-C', board, '-c', 'commit.gpgsign=false', '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { encoding: 'utf8', windowsHide: true })
    assert.equal(run.status, 0, `git ${args.join(' ')}: ${run.stderr}`)
    return run.stdout
  }
  git('init', '-q', '-b', 'main')
  git('add', '-A')
  git('commit', '-q', '-m', 'main')
  const head = git('rev-parse', 'HEAD').trim()
  const temp = join(root, 'temp')
  mkdirSync(temp)
  const lines = []
  const seen = {}
  // The way out by a failure: the measurement throws after it looked at its folder.
  const failing = await runDaily({ board, data: join(board, 'data'), temp, files: ['test/a.test.mjs'], log: (line) => lines.push(line), measure: async ({ cwd, list }) => {
    seen.cwd = cwd
    seen.list = list
    seen.head = spawnSync('git', ['-C', cwd, 'rev-parse', 'HEAD'], { encoding: 'utf8', windowsHide: true }).stdout.trim()
    seen.linked = existsSync(join(cwd, 'node_modules', 'some-package', 'index.js'))
    throw new Error('a fault made on purpose')
  } })
  assert.equal(failing.ok, false)
  assert.equal(seen.head, head, 'the worktree is at main\'s head')
  assert.equal(seen.linked, true, 'its packages are the main checkout\'s, linked')
  assert.equal(seen.list, join(board, 'data', 'sleep-bound.json'))
  assert.equal(existsSync(seen.cwd), false, 'the worktree is gone after the failure')
  assert.equal(readdirSync(temp).length, 0)
  assert.equal(git('worktree', 'list', '--porcelain').match(/^worktree /gm).length, 1, 'git keeps no worktree of it')
  assert.equal(readFileSync(join(board, 'node_modules', 'some-package', 'index.js'), 'utf8'), '// kept\n', 'the link went alone: the packages stay')
  assert.ok(lines.some((line) => /failed: a fault made on purpose/.test(line)), lines.join('\n'))
  assert.ok(lines.some((line) => /worktree removed/.test(line)), lines.join('\n'))
  // The way out by a good end: the same, and the measurement's code is the job's answer.
  const good = await runDaily({ board, data: join(board, 'data'), temp, files: ['test/a.test.mjs'], log: () => {}, measure: async ({ cwd }) => {
    seen.cwd = cwd
    return { code: 0, ranNow: true }
  } })
  assert.equal(good.ok, true)
  assert.equal(existsSync(seen.cwd), false)
  assert.equal(git('worktree', 'list', '--porcelain').match(/^worktree /gm).length, 1)
})

test('F169 (c): the measurement goes through main\'s queue as a yield measure job that waits for a quiet PC; with no turn in its wait, its files roll to the next day', async (t) => {
  const root = mkdtempSync(join(os.tmpdir(), 'sleep-daily-queue-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const board = join(root, 'board')
  mkdirSync(join(board, 'tools'), { recursive: true })
  const said = join(root, 'said.json')
  // A made-up queue: it writes what it was given, and says "runs now" only when told to.
  writeFileSync(join(board, 'tools', 'one-at-a-time.mjs'), `import { writeFileSync } from 'node:fs'
writeFileSync(${JSON.stringify(said)}, JSON.stringify({ argv: process.argv.slice(2), idle: process.env.HEAVY_RUN_IDLE ?? null, cwd: process.cwd() }))
if (process.env.FAKE_TURN === '1') { console.log('one-at-a-time: ${LABEL} runs now (waited 0 s)'); setTimeout(() => process.exit(0), 600) } else { console.log('waiting for someone (since 09:00)'); setInterval(() => {}, 1000) }
`)
  const cwd = join(root, 'wt')
  mkdirSync(cwd)
  const lines = []
  const list = join(root, 'data', 'sleep-bound.json')
  const never = await measureQueued({ board, cwd, files: ['test/a.test.mjs', 'test/b.test.mjs'], list, waitMs: 400, log: (line) => lines.push(line), env: { ...process.env, FAKE_TURN: '0' } })
  assert.deepEqual(never, { code: null, ranNow: false })
  const given = JSON.parse(readFileSync(said, 'utf8'))
  assert.deepEqual(given.argv, [LABEL, '--', 'node', 'tools/sleepBound.mjs', 'measure', '--list', list, 'test/a.test.mjs', 'test/b.test.mjs'])
  assert.equal(given.idle, '1', 'it waits for a quiet PC')
  assert.equal(given.cwd.toLowerCase(), cwd.toLowerCase(), 'in its worktree, never the board\'s folder')
  assert.equal(lines.some((line) => line.startsWith('waiting for')), false, 'the queue\'s waiting lines stay out of the log')
  // Its turn came before the end of its wait: never stopped, though the run outlasts the wait.
  const ran = await measureQueued({ board, cwd, files: ['test/a.test.mjs'], list, waitMs: 200, log: (line) => lines.push(line), env: { ...process.env, FAKE_TURN: '1' } })
  assert.deepEqual(ran, { code: 0, ranNow: true })
  assert.ok(lines.some((line) => line.includes('runs now')), lines.join('\n'))
  assert.equal(WAIT_MS, 20 * 3_600_000)
})

test('F169 (c): the job is started hidden and on its own: the start returns at once, the job writes its log in the data folder', async (t) => {
  const root = mkdtempSync(join(os.tmpdir(), 'sleep-daily-spawn-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const board = join(root, 'board')
  mkdirSync(join(board, 'tools'), { recursive: true })
  mkdirSync(join(board, 'data'))
  const marker = join(root, 'ran.json')
  writeFileSync(join(board, 'tools', 'sleepDaily.mjs'), `import { writeFileSync } from 'node:fs'
setTimeout(() => { console.log('the job ran'); writeFileSync(${JSON.stringify(marker)}, JSON.stringify(process.argv.slice(2))) }, 300)
`)
  const log = join(board, 'data', 'sleep-daily.log')
  const began = Date.now()
  const pid = spawnJob({ board, data: join(board, 'data'), temp: join(root, 'temp'), files: ['test/a.test.mjs'], log })
  assert.ok(Number.isInteger(pid) && pid > 0)
  assert.ok(Date.now() - began < 2000, 'the start waits for nothing')
  assert.equal(existsSync(marker), false, 'it returned before the job ended')
  await waitFor(() => existsSync(marker), 'the job\'s mark', 15_000)
  assert.deepEqual(JSON.parse(readFileSync(marker, 'utf8')), ['run', '--board', board, '--data', join(board, 'data'), '--temp', join(root, 'temp'), 'test/a.test.mjs'])
  await waitFor(() => existsSync(log) && readFileSync(log, 'utf8').includes('the job ran'), 'the job\'s log line', 15_000)
})

test('F169 (c): a measurement writes the main checkout\'s data list, or the file --list names; with no main checkout, the repo\'s list', () => {
  assert.deepEqual(listPathOf(['test/a.test.mjs'], join('M:', 'main')), { list: join('M:', 'main', 'data', 'sleep-bound.json'), asked: ['test/a.test.mjs'] })
  assert.deepEqual(listPathOf(['--list', join('D:', 'x.json'), 'test/a.test.mjs'], join('M:', 'main')), { list: join('D:', 'x.json'), asked: ['test/a.test.mjs'] })
  assert.deepEqual(listPathOf([], null), { list: SLEEP_LIST, asked: [] })
})

test('F169 (c): a start whose output a caller reads (land.ps1 reads it to its end) ends at once: the job keeps none of its pipes', async (t) => {
  const root = mkdtempSync(join(os.tmpdir(), 'sleep-daily-pipe-'))
  const stop = join(root, 'stop')
  const alive = join(root, 'alive')
  // The job's folder is in the root: it goes once the job has ended (Windows keeps a running process's folder).
  t.after(async () => {
    writeFileSync(stop, '')
    const pid = existsSync(alive) ? Number(readFileSync(alive, 'utf8')) : null
    if (pid) await waitFor(() => { try { process.kill(pid, 0); return false } catch { return true } }, 'the made-up job ends', 15_000)
    rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
  })
  const board = join(root, 'board')
  mkdirSync(join(board, 'tools'), { recursive: true })
  // The made-up job lives until the stop file comes.
  writeFileSync(join(board, 'tools', 'sleepDaily.mjs'), `import { existsSync, writeFileSync } from 'node:fs'
writeFileSync(${JSON.stringify(alive)}, String(process.pid))
const look = setInterval(() => { if (existsSync(${JSON.stringify(stop)})) { clearInterval(look) } }, 100)
`)
  const tool = pathToFileURL(join(process.cwd(), 'tools', 'sleepDaily.mjs')).href
  const caller = `import { spawnJob } from ${JSON.stringify(tool)}
console.log(JSON.stringify({ pid: spawnJob({ board: ${JSON.stringify(board)}, data: ${JSON.stringify(join(board, 'data'))}, temp: ${JSON.stringify(root)}, files: ['test/a.test.mjs'], log: ${JSON.stringify(join(board, 'data', 'sleep-daily.log'))} }) }))`
  const began = Date.now()
  const ran = spawnSync(process.execPath, ['--input-type=module', '-e', caller], { encoding: 'utf8', windowsHide: true, timeout: 20_000, stdio: ['ignore', 'pipe', 'pipe'] })
  assert.equal(ran.status, 0, ran.stderr)
  assert.ok(Date.now() - began < 15_000, 'the caller read to the end while the job still runs')
  await waitFor(() => existsSync(alive), 'the job runs', 15_000)
  assert.equal(existsSync(stop), false, 'the job was still running when the caller had read everything')
})
