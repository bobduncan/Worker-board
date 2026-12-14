// F169 (c): the sleep pool's daily measurement (chat 2, 2026-12-12; chat 1's conditions and review of that day). The pool emptied in two days: a
// listed file whose content changed, or that ran over its band, goes back to the CPU slots until it is measured again, and nobody measured.
// Once a day, after a landing, land.ps1 has the main checkout's copy of this file `start` it (Start-SleepDaily). The start returns at once:
// the job is made by WMI (src/keeperStart.mjs's route, F157), hidden, so it holds no handle of the go-live's: a chat that pipes land.ps1's
// output gets its end at once (review, 2). The go-live waits for nothing and is refused nothing. The job measures today's due files
// (src/sleepPool.mjs dueFiles: of the strict set's files of 20 s or more, those with no entry, a changed one or one over its band, and of the
// files measured but not pooled those with new content or a stale band; at most DAILY_MOST, the longest first). It waits in the queue as a
// yield measure job (alone, giving way to gates) that also waits for a quiet PC (HEAVY_RUN_IDLE), and holds nothing while it waits. Inside
// its turn (`turn`) it sweeps what a stopped turn left, makes a worktree of its own at main's head, never the board's own folder, measures
// there one file at a time (tools/sleepBound.mjs measure --list: the data folder's list, written whole after each file), and removes the
// worktree on every way out it has (review, 1): the processes started in it are stopped first (tools/test.mjs stopInside), then
// tools/remove-task-folder.mjs (the packages' link alone first). A turn stopped from outside leaves its folder: the next turn, or the next
// start while no job of its own runs, sweeps it. After a give-way to a gate the job stops its queue process and waits again with the files
// not yet measured, at a new place in the line: its turn is never kept, so a gate never waits for it (review, 3). F169 (c) part 2 (chat 1,
// 2026-12-14): with no quiet PC in QUIET_WAIT_MS (the board's queue is seldom empty) it waits on as an ordinary yield measure job, still alone
// and giving way to every gate; a file whose idle looks show the PC's own load over the line (tools/sleepBound.mjs loadOf) is not counted
// and rolls to the next day. With no turn in WAIT_MS its files roll to the next day; the whole job ends by HARD_MS, before the age at which
// a start no longer asks its pid.
//   node tools/sleepDaily.mjs due [--board <dir>] [--data <dir>]                                  the files due today (reads only)
//   node tools/sleepDaily.mjs start --board <dir> --data <dir> [--temp <dir>]                      one JSON line: { started, files, pid, log } or { started: false, why }
//   node tools/sleepDaily.mjs run --board <dir> --data <dir> --temp <dir> --log <file> <file...>   the job itself (the start makes it; it writes its log)
//   node tools/sleepDaily.mjs turn --board <dir> --data <dir> --temp <dir> <file...>               its queue turn (the job's queue runs it)
// The job's log and its state (the day it started, its pid, its files) are in the data folder: sleep-daily.log, sleep-daily.json.
import '../src/gitEnv.mjs' // first (F125)
import { spawn, spawnSync } from 'node:child_process'
import { appendFileSync, mkdirSync, readFileSync, symlinkSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { parseCreated, powershell, wmiCreateScript } from '../src/keeperStart.mjs'
import { processStart } from '../src/landing.mjs'
import { contentHash, DAILY_MOST, driftOf, dueFiles, gatesSince, listTextOf, localDay, MOST_LOAD_SHARE, SLEEP_DATA, sleepListOf } from '../src/sleepPool.mjs'
import { ranDirectly } from '../src/startedDirectly.mjs' // B1689: the one started-directly rule
import { gateRows, landedGates, loadedOf, strictSet, writeWhole } from './sleepBound.mjs'
import { removeTaskFolder } from './remove-task-folder.mjs'
import { stopInside, stopTree } from './test.mjs'

export { DAILY_MOST }
/** The queue label of the measurement: a yield (it gives way to gates) measure job (it runs alone). */
export const LABEL = 'yield:measure-sleep-bound'
/** Part 2: the most the measurement waits for a quiet PC (HEAVY_RUN_IDLE); then it waits on as an ordinary yield measure job (the game's slow-tier-late, B1688). */
export const QUIET_WAIT_MS = 4 * 60 * 60 * 1000
/** The most the measurement waits in the queue for its turn; then its files roll to the next day. */
export const WAIT_MS = 20 * 60 * 60 * 1000
/** The whole job's end: a turn that still runs then is stopped with all it started (its folder is swept by the next turn or start). */
export const HARD_MS = 22 * 60 * 60 * 1000
/** A job older than its wait, the queue's hold (120 min) and an hour is no longer one that runs, whatever its pid says. */
const GONE_AFTER_MS = WAIT_MS + 3 * 60 * 60 * 1000
/** How far from the state's time its job's process may have started (WMI makes it within WMI_START_MS) to be that job. */
const STARTED_NEAR_MS = 2 * 60 * 1000
/** The bound of jobAlive's read of a creation time (its own, as before F170's shared reader). */
const JOB_READ_MS = 20_000
export const STATE_FILE = 'sleep-daily.json'
export const LOG_FILE = 'sleep-daily.log'
/** The name a turn's worktree starts with, in the temp folder. */
export const FOLDER_PREFIX = 'sleep-daily-'

const clock = (ms) => new Date(ms).toTimeString().slice(0, 5)
const keyOf = (file) => String(file).replace(/\\/g, '/').toLowerCase()
const bytesOrNull = (file) => {
  try {
    return readFileSync(file)
  } catch {
    return null
  }
}
const isAlive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code === 'EPERM'
  }
}
const gitHere = (args) => spawnSync('git', args, { encoding: 'utf8', windowsHide: true })
/** A line in the job's log, with its time. */
const appendLine = (log, line) => {
  try {
    mkdirSync(path.dirname(log), { recursive: true })
    appendFileSync(log, `${new Date().toISOString()} ${line}\n`)
  } catch {
    // a log that cannot be written stops nothing
  }
}
/** Each whole line of a stream to `say`; `.end()` says the rest. */
const linesTo = (say) => {
  let rest = ''
  const take = (chunk) => {
    rest += String(chunk)
    const parts = rest.split(/\r?\n/)
    rest = parts.pop()
    for (const line of parts) say(line)
  }
  take.end = () => {
    if (rest !== '') say(rest)
    rest = ''
  }
  return take
}

