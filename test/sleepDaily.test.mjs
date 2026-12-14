// F169 (c): the sleep pool's daily measurement (tools/sleepDaily.mjs; src/sleepPool.mjs dueFiles, listTextOf). Once a day, after a landing,
// land.ps1 has main's copy start it, made by WMI so that it holds no handle of the go-live's (chat 1's review, 2). It takes the strict set's
// files that have no entry, a changed one or one over its band, and waits in the queue for a quiet PC holding nothing; inside its turn it
// makes a worktree of its own at main's head, measures there one file at a time and removes the worktree on every way out (review, 1). A
// gate never waits for it: after a give-way it takes a new place in the line, so its turn is never kept (review, 3). These cases: which
// files are due, when it may start, what it starts and how, its queue, its turn, and what a stopped turn leaves (swept by the next).
import '../src/gitEnv.mjs' // first (F125)
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import test from 'node:test'

import { contentHash, dueFiles, listTextOf, SLEEP_DATA, SLEEP_LIST } from '../src/sleepPool.mjs'
import { listPathOf } from '../tools/sleepBound.mjs'
import { DAILY_MOST, HARD_MS, LABEL, leftoversOf, measureQueued, QUIET_WAIT_MS, runJob, runTurn, startDaily, startedNear, startJob, startWhy, sweepLeftovers, WAIT_MS } from '../tools/sleepDaily.mjs'
import { loadedLine } from '../tools/sleepBound.mjs'
import { removeTaskFolder } from '../tools/remove-task-folder.mjs'
import { waitFor } from './waitFor.mjs'

const HASH = 'a'.repeat(64)
const entry = (file, more = {}) => ({ file, hash: HASH, wallS: 60, cpuS: 6, threads: 0.1, measured: '2026-12-07', measuredAt: '2026-12-07T08:00:00.000Z', band: [55, 65], ...more })
const record = (file, more = {}) => ({ file, hash: HASH, measured: '2026-12-07', measuredAt: '2026-12-07T08:00:00.000Z', why: 'busy', band: [55, 65], ...more })
const row = (file, med) => ({ file, med, p10: med * 0.95, p90: med * 1.05, fixed: 0.9 })
/** The test's environment without the queue's and the go-live's words (this test may itself run under the queue). */
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(?:HEAVY_RUN_|GOLIVE_)/.test(name)))
const gone = (pid) => {
  try {
    process.kill(pid, 0)
    return false
  } catch {
    return true
  }
}
const killTree = (pid) => spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
const lower = (file) => file.replace(/\\/g, '/').toLowerCase()

