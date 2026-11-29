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

/** The board's own memory of the guard it started, in a file (`{ pid, at }`), so a restart still knows it. */
export function ownedFile(file) {
  return {
    read: async () => {
      try {
        const one = JSON.parse(await readFile(file, 'utf8'))
        return Number.isInteger(one?.pid) && one.pid > 0 ? { pid: one.pid, at: Number.isFinite(one.at) ? one.at : 0 } : null
      } catch {
        return null
      }
    },
    write: one => writeAtomic(file, `${JSON.stringify(one)}\n`),
    clear: () => rm(file, { force: true }),
  }
}

/**
 * `sync(away, listing)` on every CPU listing (and on every level change, with no listing). Calls run one after another.
 * Away on and no guard in the listing: start one, not again within 2 minutes, and own it when WMI says it started. A guard that
 * runs and is not the board's: nothing. Away off (also found expired after a restart): when the board owns a guard, write the
 * stop file, and again on each later listing that still shows it, for 10 minutes. Without the scripts in `dir` it does nothing and
 * `note()` says so. `run(script)` runs a PowerShell script (hidden) and answers its output, `writeStop(path)` makes the stop file.
 */
export function keepers({ dir, run, writeStop = path => writeFile(path, ''), now = Date.now, exists = existsSync, owned: store = { read: async () => null, write: async () => {}, clear: async () => {} } }) {
  let owned = null
  let loaded = false
  let latest = null
  let startedAt = -Infinity
  let startFailed = false
  let stopSince = null
  let stopFailed = false
  let chain = Promise.resolve()
  const here = () => exists(join(dir, 'stay-awake-guard.ps1'))
  const isGuard = one => /stay-awake-guard\.ps1/i.test(String(one?.commandLine ?? ''))
  const stopFile = join(dir, 'stay-awake.stop')
  const forget = async () => {
    owned = null
    stopSince = null
    stopFailed = false
    try { await store.clear() } catch {}
  }

  /** The stop of an owned guard: once at the first call, again on every listing that still shows it, up to 10 minutes. */
  async function stop(listing) {
    if (owned === null) return
    if (listing !== null && Array.isArray(listing.list)) {
      if (!listing.list.some(one => one.pid === owned.pid && isGuard(one))) return forget()
      if (stopSince !== null && now() - stopSince >= STOP_GIVE_UP_MS) {
        stopFailed = true
        return
      }
    } else if (stopSince !== null) {
      return
    }
    if (stopSince === null) stopSince = now()
    try { await writeStop(stopFile) } catch {}
  }

  async function step(away, listing) {
    if (!here()) return
    if (!loaded) {
      loaded = true
      try { owned = await store.read() } catch { owned = null }
    }
    if (away === null || away === undefined) return stop(listing)
    // Away on (again): a stop in progress ends; the guard that is still running is simply kept.
    stopSince = null
    stopFailed = false
    if (listing === null || !Array.isArray(listing.list)) return
    const guards = listing.list.filter(isGuard)
    if (owned !== null && !guards.some(one => one.pid === owned.pid)) await forget()
    if (guards.length > 0) {
      startFailed = false
      startedAt = -Infinity
      return
    }
    if (now() - startedAt < RESTART_AFTER_MS) return
    startedAt = now()
    let output = ''
    try { output = await run(keeperStartScript({ dir, until: untilText(away.until ?? now() + OPEN_ASK_MS) })) } catch {}
    const pid = startedPid(output)
    if (pid === null) {
      startFailed = true
      return
    }
    owned = { pid, at: now() }
    try { await store.write(owned) } catch {}
    // Away went off during the start (one chain: its call waits behind this one): end what just started at once.
    if (latest === null) return stop(null)
  }

  return {
    note: () => (here() ? (stopFailed ? STOP_FAILED_NOTE : startFailed ? START_FAILED_NOTE : null) : 'No keepers here: the PC may sleep.'),
    sync(away, listing = null) {
      latest = away ?? null
      chain = chain.then(() => step(away, listing)).catch(() => {})
      return chain
    },
    owned: () => owned,
  }
}
