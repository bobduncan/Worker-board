// The Away switch's keepers (parts 1+2): while Away is on the PC stays awake, by the person's keeper scripts in ~/.claude/keep-awake
// (stay-awake-guard.ps1 starts and watches stay-awake.ps1). Only the mode-writer board uses this (server.mjs).
// The board runs a pair of its own: both scripts take `-Name away`, which gives the pair its own locks, its own stop file
// (stay-awake-away.stop) and its own log, so stopping it never ends a pair a chat started for the person. The board's pair is any
// process whose command line names one of the scripts AND has `-Name away`; everything else is never seen as ours, never stopped.
// Start: the guard is started through WMI (Win32_Process Create, ShowWindow 0) so an app restart does not end it and no window opens;
// the script goes through cpu.mjs's hidden `powershell` helper, so this file starts no program itself. Stop: the stop file only
// (written again while a listing still shows the pair, for 10 minutes); nothing is ever killed. The guard ends at its until: without
// one the board asks for 24 h and starts it again when it ends while Away is on (that is the renewal).

import { existsSync } from 'node:fs'
import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { again } from './write.mjs'

/** A start is not repeated within this long (ms). */
export const RESTART_AFTER_MS = 2 * 60 * 1000
/** With Away on, the page says that the PC may sleep once no listing has shown the board's pair for this long (ms). */
export const NOT_SHOWN_MS = 2 * 60 * 1000
/** The stop file is written again for this long (ms), then the board gives up and says so. */
export const STOP_GIVE_UP_MS = 10 * 60 * 1000
/** Without an until the guard is asked for this long (ms). */
export const OPEN_ASK_MS = 24 * 60 * 60 * 1000

export const START_FAILED_NOTE = 'The keepers did not start: the PC may sleep.'
/** The pair may well run (it may even have been seen): the board only has no listing that shows it. */
export const NOT_SEEN_NOTE = 'The board does not see its keepers running: the PC may sleep.'
export const STOP_FAILED_NOTE = 'The keepers did not end: the PC may stay awake.'
export const STILL_AWAKE_NOTE = 'The PC still stays awake: a keeper a chat started runs'
/** How long after the person switched Away off a chat's keeper pair is told (plain information, chat 1's re-check). */
export const STILL_AWAKE_MS = 10 * 60_000

/** The name that makes the board's pair its own (the scripts' `-Name`). */
export const PAIR_NAME = 'away'
/** F148: the name of the board's second pair, which holds the PC awake while work is in flight (src/workAwake.mjs). */
export const WORK_PAIR_NAME = 'work'

/** Local time as the guard reads it: yyyy-MM-dd HH:mm. */
export function untilText(ms) {
  const at = new Date(ms)
  const two = n => String(n).padStart(2, '0')
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}:${two(at.getMinutes())}`
}

/** A text inside PowerShell single quotes: a quote is doubled. */
const quoted = text => `'${String(text).replaceAll("'", "''")}'`

/**
 * The PowerShell script that starts the board's guard hidden, outside this process's tree, and prints "<ReturnValue> <ProcessId>".
 * The pair's own stop file, left from the last Away, is removed first. The command line is built inside single quotes, so a path
 * with a quote stays whole.
 */
export function keeperStartScript({ dir, until, name = PAIR_NAME }) {
  const guard = `${dir}\\stay-awake-guard.ps1`
  const stop = `${dir}\\stay-awake-${name}.stop`
  const line = `powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "${guard}" -Until "${until}" -Name ${name}`
  return [
    `Remove-Item -LiteralPath ${quoted(stop)} -ErrorAction SilentlyContinue`,
    '$si = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16]0 }',
    `$line = ${quoted(line)}`,
    '$made = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $line; ProcessStartupInformation = $si }',
    "Write-Output ('{0} {1}' -f $made.ReturnValue, $made.ProcessId)",
  ].join('\n')
}

/** Whether the script's output says WMI made the process ("0 4321"). */
export function startedPid(output) {
  const found = /^\s*(\d+)\s+(\d+)\s*$/m.exec(String(output ?? ''))
  return found !== null && Number(found[1]) === 0 && Number(found[2]) > 0 ? Number(found[2]) : null
}

/** A leftover data/away-keepers.json of the pid-ownership of before: removed once, never read. */
export function leftoverFile(file) {
  return () => rm(file, { force: true })
}