/** A git repository in `board` with packages, a .gitignore and `files`, in one commit: its git (throws on a failure). */
function boardRepo(board, files = {}) {
  mkdirSync(join(board, 'node_modules', 'some-package'), { recursive: true })
  writeFileSync(join(board, 'node_modules', 'some-package', 'index.js'), '// kept\n')
  writeFileSync(join(board, '.gitignore'), 'node_modules/\ndata/\ntools/one-at-a-time.mjs\n')
  writeFileSync(join(board, 'a.txt'), 'main\n')
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(board, name, '..'), { recursive: true })
    writeFileSync(join(board, name), text)
  }
  const git = (...args) => {
    const run = spawnSync('git', ['-C', board, '-c', 'commit.gpgsign=false', '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { encoding: 'utf8', windowsHide: true })
    assert.equal(run.status, 0, `git ${args.join(' ')}: ${run.stderr}`)
    return run.stdout
  }
  git('init', '-q', '-b', 'main')
  git('add', '-A')
  git('commit', '-q', '-m', 'main')
  return git
}
const worktrees = (git) => git('worktree', 'list', '--porcelain').match(/^worktree /gm).length
const headOf = (folder) => spawnSync('git', ['-C', folder, 'rev-parse', 'HEAD'], { encoding: 'utf8', windowsHide: true }).stdout.trim()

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

test('F169 (c), review 4: a file measured but not pooled (busy, noisy, failed, short) is due again only on new content or a stale band', () => {
  const strict = [row('test/busy.test.mjs', 90), row('test/changed.test.mjs', 60), row('test/over.test.mjs', 30)]
  const notPooled = [record('test/busy.test.mjs'), record('test/changed.test.mjs', { why: 'noisy' }), record('test/over.test.mjs', { why: 'failed' })]
  const hashOf = (file) => (file === 'test/changed.test.mjs' ? 'b'.repeat(64) : HASH)
  const drift = new Map([['test/over.test.mjs', { since: '2026-12-10', seconds: 99, limit: 81.25 }]])
  assert.deepEqual(dueFiles({ strict, entries: [], notPooled, hashOf, drift }), [
    { file: 'test/changed.test.mjs', why: 'changed' },
    { file: 'test/over.test.mjs', why: 'over its band since 2026-12-10' },
  ])
  // Without its record each was due every day, as a file with no entry.
  assert.deepEqual(dueFiles({ strict, entries: [], hashOf, drift: new Map() }).map((one) => one.why), ['no entry', 'no entry', 'no entry'])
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
  // Review (cheap 1): the data list is outside git now, so a broken one is passed over for the repo's, and the answer says why.
  disk.set(join('D:', 'data', SLEEP_DATA), Buffer.from('{"entries":[{"file'))
  assert.deepEqual(listTextOf({ data: join('D:', 'data'), repo: 'R:', read }), { text: '{"entries":[2]}\n', from: 'repo', fault: 'data/sleep-bound.json is not JSON' })
  disk.set(join('D:', 'data', SLEEP_DATA), Buffer.from(JSON.stringify({ entries: [entry('test/a.test.mjs', { threads: 3 })] })))
  assert.match(listTextOf({ data: join('D:', 'data'), repo: 'R:', read }).fault, /^data\/sleep-bound\.json: test\/a\.test\.mjs: its threads are missing or over/)
})

test('F169 (c): it starts once a day, never beside a measurement of its own that still runs', () => {
  const at = Date.parse('2026-12-12T09:00:00Z')
  assert.equal(startWhy({ state: null, today: '2026-12-12', alive: () => false, now: at }), null)
  assert.match(startWhy({ state: { day: '2026-12-12', pid: 7, at }, today: '2026-12-12', alive: () => false, now: at + 1000 }), /^started today already \(\d\d:\d\d\)$/)
  // Yesterday's still waits for a quiet PC: none beside it. Gone, or older than its whole wait and hold: a new one may start.
  const yesterday = { day: '2026-12-11', pid: 7, at: at - 3_600_000 }
  const asked = []
  assert.match(startWhy({ state: yesterday, today: '2026-12-12', alive: (pid, since) => asked.push([pid, since]) > 0, now: at }), /^one still runs \(pid 7 since \d\d:\d\d\)$/)
  assert.deepEqual(asked, [[7, at - 3_600_000]], 'its pid is asked with the time its job started')
  assert.equal(startWhy({ state: yesterday, today: '2026-12-12', alive: () => false, now: at }), null)
  assert.equal(startWhy({ state: { ...yesterday, at: at - WAIT_MS - 3 * 3_600_000 }, today: '2026-12-12', alive: () => true, now: at }), null)
  // A state that cannot be read starts it (the safe side: one more measurement).
  assert.equal(startWhy({ state: { nonsense: true }, today: '2026-12-12', alive: () => true, now: at }), null)
})

test('F169 (c), review (cheap 3): its job counts as running only when that pid\'s process started when the state says; the whole job ends before that age', () => {
  const at = Date.parse('2026-12-12T09:00:00Z')
  assert.equal(startedNear(at + 5_000, at), true, 'WMI made it seconds after the state\'s time')
  assert.equal(startedNear(at - 30_000, at), true)
  assert.equal(startedNear(at + 3 * 60_000, at), false, 'a later process that got the pid again')
  assert.equal(startedNear(at - 3_600_000, at), false, 'an older one')
  assert.equal(startedNear(Number.NaN, at), false)
  // The job is stopped after HARD_MS, before the age (its wait, the queue's hold of 120 min and an hour) past which a start no longer
  // asks its pid: never a second job beside a live one.
  assert.ok(HARD_MS > WAIT_MS)
  assert.ok(HARD_MS < WAIT_MS + 3 * 3_600_000)
})

test('F169 (c): the start: nothing due starts nothing; due files start one job with their names, and the state says so', async () => {
  const at = Date.parse('2026-12-12T09:00:00Z')
  const disk = new Map()
  const read = (file) => disk.get(file) ?? null
  const write = (file, text) => disk.set(file, Buffer.from(text))
  const started = []
  const start = async (job) => {
    started.push(job)
    return { pid: 4242, why: null }
  }
  const board = join('B:', 'board')
  const data = join('B:', 'board', 'data')
  const base = { board, data, temp: join('T:', 'tmp'), now: at, read, write, alive: () => false, start, sweep: async () => {}, note: () => {} }
  // Only a file under 20 s in the strict set: it gains a sleep pool nothing, so nothing is due.
  const none = await startDaily({ ...base, strictOf: () => [row('test/short.test.mjs', 12)] })
  assert.deepEqual(none, { started: false, why: 'nothing is due' })
  assert.equal(started.length, 0)
  assert.equal(disk.has(join(data, 'sleep-daily.json')), false, 'nothing due: no day used up')
  const due = await startDaily({ ...base, strictOf: () => [row('test/a.test.mjs', 40), row('test/b.test.mjs', 30)] })
  assert.deepEqual(due, { started: true, files: ['test/a.test.mjs', 'test/b.test.mjs'], pid: 4242, log: join(data, 'sleep-daily.log') })
  assert.deepEqual(started, [{ board, data, temp: join('T:', 'tmp'), files: ['test/a.test.mjs', 'test/b.test.mjs'], log: join(data, 'sleep-daily.log') }])
  const state = JSON.parse(disk.get(join(data, 'sleep-daily.json')).toString('utf8'))
  assert.deepEqual(state, { day: '2026-12-12', at, pid: 4242, files: ['test/a.test.mjs', 'test/b.test.mjs'] })
  // The same day again: refused, and it says why.
  assert.match((await startDaily({ ...base, strictOf: () => [row('test/a.test.mjs', 40)] })).why, /^started today already/)
  assert.equal(started.length, 1)
})

test('F169 (c), review 1 and 2: the start sweeps what a stopped turn left while no job of its own runs; a WMI start that may have run uses up the day, one that surely failed does not', async () => {
  const at = Date.parse('2026-12-12T09:00:00Z')
  const data = join('B:', 'board', 'data')
  const stateFile = join(data, 'sleep-daily.json')
  const disk = new Map([[stateFile, Buffer.from(JSON.stringify({ day: '2026-12-11', at: at - 3_600_000, pid: 7, files: ['test/a.test.mjs'] }))]])
  const swept = []
  const base = { board: join('B:', 'board'), data, temp: join('T:', 'tmp'), now: at, read: (file) => disk.get(file) ?? null, write: (file, text) => disk.set(file, Buffer.from(text)), note: () => {}, sweep: async (where) => swept.push(where.temp), strictOf: () => [row('test/a.test.mjs', 40)] }
  // Its job still runs (its pid, started when the state says): nothing is swept, its turn may hold a folder.
  const busy = await startDaily({ ...base, alive: (pid, since) => pid === 7 && since === at - 3_600_000, start: async () => ({ pid: 1, why: null }) })
  assert.match(busy.why, /^one still runs/)
  assert.deepEqual(swept, [])
  // None runs: swept first, even when nothing starts after it. A Create that surely failed starts nothing and uses up no day.
  const failed = await startDaily({ ...base, alive: () => false, start: async () => ({ pid: null, why: 'Win32_Process.Create answered 9', unsure: false }) })
  assert.deepEqual(failed, { started: false, why: 'the job could not be started (Win32_Process.Create answered 9)' })
  assert.deepEqual(swept, [join('T:', 'tmp')])
  assert.equal(JSON.parse(disk.get(stateFile).toString('utf8')).day, '2026-12-11')
  // A start that may have run all the same (no answer could be read, a timeout): the day is used up, so no second job comes beside it.
  const unsure = await startDaily({ ...base, alive: () => false, start: async () => ({ pid: null, why: 'PowerShell took longer than 30 s', unsure: true }) })
  assert.deepEqual(unsure, { started: true, files: ['test/a.test.mjs'], pid: null, log: join(data, 'sleep-daily.log'), unsure: 'PowerShell took longer than 30 s' })
  assert.deepEqual(JSON.parse(disk.get(stateFile).toString('utf8')), { day: '2026-12-12', at, pid: null, files: ['test/a.test.mjs'] })
})

test('F169 (c): the start reads the entries from the data list (else the repo\'s), its files measured but not pooled too, and each file\'s hash from the board', async () => {
  const at = Date.parse('2026-12-12T09:00:00Z')
  const board = join('B:', 'board')
  const data = join('B:', 'board', 'data')
  const a = Buffer.from('A')
  const b = Buffer.from('B')
  const disk = new Map([
    [join(board, 'test', 'a.test.mjs'), a], [join(board, 'test', 'b.test.mjs'), b],
    [join(data, SLEEP_DATA), Buffer.from(JSON.stringify({ entries: [entry('test/a.test.mjs', { hash: contentHash(a) })], notPooled: [record('test/b.test.mjs', { hash: contentHash(b) })] }))],
  ])
  const read = (file) => disk.get(file) ?? null
  const base = { board, data, temp: 'T:', now: at, read, write: () => {}, alive: () => false, start: async () => ({ pid: 1, why: null }), sweep: async () => {}, note: () => {}, strictOf: () => [row('test/a.test.mjs', 40), row('test/b.test.mjs', 30)] }
  assert.deepEqual(await startDaily(base), { started: false, why: 'nothing is due' })
  disk.set(join(board, 'test', 'b.test.mjs'), Buffer.from('B changed'))
  assert.deepEqual((await startDaily(base)).files, ['test/b.test.mjs'])
  disk.set(join(board, 'test', 'a.test.mjs'), Buffer.from('A changed'))
  assert.deepEqual((await startDaily(base)).files, ['test/a.test.mjs', 'test/b.test.mjs'])
})

test('F169 (c), review 2: the job is made by WMI, hidden, in the temp folder, with its log named: it holds no handle of the go-live that started it', async (t) => {
  const root = mkdtempSync(join(os.tmpdir(), 'sleep-daily-wmi-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const board = join(root, 'board')
  const data = join(board, 'data')
  const temp = join(root, 'temp')
  const log = join(data, 'sleep-daily.log')
  const job = { board, data, temp, files: ['test/a.test.mjs'], log, platform: 'win32' }
  const scripts = []
  assert.deepEqual(await startJob({ ...job, run: async (script) => scripts.push(script) && 'ret=0 pid=4321\r\n' }), { pid: 4321, why: null })
  assert.match(scripts[0], /Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @\{[^\n]*ProcessStartupInformation = \$startup \}/)
  assert.match(scripts[0], /ShowWindow = \[uint16\]0/)
  const node = /\s/.test(process.execPath) ? `"${process.execPath}"` : process.execPath
  assert.ok(scripts[0].includes(`CommandLine = '${node} ${join(board, 'tools', 'sleepDaily.mjs')} run --board ${board} --data ${data} --temp ${temp} --log ${log} test/a.test.mjs'`), scripts[0])
  assert.ok(scripts[0].includes(`CurrentDirectory = '${temp}'`), scripts[0])
  assert.ok(existsSync(temp), 'its folder is there before it starts in it')
  // Create refused: no job, and it says so. An answer that cannot be read, or a timeout, may have made one all the same (unsure).
  assert.deepEqual(await startJob({ ...job, run: async () => 'ret=9 pid=' }), { pid: null, why: 'Win32_Process.Create answered 9', unsure: false })
  assert.deepEqual(await startJob({ ...job, run: async () => 'something else' }), { pid: null, why: 'WMI gave no answer that could be read', unsure: true })
  assert.deepEqual(await startJob({ ...job, run: async () => { throw new Error('PowerShell took longer than 30 s') } }), { pid: null, why: 'PowerShell took longer than 30 s', unsure: true })
})

test('F169 (c), review 2: a go-live\'s PowerShell whose output a chat pipes ends at once after the start: the job holds none of its pipes', { timeout: 120_000 }, async (t) => {
  const root = mkdtempSync(join(os.tmpdir(), 'sleep-daily-pipe-'))
  const stop = join(root, 'stop')
  const alive = join(root, 'alive')
  // The job runs in the root's temp folder: the root goes once the job has ended (Windows keeps a running process's folder).
  t.after(async () => {
    writeFileSync(stop, '')
    const pid = existsSync(alive) ? Number(readFileSync(alive, 'utf8')) : null
    if (pid) await waitFor(() => gone(pid), 'the made-up job ends', 15_000)
    rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
  })
  const board = join(root, 'board')
  mkdirSync(join(board, 'tools'), { recursive: true })
  mkdirSync(join(board, 'data'))
  // The made-up job lives until the stop file comes, a minute at most (never left behind).
  writeFileSync(join(board, 'tools', 'sleepDaily.mjs'), `import { existsSync, writeFileSync } from 'node:fs'
writeFileSync(${JSON.stringify(alive)}, String(process.pid))
const began = Date.now()
const look = setInterval(() => { if (existsSync(${JSON.stringify(stop)}) || Date.now() - began > 60000) clearInterval(look) }, 100)
`)
  const tool = pathToFileURL(join(process.cwd(), 'tools', 'sleepDaily.mjs')).href
  const caller = join(root, 'caller.mjs')
  writeFileSync(caller, `import { startJob } from ${JSON.stringify(tool)}
console.log(JSON.stringify(await startJob({ board: ${JSON.stringify(board)}, data: ${JSON.stringify(join(board, 'data'))}, temp: ${JSON.stringify(join(root, 'temp'))}, files: ['test/a.test.mjs'], log: ${JSON.stringify(join(board, 'data', 'sleep-daily.log'))} })))
`)
  // As land.ps1 starts it: PowerShell runs node and reads its output, while PowerShell's own output is a pipe that a chat reads to the end
  // (`land.ps1 2>&1 | tail`). A process node starts takes every handle PowerShell let it inherit, that pipe too.
  const shell = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `$o = & '${process.execPath}' '${caller}'; Write-Output $o`], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  let out = ''
  let err = ''
  shell.stdout.on('data', (chunk) => { out += chunk })
  shell.stderr.on('data', (chunk) => { err += chunk })
  const closed = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), 30_000)
    shell.on('close', () => {
      clearTimeout(timer)
      resolve(true)
    })
  })
  if (!closed) killTree(shell.pid)
  assert.equal(closed, true, `PowerShell's output never ended: the job holds its pipe (${err})`)
  const made = JSON.parse(out.trim().split(/\r?\n/).at(-1))
  assert.ok(Number.isInteger(made.pid), out + err)
  await waitFor(() => existsSync(alive), 'the job runs', 15_000)
  assert.equal(Number(readFileSync(alive, 'utf8')), made.pid, 'the job is the process WMI made')
  assert.equal(gone(made.pid), false, 'the job still ran when the chat had read everything')
})

