// 2026-11-04: the small program tools/land.ps1 calls where PowerShell would be fragile (src/landing.mjs holds the logic).
// Each command prints one line of ASCII JSON; its exit code is the verdict: 0 ok, 1 not ok, 2 a wrong call.
//
//   node tools/landing.mjs gate-check --kind board|mod --file <gate log> [--exit <code>]
//   node tools/landing.mjs check-of --file <gate log, before any rerun>   (One check: the PC's speed and the main run's time)
//   node tools/landing.mjs daily-due --log <data/landings.jsonl>   (One check: whether this go-live makes the daily run)
//   node tools/landing.mjs daily-main --day <YYYY-MM-DD> --changed <paths> --file <gate log, before any rerun> --exit <code> [--stopped <json>] --out <json>
//   node tools/landing.mjs daily-rerun --daily <json, also written> --file <its rerun's log> --exit <code> [--events <lines>] [--stopped <json>]
//   node tools/landing.mjs stop-kind --run main|rerun|mod --by stall|limit --changed <paths> --stopped <json> [--test <the rerun's file>] --out <json>
//     (--changed: one path a line; --stopped: what tools/test.mjs --stopped said; the --out file goes into the landings line)
//   node tools/landing.mjs awake-gap --beat <ms between looks>   (F95: the test queue's sleep threshold, for land.ps1's clocks)
//   node tools/landing.mjs lock-take --file <lock> --by <chat> --branch <branch> --pid <pid> [--stale-minutes 15] [--check-pid yes]
//   node tools/landing.mjs lock-refresh --file <lock> --pid <pid> --at <the time lock-take (or the last refresh) gave> [--phase land]
//   node tools/landing.mjs lock-release --file <lock> --pid <pid> --at <the time lock-take (or the last refresh) gave>
//   node tools/landing.mjs inspect --boards <json> --processes <json> --connections <json>
//   node tools/landing.mjs log-line --file <data/landings.jsonl> --fields <json> [--stop <json>] [--daily <json>]
//
// A json file may start with a byte-order mark (Windows PowerShell writes one) and may hold one object where a list is meant,
// or nothing at all (PowerShell's pipeline of nothing).

import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { dailyDue, dailyOfMain, dailyOfRerun } from '../src/goliveDaily.mjs'
import { asRepoPath } from '../src/goliveFiles.mjs'
import { STALE_LOCK_MS, asciiJson, checkOf, pidRuns, gateVerdict, inspectorDecision, landingLine, refreshLock, releaseLock, takeLock } from '../src/landing.mjs'
import { stopKind } from '../src/runStop.mjs'

const MIN = 60_000

/** The `--name value` pairs of the arguments. */
function options(args) {
  const found = {}
  for (let at = 0; at < args.length; at += 2) {
    if (!args[at].startsWith('--') || at + 1 >= args.length) throw new Error(`a wrong call: ${args[at]} needs a value`)
    found[args[at].slice(2)] = args[at + 1]
  }
  return found
}

const need = (found, name) => {
  if (found[name] === undefined) throw new Error(`a wrong call: --${name} is missing`)
  return found[name]
}

/** A text file's words without the byte-order mark; '' for a file that is not there. */
function readText(file) {
  try {
    return readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
  } catch {
    return ''
  }
}

/** A json file as a list: a list stays, one object is a list of one, nothing is an empty list. */
function readList(file) {
  const text = readText(file).trim()
  if (text === '') return []
  const read = JSON.parse(text)
  return Array.isArray(read) ? read : read === null ? [] : [read]
}

/** A json file's object, or null for one that is not there or that nobody can read. */
function readObject(file) {
  if (file === undefined) return null
  try {
    return JSON.parse(readText(file))
  } catch {
    return null
  }
}

/** The change's paths, one a line; null when the file is not there (then nobody can tell what the change touches). */
function readPaths(file) {
  try {
    return readFileSync(file, 'utf8').replace(/^\uFEFF/, '').split('\n').map(line => line.trim()).filter(Boolean)
  } catch {
    return null
  }
}

/** What tools/test.mjs --stopped said (a JSON file): `{ open: [path], quietMs }`; no path and null when it could not say. */
function readStopped(file) {
  const said = readObject(file)
  const open = (Array.isArray(said?.open) ? said.open : []).map(one => one?.file).filter(one => typeof one === 'string')
  return { open, quietMs: Number.isFinite(said?.quietMs) ? said.quietMs : null }
}

const say = value => process.stdout.write(`${asciiJson(value)}\n`)

