// 2026-11-04: the small program tools/land.ps1 calls where PowerShell would be fragile (src/landing.mjs holds the logic).
// Each command prints one line of ASCII JSON; its exit code is the verdict: 0 ok, 1 not ok, 2 a wrong call.
//
//   node tools/landing.mjs gate-check --kind board|mod --file <gate log> [--exit <code>]
//   node tools/landing.mjs guard-rerun --file <the guard run's log> --events <its reporter's lines> [--exit <code>]   (B1752: the guard files that may run once more alone)
//   node tools/landing.mjs check-of --file <gate log, before any rerun>   (One check: the PC's speed and the main run's time)
//   node tools/landing.mjs daily-due --log <data/landings.jsonl> --changed <paths>   (One check: whether this go-live makes the daily run)
//   node tools/landing.mjs daily-own --day <YYYY-MM-DD> --file <gate log> [--reruns <rerun-step's --notes>] --out <json>
//   node tools/landing.mjs daily-run --day <YYYY-MM-DD> --file <its own log> --exit <code> [--events <lines>] [--stopped <json>] --out <json>
//   node tools/landing.mjs stop-kind --run main|rerun|mod --by stall|limit --changed <paths> --stopped <json> [--test <the rerun's file>] --out <json>
//     (--changed: one path a line; --stopped: what tools/test.mjs --stopped said; the --out file goes into the landings line)
//   node tools/landing.mjs run-result --test <file> --file <that run's own log> --exit <code> --events <lines> --stopped <json> --changed <paths> --out <json>
//   node tools/landing.mjs run-result --error <why it could not be made> --out <json>   (one run as src/compareWithMain.mjs takes it; it
//     also says gate-check's own verdict of that log, which is not kept)
//   node tools/landing.mjs rerun-step --test <file> --changed <paths> --root <gate worktree> --commit <main's> --notes <json> --alone <json>
//     [--main <json>] [--last <json>]   (what comes next for a red file; --notes is kept for the landings line: { excused, lastTry, failing })
//   node tools/landing.mjs awake-gap --beat <ms between looks>   (F95: the test queue's sleep threshold, for land.ps1's clocks)
//   node tools/landing.mjs gate-limit [--file <data/cpu.json>] [--config <config.json>] [--seen full,low] [--factor <n>]   (B1791: the PC's
//     level and the factor of the level runs' limits: { level, levels, factor, low, gapMs, beatMs, why }; a file it cannot read adds no level)
//   node tools/landing.mjs lock-take --file <lock> --by <chat> --branch <branch> --pid <pid> [--stale-minutes 15] [--check-pid yes]
//   node tools/landing.mjs lock-refresh --file <lock> --pid <pid> --at <the time lock-take (or the last refresh) gave> [--phase land]
//   node tools/landing.mjs lock-release --file <lock> --pid <pid> --at <the time lock-take (or the last refresh) gave>
//   node tools/landing.mjs inspect --boards <json> --processes <json> --connections <json>
//   node tools/landing.mjs log-line --file <data/landings.jsonl> --fields <json> [--stop <json>] [--daily <json>] [--reruns <rerun-step's --notes>]
//
// A json file may start with a byte-order mark (Windows PowerShell writes one) and may hold one object where a list is meant,
// or nothing at all (PowerShell's pipeline of nothing).

import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

import { caseNames, excusedNote, neverCompared, nextStep, runResult } from '../src/compareWithMain.mjs'
import { dailyDue, dailyOf, ownDaily } from '../src/goliveDaily.mjs'
import { asRepoPath, pathsOf } from '../src/goliveFiles.mjs'
import { guardFiles } from '../src/guardFiles.mjs'
import { STALE_LOCK_MS, asciiJson, checkOf, gateFactor, levelsSeen, ownStart, pidRuns, processStart, gateVerdict, inspectorDecision, landingLine, refreshLock, releaseLock, takeLock } from '../src/landing.mjs'
import { stopKind } from '../src/runStop.mjs'
import { wholeOnly } from '../src/testEvents.mjs'
import { ranDirectly } from '../src/startedDirectly.mjs' // B1689: the one started-directly rule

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