test('F169 (c): its queue run: a yield measure job that waits for a quiet PC, its command the board\'s sleepDaily turn; one that gave way or got no turn by its wait\'s end is stopped', async (t) => {
  const root = mkdtempSync(join(os.tmpdir(), 'sleep-daily-queue-'))
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }))
  const board = join(root, 'board')
  mkdirSync(join(board, 'tools'), { recursive: true })
  const said = join(root, 'said.json')
  // A made-up queue: it writes what it was given and does what FAKE says, a minute at most.
  writeFileSync(join(board, 'tools', 'one-at-a-time.mjs'), `import { writeFileSync } from 'node:fs'
writeFileSync(${JSON.stringify(said)}, JSON.stringify({ argv: process.argv.slice(2), idle: process.env.HEAVY_RUN_IDLE ?? null, cwd: process.cwd() }))
const mode = process.env.FAKE
const hold = () => setTimeout(() => {}, 60000)
if (mode === 'wait') { console.log('waiting for someone (since 09:00)'); hold() }
if (mode !== 'wait') console.log('one-at-a-time: ${LABEL} runs now (waited 0 s)')
if (mode === 'turn') { console.log('done (exit 0): test/a.test.mjs'); console.log('measuring test/b.test.mjs'); setTimeout(() => process.exit(0), 300) }
if (mode === 'giveway') { console.log('one-at-a-time: ${LABEL} gives way to a gate (its command starts over at its next turn)'); console.log('waiting for gate (since 09:00)'); hold() }
if (mode === 'long') hold()
if (mode === 'loaded') { console.log('loaded (28%): test/a.test.mjs'); console.log('done (exit 0): test/b.test.mjs'); setTimeout(() => process.exit(0), 300) }
`)
  const temp = join(root, 'temp')
  const data = join(root, 'data')
  const lines = []
  const files = ['test/a.test.mjs', 'test/b.test.mjs']
  const base = { board, data, temp, files, log: (line) => lines.push(line), checkMs: 50 }
  const picked = ({ done, ranNow, gaveWay, timedOut }) => ({ done, ranNow, gaveWay, timedOut })
  const waited = await measureQueued({ ...base, env: { ...cleanEnv(), FAKE: 'wait' }, waitUntil: Date.now() + 300, hardEnd: Date.now() + 60_000 })
  assert.deepEqual(picked(waited), { done: [], ranNow: false, gaveWay: false, timedOut: true })
  const given = JSON.parse(readFileSync(said, 'utf8'))
  assert.deepEqual(given.argv, [LABEL, '--', process.execPath, join(board, 'tools', 'sleepDaily.mjs'), 'turn', '--board', board, '--data', data, '--temp', temp, ...files])
  assert.equal(given.idle, '1', 'it waits for a quiet PC')
  assert.equal(lower(given.cwd), lower(temp), 'in the temp folder, never the board\'s')
  assert.equal(lines.some((line) => line.startsWith('waiting for')), false, 'the queue\'s waiting lines stay out of the log')
  // The job's clock for the cases below: it stands still until this call's turn came, then jumps past the ends given (a loaded PC may take
  // seconds to start the made-up queue, which a real clock would count).
  const turnClock = (to) => {
    const from = lines.length
    return () => (lines.slice(from).some((line) => line.includes(`${LABEL} runs now`)) ? to : 0)
  }
  // Its turn came before the end of its wait, which passes while the turn runs: never stopped by it; the files it finished are named.
  const ran = await measureQueued({ ...base, env: { ...cleanEnv(), FAKE: 'turn' }, waitUntil: 10, hardEnd: 1_000, now: turnClock(20) })
  assert.deepEqual(picked(ran), { done: ['test/a.test.mjs'], ranNow: true, gaveWay: false, timedOut: false })
  assert.equal(ran.code, 0)
  assert.ok(lines.includes('measuring test/b.test.mjs'), lines.join('\n'))
  // Review, 3: it gave way to a gate: its queue process (back in the line, holding nothing) is stopped at once, so its next wait is a new one.
  const began = Date.now()
  const gave = await measureQueued({ ...base, env: { ...cleanEnv(), FAKE: 'giveway' }, waitUntil: Date.now() + 60_000, hardEnd: Date.now() + 60_000 })
  assert.deepEqual(picked(gave), { done: [], ranNow: true, gaveWay: true, timedOut: false })
  assert.ok(Date.now() - began < 20_000)
  // Review (cheap 3): a turn that still runs at the job's hard end is stopped with all it started.
  const hard = await measureQueued({ ...base, env: { ...cleanEnv(), FAKE: 'long' }, waitUntil: 10, hardEnd: 20, now: turnClock(30) })
  assert.deepEqual(picked(hard), { done: [], ranNow: true, gaveWay: false, timedOut: true })
  // Part 2: no turn on a quiet PC by its quiet wait's end (idleUntil): that wait is stopped, the job not ended (switched); a waiting
  // queue process holds nothing.
  const quietEnd = await measureQueued({ ...base, env: { ...cleanEnv(), FAKE: 'wait' }, idleUntil: Date.now() + 300, waitUntil: Date.now() + 60_000, hardEnd: Date.now() + 60_000 })
  assert.deepEqual({ ...picked(quietEnd), switched: quietEnd.switched }, { done: [], ranNow: false, gaveWay: false, timedOut: false, switched: true })
  assert.equal(JSON.parse(readFileSync(said, 'utf8')).idle, '1', 'until then it waited for a quiet PC')
  // Past it, the job queues as an ordinary yield measure job: the same label and command, without HEAVY_RUN_IDLE.
  const ordinary = await measureQueued({ ...base, env: { ...cleanEnv(), FAKE: 'turn' }, idleUntil: 10, waitUntil: Date.now() + 60_000, hardEnd: Date.now() + 60_000, now: () => 20 })
  assert.deepEqual({ ...picked(ordinary), switched: ordinary.switched }, { done: ['test/a.test.mjs'], ranNow: true, gaveWay: false, timedOut: false, switched: false })
  const asOrdinary = JSON.parse(readFileSync(said, 'utf8'))
  assert.equal(asOrdinary.idle, null, 'no longer waiting for a quiet PC')
  assert.deepEqual(asOrdinary.argv, [LABEL, '--', process.execPath, join(board, 'tools', 'sleepDaily.mjs'), 'turn', '--board', board, '--data', data, '--temp', temp, ...files])
  // A reading under load: its file is named with the load, never done.
  const loaded = await measureQueued({ ...base, env: { ...cleanEnv(), FAKE: 'loaded' }, waitUntil: Date.now() + 60_000, hardEnd: Date.now() + 60_000 })
  assert.deepEqual(loaded.done, ['test/b.test.mjs'])
  assert.deepEqual(loaded.loaded, [{ file: 'test/a.test.mjs', percent: 28 }])
})