/**
 * Why no job may start now, or null when one may: one started today already, or one of its own still runs (`alive(pid, at)`: its process,
 * started when the state says; younger than its whole wait and hold). A state that is no record of a start lets one start (the safe side: one
 * more measurement). PURE but for alive.
 */
export function startWhy({ state, today, alive, now }) {
  if (state === null || typeof state !== 'object' || typeof state.day !== 'string' || !Number.isFinite(state.at)) return null
  if (state.day === today) return `started today already (${clock(state.at)})`
  if (Number.isInteger(state.pid) && alive(state.pid, state.at) && now - state.at < GONE_AFTER_MS) return `one still runs (pid ${state.pid} since ${clock(state.at)})`
  return null
}

/** Chat 1's review (cheap 3): whether a process made at `created` (ms) is the job a state of `at` started; a pid given out again is not. PURE. */
export const startedNear = (created, at) => Number.isFinite(created) && created >= at - STARTED_NEAR_MS / 2 && created <= at + STARTED_NEAR_MS

/**
 * Whether the job a state names still runs: its pid is alive and its process was made when the state says (startedNear; Windows: the
 * process's creation time, src/landing.mjs processStart). A creation time that cannot be read counts as running (the safe side: no second job, no sweep).
 */
export function jobAlive(pid, at, { run = undefined, platform = process.platform } = {}) {
  if (!isAlive(pid)) return false
  if (platform !== 'win32') return true
  // F170, chat 1's one rule in one place: the landing lock's reader (src/landing.mjs processStart: WMI's raw DMTF time parsed by its own
  // offset; "gone" only after a query that answered with nothing). Its own rule kept: a creation time that cannot be read is running.
  const read = processStart(Number(pid), { timeoutMs: JOB_READ_MS, spawn: run, platform })
  if (read.state === 'gone') return false
  if (read.state !== 'started') return true
  return startedNear(read.ms, at)
}

/** Today's strict set from the data folder's landings and the gate logs they name (sleepBound's rule). */
const strictHere = (data, read) => {
  const text = (file) => read(file)?.toString('utf8') ?? null
  return strictSet(gateRows(landedGates(text(path.join(data, 'landings.jsonl')), text)))
}

