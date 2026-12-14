// The Away switch's keepers (parts 1+2): while Away is on the PC stays awake, by the person's keeper scripts in ~/.claude/keep-awake
// (stay-awake-guard.ps1 starts and watches stay-awake.ps1). Only the mode-writer board uses this (server.mjs).
// The board runs a pair of its own: both scripts take `-Name away`, which gives the pair its own locks, its own stop file
// (stay-awake-away.stop) and its own log, so stopping it never ends a pair a chat started for the person. The board's pair is any
// process whose command line names one of the scripts AND has `-Name away` (F172 part 2: or its second name, `-Name away2`, with its
// own stay-awake-away2.stop); everything else is never seen as ours, never stopped.
// Start: the guard is started through WMI (Win32_Process Create, ShowWindow 0) so an app restart does not end it and no window opens;
// the script goes through cpu.mjs's hidden `powershell` helper, so this file starts no program itself. Stop: the stop file only
// (written again while a listing still shows the pair, for 10 minutes); nothing is ever killed. The guard ends at its until: without
// one the board asks for 24 h and starts it again when it ends while Away is on (that is the renewal: F172, by a timer at that end,
// never at the next listing, which a PC that went to sleep meanwhile never makes).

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
/**
 * F172: the renewal runs this long after the pair's until (ms): the guard looks at its end every 5 s, so by then it let go of its
 * mutex and the new guard takes it. On 2026-12-14 the work pair ended at 12:16 and the PC idle-slept one second after its keeper let go
 * (12:16:14): the renewal waited for the next listing, which the sleeping PC never made, until the person woke it at 12:22.
 */
export const RENEW_AFTER_MS = 6_000
/** setTimeout's longest wait (ms); a longer one is armed again when it fires. */
const LONGEST_TIMER_MS = 2 ** 31 - 1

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
/**
 * F172 (chat 1's overlap): the work pair's second name. Two pairs of one name cannot overlap (the guard's mutex
 * Local\ClaudeStayAwakeGuard-<name>), so the work pair takes turns between `work` and `work2`: the next one starts OVERLAP_MS before the
 * old one's until, and the old one ends by itself.
 */
export const WORK_PAIR_SPARE = 'work2'
/**
 * F172 part 2 (chat 1's review): Away's pair's second name. Away's open 24 h pair, and a pair whose until the person moved later while
 * Away stays on, overlap at their end under `away` and `away2` the same way, so the renewal never leaves a gap or races its own mutex.
 */
export const AWAY_PAIR_SPARE = 'away2'
/** F172: the second name of each pair that overlaps at its renewal. */
export const SPARE_NAMES = Object.freeze({ [PAIR_NAME]: AWAY_PAIR_SPARE, [WORK_PAIR_NAME]: WORK_PAIR_SPARE })
/** F172: a pair with a second name starts the next one this long before the old one's until (ms). */
export const OVERLAP_MS = 90_000
/**
 * F172 (chat 1's review): a refused overlap start (WMI said no, or the helper did not run) is tried again this often (ms) while the old
 * pair still runs, so the renewal never waits for the fallback after the old one let go.
 */
export const RETRY_MS = 15_000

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
/** A process of the board's Away pair: one of the scripts with -Name away, or (F172 part 2) its second name away2. */
const AWAY_RULES = [PAIR_NAME, AWAY_PAIR_SPARE].map(isPairNamed)
export const isBoardPair = one => AWAY_RULES.some(rule => rule(one))
/** The board's own pairs (F148: Away's and the work pair, F172: each under both its names): never a chat's. */
const BOARD_NAMES = [PAIR_NAME, AWAY_PAIR_SPARE, WORK_PAIR_NAME, WORK_PAIR_SPARE].map(nameRule)
/** A keeper or guard that is not the board's (a pair a chat started for the person). */
export const isOtherPair = one => isKeeperLine(one) && !BOARD_NAMES.some(rule => rule.test(String(one.commandLine)))