test('F169 (c) part 2, chat 1\'s review: a queue process stopped at the end of its quiet wait or of its whole wait goes with its tree: a turn it granted in that same tick never measures on without a slot', async (t) => {
  const root = mkdtempSync(join(os.tmpdir(), 'sleep-daily-tree-'))
  const board = join(root, 'board')
  mkdirSync(join(board, 'tools'), { recursive: true })
  const pidFile = join(root, 'turn.pid')
  const pids = []
  t.after(() => {
    for (const pid of pids) killTree(pid)
    rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
  })
  // A made-up queue that granted the turn, its "runs now" line not read yet: the turn (its own child) runs, and the queue says nothing. The
  // turn is started detached: on Windows node's plain children go with their parent anyway (libuv's job object, kill on close), but a
  // process the turn started detached (a board a test starts) outlives a TerminateProcess of the queue; only its tree's stop takes it.
  writeFileSync(join(board, 'tools', 'one-at-a-time.mjs'), `import { spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'
const turn = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true, detached: true })
writeFileSync(${JSON.stringify(pidFile)}, String(turn.pid))
setInterval(() => {}, 1000)
`)
  // The job's clock: it stands still until the turn is there, then jumps past the end given.
  const now = () => (existsSync(pidFile) ? 10_000 : 0)
  const base = { board, data: join(root, 'data'), temp: join(root, 'temp'), files: ['test/a.test.mjs'], log: () => {}, env: cleanEnv(), checkMs: 50, hardEnd: 1e12, now }
  for (const [what, ends] of [['its quiet wait', { idleUntil: 5_000, waitUntil: 1e12 }], ['its whole wait', { waitUntil: 5_000 }]]) {
    rmSync(pidFile, { force: true })
    const got = await measureQueued({ ...base, ...ends })
    assert.equal(got.ranNow, false, what)
    const pid = Number(readFileSync(pidFile, 'utf8'))
    pids.push(pid)
    await waitFor(() => gone(pid), `the turn gone after ${what}`, 5_000).catch(() => {})
    assert.equal(gone(pid), true, `at the end of ${what} the turn its queue process had started still runs (pid ${pid})`)
  }
})