/**
 * The files due now (dueFiles), each `{ file, why }`, from the data folder's list (listTextOf: else the repo's, one release), with its files
 * measured but not pooled, the files' hashes in `board`, today's strict set (`strictOf`) and the drift since the list's oldest measurement.
 * `read(path)` bytes or null.
 */
export function dueHere({ board, data, read = bytesOrNull, strictOf = strictHere }) {
  const { text } = listTextOf({ data, repo: board, read })
  const list = text === null ? { entries: [] } : sleepListOf(text)
  const entries = list.entries ?? []
  const notPooled = list.notPooled ?? []
  const hashOf = (file) => {
    const bytes = read(path.resolve(board, file))
    return bytes === null ? null : contentHash(bytes)
  }
  const textOf = (file) => read(file)?.toString('utf8') ?? null
  const all = [...entries, ...notPooled]
  const oldest = all.map((one) => one.measured).sort()[0]
  const drift = all.length === 0 ? new Map() : driftOf({ entries: all, gates: gatesSince(textOf(path.join(data, 'landings.jsonl')), textOf, oldest) })
  return dueFiles({ strict: strictOf(data, read), entries, notPooled, hashOf, drift })
}

/** This board's worktrees in `temp` that a turn made (FOLDER_PREFIX): never another repository's, another folder's or another name. */
export function leftoversOf({ board, temp, git = gitHere }) {
  const listed = git(['-C', board, 'worktree', 'list', '--porcelain'])
  if (listed.status !== 0) return []
  const top = keyOf(path.resolve(temp))
  return String(listed.stdout ?? '').split(/\r?\n/).filter((line) => line.startsWith('worktree ')).map((line) => path.resolve(line.slice('worktree '.length).trim()))
    .filter((folder) => keyOf(path.dirname(folder)) === top && path.basename(folder).startsWith(FOLDER_PREFIX))
}

/** The processes started in a folder, stopped (tools/test.mjs stopInside: never a board's folder; fails closed). */
const stopHere = (folder, since) => stopInside(folder, since)

/**
 * Sweeps what stopped turns left (leftoversOf): the processes started in each folder stopped (`stop(folder, 0)`: any), then the folder
 * removed (`remove`: the link alone first, never --force). Each a line in `log`.
 */
export async function sweepLeftovers({ board, temp, git = gitHere, stop = stopHere, remove = removeTaskFolder, log }) {
  for (const folder of leftoversOf({ board, temp, git })) {
    stop(folder, 0)
    const removed = await remove(folder)
    log(removed.ok ? `swept a folder a stopped turn left: ${folder}` : `a folder a stopped turn left was not removed: ${removed.lines.join('; ')}`)
  }
}

