// The Away switch's keepers (parts 1+2): while Away is on the PC stays awake, by the person's keeper pair in ~/.claude/keep-awake
// (stay-awake-guard.ps1 starts and watches stay-awake.ps1). Only the mode-writer board uses this (server.mjs).
// Start: the guard is started through WMI (Win32_Process Create, ShowWindow 0) so an app restart does not end it and no window opens;
// the script goes through cpu.mjs's hidden `powershell` helper, so this file starts no program itself, and it prints the WMI answer
// (ReturnValue and ProcessId). A guard that answered 0 with a pid is the BOARD'S: its pid is kept in a file, and only a guard the
// board owns is ever ended. A guard that already runs when Away goes on is the person's: the board starts none and owns none.
// Stop: the stop file the keepers read (the keeper deletes it when it ends, so it is written again on every listing that still
// shows the owned guard, for 10 minutes); nothing is ever killed. The guard ends at its until: without one the board asks for 24 h
// and starts it again when it ends while Away is on (that is the renewal).

import { existsSync } from 'node:fs'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { fileTimeOf } from './cpu.mjs'
import { writeAtomic } from './write.mjs'

/** A start that did not show in a listing is not repeated for this long (ms). */
export const RESTART_AFTER_MS = 2 * 60 * 1000
/** The stop file is written again for this long (ms), then the board gives up and says so. */
export const STOP_GIVE_UP_MS = 10 * 60 * 1000
/** Without an until the guard is asked for this long (ms). */
export const OPEN_ASK_MS = 24 * 60 * 60 * 1000

export const START_FAILED_NOTE = 'The keepers did not start: the PC may sleep.'
export const STOP_FAILED_NOTE = 'The keepers did not end: the PC may stay awake.'

/** Where the keepers live: config `keepAwakeDir`, else ~/.claude/keep-awake. */
export const keepAwakeDirOf = config => (typeof config?.keepAwakeDir === 'string' && config.keepAwakeDir.trim() !== '' ? config.keepAwakeDir.trim() : join(homedir(), '.claude', 'keep-awake'))

/** Local time as the guard reads it: yyyy-MM-dd HH:mm. */
export function untilText(ms) {
  const at = new Date(ms)
  const two = n => String(n).padStart(2, '0')
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}:${two(at.getMinutes())}`
}

/** A text inside PowerShell single quotes: a quote is doubled. */
const quoted = text => `'${String(text).replaceAll("'", "''")}'`

/**
 * The PowerShell script that starts the guard hidden, outside this process's tree, and prints "<ReturnValue> <ProcessId>". A stop
 * file left from the last Away is removed first (the guard would end at once on it). The command line is built inside single
 * quotes, so a path with a quote stays whole.
 */
export function keeperStartScript({ dir, until }) {
  const guard = `${dir}\\stay-awake-guard.ps1`
  const stop = `${dir}\\stay-awake.stop`
  const line = `powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "${guard}" -Until "${until}"`
  return [
    `Remove-Item -LiteralPath ${quoted(stop)} -ErrorAction SilentlyContinue`,
    '$si = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16]0 }',
    `$line = ${quoted(line)}`,
    '$made = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $line; ProcessStartupInformation = $si }',
    "Write-Output ('{0} {1}' -f $made.ReturnValue, $made.ProcessId)",
  ].join('\n')
}

/** The pid of a started guard from the script's output ("0 4321"), or null when WMI refused or answered nothing. */
export function startedPid(output) {
  const found = /^\s*(\d+)\s+(\d+)\s*$/m.exec(String(output ?? ''))
  return found !== null && Number(found[1]) === 0 && Number(found[2]) > 0 ? Number(found[2]) : null
}

/** The board's own memory of the guard it started, in a file (`{ pid, created, at }`), so a restart still knows it. */
export function ownedFile(file) {
  return {
    read: async () => {
      try {
        const one = JSON.parse(await readFile(file, 'utf8'))
        return Number.isInteger(one?.pid) && one.pid > 0 ? { pid: one.pid, created: typeof one.created === 'string' && one.created !== '' ? one.created : null, at: Number.isFinite(one.at) ? one.at : 0 } : null
      } catch {
        return null
      }
    },
    write: one => writeAtomic(file, `${JSON.stringify(one)}\n`),
    clear: () => rm(file, { force: true }),
  }
}

/** A process's start time as a listing gives it (a text), or ''. */
const createdKey = one => String(one?.createdText ?? one?.created ?? '')
/** Whether a process was born at or after `ms` (a clock time), with 2 s of slack for the two clocks. */
const bornAfter = (one, ms) => Number.isFinite(Number(one?.created)) && Number(one.created) >= fileTimeOf(ms) - 20_000_000

/**
 * `sync(away, listing)` on every CPU listing (and on every level change, with no listing). Calls run one after another.
 * A guard is a process run with `-File "<dir>\stay-awake-guard.ps1"` (never the board's own starter, which runs -Command). It is the
 * board's only by pid AND start time, fixed by the first listing after the start. Away on and no guard in the listing: start one, not
 * again within 2 minutes; a start that failed or timed out adopts a guard born after it began within those 2 minutes. A guard that
 * runs and is not the board's is the person's: nothing. A listing taken before the last start returned says nothing. Away off: when
 * the board owns a guard, write the stop file, and again on each later listing that shows it, for 10 minutes; after a restart only
 * once a listing confirms pid and start time. Away on again takes the stop file back. Without the scripts in `dir` it does nothing and
 * `note()` says so while Away is on. `run(script)` runs a PowerShell script (hidden) and answers its output; `writeStop(path)` and
 * `removeStop(path)` make and take back the stop file.
 */