test('F169 (c), review 3: the job: after a give-way it waits again with the files not yet measured, all under one bound; at its wait\'s end the rest roll to the next day', async () => {
  const a = 'test/a.test.mjs'
  const b = 'test/b.test.mjs'
  const c = 'test/c.test.mjs'
  const calls = []
  const answers = [{ done: [a], ranNow: true, gaveWay: true, timedOut: false, code: null }, { done: [b, c], ranNow: true, gaveWay: false, timedOut: false, code: 0 }]
  const lines = []
  let clock = 1_000
  const base = { board: 'B:', data: 'D:', temp: 'T:', log: (line) => lines.push(line), now: () => clock }
  // Each queue run takes its time: the bounds stay those of the job's start.
  const queue = async (one) => {
    calls.push(one)
    clock += 1_000
    return answers.shift()
  }
  assert.deepEqual(await runJob({ ...base, files: [a, b, c], queue }), { ok: true, left: [] })
  assert.deepEqual(calls.map((one) => one.files), [[a, b, c], [b, c]])
  assert.deepEqual(calls.map((one) => [one.waitUntil, one.hardEnd]), [[1_000 + WAIT_MS, 1_000 + HARD_MS], [1_000 + WAIT_MS, 1_000 + HARD_MS]], 'one bound for the whole job')
  assert.ok(lines.some((line) => /^gave way to a gate: test\/b\.test\.mjs, test\/c\.test\.mjs wait again/.test(line)), lines.join('\n'))
  // No turn by the end of its wait.
  const rolled = await runJob({ ...base, files: [a], queue: async () => ({ done: [], ranNow: false, gaveWay: false, timedOut: true, code: null }) })
  assert.deepEqual(rolled, { ok: false, left: [a] })
  assert.match(lines.at(-1), /^no turn within 20 h: test\/a\.test\.mjs roll to the next day$/)
  // A give-way after its wait's end: no new wait.
  let asked = 0
  const late = await runJob({ ...base, files: [a, b], queue: async () => {
    asked += 1
    if (asked > 1) assert.fail('after a give-way past its wait\'s end it waited again')
    clock += WAIT_MS + 1
    return { done: [a], ranNow: true, gaveWay: true, timedOut: false, code: null }
  } })
  assert.deepEqual(late, { ok: false, left: [b] })
  assert.equal(asked, 1)
})