const quoteWord = (word) => (/[\s"]/.test(word) ? `"${word.replace(/"/g, '\\"')}"` : word)

/**
 * Makes the job through WMI (Win32_Process.Create, hidden, in `temp`): its parent is WmiPrvSE, so it holds no handle of the caller's (chat
 * 1's review, 2: a detached child took the pipe a chat read land.ps1's output through). `{ pid, why: null }`, or `{ pid: null, why, unsure }`:
 * `unsure` when Create may have run all the same (no answer could be read, a timeout). Elsewhere than Windows: a detached child.
 */
export async function startJob({ board, data, temp, files, log, run = powershell, platform = process.platform }) {
  mkdirSync(temp, { recursive: true })
  const args = [path.join(board, 'tools', 'sleepDaily.mjs'), 'run', '--board', board, '--data', data, '--temp', temp, '--log', log, ...files]
  if (platform !== 'win32') {
    const child = spawn(process.execPath, args, { cwd: temp, detached: true, windowsHide: true, stdio: 'ignore' })
    child.unref()
    return { pid: child.pid, why: null }
  }
  try {
    const made = parseCreated(await run(wmiCreateScript([process.execPath, ...args].map(quoteWord).join(' '), temp)))
    if (made === null) return { pid: null, why: 'WMI gave no answer that could be read', unsure: true }
    if (made.ret !== 0 || !Number.isInteger(made.pid)) return { pid: null, why: `Win32_Process.Create answered ${made.ret}`, unsure: false }
    return { pid: made.pid, why: null }
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error)
    return { pid: null, why, unsure: !/ENOENT/.test(why) }
  }
}

/**
 * The start: sweeps what stopped turns left while no job of its own runs (`sweep`), then starts the job (`start`, startJob's shape) when one
 * may start (startWhy) and files are due (dueHere), and writes the state. `{ started: true, files, pid, log }` (with `unsure` and a null pid
 * when Create may have run: the day is used up all the same), or `{ started: false, why }`. Nothing due, or a Create that surely failed, uses
 * up no day. `note(line)` the job's log. `now` (ms) fixes the clock for a test; else each time is read when it is used, so the state's time
 * is the one just before the start (the sweep and reading the gate logs come first), the time jobAlive holds the process's creation to.
 */
export async function startDaily({ board, data, temp, now = null, read = bytesOrNull, write = writeWhole, alive = jobAlive, start = startJob, strictOf = strictHere, sweep = sweepLeftovers, note = null }) {
  const stateFile = path.join(data, STATE_FILE)
  const log = path.join(data, LOG_FILE)
  const say = note ?? ((line) => appendLine(log, line))
  const stateText = read(stateFile)
  let state = null
  try {
    state = stateText === null ? null : JSON.parse(stateText.toString('utf8'))
  } catch {
    state = null
  }
  const running = state !== null && typeof state === 'object' && Number.isInteger(state.pid) && Number.isFinite(state.at) && alive(state.pid, state.at)
  if (!running) await sweep({ board, temp, log: say })
  const clockNow = () => (now === null ? Date.now() : now)
  const today = localDay(new Date(clockNow()).toISOString())
  const why = startWhy({ state, today, alive: () => running, now: clockNow() })
  if (why !== null) return { started: false, why }
  const files = dueHere({ board, data, read, strictOf }).map((one) => one.file)
  if (files.length === 0) return { started: false, why: 'nothing is due' }
  const at = clockNow()
  const job = await start({ board, data, temp, files, log })
  if (job.pid === null && !job.unsure) return { started: false, why: `the job could not be started (${job.why})` }
  write(stateFile, `${JSON.stringify({ day: today, at, pid: job.pid, files })}\n`)
  return { started: true, files, pid: job.pid, log, ...(job.pid === null ? { unsure: job.why } : {}) }
}

/**
 * One queue run of the job: the main checkout's queue runs `turn` with `files` as a yield measure job, in `temp`, that waits for a quiet PC
 * (HEAVY_RUN_IDLE) until `idleUntil`, after it as an ordinary one (part 2). `{ done, loaded, ranNow, gaveWay, timedOut, switched, code }`:
 * `done` the files its turn finished (its `done (exit N): <file>` lines), `loaded` those read under load (`loaded (N%): <file>`: `{ file,
 * percent }`); `switched` when its wait for a quiet PC was stopped at `idleUntil` with no turn (the job queues again as an ordinary run). A give-way to a gate stops the queue process at once (it gave the slot back before it said so, and holds nothing): the job waits
 * again from a new place, so its turn is never kept (review, 3). Not running at `waitUntil`: stopped. Still running at `hardEnd`: stopped
 * with all it started. The queue's waiting lines stay out of the log; every other line goes to `log`.
 */
export function measureQueued({ board, data, temp, files, log, env = process.env, idleUntil = Infinity, waitUntil, hardEnd, now = Date.now, checkMs = 30_000 }) {
  return new Promise((resolve) => {
    mkdirSync(temp, { recursive: true })
    const command = [process.execPath, path.join(board, 'tools', 'sleepDaily.mjs'), 'turn', '--board', board, '--data', data, '--temp', temp, ...files]
    const idle = now() < idleUntil
    const { HEAVY_RUN_IDLE: _idle, ...plain } = env
    const child = spawn(process.execPath, [path.join(board, 'tools', 'one-at-a-time.mjs'), LABEL, '--', ...command], { cwd: temp, windowsHide: true, env: idle ? { ...plain, HEAVY_RUN_IDLE: '1' } : plain, stdio: ['ignore', 'pipe', 'pipe'] })
    const done = []
    const loaded = []
    let ranNow = false
    let running = false
    let gaveWay = false
    let timedOut = false
    let switched = false
    const take = (line) => {
      if (line.includes(`${LABEL} runs now`)) {
        ranNow = true
        running = true
      }
      if (line.includes(`${LABEL} gives way to `)) {
        gaveWay = true
        running = false
        child.kill()
      }
      const finished = /^done \(exit [^)]*\): (.+)$/.exec(line)
      if (finished !== null) done.push(finished[1])
      const underLoad = /^loaded \((\d+)%\): (.+)$/.exec(line)
      if (underLoad !== null) loaded.push({ file: underLoad[2], percent: Number(underLoad[1]) })
      if (line !== '' && !line.startsWith('waiting for')) log(line)
    }
    const out = linesTo(take)
    const err = linesTo(take)
    child.stdout.on('data', out)
    child.stderr.on('data', err)
    let stopping = false
    const watch = setInterval(() => {
      if (stopping) return
      if (now() >= hardEnd) {
        stopping = true
        timedOut = true
        stopTree(child)
      } else if (!running && now() >= waitUntil) {
        // Chat 1's review of part 2: with its tree, as at the hard end. The queue may have granted the turn in this very tick, its "runs
        // now" line not read yet: a TerminateProcess of the queue alone would leave what the turn started detached measuring on, no slot held.
        stopping = true
        timedOut = true
        stopTree(child)
      } else if (!running && idle && now() >= idleUntil) {
        stopping = true
        switched = true
        stopTree(child)
      }
    }, checkMs)
    child.on('error', (error) => log(`the queue could not start: ${error.message}`))
    child.on('close', (code) => {
      clearInterval(watch)
      out.end()
      err.end()
      resolve({ done, loaded, ranNow, gaveWay, timedOut, switched, code })
    })
  })
}

/**
 * The job: queue runs (`queue`, measureQueued's shape) until every file is measured. After a give-way it waits again with the files not yet
 * measured; one bound for the whole job (QUIET_WAIT_MS for a quiet PC, WAIT_MS to wait, HARD_MS to end), never one per wait (review, cheap 3).
 * Part 2: a file read under load is not measured again today: it rolls, with its line. `{ ok, left }`: `left` the files not measured.
 */
export async function runJob({ board, data, temp, files, log, env = process.env, queue = measureQueued, now = Date.now, quietMs = QUIET_WAIT_MS, waitMs = WAIT_MS, hardMs = HARD_MS }) {
  const began = now()
  const idleUntil = began + quietMs
  const waitUntil = began + waitMs
  const hardEnd = began + hardMs
  const measured = new Set()
  const rolled = new Set()
  // The files still to measure today, in their order; `files` less `measured`: those not measured (the rolled ones among them).
  const waiting = () => files.filter((file) => !measured.has(keyOf(file)) && !rolled.has(keyOf(file)))
  const ended = () => ({ ok: measured.size === new Set(files.map(keyOf)).size, left: files.filter((file) => !measured.has(keyOf(file))) })
  log(`began: ${files.join(', ')}`)
  for (;;) {
    const got = await queue({ board, data, temp, files: waiting(), log, env, idleUntil, waitUntil, hardEnd })
    for (const file of got.done) measured.add(keyOf(file))
    for (const one of got.loaded ?? []) {
      log(`measured under load: ${one.file} (the PC's own load ${one.percent}%, over ${Math.round(MOST_LOAD_SHARE * 100)}%): rolls to the next day`)
      rolled.add(keyOf(one.file))
    }
    const left = waiting()
    if (left.length === 0) return ended()
    if (got.switched) {
      log(`no quiet PC within ${Math.round(quietMs / 3_600_000)} h: ${left.join(', ')} wait on as an ordinary yield measure job (alone, giving way to every gate)`)
      continue
    }
    if (got.timedOut || (got.gaveWay && now() >= waitUntil)) {
      log(`no turn within ${Math.round(waitMs / 3_600_000)} h: ${left.join(', ')} roll to the next day`)
      return ended()
    }
    if (got.gaveWay) {
      log(`gave way to a gate: ${left.join(', ')} wait again, from a new place in the line (so its turn is never kept)`)
      continue
    }
    log(`not measured: ${left.join(', ')} (the queue ended with ${got.code})`)
    return ended()
  }
}

/** One file measured in the turn's worktree (`cwd`): tools/sleepBound.mjs measure, its lines to `say`. Its exit code (null: no start). */
export function measureOne({ cwd, file, list, say, env = process.env }) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['tools/sleepBound.mjs', 'measure', '--list', list, file], { cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    const out = linesTo(say)
    const err = linesTo(say)
    child.stdout.on('data', out)
    child.stderr.on('data', err)
    child.on('error', (error) => {
      say(`the measurement could not start: ${error.message}`)
      resolve(null)
    })
    child.on('close', (code) => {
      out.end()
      err.end()
      resolve(code)
    })
  })
}