export function keepers({ dir, run, writeStop = path => writeFile(path, ''), removeStop = path => rm(path, { force: true }), now = Date.now, exists = existsSync, owned: store = { read: async () => null, write: async () => {}, clear: async () => {} } }) {
  let owned = null
  // True once this process itself fixed the guard (started it, adopted it, or saw it in a listing): then a stop needs no new listing.
  let trusted = false
  let loaded = false
  let startedAt = -Infinity
  let readyAt = -Infinity
  let adoptFrom = null
  let startFailed = false
  let stopSince = null
  let stopFailed = false
  let isOn = false
  let chain = Promise.resolve()
  const here = () => exists(join(dir, 'stay-awake-guard.ps1'))
  const escaped = `${dir}\\stay-awake-guard.ps1`.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const guardLine = new RegExp(`-File\\s+"?${escaped}`, 'i')
  const isGuard = one => { const line = String(one?.commandLine ?? ''); return guardLine.test(line) && !/\s-Command\b/i.test(line) }
  const isOurs = one => owned !== null && isGuard(one) && one.pid === owned.pid && (owned.created !== null ? createdKey(one) === owned.created : bornAfter(one, owned.at))
  const stopFile = join(dir, 'stay-awake.stop')
  const forget = async () => {
    owned = null
    trusted = false
    stopSince = null
    stopFailed = false
    try { await store.clear() } catch {}
  }
  const own = async (one, at) => {
    owned = { pid: one.pid, created: createdKey(one) || null, at }
    trusted = true
    try { await store.write(owned) } catch {}
  }
  const confirm = async one => {
    trusted = true
    if (owned.created !== null) return
    owned = { ...owned, created: createdKey(one) || null }
    try { await store.write(owned) } catch {}
  }

  /** The stop of an owned guard: once at the first call, again on every listing that still shows it, up to 10 minutes. */
  async function stop(listing) {
    if (owned === null) return
    if (listing !== null) {
      const mine = listing.list.find(isOurs)
      if (mine === undefined) return forget()
      await confirm(mine)
      if (stopSince !== null && now() - stopSince >= STOP_GIVE_UP_MS) {
        stopFailed = true
        return
      }
    } else if (!trusted || stopSince !== null) {
      return
    }
    if (stopSince === null) stopSince = now()
    try { await writeStop(stopFile) } catch {}
  }

  /** A start that timed out may still have made its guard: adopt one born after the start began, within 2 minutes. */
  async function adopt(guards) {
    if (owned !== null || adoptFrom === null || now() - adoptFrom >= RESTART_AFTER_MS) return
    const born = guards.find(one => bornAfter(one, adoptFrom))
    if (born === undefined) return
    await own(born, adoptFrom)
    adoptFrom = null
  }

  async function step(away, rawListing) {
    if (!loaded) {
      loaded = true
      try { owned = await store.read() } catch { owned = null }
    }
    // The keeper scripts are gone: nothing can be stopped or started, so no guard is owned any more.
    if (!here()) {
      if (owned !== null) await forget()
      return
    }
    // A listing taken before the last start returned does not show what that start made: it says nothing.
    const listing = rawListing !== null && Array.isArray(rawListing?.list) && (rawListing.takenAt ?? now()) >= readyAt ? rawListing : null
    if (away === null || away === undefined) {
      startFailed = false
      if (listing !== null) await adopt(listing.list.filter(isGuard))
      return stop(listing)
    }
    // Away on (again): a stop in progress ends and its stop file is taken back; the guard that is still running is simply kept.
    if (stopSince !== null) {
      try { await removeStop(stopFile) } catch {}
    }
    stopSince = null
    stopFailed = false
    if (listing === null) return
    const guards = listing.list.filter(isGuard)
    const mine = guards.find(isOurs)
    if (mine !== undefined) await confirm(mine)
    else if (owned !== null) await forget()
    await adopt(guards)
    if (guards.length > 0) {
      startFailed = false
      startedAt = -Infinity
      return
    }
    if (now() - startedAt < RESTART_AFTER_MS) return
    startedAt = now()
    adoptFrom = null
    let output = ''
    try { output = await run(keeperStartScript({ dir, until: untilText(away.until ?? now() + OPEN_ASK_MS) })) } catch {}
    readyAt = now()
    const pid = startedPid(output)
    if (pid === null) {
      startFailed = true
      adoptFrom = startedAt
      return
    }
    startFailed = false
    owned = { pid, created: null, at: startedAt }
    trusted = true
    try { await store.write(owned) } catch {}
  }

  return {
    note: () => (here() ? (stopFailed ? STOP_FAILED_NOTE : startFailed && isOn ? START_FAILED_NOTE : null) : (isOn ? 'No keepers here: the PC may sleep.' : null)),
    sync(away, listing = null) {
      isOn = away !== null && away !== undefined
      chain = chain.then(() => step(away, listing)).catch(() => {})
      return chain
    },
    /** True while the keepers have work that needs a listing: a guard owned (also while it is being stopped, until that gives up) or an adoption pending. */
    wantsListing: () => here() && ((owned !== null && !stopFailed) || (adoptFrom !== null && now() - adoptFrom < RESTART_AFTER_MS)),
    owned: () => owned,
  }
}
