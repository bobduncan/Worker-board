// The Away switch's keepers (parts 1+2): while Away is on the PC stays awake, by the person's keeper pair in ~/.claude/keep-awake
// (stay-awake-guard.ps1 starts and watches stay-awake.ps1). Only the mode-writer board uses this (server.mjs).
// Start: the guard is started through WMI (Win32_Process Create, ShowWindow 0) so an app restart does not end it and no window opens;
// the script goes through cpu.mjs's hidden `powershell` helper, so this file starts no program itself. Stop: the stop file the
// keepers read; nothing is ever killed. The guard ends at its until: without one the board asks for 24 h and starts it again when
// it ends while Away is on (that is the renewal).

import { existsSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** A start that did not show in a listing is not repeated for this long (ms). */
export const RESTART_AFTER_MS = 2 * 60 * 1000
/** Without an until the guard is asked for this long (ms). */
export const OPEN_ASK_MS = 24 * 60 * 60 * 1000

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
 * The PowerShell script that starts the guard hidden, outside this process's tree. A stop file left from the last Away is removed
 * first (the guard would end at once on it). The command line is built inside single quotes, so a path with a quote stays whole.
 */
export function keeperStartScript({ dir, until }) {
  const guard = `${dir}\\stay-awake-guard.ps1`
  const stop = `${dir}\\stay-awake.stop`
  const line = `powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "${guard}" -Until "${until}"`
  return [
    `Remove-Item -LiteralPath ${quoted(stop)} -ErrorAction SilentlyContinue`,
    '$si = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16]0 }',
    `$line = ${quoted(line)}`,
    'Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $line; ProcessStartupInformation = $si } | Out-Null',
  ].join('\n')
}

/**
 * `sync(away, listing)` on every CPU listing (and on every level change, with no listing): Away on and no guard in the listing:
 * start it, not again within 2 minutes; Away from on to off: write the stop file once. Without the scripts in `dir` it does
 * nothing and `note()` says so. `run(script)` runs a PowerShell script (hidden), `writeStop(path)` makes the stop file.
 */
export function keepers({ dir, run, writeStop = path => writeFile(path, ''), now = Date.now, exists = existsSync }) {
  let wasOn = false
  let startedAt = -Infinity
  const here = () => exists(join(dir, 'stay-awake-guard.ps1'))
  const isGuard = one => /stay-awake-guard\.ps1/i.test(String(one?.commandLine ?? ''))
  return {
    note: () => (here() ? null : 'No keepers here: the PC may sleep.'),
    async sync(away, listing = null) {
      if (!here()) return
      if (away === null || away === undefined) {
        if (!wasOn) return
        wasOn = false
        startedAt = -Infinity
        try { await writeStop(join(dir, 'stay-awake.stop')) } catch {}
        return
      }
      wasOn = true
      if (listing === null || !Array.isArray(listing.list)) return
      if (listing.list.some(isGuard)) {
        startedAt = -Infinity
        return
      }
      if (now() - startedAt < RESTART_AFTER_MS) return
      startedAt = now()
      try { await run(keeperStartScript({ dir, until: untilText(away.until ?? now() + OPEN_ASK_MS) })) } catch {}
    },
  }
}