test('F169 (c) part 2: no quiet PC within 4 h: the job waits on as an ordinary yield measure job, under the same 20 h bound; a file measured under load rolls to the next day, a quiet one counts', async () => {
  const a = 'test/a.test.mjs'
  const b = 'test/b.test.mjs'
  const c = 'test/c.test.mjs'
  assert.equal(QUIET_WAIT_MS, 4 * 60 * 60 * 1000)
  const calls = []
  const lines = []
  let clock = 1_000
  const base = { board: 'B:', data: 'D:', temp: 'T:', log: (line) => lines.push(line), now: () => clock }
  const answer = (more) => ({ done: [], loaded: [], ranNow: false, gaveWay: false, timedOut: false, switched: false, code: null, ...more })
  const answers = [answer({ switched: true }), answer({ ranNow: true, done: [a, c], loaded: [{ file: b, percent: 31 }], code: 0 })]
  const queue = async (one) => {
    calls.push(one)
    clock += 1_000
    return answers.shift()
  }
  assert.deepEqual(await runJob({ ...base, files: [a, b, c], queue }), { ok: false, left: [b] })
  assert.deepEqual(calls.map((one) => [one.files, one.idleUntil, one.waitUntil, one.hardEnd]), [[[a, b, c], 1_000 + QUIET_WAIT_MS, 1_000 + WAIT_MS, 1_000 + HARD_MS], [[a, b, c], 1_000 + QUIET_WAIT_MS, 1_000 + WAIT_MS, 1_000 + HARD_MS]], 'one bound for the whole job')
  assert.deepEqual(lines.slice(1), [
    'no quiet PC within 4 h: test/a.test.mjs, test/b.test.mjs, test/c.test.mjs wait on as an ordinary yield measure job (alone, giving way to every gate)',
    'measured under load: test/b.test.mjs (the PC\'s own load 31%, over 25%): rolls to the next day',
  ])
  // Under load and then a give-way: the loaded file rolls, the rest wait again; once those are measured the job ends with the loaded one left.
  lines.length = 0
  const more = [answer({ ranNow: true, gaveWay: true, loaded: [{ file: a, percent: 40 }] }), answer({ ranNow: true, done: [b], code: 0 })]
  const rolled = await runJob({ ...base, files: [a, b], queue: async (one) => {
    calls.push(one)
    return more.shift()
  } })
  assert.deepEqual(rolled, { ok: false, left: [a] })
  assert.deepEqual(calls.at(-1).files, [b], 'the loaded file is not measured again today')
  assert.ok(lines.includes('measured under load: test/a.test.mjs (the PC\'s own load 40%, over 25%): rolls to the next day'), lines.join('\n'))
  // All quiet: every file counts.
  assert.deepEqual(await runJob({ ...base, files: [a], queue: async () => answer({ ranNow: true, done: [a], code: 0 }) }), { ok: true, left: [] })
})

test('F169 (c), review 3: with the real queue a gate never waits for the daily measurement: each give-way loses only the file in hand, and its turn is never kept, also after more give-ways than make one kept', { timeout: 240_000 }, async (t) => {
  const root = mkdtempSync(join(os.tmpdir(), 'sleep-daily-gates-'))
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }))
  const board = join(root, 'board')
  mkdirSync(join(board, 'tools'), { recursive: true })
  copyFileSync(join(process.cwd(), 'tools', 'one-at-a-time.mjs'), join(board, 'tools', 'one-at-a-time.mjs'))
  // The made-up turn: each file takes 4 s, then it is done.
  writeFileSync(join(board, 'tools', 'sleepDaily.mjs'), `const words = process.argv.slice(3)
const files = words.filter((word, at) => !word.startsWith('--') && !String(words[at - 1] ?? '').startsWith('--'))
let n = 0
const next = () => { if (n < files.length) setTimeout(() => { console.log('done (exit 0): ' + files[n]); n += 1; next() }, 4000) }
next()
`)
  const env = { ...cleanEnv(), HEAVY_RUN_LOCK: join(root, 'q.lock'), HEAVY_RUN_POLL_MS: '50', HEAVY_RUN_SAY_MS: '600000', HEAVY_RUN_SETTLE_MS: '50', HEAVY_RUN_BEAT_MS: '200', HEAVY_RUN_KEPT_MS: '60000' }
  const lines = []
  const files = ['test/a.test.mjs', 'test/b.test.mjs', 'test/c.test.mjs']
  const job = runJob({ board, data: join(root, 'data'), temp: join(root, 'temp'), files, log: (line) => lines.push(line), env })
  const turns = () => lines.filter((line) => line.includes(`${LABEL} runs now`)).length
  const waits = []
  for (let k = 1; k <= 4; k += 1) {
    await waitFor(() => turns() === k, `the measurement's turn ${k}`, 60_000)
    const gate = spawn(process.execPath, [join(board, 'tools', 'one-at-a-time.mjs'), `gate-${k}`, '--', process.execPath, '-e', 'setTimeout(() => {}, 200)'], { cwd: root, windowsHide: true, env: { ...env, HEAVY_RUN_FIRST: '1' }, stdio: ['ignore', 'pipe', 'pipe'] })
    const ended = new Promise((resolve) => gate.on('close', resolve))
    const began = Date.now()
    let said = ''
    gate.stdout.on('data', (chunk) => { said += chunk })
    gate.stderr.on('data', (chunk) => { said += chunk })
    await waitFor(() => said.includes(`gate-${k} runs now`), `gate ${k}'s turn`, 60_000)
    waits.push(Date.now() - began)
    await ended
  }
  assert.deepEqual(await job, { ok: true, left: [] })
  // A gate's wait is the give-way's own few seconds, never the measurement's turn (three files of 4 s), as a kept turn's would be.
  for (const [n, ms] of waits.entries()) assert.ok(ms < 6_000, `gate ${n + 1} waited ${ms} ms: ${lines.join('\n')}`)
  assert.equal(lines.some((line) => line.includes('keeps this turn')), false, lines.join('\n'))
  for (const file of files) assert.equal(lines.filter((line) => line === `done (exit 0): ${file}`).length, 1, `${file} measured once: ${lines.join('\n')}`)
  assert.equal(turns(), 5)
})