/** F172: the local time (ms) of an until as the guard reads it ("yyyy-MM-dd HH:mm" or yyyy-MM-ddTHH:mm), or null. */
export function untilMs(text) {
  const found = /(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/.exec(String(text ?? ''))
  return found === null ? null : new Date(Number(found[1]), Number(found[2]) - 1, Number(found[3]), Number(found[4]), Number(found[5])).getTime()
}

/** F172: the until (ms) on one process's command line, or null. */
const lineUntil = one => untilMs(/-Until\s+["']?([^"'\s]+(?:\s\d{2}:\d{2})?)/i.exec(String(one?.commandLine ?? ''))?.[1])

/** F172: the latest until (ms) on the command lines of `pair`'s processes, or null. */
function pairUntil(pair) {
  const ends = pair.map(lineUntil).filter(Number.isFinite)
  return ends.length === 0 ? null : Math.max(...ends)
}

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
 * F172, the renewal at the end: a start that WMI took, or a listing that shows the pair with an until, arms one timer (`setTimer`,
 * unref'd; `clearTimer` takes it back) at that until plus RENEW_AFTER_MS. When it fires while the wish is on and no stop runs, the pair
 * is started again at once, with the wish the caller gave last, without a listing and without the 2-minute rule; not when a start
 * already ran since that until. The timer is armed again at every start and listing, and taken back when the wish goes off. It is never
 * armed past the wish's own until (Away's: the person's until, never extended): a wish without an until is renewed (`ask`: how long the
 * guard is asked for then, OPEN_ASK_MS by default), and (F172 part 2) a wish whose until is later than the running pair's (the person
 * moved it while Away stays on) is renewed once, with that until; one whose until is not later arms nothing. A call without a listing
 * arms it too, from the untils known (a moved until reaches the keepers by the level change, with no listing).
 * F172, the overlap: a pair with a second name (`spare`, SPARE_NAMES: the work pair's `work2`, Away's `away2`) is ours under either name. A start picks the
 * name that is not running; OVERLAP_MS before the latest known until a second timer starts the next pair under the other name while the
 * old one still runs, and the old one ends by itself; the end timer stays as the fallback (an early start that WMI refused). Nothing
 * starts while a pair runs past that until (both running: the wait is for the older one's end, never a third). Off writes the stop file
 * of both names, and Away on again takes both back.
 */
export function keepers({ dir, run, name = PAIR_NAME, spare = SPARE_NAMES[name] ?? null, writeStop = path => writeFile(path, ''), removeStop = path => rm(path, { force: true }), now = Date.now, exists = existsSync, leftover = async () => {}, setTimer = setTimeout, clearTimer = clearTimeout }) {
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
  // F172: the wish the caller gave last (null: off), the renewal timers and the until they are armed for (ms).
  let wish = null
  let timers = []
  let armedFor = null
  // F172: the until of each of our names known to run (from the last listing, and from each start WMI took since).
  let known = new Map()
  // F172: the until whose renewal was refused (null: none): "did not start" stands until a start succeeds or a listing shows a pair past it.
  let failedFor = null
  const here = () => exists(join(dir, 'stay-awake-guard.ps1'))
  const names = spare === null ? [name] : [name, spare]
  const stopFiles = names.map(one => join(dir, `stay-awake-${one}.stop`))
  const rules = new Map(names.map(one => [one, isPairNamed(one)]))
  const isOurs = one => [...rules.values()].some(rule => rule(one))
  const latestKnown = () => Math.max(-Infinity, ...known.values())

  const disarm = () => {
    for (const one of timers) { try { clearTimer(one) } catch {} }
    timers = []
    armedFor = null
  }
  // Whether the pair that ends at `end` is renewed: a wish without an until always; one with an until (Away's person's until) only while
  // that until is later than `end`, to the minute the guard reads (F172 part 2: the person moved it). Never extended past it.
  const renews = end => isOn && wish !== null && wish !== undefined && (wish.until === null || wish.until === undefined || untilMs(untilText(wish.until)) > end)
  // The moments a renewal for `end` is due: with a second name OVERLAP_MS before it (the overlap) and after it (the fallback).
  const dueTimes = end => (spare === null ? [end + RENEW_AFTER_MS] : [end - OVERLAP_MS, end + RENEW_AFTER_MS])
  function arm(end) {
    if (!Number.isFinite(end)) return
    if (timers.length > 0 && armedFor === end && renews(end)) return
    disarm()
    if (!renews(end)) return
    armedFor = end
    for (const due of dueTimes(end)) later(end, due)
  }
  // One timer for the renewal of `end` at `due` (ms), kept in `timers` so a new end or off takes it back.
  function later(end, due) {
    const timer = setTimer(() => fire(end, due, timer), Math.min(LONGEST_TIMER_MS, Math.max(0, due - now())))
    timer?.unref?.()
    timers.push(timer)
  }
  function fire(end, due, timer) {
    timers = timers.filter(one => one !== timer)
    // A timer that fired before its time (the longest wait, or a clock that moved) is armed again for the rest.
    if (now() < due) {
      later(end, due)
      return
    }
    chain = chain.then(async () => {
      if (!renews(end) || stopPending || stopSince !== null || !here()) return
      // Renewed already: a pair is known to run past that until (a start, or a listing that found the pair gone and started it).
      if (latestKnown() > end) return
      if (spare === null && startedAt >= end) return
      if (await start(wish, end)) return
      // Refused: tried again every RETRY_MS while that is before the fallback (after it the listings start it, never within 2 minutes).
      if (spare !== null && armedFor === end && now() + RETRY_MS < end + RENEW_AFTER_MS) later(end, now() + RETRY_MS)
    }).catch(() => {})
  }
  // The name for the next start: one not known to run (the main name first), else the one whose until is earliest (the older one, which
  // ended or is ending): never the newer one, which may hold its mutex.
  const nextName = () => [...names].sort((a, b) => (known.get(a) ?? -Infinity) - (known.get(b) ?? -Infinity))[0]
  /** Starts the pair (for the renewal of `forEnd`, or null); answers whether WMI took it. */
  async function start(away, forEnd = null) {
    startedAt = now()
    const until = untilText(away.until ?? now() + (away.ask ?? OPEN_ASK_MS))
    const which = nextName()
    let output = ''
    try { output = await run(keeperStartScript({ dir, until, name: which })) } catch {}
    readyAt = now()
    // A start WMI took only says that a process was made: a listing that shows the pair ends the note.
    if (startedPid(output) === null) {
      startFailed = true
      if (forEnd !== null) failedFor = forEnd
      return false
    }
    if (failedFor !== null) {
      startFailed = false
      failedFor = null
    }
    known.set(which, untilMs(until))
    arm(untilMs(until))
    return true
  }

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
      // F172: the stop file of every name of the pair (the work pair: both, also the one not running).
      stopRefused = false
      for (const file of stopFiles) {
        try { await again(() => writeStop(file)) } catch { stopRefused = true }
      }
      return
    }
    // Away on (again): a stop in progress ends and its stop files are taken back.
    others = ''
    if (stopSince !== null) {
      for (const file of stopFiles) { try { await removeStop(file) } catch {} }
    }
    stopSince = null
    stopFailed = false
    stopRefused = false
    // F172 part 2: no listing (a level change, also the person's moved until): the renewal is armed from the untils known.
    if (listing === null) {
      arm(latestKnown())
      return
    }
    const ours = listing.list.filter(isOurs)
    // F172: the listing is what runs: each name it shows, with its until.
    known = new Map(names.flatMap(one => { const until = pairUntil(ours.filter(rules.get(one))); return until === null ? [] : [[one, until]] }))
    if (ours.length > 0) {
      // F172: a refused renewal's note stands while the listing shows only the old pair.
      if (failedFor === null || latestKnown() > failedFor) {
        startFailed = false
        failedFor = null
      }
      shownAt = now()
      startedAt = -Infinity
      arm(latestKnown())
      return
    }
    if (now() - startedAt < RESTART_AFTER_MS) return
    await start(away)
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
      wish = on ? away : null
      if (!on) {
        disarm()
        known = new Map()
        failedFor = null
      }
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