/** The change's paths (pathsOf); null when the file is not there or pathsOf cannot tell (then nobody can tell what the change touches). */
function readPaths(file) {
  try {
    return pathsOf(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
  } catch {
    return null
  }
}

/** What tools/test.mjs --stopped said (a JSON file): `{ open: [path], quietMs }`; no path and null when it could not say. */
function readStopped(file) {
  const said = readObject(file)
  const open = (Array.isArray(said?.open) ? said.open : []).map(one => one?.file).filter(one => typeof one === 'string')
  return { open, quietMs: Number.isFinite(said?.quietMs) ? said.quietMs : null, oldLook: said?.oldLook === 'read' ? 'read' : null }
}

/** The files still open in a stopped run of `test` alone, or of all files (null). One alone was open, also when its lines cannot be read. */
const openOf = (open, test) => (open.length === 0 && test !== null ? [asRepoPath(test)] : open)

/** The guard tests of a checkout, or null when the list is not there or cannot be read. */
function readGuards(root) {
  try {
    return guardFiles(root)
  } catch {
    return null
  }
}

const say = value => process.stdout.write(`${asciiJson(value)}\n`)

/** Runs one command; the number is the exit code (a promise of it for awake-gap and gate-limit). */
export function command(name, args) {
  const given = options(args)
  if (name === 'gate-check') {
    const kind = given.kind === 'mod' ? 'mod' : 'board'
    const exit = given.exit === undefined ? undefined : Number(given.exit)
    const result = gateVerdict(readText(need(given, 'file')), kind, exit)
    say(result)
    return result.ok ? 0 : 1
  }
  if (name === 'guard-rerun') {
    // B1752: which red guard files may run once more alone (src/testEvents.mjs wholeOnly is the one rule): the log's named files, as gate-check reads them.
    const verdict = gateVerdict(readText(need(given, 'file')), 'board', given.exit === undefined ? undefined : Number(given.exit))
    const files = wholeOnly(readText(need(given, 'events')), verdict.files ?? [])
    say({ files })
    return files.length > 0 ? 0 : 1
  }
  if (name === 'check-of') {
    say(checkOf(readText(need(given, 'file'))))
    return 0
  }
  if (name === 'daily-due') {
    say(dailyDue({ text: readText(need(given, 'log')), changed: readPaths(need(given, 'changed')) }))
    return 0
  }
  if (name === 'daily-own' || name === 'daily-run') {
    const log = need(given, 'file')
    const [day, out, output] = [need(given, 'day'), need(given, 'out'), readText(log)]
    const daily = name === 'daily-own' ? ownDaily({ day, output, excused: readObject(given.reruns)?.excused }) : dailyOf({
      day, output, log, verdict: gateVerdict(output, 'board', Number(need(given, 'exit'))),
      events: given.events === undefined ? '' : readText(given.events), open: readStopped(given.stopped).open,
    })
    if (daily !== null) writeFileSync(out, JSON.stringify(daily))
    say(daily)
    return 0
  }
  if (name === 'stop-kind') {
    const [run, by, test] = [need(given, 'run'), need(given, 'by'), given.test ?? null]
    const { open, quietMs, oldLook } = readStopped(need(given, 'stopped'))
    const named = openOf(open, test)
    const { kind, why } = stopKind({ main: run === 'main', by, open: named, changed: readPaths(need(given, 'changed')), quietMs, oldLook })
    const stop = { run, by, file: test === null ? null : asRepoPath(test), open: named, quietMin: quietMs === null ? null : Math.floor(quietMs / MIN) }
    writeFileSync(need(given, 'out'), JSON.stringify(stop))
    say({ ...stop, kind, why })
    return 0
  }
  if (name === 'run-result') {
    const out = need(given, 'out')
    if (given.error !== undefined) {
      const result = { ok: false, error: given.error }
      writeFileSync(out, JSON.stringify(result))
      say(result)
      return 0
    }
    const test = need(given, 'test')
    const verdict = gateVerdict(readText(need(given, 'file')), 'board', Number(need(given, 'exit')))
    const result = runResult({
      verdict, events: readText(need(given, 'events')), file: asRepoPath(test),
      open: openOf(readStopped(need(given, 'stopped')).open, test), changed: readPaths(need(given, 'changed')),
    })
    writeFileSync(out, JSON.stringify(result))
    say({ ...result, verdict })
    return 0
  }
  if (name === 'rerun-step') {
    const [file, main, notes] = [asRepoPath(need(given, 'test')), need(given, 'commit'), need(given, 'notes')]
    const unread = { ok: false, error: 'its result could not be read' }
    const runs = { alone: readObject(need(given, 'alone')) ?? unread }
    for (const one of ['main', 'last']) if (given[one] !== undefined) runs[one] = readObject(given[one]) ?? unread
    const next = nextStep({ never: neverCompared({ file, changed: readPaths(need(given, 'changed')), guards: readGuards(need(given, 'root')) }), ...runs })
    const tried = runs.last !== undefined
    // Every red file once its answer is final, so the landings line can tell "run again, none refused" from "nothing was run again".
    if (!['run-main', 'last-try'].includes(next.step)) {
      const kept = readObject(notes) ?? { excused: [], lastTry: [], failing: [] }
      if (next.step === 'excused') kept.excused.push({ file, cases: next.cases, main })
      if (next.step === 'refused') kept.failing.push(file)
      if (tried) kept.lastTry.push({ file, ok: next.step === 'pass' })
      writeFileSync(notes, JSON.stringify(kept))
    }
    say({ ...next, names: caseNames(next.cases), note: next.step === 'excused' ? excusedNote({ file, cases: next.cases, main }) : null })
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
  if (name === 'gate-limit') {
    // B1791: the person's level as the board keeps it (src/cpu.mjs readKept, copied aside with this file by land.ps1 with what it
    // loads), with config.json's cpuLimit as its default, as the board reads it; loaded here, so no other command needs it. A file
    // Windows holds past readKept's tries adds no level, and says why. Without --file nothing is read: the factors alone (the start).
    // gapMs: the test queue holder's own sleep threshold (its beat's), so a level run's clock leaves out the sleeps the queue's cap does.
    const seen = (given.seen ?? '').split(',').map(one => one.trim()).filter(one => one !== '')
    const read = given.file === undefined ? Promise.resolve({ level: null, why: null }) : import('../src/cpu.mjs').then(({ parseLevel, readKept }) => {
      const fallback = parseLevel(readObject(given.config)?.cpuLimit) ?? 'full'
      return readKept(given.file, fallback).then(kept => ({ level: kept.level, why: null }))
    }).catch(error => ({ level: null, why: `the PC's level could not be read: ${error?.message ?? error}` }))
    return Promise.all([read, import('./one-at-a-time.mjs')]).then(([{ level, why }, { BEAT_MS, sleepGapOf }]) => {
      const levels = levelsSeen(seen, level)
      const factor = given.factor === undefined ? undefined : Number(given.factor)
      // low: what Low would give, for the caps that stand for the whole gate, whatever the level does after.
      say({ level, levels, factor: gateFactor(levels, factor), low: gateFactor(['low'], factor), gapMs: sleepGapOf(BEAT_MS), beatMs: BEAT_MS, why })
      return 0
    })
  }
  if (name === 'lock-take') {
    const staleMs = given['stale-minutes'] === undefined ? STALE_LOCK_MS : Number(given['stale-minutes']) * MIN
    const by = need(given, 'by')
    const branch = need(given, 'branch')
    const pid = Number(need(given, 'pid'))
    // F39: --check-pid (land.ps1 gives it): the pid is a real landing's. A lock whose landing process is gone is broken at once; F170: so is
    // one whose pid runs another process now (its start time is not the lock's). And the holder's start time goes in the lock beside its pid
    // (land.ps1 names its own pid, this program's parent, so the OS's is read; this program's own from node's uptime); one that cannot be
    // read is left out, and the lock then counts by the pid alone. Without the flag nothing is read (a caller of before F39, the tests).
    const check = given['check-pid'] === 'yes'
    const own = !check ? null : pid === process.pid ? { state: 'started', ms: ownStart() } : processStart(pid)
    const started = own?.state === 'started' ? own.ms : null
    // Review P6: a holder with this very pid was read just now.
    const startOf = (holderPid, options) => (holderPid === pid ? own : processStart(holderPid, options))
    const took = takeLock(need(given, 'file'), { by, branch, pid, started, staleMs, runs: check ? pidRuns : null, startOf: check ? startOf : null })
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
    const { excused, lastTry, failing } = readObject(given.reruns) ?? {}
    const line = landingLine({ ...JSON.parse(readText(need(given, 'fields'))), stop: readObject(given.stop), daily: readObject(given.daily), excused, lastTry, failing })
    mkdirSync(dirname(file), { recursive: true })
    appendFileSync(file, `${line}\n`)
    process.stdout.write(`${line}\n`)
    return 0
  }
  throw new Error(`a wrong call: the command ${name} is not one of gate-check, guard-rerun, check-of, daily-due, daily-own, daily-run, stop-kind, run-result, rerun-step, awake-gap, gate-limit, lock-take, lock-refresh, lock-release, inspect, log-line`)
}

if (ranDirectly(import.meta)) {
  try {
    process.exitCode = await command(process.argv[2] ?? '', process.argv.slice(3))
  } catch (error) {
    process.stderr.write(`${error.message}\n`)
    process.exitCode = 2
  }
}
