// F169 (c): the sleep pool's daily measurement (chat 2, 2026-12-12; chat 1's conditions of that day). The pool emptied in two days: a listed
// file whose content changed, or that ran over its band, goes back to the CPU slots until it is measured again, and nobody measured.
// Once a day, after a landing, land.ps1 has the main checkout's copy of this file `start` it (Start-SleepDaily). The start returns at once:
// it starts the job hidden and on its own, and the go-live waits for nothing and is refused nothing. The job measures today's due files
// (src/sleepPool.mjs dueFiles: of the strict set's files of 20 s or more, those with no entry, a changed one or one over its band; at most
// DAILY_MOST, the longest first) in a worktree of its own at main's head, never the board's own folder: it waits in the queue as a yield
// measure job (alone, giving way to gates) that also waits for a quiet PC (HEAVY_RUN_IDLE), and writes the data folder's list
// (tools/sleepBound.mjs measure --list). A negative or noisy reading keeps the old entry, as a measurement by hand does. With no quiet PC in
// WAIT_MS its files roll to the next day. Its worktree goes on every way out (tools/remove-task-folder.mjs: the packages' link alone first).
//   node tools/sleepDaily.mjs due [--board <dir>] [--data <dir>]                      the files due today (reads only)
//   node tools/sleepDaily.mjs start --board <dir> --data <dir> [--temp <dir>]          one JSON line: { started, files, pid, log } or { started: false, why }
//   node tools/sleepDaily.mjs run --board <dir> --data <dir> --temp <dir> <file...>    the job itself (the start runs it; its output goes to the log)
// The job's log and its state (the day it started, its pid, its files) are in the data folder: sleep-daily.log, sleep-daily.json.
import '../src/gitEnv.mjs' // first (F125)
import { spawn, spawnSync } from 'node:child_process'
import { closeSync, mkdirSync, openSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { contentHash, DAILY_MOST, driftOf, dueFiles, gatesSince, listTextOf, localDay, sleepListOf } from '../src/sleepPool.mjs'
import { ranDirectly } from '../src/startedDirectly.mjs' // B1689: the one started-directly rule
import { gateRows, landedGates, strictSet } from './sleepBound.mjs'
import { removeTaskFolder } from './remove-task-folder.mjs'

export { DAILY_MOST }
/** The queue label of the measurement: a yield (it gives way to gates) measure job (it runs alone). */
export const LABEL = 'yield:measure-sleep-bound'
/** The most the measurement waits in the queue for its turn on a quiet PC; then its files roll to the next day. */
export const WAIT_MS = 20 * 60 * 60 * 1000
/** A job older than its wait and the queue's hold (120 min) and an hour to spare is no longer one that runs, whatever its pid says. */
const GONE_AFTER_MS = WAIT_MS + 3 * 60 * 60 * 1000
export const STATE_FILE = 'sleep-daily.json'
export const LOG_FILE = 'sleep-daily.log'

const clock = (ms) => new Date(ms).toTimeString().slice(0, 5)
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

/**
 * Why no job may start now, or null when one may: one started today already, or one of its own still runs (its pid alive, younger than its
 * whole wait and hold). A state that is no record of a start lets one start (the safe side: one more measurement). PURE but for alive.
 */
export function startWhy({ state, today, alive, now }) {
  if (state === null || typeof state !== 'object' || typeof state.day !== 'string' || !Number.isFinite(state.at)) return null
  if (state.day === today) return `started today already (${clock(state.at)})`
  if (Number.isInteger(state.pid) && alive(state.pid) && now - state.at < GONE_AFTER_MS) return `one still runs (pid ${state.pid} since ${clock(state.at)})`
  return null
}

/** Today's strict set from the data folder's landings and the gate logs they name (sleepBound's rule). */
const strictHere = (data, read) => {
  const text = (file) => read(file)?.toString('utf8') ?? null
  return strictSet(gateRows(landedGates(text(path.join(data, 'landings.jsonl')), text)))
}

/**
 * The files due now (dueFiles), each `{ file, why }`, from the data folder's list (listTextOf: else the repo's, one release), the files'
 * hashes in `board`, today's strict set (`strictOf`) and the drift since the list's oldest measurement. `read(path)` bytes or null.
 */
export function dueHere({ board, data, read = bytesOrNull, strictOf = strictHere }) {
  const { text } = listTextOf({ data, repo: board, read })
  const list = text === null ? { entries: [] } : sleepListOf(text)
  const entries = list.entries ?? []
  const hashOf = (file) => {
    const bytes = read(path.resolve(board, file))
    return bytes === null ? null : contentHash(bytes)
  }
  const textOf = (file) => read(file)?.toString('utf8') ?? null
  const oldest = entries.map((one) => one.measured).sort()[0]
  const drift = entries.length === 0 ? new Map() : driftOf({ entries, gates: gatesSince(textOf(path.join(data, 'landings.jsonl')), textOf, oldest) })
  return dueFiles({ strict: strictOf(data, read), entries, hashOf, drift })
}

/**
 * Starts the job, hidden and on its own (`spawn`, spawnJob's shape, gives its pid), when one may start (startWhy) and files are due
 * (dueHere); writes the state. `{ started: true, files, pid, log }`, or `{ started: false, why }`. Nothing due uses up no day: a landing
 * later that day that changes a listed file still starts one.
 */
export function startDaily({ board, data, temp, now = Date.now(), read = bytesOrNull, write = writeFileSync, alive = isAlive, spawn: start = spawnJob, strictOf = strictHere }) {
  const stateFile = path.join(data, STATE_FILE)
  const stateText = read(stateFile)
  let state = null
  try {
    state = stateText === null ? null : JSON.parse(stateText.toString('utf8'))
  } catch {
    state = null
  }
  const today = localDay(new Date(now).toISOString())
  const why = startWhy({ state, today, alive, now })
  if (why !== null) return { started: false, why }
  const files = dueHere({ board, data, read, strictOf }).map((one) => one.file)
  if (files.length === 0) return { started: false, why: 'nothing is due' }
  const log = path.join(data, LOG_FILE)
  const pid = start({ board, data, temp, files, log })
  write(stateFile, `${JSON.stringify({ day: today, at: now, pid, files })}\n`)
  return { started: true, files, pid, log }
}

/** Starts the main checkout's copy of this file to `run` the job: detached, hidden, its output appended to `log`. Its pid. */
export function spawnJob({ board, data, temp, files, log }) {
  mkdirSync(path.dirname(log), { recursive: true })
  const out = openSync(log, 'a')
  try {
    const child = spawn(process.execPath, [path.join(board, 'tools', 'sleepDaily.mjs'), 'run', '--board', board, '--data', data, '--temp', temp, ...files], { cwd: board, detached: true, windowsHide: true, stdio: ['ignore', out, out] })
    child.unref()
    return child.pid
  } finally {
    closeSync(out)
  }
}

/**
 * The measurement through the main checkout's queue, in `cwd` (the job's worktree): `{ code, ranNow }`. It waits for a quiet PC
 * (HEAVY_RUN_IDLE); when its turn has not come in `waitMs`, it stops its own waiting queue process (its files roll to the next day): code
 * null, ranNow false. Once its turn came it is never stopped here (the queue's own hold bound stands). The queue's waiting lines stay out of
 * the log; every other line goes to `log`.
 */
export function measureQueued({ board, cwd, files, list, waitMs = WAIT_MS, log, env = process.env }) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(board, 'tools', 'one-at-a-time.mjs'), LABEL, '--', 'node', 'tools/sleepBound.mjs', 'measure', '--list', list, ...files], { cwd, windowsHide: true, env: { ...env, HEAVY_RUN_IDLE: '1' }, stdio: ['ignore', 'pipe', 'pipe'] })
    let ranNow = false
    let rest = ''
    const lines = (chunk) => {
      rest += String(chunk)
      const parts = rest.split(/\r?\n/)
      rest = parts.pop()
      for (const line of parts) {
        if (line.includes(`${LABEL} runs now`)) ranNow = true
        if (line !== '' && !line.startsWith('waiting for')) log(line)
      }
    }
    child.stdout.on('data', lines)
    child.stderr.on('data', lines)
    const timer = setTimeout(() => {
      if (!ranNow) child.kill()
    }, waitMs)
    child.on('close', (code) => {
      clearTimeout(timer)
      if (rest !== '' && !rest.startsWith('waiting for')) log(rest)
      resolve({ code: ranNow ? code : null, ranNow })
    })
  })
}