/**
 * The job's queue turn: what stopped turns left swept first, then a worktree at main's head in `temp` with the main checkout's packages
 * linked, each file measured there (`measure`, measureOne's shape) and said `done (exit N): <file>` (part 2: `loaded (N%): <file>` when its
 * reading was under load), and the worktree removed on every way
 * out: what was started in it since the turn began stopped (`stop`), then `remove` (the link alone first, never --force). Its exit code.
 */
export async function runTurn({ board, data, temp, files, say, measure = measureOne, git = gitHere, remove = removeTaskFolder, stop = stopHere, now = Date.now }) {
  await sweepLeftovers({ board, temp, git, stop, remove, log: say })
  const since = now()
  const stamp = new Date(since).toISOString().replace(/\D/g, '').slice(0, 14)
  const folder = path.join(temp, `${FOLDER_PREFIX}${stamp}-${process.pid}`)
  let made = false
  try {
    mkdirSync(temp, { recursive: true })
    const added = git(['-C', board, 'worktree', 'add', '--detach', folder, 'HEAD'])
    if (added.status !== 0) {
      say(`no worktree: ${String(added.stderr ?? '').trim()}`)
      return 1
    }
    made = true
    symlinkSync(path.join(board, 'node_modules'), path.join(folder, 'node_modules'), 'junction')
    const list = path.join(data, SLEEP_DATA)
    for (const file of files) {
      // Part 2: a reading under load (its measurement's loadedLine) is not counted: said with its number, never "done".
      let load = null
      const code = await measure({ cwd: folder, file, list, say: (line) => {
        const seen = loadedOf(line)
        if (seen !== null && keyOf(seen.file) === keyOf(file)) load = seen.percent
        say(line)
      } })
      say(load === null ? `done (exit ${code}): ${file}` : `loaded (${load}%): ${file}`)
    }
    return 0
  } catch (error) {
    say(`failed: ${error.message}`)
    return 1
  } finally {
    if (made) {
      stop(folder, since)
      const removed = await remove(folder)
      say(removed.ok ? `worktree removed: ${folder}` : `the worktree was not removed: ${removed.lines.join('; ')}`)
    }
  }
}