test('F169 (c), review 1: inside its queue turn: what a stopped turn left is swept first, then a worktree at main\'s head with the packages linked, one measurement per file, and the worktree removed on every way out, after what was started in it is stopped', async (t) => {
  const root = mkdtempSync(join(os.tmpdir(), 'sleep-daily-turn-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const board = join(root, 'board')
  const git = boardRepo(board)
  const head = git('rev-parse', 'HEAD').trim()
  const temp = join(root, 'temp')
  mkdirSync(temp)
  // What a stopped turn left: a worktree of this board in the temp folder, its packages linked.
  const left = join(temp, 'sleep-daily-20261211090000-99')
  git('worktree', 'add', '-q', '--detach', left, 'HEAD')
  symlinkSync(join(board, 'node_modules'), join(left, 'node_modules'), 'junction')
  const lines = []
  const seen = []
  const order = []
  const stop = (folder, since) => order.push(['stop', folder, since])
  const remove = async (folder) => {
    order.push(['remove', folder])
    return removeTaskFolder(folder)
  }
  const code = await runTurn({ board, data: join(board, 'data'), temp, files: ['test/a.test.mjs', 'test/b.test.mjs'], say: (line) => lines.push(line), stop, remove, measure: async ({ cwd, file, list }) => {
    seen.push({ cwd, file, list, head: headOf(cwd), linked: existsSync(join(cwd, 'node_modules', 'some-package', 'index.js')), leftThere: existsSync(left) })
    return file === 'test/a.test.mjs' ? 0 : 1
  } })
  assert.equal(code, 0)
  assert.equal(seen[0].leftThere, false, 'the stopped turn\'s folder went before this turn measured')
  assert.deepEqual(seen.map((one) => one.file), ['test/a.test.mjs', 'test/b.test.mjs'])
  for (const one of seen) {
    assert.equal(one.head, head, 'the worktree is at main\'s head')
    assert.equal(one.linked, true, 'its packages are the main checkout\'s, linked')
    assert.equal(one.list, join(board, 'data', 'sleep-bound.json'))
    assert.equal(one.cwd, seen[0].cwd, 'one worktree for the turn')
    assert.ok(lower(one.cwd).startsWith(lower(join(temp, 'sleep-daily-'))), one.cwd)
  }
  assert.deepEqual(lines.filter((line) => line.startsWith('done ')), ['done (exit 0): test/a.test.mjs', 'done (exit 1): test/b.test.mjs'])
  // Part 2: a reading under load is not counted: the turn says so with its number, never "done".
  lines.length = 0
  const underLoad = await runTurn({ board, data: join(board, 'data'), temp, files: ['test/a.test.mjs', 'test/b.test.mjs'], say: (line) => lines.push(line), stop: () => {}, measure: async ({ file, say }) => {
    say(file === 'test/a.test.mjs' ? loadedLine({ wallMs: 30_000, share: 0.3, file }) : '    30.0 s  0.10 threads (run 0.20, idle looks 0.10 and 0.10)  sleep-bound  test/b.test.mjs')
    return 0
  } })
  assert.equal(underLoad, 0)
  assert.deepEqual(lines.filter((line) => /^(?:done|loaded) /.test(line)), ['loaded (30%): test/a.test.mjs', 'done (exit 0): test/b.test.mjs'])
  assert.deepEqual(readdirSync(temp), [])
  assert.deepEqual(order.map(([what, folder]) => [what, lower(folder)]), [['stop', lower(left)], ['remove', lower(left)], ['stop', lower(seen[0].cwd)], ['remove', lower(seen[0].cwd)]])
  assert.ok(order[2][2] > 0, 'its own folder\'s processes: those started since the turn began')
  assert.deepEqual(readdirSync(temp), [])
  assert.equal(worktrees(git), 1, 'git keeps no worktree of it')
  assert.equal(readFileSync(join(board, 'node_modules', 'some-package', 'index.js'), 'utf8'), '// kept\n', 'the links went alone: the packages stay')
  // A failure in the middle: the worktree still goes.
  const failing = await runTurn({ board, data: join(board, 'data'), temp, files: ['test/a.test.mjs'], say: (line) => lines.push(line), stop: () => {}, measure: async ({ cwd }) => {
    seen.push({ cwd })
    throw new Error('a fault made on purpose')
  } })
  assert.equal(failing, 1)
  assert.ok(lines.some((line) => /failed: a fault made on purpose/.test(line)), lines.join('\n'))
  assert.equal(existsSync(seen.at(-1).cwd), false)
  assert.deepEqual(readdirSync(temp), [])
  assert.equal(worktrees(git), 1)
})

test('F169 (c), review 1: a sweep takes only this board\'s sleep-daily worktrees in the temp folder: never another repository\'s, another folder\'s or another name\'s', async (t) => {
  const root = mkdtempSync(join(os.tmpdir(), 'sleep-daily-sweep-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const board = join(root, 'board')
  const git = boardRepo(board)
  const other = boardRepo(join(root, 'other'))
  const temp = join(root, 'temp')
  mkdirSync(temp)
  git('worktree', 'add', '-q', '--detach', join(temp, 'sleep-daily-1'), 'HEAD')
  git('worktree', 'add', '-q', '--detach', join(temp, 'kept-1'), 'HEAD')
  git('worktree', 'add', '-q', '--detach', join(root, 'elsewhere', 'sleep-daily-2'), 'HEAD')
  other('worktree', 'add', '-q', '--detach', join(temp, 'sleep-daily-3'), 'HEAD')
  assert.deepEqual(leftoversOf({ board, temp }).map(lower), [lower(join(temp, 'sleep-daily-1'))])
  const lines = []
  const stopped = []
  await sweepLeftovers({ board, temp, stop: (folder, since) => stopped.push([lower(folder), since]), log: (line) => lines.push(line) })
  assert.deepEqual(stopped, [[lower(join(temp, 'sleep-daily-1')), 0]])
  assert.equal(existsSync(join(temp, 'sleep-daily-1')), false)
  for (const kept of [join(temp, 'kept-1'), join(temp, 'sleep-daily-3'), join(root, 'elsewhere', 'sleep-daily-2')]) assert.ok(existsSync(kept), kept)
  assert.ok(lines.some((line) => /^swept a folder a stopped turn left: .*sleep-daily-1$/.test(line)), lines.join('\n'))
})

test('F169 (c), review 1: a job stopped while it waits leaves no folder; a turn stopped in the middle of a measurement leaves one, which the next start sweeps', { timeout: 120_000 }, async (t) => {
  const root = mkdtempSync(join(os.tmpdir(), 'sleep-daily-killed-'))
  const pids = []
  t.after(async () => {
    for (const pid of pids) if (!gone(pid)) killTree(pid)
    rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
  })
  const queued = join(root, 'queued')
  const measuring = join(root, 'measuring')
  const board = join(root, 'board')
  // The measurement in the board's commit waits (a minute at most) once it has said that it began.
  const git = boardRepo(board, { 'tools/sleepBound.mjs': `import { writeFileSync } from 'node:fs'
writeFileSync(${JSON.stringify(measuring)}, String(process.pid))
setTimeout(() => {}, 60000)
` })
  // The queue (no part of the commit) never gives a turn.
  writeFileSync(join(board, 'tools', 'one-at-a-time.mjs'), `import { writeFileSync } from 'node:fs'
writeFileSync(${JSON.stringify(queued)}, String(process.pid))
console.log('waiting for someone (since 09:00)')
setTimeout(() => {}, 60000)
`)
  const temp = join(root, 'temp')
  const data = join(board, 'data')
  const tool = join(process.cwd(), 'tools', 'sleepDaily.mjs')
  const job = spawn(process.execPath, [tool, 'run', '--board', board, '--data', data, '--temp', temp, '--log', join(data, 'sleep-daily.log'), 'test/a.test.mjs'], { windowsHide: true, stdio: 'ignore', env: cleanEnv() })
  pids.push(job.pid)
  await waitFor(() => existsSync(queued), 'the job waits in the queue', 30_000)
  killTree(job.pid)
  await waitFor(() => gone(job.pid), 'the job is stopped', 15_000)
  const ours = () => (existsSync(temp) ? readdirSync(temp).filter((name) => name.startsWith('sleep-daily-')) : [])
  assert.deepEqual(ours(), [], 'nothing was made before its turn')
  assert.equal(worktrees(git), 1)
  // A turn stopped while it measures: its worktree stays (no finally runs)...
  const turn = spawn(process.execPath, [tool, 'turn', '--board', board, '--data', data, '--temp', temp, 'test/a.test.mjs'], { windowsHide: true, stdio: 'ignore', env: cleanEnv() })
  pids.push(turn.pid)
  await waitFor(() => existsSync(measuring), 'the turn measures', 30_000)
  killTree(turn.pid)
  await waitFor(() => gone(turn.pid) && gone(Number(readFileSync(measuring, 'utf8'))), 'the turn is stopped', 15_000)
  assert.equal(ours().length, 1)
  assert.equal(worktrees(git), 2)
  // ... and the next start, with no job of its own running, sweeps it first.
  const started = await startDaily({ board, data, temp, alive: () => false, start: async () => ({ pid: 1, why: null }), strictOf: () => [] })
  assert.deepEqual(started, { started: false, why: 'nothing is due' })
  assert.deepEqual(ours(), [])
  assert.equal(worktrees(git), 1)
  assert.equal(readFileSync(join(board, 'node_modules', 'some-package', 'index.js'), 'utf8'), '// kept\n', 'the link went alone: the packages stay')
  assert.match(readFileSync(join(data, 'sleep-daily.log'), 'utf8'), /swept a folder a stopped turn left/)
})

test('F169 (c): a measurement writes the main checkout\'s data list, or the file --list names; with no main checkout, the repo\'s list', () => {
  assert.deepEqual(listPathOf(['test/a.test.mjs'], join('M:', 'main')), { list: join('M:', 'main', 'data', 'sleep-bound.json'), asked: ['test/a.test.mjs'] })
  assert.deepEqual(listPathOf(['--list', join('D:', 'x.json'), 'test/a.test.mjs'], join('M:', 'main')), { list: join('D:', 'x.json'), asked: ['test/a.test.mjs'] })
  assert.deepEqual(listPathOf([], null), { list: SLEEP_LIST, asked: [] })
})