const gitHere = (args) => spawnSync('git', args, { encoding: 'utf8', windowsHide: true })

/**
 * The job: a worktree at main's head in `temp` with the main checkout's packages linked, the measurement there (`measure`, measureQueued's
 * shape), and the worktree removed on every way out (`remove`: the link alone first, never --force). `{ ok }`; each step a line in `log`.
 */
export async function runDaily({ board, data, temp, files, log, measure = measureQueued, git = gitHere, remove = removeTaskFolder, now = Date.now() }) {
  const stamp = new Date(now).toISOString().replace(/\D/g, '').slice(0, 14)
  const folder = path.join(temp, `sleep-daily-${stamp}-${process.pid}`)
  log(`began: ${files.join(', ')}`)
  let made = false
  try {
    mkdirSync(temp, { recursive: true })
    const added = git(['-C', board, 'worktree', 'add', '--detach', folder, 'HEAD'])
    if (added.status !== 0) {
      log(`no worktree: ${String(added.stderr ?? '').trim()}`)
      return { ok: false }
    }
    made = true
    symlinkSync(path.join(board, 'node_modules'), path.join(folder, 'node_modules'), 'junction')
    const ran = await measure({ board, cwd: folder, files, list: path.join(data, 'sleep-bound.json'), log })
    if (!ran.ranNow) {
      log(`no quiet PC within ${Math.round(WAIT_MS / 3_600_000)} h: ${files.join(', ')} roll to the next day`)
      return { ok: false }
    }
    log(`measured: exit ${ran.code}`)
    return { ok: ran.code === 0 }
  } catch (error) {
    log(`failed: ${error.message}`)
    return { ok: false }
  } finally {
    if (made) {
      const removed = await remove(folder)
      log(removed.ok ? `worktree removed: ${folder}` : `the worktree was not removed: ${removed.lines.join('; ')}`)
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
  if (what === 'due') {
    for (const one of dueHere({ board, data })) console.log(`${one.file}: ${one.why}`)
    return 0
  }
  if (what === 'start') {
    console.log(JSON.stringify(startDaily({ board, data, temp: path.resolve(options.temp ?? os.tmpdir()) })))
    return 0
  }
  if (what === 'run' && rest.length > 0) {
    const say = (line) => console.log(`${new Date().toISOString()} ${line}`)
    const done = await runDaily({ board, data, temp: path.resolve(options.temp ?? os.tmpdir()), files: rest, log: say })
    say(`ended: ${done.ok ? 'measured' : 'nothing measured'}`)
    return done.ok ? 0 : 1
  }
  console.error('use: node tools/sleepDaily.mjs due | start --board <dir> --data <dir> [--temp <dir>] | run --board <dir> --data <dir> --temp <dir> <file...>')
  return 2
}

if (ranDirectly(import.meta)) process.exitCode = await main(process.argv.slice(2))