/** `--name value` pairs and the words after them. PURE. */
const optionsOf = (words) => {
  const options = {}
  const rest = []
  for (let at = 0; at < words.length; at += 1) {
    if (words[at].startsWith('--') && at + 1 < words.length) {
      options[words[at].slice(2)] = words[at + 1]
      at += 1
    } else rest.push(words[at])
  }
  return { options, rest }
}

async function main(words) {
  const [what, ...more] = words
  const { options, rest } = optionsOf(more)
  const board = path.resolve(options.board ?? process.cwd())
  const data = path.resolve(options.data ?? path.join(board, 'data'))
  const temp = path.resolve(options.temp ?? os.tmpdir())
  if (what === 'due') {
    for (const one of dueHere({ board, data })) console.log(`${one.file}: ${one.why}`)
    return 0
  }
  if (what === 'start') {
    console.log(JSON.stringify(await startDaily({ board, data, temp })))
    return 0
  }
  if (what === 'run' && rest.length > 0) {
    const log = path.resolve(options.log ?? path.join(data, LOG_FILE))
    const say = (line) => appendLine(log, line)
    try {
      const done = await runJob({ board, data, temp, files: rest, log: say })
      say(`ended: ${done.ok ? 'measured' : 'not all measured'}`)
      return done.ok ? 0 : 1
    } catch (error) {
      say(`failed: ${error instanceof Error ? error.stack : String(error)}`)
      return 1
    }
  }
  if (what === 'turn' && rest.length > 0) return runTurn({ board, data, temp, files: rest, say: (line) => console.log(line) })
  console.error('use: node tools/sleepDaily.mjs due | start --board <dir> --data <dir> [--temp <dir>] | run --board <dir> --data <dir> --temp <dir> --log <file> <file...> | turn --board <dir> --data <dir> --temp <dir> <file...>')
  return 2
}

if (ranDirectly(import.meta)) process.exitCode = await main(process.argv.slice(2))