/** Runs one command; the number is the exit code (a promise of it for awake-gap). */
export function command(name, args) {
  const given = options(args)
  if (name === 'gate-check') {
    const kind = given.kind === 'mod' ? 'mod' : 'board'
    const exit = given.exit === undefined ? undefined : Number(given.exit)
    const result = gateVerdict(readText(need(given, 'file')), kind, exit)
    say(result)
    return result.ok ? 0 : 1
  }
  if (name === 'check-of') {
    say(checkOf(readText(need(given, 'file'))))
    return 0
  }
  if (name === 'daily-due') {
    say(dailyDue(readText(need(given, 'log'))))
    return 0
  }
  if (name === 'daily-main' || name === 'daily-rerun') {
    const output = readText(need(given, 'file'))
    const verdict = gateVerdict(output, 'board', Number(need(given, 'exit')))
    const { open } = readStopped(given.stopped)
    const out = need(given, name === 'daily-main' ? 'out' : 'daily')
    const daily = name === 'daily-main'
      ? dailyOfMain({ day: need(given, 'day'), changed: readPaths(need(given, 'changed')), output, verdict, open })
      : dailyOfRerun({ daily: JSON.parse(readText(out)), output, verdict, events: given.events === undefined ? '' : readText(given.events), open })
    if (daily !== null) writeFileSync(out, JSON.stringify(daily))
    say(daily)
    return 0
  }
  if (name === 'stop-kind') {
    const [run, by, test] = [need(given, 'run'), need(given, 'by'), given.test ?? null]
    const { open, quietMs } = readStopped(need(given, 'stopped'))
    // A rerun alone has one file only, so that one was open, also when its lines cannot be read.
    const named = open.length === 0 && test !== null ? [asRepoPath(test)] : open
    const { kind, why } = stopKind({ main: run === 'main', by, open: named, changed: readPaths(need(given, 'changed')), quietMs })
    const stop = { run, by, file: test === null ? null : asRepoPath(test), open: named, quietMin: quietMs === null ? null : Math.floor(quietMs / MIN) }
    writeFileSync(need(given, 'out'), JSON.stringify(stop))
    say({ ...stop, kind, why })
    return 0
  }
  if (name === 'awake-gap') {
    // F95: from tools/one-at-a-time.mjs (copied aside with this file); loaded here, so no other command needs it.
    const beatMs = Number(need(given, 'beat'))
    if (!(beatMs > 0)) throw new Error('a wrong call: --beat needs milliseconds')
    return import('./one-at-a-time.mjs').then(({ sleepGapOf }) => {
      say({ gapMs: sleepGapOf(beatMs) })
      return 0
    })
  }
  if (name === 'lock-take') {
    const staleMs = given['stale-minutes'] === undefined ? STALE_LOCK_MS : Number(given['stale-minutes']) * MIN
    const by = need(given, 'by')
    const branch = need(given, 'branch')
    const pid = Number(need(given, 'pid'))
    // F39: --check-pid (land.ps1 gives it): a lock whose landing process is gone is broken at once.
    const took = takeLock(need(given, 'file'), { by, branch, pid, staleMs, runs: given['check-pid'] === 'yes' ? pidRuns : null })
    say(took.ok ? { ok: true, by, branch, pid, at: took.token.at, broke: took.broke } : { ok: false, why: took.why })
    return took.ok ? 0 : 1
  }
  if (name === 'lock-refresh') {
    const beat = refreshLock(need(given, 'file'), { pid: Number(need(given, 'pid')), at: need(given, 'at') }, Date.now(), given.phase ?? null)
    say(beat.ok ? { ok: true, at: beat.token.at } : { ok: false, why: beat.why })
    return beat.ok ? 0 : 1
  }
  if (name === 'lock-release') {
    const released = releaseLock(need(given, 'file'), { pid: Number(need(given, 'pid')), at: need(given, 'at') })
    say({ released })
    return released ? 0 : 1
  }
  if (name === 'inspect') {
    const decision = inspectorDecision({ boards: readList(need(given, 'boards')), processes: readList(need(given, 'processes')), connections: readList(need(given, 'connections')) })
    say(decision)
    return decision.verdict === 'refuse' ? 1 : 0
  }
  if (name === 'log-line') {
    const file = need(given, 'file')
    const line = landingLine({ ...JSON.parse(readText(need(given, 'fields'))), stop: readObject(given.stop), daily: readObject(given.daily) })
    mkdirSync(dirname(file), { recursive: true })
    appendFileSync(file, `${line}\n`)
    process.stdout.write(`${line}\n`)
    return 0
  }
  throw new Error(`a wrong call: the command ${name} is not one of gate-check, check-of, daily-due, daily-main, daily-rerun, stop-kind, awake-gap, lock-take, lock-refresh, lock-release, inspect, log-line`)
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  try {
    process.exitCode = await command(process.argv[2] ?? '', process.argv.slice(3))
  } catch (error) {
    process.stderr.write(`${error.message}\n`)
    process.exitCode = 2
  }
}