const KEEPER_SCRIPT = /stay-awake(?:-guard)?\.ps1/i
/** `-Name away`, also `-Name "away"` and `-Name 'away'`, in any case. */
const nameRule = name => new RegExp(`\\s-Name\\s+["']?${name}["']?(?=\\s|$|["'])`, 'i')
const isKeeperLine = one => { const line = String(one?.commandLine ?? ''); return KEEPER_SCRIPT.test(line) && !/\s-Command\b/i.test(line) }
/** F148: a process of the board's pair named `name`: one of the scripts with that -Name (never the board's own starter, which runs -Command). */
export function isPairNamed(name) {
  const rule = nameRule(name)
  return one => isKeeperLine(one) && rule.test(String(one.commandLine))
}
/** A process of the board's Away pair: one of the scripts with -Name away. */
export const isBoardPair = isPairNamed(PAIR_NAME)
/** The board's own pairs (F148: Away's and the work pair): never a chat's. */
const BOARD_NAMES = [PAIR_NAME, WORK_PAIR_NAME].map(nameRule)
/** A keeper or guard that is not the board's (a pair a chat started for the person). */
export const isOtherPair = one => isKeeperLine(one) && !BOARD_NAMES.some(rule => rule.test(String(one.commandLine)))

/** The "until HH:MM" of a keeper's command line (-Until 2026-11-29T18:00 or "2026-11-29 18:00"), or ''. */
function untilOfLine(line) {
  const found = /-Until\s+["']?\d{4}-\d{2}-\d{2}[T ](\d{2}:\d{2})/i.exec(String(line ?? ''))
  return found === null ? '' : ` until ${found[1]}`
}

/**
 * `sync(away, listing)` on every CPU listing (and on every level change, with no listing). Calls run one after another. A listing
 * taken before the last start returned says nothing. Away on and no board pair in the listing: start one, not again within 2
 * minutes. Away off (also found off after a restart while a pair still runs): write the pair's stop file, and again on each
 * listing that still shows the pair, for 10 minutes. Away on again takes the stop file back. Without the scripts in `dir` it does
 * nothing and `note()` says so while Away is on. The core review: only a listing that shows the pair proves that it runs. So the note
 * that the PC may sleep stands from a refused start ("did not start"), or from NOT_SHOWN_MS without such a listing ("does not see": an
 * accepted start that ended at once, or listings that fail), and goes only with one. `run(script)` runs a PowerShell script (hidden) and answers its output;
 * `writeStop(path)` and `removeStop(path)` make and take back the stop file; `leftover()` removes the old ownership file once.
 */
export function keepers({ dir, run, name = PAIR_NAME, writeStop = path => writeFile(path, ''), removeStop = path => rm(path, { force: true }), now = Date.now, exists = existsSync, leftover = async () => {} }) {
  let started = false
  let startedAt = -Infinity
  let readyAt = -Infinity
  let startFailed = false
  // When Away last went on in this run, or a listing last showed the board's pair, whichever is later (ms).
  let shownAt = -Infinity
  // Away went off here and its stop is not finished; and since when the stop file is being written (null: not yet).
  let stopPending = false
  let stopSince = null
  let stopFailed = false
  // The last write of the stop file was refused, with all its tries (the next listing that shows the pair writes it again).
  let stopRefused = false
  // No fresh listing has been read yet: after a restart one is wanted once, to find a pair that ran on while the board was down.
  let seen = false
  let others = ''
  // When Away last went from on to off in this run (ms), or null: a chat's pair is told only in the minutes after it.
  let offAt = null
  let isOn = false
  let chain = Promise.resolve()
  const here = () => exists(join(dir, 'stay-awake-guard.ps1'))
  const stopFile = join(dir, `stay-awake-${name}.stop`)
  const isOurs = isPairNamed(name)

  async function step(away, rawListing) {
    if (!started) {
      started = true
      try { await leftover() } catch {}
    }
    if (!here()) return
    // A listing taken before the last start returned does not show what that start made: it says nothing.
    const listing = rawListing !== null && Array.isArray(rawListing?.list) && (rawListing.takenAt ?? now()) >= readyAt ? rawListing : null
    if (listing !== null) seen = true
    if (away === null || away === undefined) {
      startFailed = false
      const pair = listing === null ? null : listing.list.filter(isOurs)
      others = listing === null ? others : (listing.list.find(isOtherPair) === undefined ? '' : `${STILL_AWAKE_NOTE}${untilOfLine(listing.list.find(isOtherPair).commandLine)}.`)
      if (pair !== null && pair.length === 0) {
        stopPending = false
        stopSince = null
        stopFailed = false
        stopRefused = false
        return
      }
      if (pair === null && !stopPending) return
      if (pair !== null) stopPending = true
      if (stopSince !== null && pair === null) return
      if (stopSince !== null && now() - stopSince >= STOP_GIVE_UP_MS) {
        stopFailed = true
        return
      }
      if (stopSince === null) stopSince = now()
      try {
        await again(() => writeStop(stopFile))
        stopRefused = false
      } catch {
        stopRefused = true
      }
      return
    }
    // Away on (again): a stop in progress ends and its stop file is taken back.
    others = ''
    if (stopSince !== null) {
      try { await removeStop(stopFile) } catch {}
    }
    stopSince = null
    stopFailed = false
    stopRefused = false
    if (listing === null) return
    if (listing.list.some(isOurs)) {
      startFailed = false
      shownAt = now()
      startedAt = -Infinity
      return
    }
    if (now() - startedAt < RESTART_AFTER_MS) return
    startedAt = now()
    let output = ''
    try { output = await run(keeperStartScript({ dir, until: untilText(away.until ?? now() + OPEN_ASK_MS), name })) } catch {}
    readyAt = now()
    // A start WMI took only says that a process was made: a listing that shows the pair ends the note.
    if (startedPid(output) === null) startFailed = true
  }

  return {
    note: () => {
      if (!here()) return isOn ? 'No keepers here: the PC may sleep.' : null
      if (stopFailed) return STOP_FAILED_NOTE
      if (isOn && startFailed) return START_FAILED_NOTE
      if (isOn) return now() - shownAt >= NOT_SHOWN_MS ? NOT_SEEN_NOTE : null
      return null
    },
    /** Whether the stop file could not be written, also after its tries. */
    stopRefused: () => stopRefused,
    /** Plain information, never the problem note: a chat's keeper pair, in the minutes after the person switched Away off. */
    info: () => (!isOn && offAt !== null && now() - offAt < STILL_AWAKE_MS && others !== '' ? others : null),
    sync(away, listing = null) {
      const on = away !== null && away !== undefined
      if (on) {
        stopPending = false
        if (!isOn) shownAt = now()
      } else if (isOn) {
        stopPending = true
        offAt = now()
      }
      isOn = on
      chain = chain.then(() => step(away, listing)).catch(() => {})
      return chain
    },
    /** True while a listing is needed: the stop is being written (until it gives up), a start is under 2 minutes old, or none was read yet. */
    wantsListing: () => here() && !stopFailed && (!seen || stopPending || stopSince !== null || now() - startedAt < RESTART_AFTER_MS),
  }
}

/**
 * The person's Shut down ends Away (the core review): the keepers run outside the board, and nothing could end them once it is closed for
 * good. Never at a restart, a go-live or a crash, where Away goes on. It waits for the stop file, at most `ms` in all, and says when it
 * was not written in that time, or could not be written at all. When cpu.json could not be read since the start, "no Away" may only mean
 * "not known": it is read once more, and when that does not work the log says so. Then no stop file is written: without a listing
 * nobody knows that a pair runs, and a stop file that is left could end a later one. `settle(promises, ms)` is loops.mjs's settleWithin.
 */
export async function endAwayAtShutdown({ cpu, keepers: pair, settle, ms, log = () => {} }) {
  if (cpu === null || pair === null) return
  if (!cpu.isRead()) await settle([cpu.ready().catch(() => {})], ms / 3)
  if (!cpu.isRead()) {
    log('Shut down: cpu.json could not be read, so nobody knows whether Away is on: its keepers may keep the PC awake until their own time.')
    return
  }
  if (cpu.view().away === null) return
  // The switch tells the keepers before its save and its pass (a listing may take 20 s). The second call is done once every call before
  // it is, the one that writes the stop file among them.
  await settle([cpu.away({ on: false }, 'Shut down').catch(() => {})], ms / 3)
  if (!(await settle([pair.sync(null, null)], ms / 3))) log('Shut down: Away was switched off, but the end of its keepers was not confirmed in time; they may keep the PC awake until their own time.')
  else if (pair.stopRefused()) log('Shut down: Away was switched off, but its keepers\' stop file could not be written: they keep the PC awake until their own time.')
}
