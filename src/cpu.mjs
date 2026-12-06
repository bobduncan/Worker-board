// B311: "CPU for Claude". The person, 2026-10-18, while playing: the workers made the PC lag. B735 (2026-10-27): two
// choices the person picks, no game detection. Full: everything the project started runs at Normal priority on all
// cores. Low: what the chats and the board's own processes started, the vite servers, codex and a headless browser
// run at Idle priority on the last two cores, in efficiency mode where Windows has it, so a game or any other program
// keeps the rest of the PC. Never the desktop app, never a program the project did not start. The board's own processes (its server
// and its keeper) stay at Normal on all cores in Low too (the person, 2026-10-30, the board blank for minutes at Idle
// while a game ran: "it should not slow the board itself").
// F44 (2026-11-23): a chat's own claude.exe no longer runs at Idle either. There, on two crowded cores, its hooks thread starved (hooks
// took up to 287 s) and the CLI's watchdog, which reads 5 s without an answer as a crash, unloaded the Workers mod until the process
// restarted: "Link gone". Under Low a chat runs at BelowNormal on all cores: above all Idle work, below a game. Windows hands BelowNormal
// to what the chat starts, so a child is born below the game, and the next pass limits it to Idle on the last two cores.
//
// Windows only: the processes are read with one PowerShell call per refresh, and set with a second one only when a
// process needs it. Elsewhere the control says "not available here" and nothing runs.

import { readFile, mkdir } from 'node:fs/promises'
import { runHere } from './spawnThread.mjs'
import { inUtf8, parsePsJson } from './psText.mjs'
import { constants as osConstants, cpus, setPriority } from 'node:os'
import { dirname } from 'node:path'

import { again, writeAtomic } from './write.mjs'

export const LEVELS = ['full', 'low']

/** A process's priority class per level, and the base priority Windows reports for it (Win32_Process.Priority). */
export const PRIORITY = { full: 'Normal', low: 'Idle' }
export const BASE_PRIORITY = { Normal: 8, BelowNormal: 6, Idle: 4 }

/** The cores Low leaves the project: the last two. */
export const LOW_CORES = 2

/** The passes that give everything back after Low: a process born while Low was on inherits it, and a slow first pass misses some (2026-10-27). */
export const RESTORE_PASSES = 3

/**
 * S8 of the PC plan (the person, 2026-11-25: "if i dont game, e.g. watch videos, i dont want my pc to lag. using full power"): how
 * often Full fences what the chats started. A child born between two passes runs on every core until the next one, so for up to
 * this long; a tighter loop would cost a process listing (one PowerShell) each time, which is itself load on the person's cores.
 * The heavy runs, the real load, are fenced at once when they start (tools/one-at-a-time.mjs, S5).
 */
export const FULL_FENCE_MS = 30_000

/** S8: what `applied` holds for a process the Full pass put on the work cores. */
const FENCED = 'fenced'

/** A level from a setting or a click ("Full", " low "), or null when it is none. Levels from before B735 read on: "strong" is Low, "off" and "gentle" are Full. */
export function parseLevel(value) {
  if (typeof value !== 'string') return null
  const level = value.trim().toLowerCase()
  if (level === 'strong') return 'low'
  if (level === 'off' || level === 'gentle') return 'full'
  return LEVELS.includes(level) ? level : null
}

/**
 * What data/cpu.json keeps, all from one read (tried again while Windows holds the file): `{ level, at, who, away, ended }`. The level, else
 * `fallback` (config.json's `cpuLimit`); F44: when it was set (ms) and S4: by whom (the board page, a chat, a script), or null; the Away
 * switch (`{ since, who, until, weekStopAt }`), or null: off. Only a file that is not there, or broken, keeps nothing. Any other error is
 * thrown (the core review: a file held for a moment at a board start read as "Away off" and ended the keepers).
 */
export async function readKept(file, fallback = 'full', read = path => readFile(path, 'utf8')) {
  let text = ''
  try {
    text = await again(() => read(file))
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }
  let kept = null
  try {
    kept = JSON.parse(text)
  } catch {
    // Not there, or broken: the default stands.
  }
  return {
    level: parseLevel(kept?.level) ?? parseLevel(fallback) ?? 'full',
    at: Number.isFinite(kept?.at) && kept.at > 0 ? kept.at : null,
    who: typeof kept?.who === 'string' && kept.who !== '' ? kept.who : null,
    away: awayOf(kept?.away),
    ended: endedOf(kept?.ended),
  }
}

/** Away part 3: how long a click's answer waits for the mode file's write at most (ms). */
export const ANSWER_WAIT_MS = 2000
const atMost = (done, ms) => new Promise(resolve => {
  const timer = setTimeout(resolve, ms)
  void done.then(() => { clearTimeout(timer); resolve() })
})

/** An `away` object as it is kept: `{ since, who, until, weekStopAt }` (null for what is not set), or null. */
export function awayOf(value) {
  if (value === null || typeof value !== 'object') return null
  const number = one => (Number.isFinite(one) ? one : null)
  return { since: number(value.since), who: typeof value.who === 'string' && value.who !== '' ? value.who : null, until: number(value.until), weekStopAt: number(value.weekStopAt) }
}

/**
 * Away part 6 ("I'm back"): how the last Away ended. 'off' a click (also the person's Shut down, by 'Shut down'), 'low' a switch to Low,
 * 'until' its own end passed (also while the board was down), 'dropped' a kept one the board could not let stand at its start.
 */
export const ENDED_HOWS = ['off', 'low', 'until', 'dropped']

/**
 * The end of the last Away as it is kept: `{ since, who, until, at, how, by }` (`since`, `who`, `until` as that Away had them; `at` when it
 * ended; `by` who ended it, when known), or null. One without a time or a known `how` is broken: null, as a broken `away` is.
 */
export function endedOf(value) {
  if (value === null || typeof value !== 'object' || !Number.isFinite(value.at) || !ENDED_HOWS.includes(value.how)) return null
  const number = one => (Number.isFinite(one) ? one : null)
  const text = one => (typeof one === 'string' && one !== '' ? one : null)
  return { since: number(value.since), who: text(value.who), until: number(value.until), at: value.at, how: value.how, by: text(value.by) }
}

/**
 * Away part 6: the record of an Away that ends now (`at` = `now`), or at its own end when that has passed already: then it ended by its
 * time, also when the board was down at that moment or noticed it late (`how` 'until', nobody's click).
 */
export function endOfAway(away, how, by, now) {
  const passed = away.until !== null && away.until <= now
  return { since: away.since, who: away.who, until: away.until, at: passed ? away.until : now, how: passed ? 'until' : how, by: passed ? null : by ?? null }
}

/**
 * Keeps the level in data/cpu.json, so it survives a restart; S4: with who set it, when known; `away` (the Away switch) only when on;
 * Away part 6: `ended`, how the last Away ended, kept until another one ends.
 */
export async function saveLevel(file, level, now, who = null, away = null, ended = null) {
  await mkdir(dirname(file), { recursive: true })
  await writeAtomic(file, `${JSON.stringify({ level, at: now, ...(who ? { who } : {}), ...(away ? { away } : {}), ...(ended ? { ended } : {}) })}\n`)
}

/** Away may be switched on for at most this long ahead (ms). */
export const AWAY_MAX_MS = 7 * 24 * 60 * 60 * 1000
/** R2 (the clean-up's review 1): a kept end whose hearing kept nothing is told again after this (ms), then twice as long each time... */
export const RETELL_FIRST_MS = 10_000
/** ...up to this (ms): a lasting file fault costs one hearing per 10 minutes, never one per pass. */
export const RETELL_MOST_MS = 10 * 60_000

/**
 * A call for the Away switch: `{ on, until?, weekStopAt? }` (until: ms or a date text; weekStopAt: 50-100). Answers `{ ok, on, until,
 * weekStopAt }` or `{ ok: false, status: 400, why }` with a one-line why.
 */
export function parseAway({ on, until = null, weekStopAt = null } = {}, now) {
  const refuse = why => ({ ok: false, status: 400, why })
  if (typeof on !== 'boolean') return refuse('Away is true or false.')
  if (!on) return { ok: true, on: false }
  let end = null
  if (until !== null && until !== undefined && until !== '') {
    end = typeof until === 'number' ? until : Date.parse(until)
    if (!Number.isFinite(end)) return refuse('The until time is not a time.')
    if (end <= now) return refuse('The until time has passed: pick a time ahead.')
    if (end > now + AWAY_MAX_MS) return refuse('The until time is more than 7 days ahead.')
    // Up to the next whole minute (the guard reads minutes).
    end = Math.ceil(end / 60_000) * 60_000
  }
  let stop = null
  if (weekStopAt !== null && weekStopAt !== undefined && weekStopAt !== '') {
    if (!(typeof weekStopAt === 'number' && weekStopAt >= 50 && weekStopAt <= 100)) return refuse('The week stop is a number from 50 to 100.')
    stop = weekStopAt
  }
  return { ok: true, on: true, until: end, weekStopAt: stop }
}

/**
 * The PC's logical cores, all of them (2026-10-19): never the ones this process may use (`availableParallelism`), which
 * a level set on the chat that started the board narrows; counted that way, the cores shrank at every restart of the
 * board.
 */
export function logicalCores() {
  return Math.max(1, cpus().length)
}

/**
 * The changes that give the board's own processes (`pids`: its own and its keeper's) Normal priority and all `cores`
 * back: a chat may have started the board, and Windows hands the chat's Idle priority and cores on to it (2026-10-19).
 */
export function boardChanges(pids, cores) {
  const affinity = affinityMask(cores, 'full')
  return pids.filter(pid => Number.isInteger(pid) && pid > 0).map(pid => ({ pid, key: `board ${pid}`, priority: 'Normal', affinity }))
}

/** How many cores Low leaves the project: the last two, or all of them on a PC with fewer. */
export function lowCores(cores) {
  return Math.max(1, Math.min(LOW_CORES, Math.floor(Math.min(cores, 64))))
}

/**
 * The affinity mask of a level on a PC with `cores` logical cores (at most 64: one processor group), as a decimal
 * string of the signed 64-bit number Windows takes: all cores for Full, the last two for Low.
 */
export function affinityMask(cores, level) {
  const count = BigInt(Math.max(1, Math.min(64, Math.floor(cores))))
  const all = (1n << count) - 1n
  const mask = level === 'low' ? all ^ ((1n << (count - BigInt(lowCores(Number(count))))) - 1n) : all
  return BigInt.asIntN(64, mask).toString()
}

/** A session id as a chat's card file names it: letters, digits and "-". */
const SESSION = /^[\w-]{8,80}$/

/** The session ids the card files name (`<session>.json` in `.claude/chats`), from the folder's file names. */
export function sessionsOfCards(names) {
  return names.filter(name => name.endsWith('.json')).map(name => name.slice(0, -5)).filter(name => SESSION.test(name) && name !== 'list')
}

/**
 * F87 (chat 1's review, 2026-11-28): the sessions whose transcript sits in the project's transcripts folder (`<session>.jsonl`). So
 * a chat of this project with no card (the side chats, a chat started by hand) is a root of what the limiter limits and fences too.
 */
export function sessionsOfTranscripts(names) {
  return names.filter(name => name.endsWith('.jsonl')).map(name => name.slice(0, -6)).filter(name => SESSION.test(name))
}

/**
 * F44: a command line's arguments as Windows splits them (quotes group, `\"` is a quote, backslashes count only before one), the program
 * first: `{ text, quoted }`, `quoted` when the argument opens with a quote, as a prompt does.
 */
export function commandArgs(line) {
  const args = []
  let text = ''
  let isOpen = false
  let quoted = false
  let inQuotes = false
  let slashes = 0
  const open = isQuote => {
    if (isOpen) return
    isOpen = true
    quoted = isQuote
  }
  const flush = () => {
    if (slashes > 0) open(false)
    text += '\\'.repeat(slashes)
    slashes = 0
  }
  for (const char of String(line)) {
    if (char === '\\') {
      slashes += 1
    } else if (char === '"') {
      const isLiteral = slashes % 2 === 1
      slashes = Math.floor(slashes / 2)
      if (slashes > 0) flush()
      if (isLiteral) {
        open(false)
        text += '"'
      } else {
        open(true)
        inQuotes = !inQuotes
      }
    } else if (/\s/.test(char) && !inQuotes) {
      flush()
      if (isOpen) args.push({ text, quoted })
      text = ''
      isOpen = false
      quoted = false
    } else {
      flush()
      open(false)
      text += char
    }
  }
  flush()
  if (isOpen) args.push({ text, quoted })
  return args
}

/**
 * The session a Claude Code CLI's command line resumes or starts (`--resume=<id>`, `--resume <id>`, `--session-id`). F44: only as an
 * argument of its own, never words inside a quoted prompt.
 */
export function sessionOf(commandLine) {
  if (typeof commandLine !== 'string') return null
  const args = commandArgs(commandLine).slice(1)
  for (let i = 0; i < args.length; i += 1) {
    if (args[i].quoted) continue
    const flag = args[i].text.match(/^--(?:resume|session-id)(?:=(.*))?$/)
    if (flag === null) continue
    const id = flag[1] ?? args[i + 1]?.text ?? ''
    return SESSION.test(id) ? id : null
  }
  return null
}

/**
 * F44: a chat's own CLI process: a `claude.exe` whose command line names a session (the desktop app's names none), and no one-off: a
 * `claude -p --resume <id>` a tool started answers once and ends, so it is limited with the tree that started it.
 */
export function isChatProcess(one) {
  if (one?.isChat === true) return true
  if (String(one.name).toLowerCase() !== 'claude.exe' || sessionOf(one.commandLine) === null) return false
  return !commandArgs(one.commandLine).slice(1).some(arg => !arg.quoted && (arg.text === '-p' || arg.text === '--print'))
}

/**
 * F87 (chat 1's second review, 2026-11-28): a chat the app started since its last restart runs its CLI with no --resume and no
 * --session-id: a `claude.exe` that speaks stream-json (the desktop app's own processes never do) and is no one-off (`-p`).
 */
export function isSessionlessCli(one) {
  if (String(one?.name).toLowerCase() !== 'claude.exe' || typeof one.commandLine !== 'string' || sessionOf(one.commandLine) !== null) return false
  const args = commandArgs(one.commandLine).slice(1).filter(arg => !arg.quoted).map(arg => arg.text)
  return args.includes('--input-format') && args.includes('--output-format') && !args.includes('-p') && !args.includes('--print')
}

/** How long after a CLI starts its chat's transcript may be born, for the CLI to count as that project's chat (live: 16 to 19 s). */
export const TRANSCRIPT_BIRTH_MS = 60_000

/**
 * F87: the session-less CLIs that are this project's chats: a transcript of the project's folder was born (`births`, ms) within
 * TRANSCRIPT_BIRTH_MS after the CLI started (its `created`, FILETIME). Their process numbers.
 */
export function sessionlessChats(list, births = []) {
  const born = births.filter(Number.isFinite).sort((a, b) => a - b)
  if (born.length === 0) return new Set()
  const startOf = one => (Number.isFinite(one.created) ? one.created / 10_000 - 11_644_473_600_000 : NaN)
  // Chat 1's third check: one birth marks one CLI at most (the one started last before it), so a window that holds another
  // project's new chat as well never marks both.
  const clis = list.filter(isSessionlessCli).map(one => ({ one, start: startOf(one) })).filter(cli => Number.isFinite(cli.start)).sort((a, b) => b.start - a.start)
  const marked = new Set()
  for (const at of born) {
    const cli = clis.find(one => !marked.has(one.one.pid) && at >= one.start - 1000 && at <= one.start + TRANSCRIPT_BIRTH_MS)
    if (cli) marked.add(cli.one.pid)
  }
  return marked
}

/**
 * Chat 1's third check: whether a transcript's first line is a fresh start, a birth a new CLI explains. A /clear continuation
 * (`derived-from`) or a launch that names the chat first (`custom-title`) is born under a CLI that runs already.
 */
export function isFreshStart(firstLine) {
  let one
  try { one = JSON.parse(String(firstLine ?? '')) } catch { return true }
  return !['custom-title', 'derived-from'].includes(one?.type)
}

/**
 * A process the project's tools start on their own, outside any chat: codex, a vite server, a headless or remote-driven
 * browser (the person's own Edge has neither flag).
 */
/** A project tool that is this project's: a codex or vite names the project's folder; a driven browser is one by its flags. */
export function isOurTool(one, project = '') {
  if (!isProjectTool(one)) return false
  return project === '' || String(one.name).toLowerCase() === 'msedge.exe' || inProject(one.commandLine, project)
}

export function isProjectTool(one) {
  const name = String(one.name).toLowerCase()
  const line = typeof one.commandLine === 'string' ? one.commandLine : ''
  if (name === 'codex.exe') return true
  if (name === 'node.exe') return /\bvite\b/i.test(line)
  if (name === 'msedge.exe') return /--headless|--remote-debugging-port|edge-cdp/i.test(line) && !/--type=/.test(line)
  return false
}

/**
 * The processes the project started, from one listing (`{ pid, parent, name, commandLine, priority, created }` each):
 * every `claude.exe` whose command line names one of `sessions`, the board's own processes (`boardPids`: its own and
 * its keeper's numbers), the project's tools (`isProjectTool`), and the whole tree below each. A child counts only when
 * it started after its parent, so a process number Windows gave out again leads nowhere. Parents come before their
 * children in the answer. The desktop app's command line names no session, and it is no child of a chat.
 */
export function chosenProcesses(list, sessions, { boardPids = [], chatPids = new Set(), project = '' } = {}) {
  const board = new Set(boardPids.filter(Number.isInteger))
  const wanted = new Set(sessions)
  const children = new Map()
  for (const one of list) {
    if (!children.has(one.parent)) children.set(one.parent, [])
    children.get(one.parent).push(one)
  }
  // F87: a session-less chat CLI of this project (`chatPids`) is a root and a chat, as one with a session.
  // Chat 1's third check: a codex or vite is a root only when it names the project (the person's own Codex app runs codex.exe too).
  const isRoot = one => (String(one.name).toLowerCase() === 'claude.exe' && wanted.has(sessionOf(one.commandLine))) || chatPids.has(one.pid) || board.has(one.pid) || isOurTool(one, project)
  const chosen = []
  const seen = new Set()
  const queue = list.filter(isRoot).map(one => ({ one, parentKey: null }))
  while (queue.length > 0) {
    const { one, parentKey } = queue.shift()
    if (seen.has(one.pid)) continue
    seen.add(one.pid)
    const key = keyOf(one)
    chosen.push({ ...one, key, parentKey, ...(chatPids.has(one.pid) ? { isChat: true } : {}) })
    for (const child of children.get(one.pid) ?? []) {
      if (child.pid === one.pid) continue
      if (Number.isFinite(child.created) && Number.isFinite(one.created) && child.created < one.created) continue
      queue.push({ one: child, parentKey: key })
    }
  }
  return chosen
}

/** A process by its number and start: the same number later is another process. */
export const keyOf = one => `${one.pid}@${one.created ?? ''}`

/**
 * What to set: the chosen processes that are not at the level yet, each `{ pid, key, priority, affinity, eco }`.
 * `applied` maps a process's key to the level the board last set. A process counts as done when Windows reports the
 * level's priority and the board set it; a child that inherited the priority is still set once, for its cores and its
 * efficiency mode. With `all`, every chosen process is set (the one pass that gives everything back).
 */
export function changesFor(chosen, level, applied, cores, { all = false } = {}) {
  const priority = PRIORITY[level]
  const affinity = affinityMask(cores, level)
  const changes = []
  for (const one of chosen) {
    const isDone = !all && one.priority === BASE_PRIORITY[priority] && applied.get(one.key) === level
    if (!isDone) changes.push({ pid: one.pid, key: one.key, priority, affinity, eco: level === 'low' })
  }
  return { changes }
}

/** S8: a heavy run's launcher (tools/one-at-a-time.mjs): it fences itself and its tree (S5), and a gate's tests pin and check their own. */
export function isHeavyRun(one) {
  return String(one.name).toLowerCase() === 'node.exe' && /one-at-a-time\.mjs/i.test(String(one.commandLine ?? ''))
}

/**
 * The heavy runs in a listing, as Low's end gives them back (2026-11-30): a Map of pid to 'run' (a launcher that stands under no other)
 * or 'under' (all a launcher started, however deep). By the parents in the whole listing, so also a run whose chat is gone; a
 * parent younger than its child is another process that got its number.
 */
export function heavyTrees(list) {
  const byPid = new Map(list.map(one => [one.pid, one]))
  const parentOf = one => {
    const parent = byPid.get(one.parent)
    return parent !== undefined && !(parent.created > one.created) ? parent : undefined
  }
  const trees = new Map()
  for (const one of list) {
    const passed = new Set([one.pid])
    let above = parentOf(one)
    while (above !== undefined && !passed.has(above.pid) && !isHeavyRun(above)) {
      passed.add(above.pid)
      above = parentOf(above)
    }
    if (above !== undefined && isHeavyRun(above) && !passed.has(above.pid)) trees.set(one.pid, 'under')
    else if (isHeavyRun(one)) trees.set(one.pid, 'run')
  }
  return trees
}

/**
 * What the end of Low sets for a process of a heavy run (`kind`, of heavyTrees): its run's own Full fence (S5), the work cores
 * (`heavyMask`), and below normal for all a launcher started. The launcher itself stays at Normal, as its fence leaves it. Only for what
 * is still at Low's Idle: what a later run, or a gate's test, set itself in Full is left alone (S8), so the answer may be null.
 */
export function heavyRestore(one, kind, heavyMask) {
  if (one.priority !== null && one.priority > BASE_PRIORITY.Idle) return null
  return { priority: kind === 'run' ? 'Normal' : 'BelowNormal', affinity: heavyMask }
}

/**
 * S8 (chat 1, 2026-11-27): a board starting (start-board.mjs, or server.mjs with its keeper): never fenced with what started it. A
 * board a chat starts may begin at Idle on Low's cores (F24) and raises itself only once its code has loaded; it must keep every core.
 */
export function isBoardStart(one) {
  return String(one.name).toLowerCase() === 'node.exe' && /(?:^|[\\/\s"'])(?:start-board|server)\.mjs(?:["'\s]|$)/i.test(String(one.commandLine ?? ''))
}

/**
 * S8: the cores Full puts the chats' helpers on: the work cores without Low's (chat 1, 2026-11-27). So a board started at Idle on
 * Low's cores (F24) never waits behind fenced helpers there until it raises itself. Masks as BigInts; the answer as `affinityMask`'s
 * decimal string, or null when there is nothing left.
 */
export function helperMask(work, low) {
  const mask = BigInt.asUintN(64, work) & ~BigInt.asUintN(64, low)
  return mask === 0n ? null : BigInt.asIntN(64, mask).toString()
}

/** S8: whether a command line names a folder inside the project (its checkouts and worktrees live in it), slashes and case aside. */
export function inProject(commandLine, project) {
  if (typeof project !== 'string' || project === '' || typeof commandLine !== 'string') return false
  const plain = text => text.replaceAll('\\', '/').toLowerCase()
  const folder = plain(project).replace(/\/+$/, '')
  const line = plain(commandLine)
  // The folder itself, or a path in it: what follows is a slash, a quote, a space or the end (D:/game is not D:/gameplay).
  for (let at = line.indexOf(folder); at >= 0; at = line.indexOf(folder, at + 1)) if (/^(?:$|[/"'\s])/.test(line.slice(at + folder.length))) return true
  return false
}

/**
 * S8: the keys of the chosen processes Full may fence (`chosen` parents first, as chosenProcesses answers). Left out with all they
 * started (chat 1's review): what the board itself started (its own listing and setting PowerShells: done in a moment, and a PID given
 * out again must never be the target), a heavy run's tree (S5 fences it already; a gate's tests pin and check their own processes), a
 * board starting (isBoardStart: it keeps every core, F24), and
 * a project tool found PC-wide whose command line names no folder of the project (a vite, codex or debugged Edge of another program).
 * A chat's own claude.exe is never fenced (F44); what it started is. Not fenced either, said here so nobody takes it for a miss: a
 * Chrome-for-testing or a tsc or vitest whose chat is gone, outside any tree the listing reaches (the heavy runs that matter are fenced
 * at their start, S5).
 */
export function fenceableKeys(chosen, { own = new Set(), project = '' } = {}) {
  const blocked = new Set()
  const fenceable = new Set()
  for (const one of chosen) {
    const isBlocked = (one.parentKey !== null && blocked.has(one.parentKey)) || own.has(one.parent) || isHeavyRun(one) || isBoardStart(one)
      || (one.parentKey === null && isProjectTool(one) && !inProject(one.commandLine, project))
    if (isBlocked) blocked.add(one.key)
    else if (!isChatProcess(one)) fenceable.add(one.key)
  }
  return fenceable
}

/**
 * S8: what Full sets. In a restore pass after Low (`isRestore`) every chosen process gets Normal and efficiency mode off, so a helper
 * Low left at Idle is given back BEFORE it is fenced (chat 1's review: Full keeps a priority as it is, so an Idle helper fenced first
 * would stay Idle); the cores of the `fenceable` ones are the work cores (`fenceMask`) at once, the others all cores. Between restores
 * only the cores of what is fenceable and not fenced yet: `priority: null` leaves the priority as it is. Each change names the
 * process's start (`created`), so a PID Windows gave out again in between is passed over (SET_SCRIPT).
 * 2026-11-30: a restore gave a heavy run that was going when Low ended Normal on all cores, the person's too, until it ended. Now each
 * process of one (`heavy`, as heavyTrees answers) gets its run's own Full fence (heavyRestore). Without its cores (`heavyMask` null: no
 * core map, or a board that is not the mode writer) there is no fence: as before.
 */
export function fullChanges(chosen, applied, cores, { fenceMask = null, isRestore = false, fenceable = new Set(), heavy = new Map(), heavyMask = null } = {}) {
  const allCores = affinityMask(cores, 'full')
  const onWork = one => fenceMask !== null && fenceable.has(one.key)
  const change = (one, priority, affinity) => ({ pid: one.pid, key: one.key, priority, affinity, eco: false, ...(one.createdText ? { created: one.createdText } : {}) })
  const restored = one => {
    if (heavyMask === null || !heavy.has(one.pid)) return change(one, 'Normal', onWork(one) ? fenceMask : allCores)
    const back = heavyRestore(one, heavy.get(one.pid), heavyMask)
    return back === null ? null : change(one, back.priority, back.affinity)
  }
  if (isRestore) return { changes: chosen.map(restored).filter(one => one !== null) }
  return { changes: chosen.filter(one => onWork(one) && applied.get(one.key) !== FENCED).map(one => change(one, null, fenceMask)) }
}

/** F44: a chat's own priority under Low: above all Idle work, below a game; Windows hands it to what the chat starts. */
export const CHAT_PRIORITY = 'BelowNormal'

/** F44: what `applied` holds for a chat's own process the board set to `CHAT_PRIORITY` on all cores under Low. */
const CHAT_KEPT = 'chat'

/**
 * F44: what to set so the chats' own processes run at `CHAT_PRIORITY` on all cores under Low, efficiency mode off. A chat the board set
 * and Windows reports at that priority is done, so no pass rewrites it. The listing holds no cores: one the board has not set yet is set
 * once, and one found at another priority again.
 */
export function chatChanges(chats, applied, cores) {
  const affinity = affinityMask(cores, 'full')
  return chats.filter(one => one.priority !== BASE_PRIORITY[CHAT_PRIORITY] || applied.get(one.key) !== CHAT_KEPT)
    .map(one => ({ pid: one.pid, key: one.key, priority: CHAT_PRIORITY, affinity, eco: false }))
}

/**
 * F44: the programs a chat's tools run that can outlive what started them. Only these are ever limited or given back outside a tree: never
 * a game, never the desktop app, never a browser (a test browser is a project tool, `isProjectTool`, whatever became of its parent).
 */
const STRANDED_NAMES = new Set(['node.exe', 'bash.exe', 'sh.exe', 'git.exe', 'python.exe', 'python3.exe', 'cmd.exe', 'conhost.exe', 'powershell.exe', 'pwsh.exe', 'ffmpeg.exe'])

/** F44: the processes worth asking Windows for their cores: at Idle, of a program above, not among those already chosen. */
export function strandedCandidates(list, chosen) {
  const picked = new Set(chosen.map(one => one.pid))
  return list.filter(one => !picked.has(one.pid) && one.priority === BASE_PRIORITY.Idle && STRANDED_NAMES.has(String(one.name).toLowerCase()))
}

/**
 * F44 (a test run started under Low stayed at Idle on two cores after Full, its parent gone, so no tree led to it): the candidates that
 * carry Low's own mark, Idle on exactly the cores Low leaves (`masks`: pid to the mask as a decimal string), whose parent is gone, and what
 * they started that carries the mark too. A parent number given out again is no parent. On a PC where Low leaves every core there is no
 * mark to go by: none. `roots`: the numbers of processes already being given back, whose marked children count as well.
 */
export function strandedProcesses(list, masks, cores, { chosen = [], roots = [] } = {}) {
  const lowMask = affinityMask(cores, 'low')
  if (lowMask === affinityMask(cores, 'full')) return []
  return withMarkedChildren(list, new Set(strandedCandidates(list, chosen).filter(one => masks.get(one.pid) === lowMask).map(one => one.pid)), roots)
}

/**
 * F44: the `marked` processes whose parent is gone, with what they, or `roots`, started that is marked too. A parent number given out again
 * is no parent. The roots themselves are not in the answer unless marked.
 */
function withMarkedChildren(list, marked, roots = []) {
  const byPid = new Map(list.map(one => [one.pid, one]))
  const parentOf = one => {
    const parent = byPid.get(one.parent)
    if (parent === undefined || parent.pid === one.pid) return null
    return Number.isFinite(parent.created) && Number.isFinite(one.created) && parent.created > one.created ? null : parent
  }
  const found = new Set([...roots, ...list.filter(one => marked.has(one.pid) && parentOf(one) === null).map(one => one.pid)])
  for (let grew = true; grew;) {
    grew = false
    for (const one of list) {
      if (found.has(one.pid) || !marked.has(one.pid) || !found.has(parentOf(one)?.pid)) continue
      found.add(one.pid)
      grew = true
    }
  }
  return list.filter(one => found.has(one.pid) && marked.has(one.pid))
}

/**
 * F87 (chat 1, 2026-11-28): the keys of the chosen processes that descend from a chat's own claude.exe (the chat itself left out). The
 * limiter remembers them across its listings, so what a chat started stays the chat's after the shell between them ended.
 */
export function chatDescendants(chosen) {
  const byKey = new Map(chosen.map(one => [one.key, one]))
  const underChat = new Map()
  const isUnder = one => {
    if (underChat.has(one.key)) return underChat.get(one.key)
    const parent = one.parentKey === null ? undefined : byKey.get(one.parentKey)
    const answer = parent !== undefined && (isChatProcess(parent) || isUnder(parent))
    underChat.set(one.key, answer)
    return answer
  }
  return new Set(chosen.filter(one => !isChatProcess(one) && isUnder(one)).map(one => one.key))
}

/**
 * F87 (chat 1, 2026-11-28; the person's lag at 17:15 on 2026-11-27: a `find /` a chat's shell started, left behind when the shell
 * ended, at Normal on every core): the processes outside every tree that are still the project's. Each one is either a process the
 * limiter saw under a chat before (`seen`: `pid@created` keys from earlier listings, so a number Windows gave out again is another
 * process), or a node.exe whose parent is gone and whose command line names the project or one of its worktrees (`inProject`). What
 * they started comes with them. Never a chat's own process, the board's own (`own`) or what is in a tree already (`inTree`). A Git-Bash
 * tool the person started themselves was never under a chat and names no project folder: it is left alone. A board (isBoardStart)
 * whose starter is gone is never adopted by its command line: a board keeps every core (F24).
 */
/**
 * F87 (chat 1's second review): what may be adopted at all: a tool's program (STRANDED_NAMES, as F44's guard), a Git-Bash or
 * Unix tool (`find /` was the 11-27 culprit), or a project tool. A browser or a game a chat opened for the person is theirs: never.
 */
const SHELL_TOOL_NAMES = new Set(['find.exe', 'grep.exe', 'rg.exe', 'sed.exe', 'awk.exe', 'gawk.exe', 'xargs.exe', 'sort.exe', 'head.exe', 'tail.exe', 'cat.exe', 'wc.exe', 'ls.exe', 'du.exe', 'tar.exe', 'gzip.exe', 'curl.exe', 'timeout.exe', 'sleep.exe', 'tee.exe', 'cut.exe', 'tr.exe', 'uniq.exe', 'diff.exe', 'cp.exe', 'mv.exe', 'rm.exe', 'mkdir.exe', 'npm.exe', 'npx.exe', 'tsc.exe', 'esbuild.exe', 'magick.exe', 'ffprobe.exe', 'codex.exe'])
// Chat 1's third check: a keeper (keep-awake.ps1, stay-awake*.ps1) a chat's hook started is never adopted.
const isKeeper = one => /keep-awake\.ps1|stay-awake[^\\/"']*\.ps1/i.test(String(one?.commandLine ?? ''))
export const isAdoptable = (one, project = '') => !isKeeper(one) && (STRANDED_NAMES.has(String(one?.name).toLowerCase()) || SHELL_TOOL_NAMES.has(String(one?.name).toLowerCase()) || isOurTool(one, project))

export function adoptedOf(list, { seen = new Set(), inTree = new Set(), own = new Set(), project = '' } = {}) {
  const byPid = new Map(list.map(one => [one.pid, one]))
  const parentOf = one => {
    const parent = byPid.get(one.parent)
    if (parent === undefined || parent.pid === one.pid) return null
    return Number.isFinite(parent.created) && Number.isFinite(one.created) && parent.created > one.created ? null : parent
  }
  const free = one => !inTree.has(one.pid) && !own.has(one.pid) && !isChatProcess(one) && !isSessionlessCli(one) && isAdoptable(one, project)
  const isRoot = one => free(one) && (seen.has(keyOf(one)) || (String(one.name).toLowerCase() === 'node.exe' && parentOf(one) === null && !isBoardStart(one) && inProject(one.commandLine, project)))
  const found = new Set(list.filter(isRoot).map(one => one.pid))
  for (let grew = true; grew;) {
    grew = false
    for (const one of list) {
      if (found.has(one.pid) || !free(one) || !found.has(parentOf(one)?.pid)) continue
      found.add(one.pid)
      grew = true
    }
  }
  return list.filter(one => found.has(one.pid))
}

/** F44: a time in ms as Windows dates a process (FILETIME: 100 ns since 1601), as the listing's `created`. */
export const fileTimeOf = ms => (ms + 11_644_473_600_000) * 10_000

/**
 * F44: what a chat started under Low whose starter ended before the next pass: in no tree, at the BelowNormal the chat handed it, on all
 * cores for life. Told from anything else by all of: a tool's program (`STRANDED_NAMES`), exactly BelowNormal (a program of the person's
 * starts at Normal), its parent gone, and born since Low was switched on (`since`, FILETIME). With what it started that is marked too.
 */
export function orphansOf(list, found, { since = null, skip = [] } = {}) {
  if (!Number.isFinite(since)) return []
  const picked = new Set([...found.map(one => one.pid), ...skip])
  const isMarked = one => !picked.has(one.pid) && one.priority === BASE_PRIORITY[CHAT_PRIORITY] && STRANDED_NAMES.has(String(one.name).toLowerCase())
    && Number.isFinite(one.created) && one.created >= since
  return withMarkedChildren(list, new Set(list.filter(isMarked).map(one => one.pid)))
}

// The PowerShell calls. Both lower their own priority first: the board's look must not be what makes the game lag.
const COMMAND_LINES = "('claude.exe','node.exe','codex.exe','msedge.exe','powershell.exe') -contains $_.Name.ToLower()"
export const LIST_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "try { (Get-Process -Id $PID).PriorityClass = 'BelowNormal' } catch {}",
  // Leaked headless browsers (2026-11-13): `threads` too, so a killed Edge that lingers as a 1-thread zombie is told from a live one,
  // and `cpuMs` (kernel and user time, ms), so a browser eating cores is told from a quiet one.
  `Get-CimInstance Win32_Process | ForEach-Object { [pscustomobject]@{ pid = [int]$_.ProcessId; parent = [int]$_.ParentProcessId; name = [string]$_.Name; priority = [int]$_.Priority; threads = [int]$_.ThreadCount; cpuMs = [long](([long]$_.KernelModeTime + [long]$_.UserModeTime) / 10000); created = $(if ($_.CreationDate) { [long]$_.CreationDate.ToFileTimeUtc() } else { $null }); createdText = $(if ($_.CreationDate) { [string]$_.CreationDate.ToFileTimeUtc() } else { $null }); commandLine = $(if (${COMMAND_LINES}) { [string]$_.CommandLine } else { $null }) } } | ConvertTo-Json -Compress -Depth 2`,
].join('; ')

// Efficiency mode (EcoQoS): SetProcessInformation(ProcessPowerThrottling), the execution-speed bit on for Low, forced off for Full.
// F44: through Reflection.Emit, not Add-Type: no C# compiler, so a set that does not end cleanly leaves nothing in Temp (about 31,000 files
// by 2026-11-23, most of Defender's scan time in the person's recording).
const ECO_TYPE = "$a = [AppDomain]::CurrentDomain.DefineDynamicAssembly((New-Object Reflection.AssemblyName 'CpuEco'), [Reflection.Emit.AssemblyBuilderAccess]::Run); $t = $a.DefineDynamicModule('CpuEco').DefineType('CpuEco', [Reflection.TypeAttributes]'Public,Class'); $m = $t.DefinePInvokeMethod('SetProcessInformation', 'kernel32.dll', [Reflection.MethodAttributes]'Public,Static,PinvokeImpl', [Reflection.CallingConventions]::Standard, [bool], [Type[]]@([IntPtr], [int], [uint32[]], [int]), [Runtime.InteropServices.CallingConvention]::Winapi, [Runtime.InteropServices.CharSet]::Ansi); $m.SetImplementationFlags([Reflection.MethodImplAttributes]::PreserveSig); $eco = $t.CreateType()"
export const SET_SCRIPT = [
  "try { (Get-Process -Id $PID).PriorityClass = 'BelowNormal' } catch {}",
  `try { ${ECO_TYPE} } catch {}`,
  '$changes = [Console]::In.ReadToEnd() | ConvertFrom-Json',
  '$done = @()',
  "foreach ($c in @($changes)) { try { $p = Get-Process -Id ([int]$c.pid) -ErrorAction Stop; if ($c.created -and [math]::Abs([long]$p.StartTime.ToFileTimeUtc() - [long]$c.created) -gt 10000) { continue }; if ($c.priority) { $p.PriorityClass = [string]$c.priority }; $p.ProcessorAffinity = [IntPtr][long]$c.affinity; $done += [int]$c.pid; try { [void]$eco::SetProcessInformation($p.Handle, 4, [uint32[]]@(1, 1, [uint32]$(if ($c.eco) { 1 } else { 0 })), 12) } catch {} } catch {} }",
  'ConvertTo-Json -Compress @($done)',
].join('; ')
// F44: reads the cores of the processes named on its input; it sets nothing.
export const MASK_SCRIPT = [
  "try { (Get-Process -Id $PID).PriorityClass = 'BelowNormal' } catch {}",
  '$ids = [Console]::In.ReadToEnd() | ConvertFrom-Json',
  '$out = @()',
  'foreach ($id in @($ids)) { try { $p = Get-Process -Id ([int]$id) -ErrorAction Stop; $out += [pscustomobject]@{ pid = [int]$p.Id; mask = [string]$p.ProcessorAffinity.ToInt64() } } catch {} }',
  'ConvertTo-Json -Compress @($out)',
].join('; ')

/**
 * Runs a PowerShell script, with `input` on its standard input; answers its output. B1603: through the board's one child runner
 * (src/spawnThread.mjs `runChild`, windowsHide): `run` the children's thread's `run` (sync: its start never holds the board's loop), or by
 * default `runHere`, in this process, as before. A board at Low runs at Idle and its child starts at Idle too, starved on a busy PC
 * before the script lowers itself: the child gets BelowNormal at once, from outside (2026-10-27: a switch back to Full took minutes).
 * B1712: the script runs behind psText.mjs's UTF-8 rule, and the runner reads UTF-8 (spawnThread.mjs setEncoding), so no character of a
 * command line breaks a listing.
 */
export function powershell(script, input = '', timeoutMs = 20_000, run = runHere) {
  // Lens 2: null (no thread given, `windowsProcesses.list()`) is the default runner too, never a call of null.
  return (typeof run === 'function' ? run : runHere)('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', inUtf8(script)], { input, timeoutMs, maxBuffer: POWERSHELL_MAX_BUFFER, priority: osConstants.priority.PRIORITY_BELOW_NORMAL })
    .then(done => {
      if (done.error === null && done.code === 0) return done.stdout
      if (done.error === 'timeout') throw new Error(`PowerShell did not answer in ${Math.round(timeoutMs / 1000)} s`)
      throw new Error(done.error ?? (done.stderr.trim().split('\n')[0] || `PowerShell ended with ${done.code}`))
    })
}
/** B1603: a PowerShell answer is never cut (before the one runner it had no limit); a listing of every process is a few MB at most. */
const POWERSHELL_MAX_BUFFER = 256 * 1024 * 1024

/** A listing's JSON as processes; one process comes back as an object, not a list. B1712: a byte-order mark is allowed; a text that is not
 * JSON throws with what went wrong and where, never with a piece of the text (a command line may hold a key). */
export function parseListing(text) {
  const parsed = parsePsJson(text, { empty: [], what: 'the process listing' })
  const list = Array.isArray(parsed) ? parsed : [parsed]
  return list.filter(one => one !== null && Number.isInteger(one.pid)).map(one => ({
    pid: one.pid,
    parent: Number.isInteger(one.parent) ? one.parent : -1,
    name: typeof one.name === 'string' ? one.name : '',
    commandLine: typeof one.commandLine === 'string' ? one.commandLine : null,
    priority: Number.isFinite(one.priority) ? one.priority : null,
    threads: Number.isInteger(one.threads) ? one.threads : null,
    cpuMs: Number.isFinite(one.cpuMs) ? one.cpuMs : null,
    created: Number.isFinite(one.created) ? one.created : null,
    // Chat 1's verifier of F8 (2): the FILETIME as an exact string too: through JSON the number loses its last digits (a double steps by
    // 16 at 1.3e17), and a kill must name the process's own time.
    createdText: typeof one.createdText === 'string' && /^\d{1,20}$/.test(one.createdText) ? one.createdText : Number.isFinite(one.created) ? String(Math.round(one.created)) : null,
  }))
}

/** F44: the mask script's JSON as a Map of pid to mask; one process comes back as an object, none as nothing. */
export function parseMasks(text) {
  const parsed = parsePsJson(text, { empty: [], what: 'the core masks' })
  const list = Array.isArray(parsed) ? parsed : [parsed]
  return new Map(list.filter(one => Number.isInteger(one?.pid) && typeof one.mask === 'string').map(one => [one.pid, one.mask]))
}

/** The set script's answer: the pids it set (one comes back as a number, none as nothing; a byte-order mark allowed). */
export function parseSetAnswer(text) {
  const done = parsePsJson(text, { empty: [], what: 'the set answer' })
  return (Array.isArray(done) ? done : [done]).filter(Number.isInteger)
}

/** The one function that talks to Windows; tests give their own. */
export const windowsProcesses = {
  /** B1603: `run`, the children's thread (src/spawnThread.mjs), for a listing that must not hold the loop (the Supervisor's sync). */
  list: async (run = runHere) => parseListing(await powershell(LIST_SCRIPT, '', 20_000, run)),
  masks: async pids => parseMasks(await powershell(MASK_SCRIPT, JSON.stringify(pids))),
  set: async changes => {
    const out = await powershell(SET_SCRIPT, JSON.stringify(changes.map(({ pid, priority, affinity, eco }) => ({ pid, priority, affinity, eco: eco === true }))))
    return parseSetAnswer(out)
  },
}

/**
 * The board's keeper of the level. `sessions()` answers the project's chats' session ids; `processes` lists and sets
 * (`windowsProcesses` on Windows). `apply()` runs at start and every refresh: one listing, and a second call only when a
 * process is not at the level. Full does nothing, apart from a few passes (`RESTORE_PASSES`) that give everything back after Low. A process
 * that cannot be set (gone, access denied) is passed over quietly; a listing that fails is the one line `fault`.
 * `spare`: the board's own processes (its own and its keeper's numbers). Under Low what they start is limited, never
 * they themselves (2026-10-30: "it should not slow the board itself"): a pass that finds one of them below Normal (a
 * chat that started the board handed its Idle priority on) gives it Normal and all cores; under Full the first pass
 * does the same (2026-10-19).
 */
export function cpuLimiter({ file, fallback = 'full', platform = process.platform, cores, sessions, processes = windowsProcesses, now = Date.now, spare = [], log = () => {}, onLevel = () => {}, onEnded = () => {}, note = () => null, awayNote = () => null, awayInfo = () => null, awayHere = false, listFor = () => false, fence = () => null, heavyFence = () => null, testSlots = () => null, testSlotsWhy = () => null, answerWaitMs = ANSWER_WAIT_MS, project = '', onList = () => {}, seenFile = null, births = async () => [], read = path => readFile(path, 'utf8'), save = saveLevel }) {
  const available = platform === 'win32'
  let level = null
  // S8: when the Full pass last fenced (ms); `fence()` gives the work cores' mask (a decimal string as `affinityMask`), or null.
  let fencedAt = -Infinity
  // S4: the level, since when and by whom, to the board (which writes the heavy-run queue's mode file). Never awaited: the first
  // pass, which gives the board its own Normal priority back (F24), waits on nothing; the board's writer records its own failures.
  // Only a click's answer waits for what `onLevel` gives back (the mode file's write), and never for long (`clicked`).
  const heard = () => {
    const done = onLevel({ level, since, who, away, ended })
    return { written: Promise.resolve(done).catch(() => {}) }
  }
  let restore = 0
  let applied = new Map()
  // F44: since when Low is on (ms), kept through Full's passes, and the processes outside any tree the board limited or gave back
  // (`pid@created`): Low limits them again after a Full.
  let lowSince = null
  // S4: when the level was set and by whom (the panel shows it: F69's open part). `onLevel` hears every level, at start and on a change.
  let since = null
  let who = null
  // The Away switch: null is off; kept in cpu.json beside the level, read once with it.
  let away = null
  // Away part 6: how the last Away ended (`endedOf`), kept beside it. A later Away leaves it as it is until that one ends itself.
  let ended = null
  // Review 7: the last end `onEnded` heard, so each kept end is told once (the summary is made only for an end cpu.json holds).
  let toldEnd = null
  // R2: the last end cpu.json was seen to hold (read or saved): told again by the passes while its hearing kept nothing.
  let keptEnd = null
  // R2 (the clean-up's review 1): the back-off of that end, `{ end, fails, nextAt }`: told again only from `nextAt` on, after
  // RETELL_FIRST_MS, then twice as long each time up to RETELL_MOST_MS. A new end starts without one.
  let retell = null
  const endKept = one => {
    if (one === null) return
    if (one !== keptEnd) retell = null
    keptEnd = one
    if (one === toldEnd) return
    if (retell !== null && retell.end === one && now() < retell.nextAt) return
    toldEnd = one
    try {
      // R2: a hearing that kept nothing because a read or a save failed answers null: a later pass tells this end again (backed off).
      Promise.resolve(onEnded(one)).then(answer => {
        if (toldEnd !== one) return
        if (answer !== null) { retell = null; return }
        const fails = (retell?.end === one ? retell.fails : 0) + 1
        retell = { end: one, fails, nextAt: now() + Math.min(RETELL_FIRST_MS * 2 ** (fails - 1), RETELL_MOST_MS) }
        toldEnd = null
      }, () => {})
    } catch (error) { log(`Away's end could not be told (${error instanceof Error ? error.message : String(error)}).`) }
  }
  /** Away part 6: the one way Away goes off. It records how, when Away was on; the caller tells and saves it (`changed`). */
  const endAway = (how, by = null) => {
    if (away === null) return
    ended = endOfAway(away, how, by, now())
    away = null
  }
  let loose = new Set()
  // F87: the processes seen under a chat in earlier listings (`pid@created`), kept while they live.
  let seen = new Set()
  // F87 (chat 1's review): `seen` is kept in `seenFile` (a JSON list of pid@created keys), so a restart of the board (a go-live) does
  // not forget what a chat left behind. Read once, written when it changed; a file that cannot be read is no memory.
  let seenRead = seenFile === null
  let seenSaved = ''
  const readSeen = async () => {
    if (seenRead) return
    seenRead = true
    try {
      const keys = JSON.parse(await readFile(seenFile, 'utf8'))
      if (Array.isArray(keys)) seen = new Set(keys.filter(key => typeof key === 'string'))
      seenSaved = JSON.stringify([...seen].sort())
    } catch {}
  }
  const saveSeen = async () => {
    if (seenFile === null) return
    const text = JSON.stringify([...seen].sort())
    if (text === seenSaved) return
    seenSaved = text
    try { await writeAtomic(seenFile, text) } catch {}
  }
  let count = 0
  let fault = null
  let running = null
  let isFreed = false
  // F24b: under Low the board's own processes get Normal and all cores back FIRST, before the listing and the sessions, which a
  // starved board (Idle on two crowded cores, inherited from the chat that started it) could not get through (chat 1, 2026-11-14).
  let isRestored = false
  // B440: the last line about the board's own priority; a line is written only when it says something new.
  let lastLine = null
  const tell = line => {
    if (line === lastLine) return
    lastLine = line
    log(line)
  }

  // Every write of cpu.json (a level, the Away switch, its expiry) goes down one chain, each writing the state as it is when its turn comes.
  let saving = Promise.resolve()
  // A write that failed: what is kept differs from what is on. Every pass tries it again, and the page says so until it took.
  let unsaved = false
  const persist = () => {
    saving = saving.catch(() => {}).then(async () => {
      // Review 7: the end this write carries; `onEnded` hears it only once it is kept, never an end cpu.json does not hold.
      const carried = ended
      try {
        await save(file, level, since ?? now(), who, away, carried)
        unsaved = false
        endKept(carried)
      } catch (error) {
        unsaved = true
        throw error
      }
    })
    return saving
  }
  /**
   * The one rule for every change of the level or Away, also its expiry and a kept one that is dropped (the core review): it is told
   * whether or not it could be saved. A failed save ended the click before anyone was told, so the keepers went on and a board start
   * brought Away back; now a later pass saves it (`unsaved`). Told first, then saved (Away part 3's review): a save that hung kept
   * Away's number of test runs, and a click on Low from the queue, for as long as it lasted. A board that ends in between comes back
   * with the old choice, as after a save that failed.
   */
  const changed = async () => {
    const told = heard()
    await persist().catch(() => {})
    return told
  }
  /**
   * A click's change: told, applied, and the click hears it when it still could not be saved. Only that gives it an error: a pass that
   * fails is the next pass's work, and the board's own passes report it. The page said "not changed" for a choice that was on.
   * Away part 3: its answer waits for this click's own write of the mode file, so it has the number that counts now and why. That
   * write never fails the click, and holds it up for `answerWaitMs` at most (then the number has no why: `testSlotsWhy`).
   */
  const clicked = async () => {
    const told = await changed()
    await apply().catch(() => {})
    await atMost(told.written, answerWaitMs)
    return unsaved ? { ok: false, status: 500, why: 'Switched, but not saved yet: the board tries again at each refresh.' } : { ok: true, result: view() }
  }

  const load = async () => {
    if (level === null) {
      // It throws while Windows holds the file: nothing is set or told then, and the next pass reads it again.
      const found = await readKept(file, fallback, read)
      // Another call read it meanwhile, and a click may have changed it since.
      if (level !== null) return level
      level = found.level
      since = found.at
      who = found.who
      away = found.away
      ended = found.ended
      // A kept Away that cannot stand is dropped: with Low, past its until, or an until further than 7 days (+ a minute of rounding).
      // Part 6: one past its until ended by it, at that time (`endOfAway`), also when that was while the board was down.
      const kept = away
      if (away !== null && (!awayHere || level === 'low' || (away.until !== null && (away.until <= now() || away.until > now() + AWAY_MAX_MS + 60_000)))) endAway('dropped')
      if (away !== null && away.weekStopAt !== null && !(away.weekStopAt >= 50 && away.weekStopAt <= 100)) away = { ...away, weekStopAt: null }
      if (level === 'low') lowSince = since ?? now()
      // Review 7: the end read from cpu.json is kept: told as such (a dropped one below is told once its own save took).
      endKept(found.ended)
      if (JSON.stringify(away) !== JSON.stringify(kept)) await changed()
      else heard()
    }
    return level
  }

  /** B440: the board's own processes at Normal on all cores; true only when Windows took every one (else tried again next pass). Never fails. */
  const freeOwn = async () => {
    const own = boardChanges(spare, cores)
    let done = []
    try {
      if (own.length > 0) done = await processes.set(own)
    } catch {
      // Not taken: tried again next pass.
    }
    const isDone = own.every(one => Array.isArray(done) && done.includes(one.pid))
    if (own.length > 0) tell(`CPU for Claude: the board's own processes ${isDone ? 'are at Normal on all cores' : 'could not be set to Normal yet; tried again next pass'}.`)
    return isDone
  }

  async function once() {
    // F24: the first pass begins with the board's own Normal, before it reads cpu.json, which Windows may hold. Both levels want it. The
    // read does not wait for it either (a PowerShell of up to 20 s): until it is read the page says Full and there is no mode file.
    const isFirst = available && level === null
    const freeing = isFirst && !isFreed ? freeOwn() : null
    try {
      await load()
    } finally {
      if (freeing !== null) isRestored = isFreed = await freeing
    }
    // As it is now: a click may have changed it in that wait.
    const current = level
    // Away with an until ends by itself at that time.
    if (away !== null && away.until !== null && now() >= away.until) {
      endAway('until')
      await changed()
    }
    if (available && !isFirst && current === 'full' && !isFreed) isFreed = await freeOwn()
    if (available && !isFirst && current === 'low' && !isRestored) isRestored = await freeOwn()
    // What could not be saved is tried again, after the board's own priority and before the listing.
    if (unsaved) await persist().catch(() => {})
    // R2: a kept end whose hearing kept nothing (a held file, a failed save) is told again, backed off, until it took.
    endKept(keptEnd)
    // S8: Full does nothing between its passes, and nothing at all on a PC without a core map (or a board that is not the mode
    // writer): then only the restore passes after Low run, as before S8.
    const fenceMask = current === 'full' ? fence() : null
    // Away lists the processes too (every 30 s) so the keepers hear it, with no fence when there is no core map.
    const isFencePass = (fenceMask !== null || (current === 'full' && (away !== null || listFor()))) && now() - fencedAt >= FULL_FENCE_MS
    if (!available || (current === 'full' && restore === 0 && !isFencePass)) {
      count = 0
      fault = null
      return
    }
    // S8, chat 1's review: the pass counts from its start, so a slow or failing listing waits its 30 s too (no back-to-back WMI).
    if (isFencePass) fencedAt = now()
    let list
    // The time the snapshot is taken, before the call: the keepers must not read a snapshot older than what they just did as news.
    const takenAt = now()
    try {
      list = await processes.list()
    } catch (error) {
      fault = `The board could not read the list of processes (${error instanceof Error ? error.message : 'unknown error'}): the CPU stays as it is.`
      return
    }
    fault = null
    // The board's own processes are roots of what is chosen (their children are limited), never limited themselves.
    const own = new Set(spare.filter(Number.isInteger))
    // F87: the session-less chat CLIs, by their transcript's birth; a failing read is none this pass.
    const chatPids = sessionlessChats(list, await Promise.resolve().then(births).catch(() => []))
    const found = chosenProcesses(list, await sessions(), { boardPids: spare, chatPids, project }).filter(one => !own.has(one.pid))
    // F44: under Low a chat's own process is kept at BelowNormal on all cores; what it starts is limited. Full's `found` gives it Normal back.
    const chats = current === 'low' ? found.filter(isChatProcess) : []
    // F44: outside any tree: what a chat started whose starter is gone, and what the board limited or gave back before.
    const inTree = new Set(found.map(one => one.pid))
    const orphans = orphansOf(list, found, { since: Number.isFinite(lowSince) ? fileTimeOf(lowSince) : null, skip: [...own] })
    const remembered = list.filter(one => loose.has(keyOf(one)) && !inTree.has(one.pid) && !own.has(one.pid))
    // F87: what a chat started whose shell is gone, and project node runs with no parent: limited in Low, fenced in Full.
    const living = new Set(list.map(keyOf))
    await readSeen()
    seen = new Set([...seen, ...chatDescendants(found)].filter(key => living.has(key)))
    await saveSeen()
    const adoptedList = adoptedOf(list, { seen, inTree, own, project })
    const adoptedKeys = new Map(adoptedList.map(one => [one.pid, keyOf(one)]))
    const adopted = adoptedList.map(one => ({ ...one, key: keyOf(one), parentKey: adoptedKeys.get(one.parent) ?? null }))
    const outside = [...new Map([...remembered, ...orphans, ...adopted].map(one => [one.pid, { ...one, key: keyOf(one), parentKey: one.parentKey ?? null }])).values()]
    const chosen = current === 'low' ? [...found.filter(one => !isChatProcess(one)), ...outside] : [...found, ...adopted]
    // The lag recorder reads every listing the limiter makes (no listing of its own).
    try { onList({ list, found, adopted, level: current, away, takenAt, at: now() }) } catch {}
    const fenceable = current === 'full' && fenceMask !== null ? fenceableKeys(chosen, { own, project }) : new Set()
    // The end of Low: the cores of a heavy run's own fence, and which processes are one's.
    const heavyMask = current === 'full' && restore > 0 ? heavyFence() : null
    const heavy = heavyMask === null ? new Map() : heavyTrees(list)
    const { changes } = current === 'full' ? fullChanges(chosen, applied, cores, { fenceMask, isRestore: restore > 0, fenceable, heavy, heavyMask }) : changesFor(chosen, current, applied, cores)
    const slowed = list.filter(one => own.has(one.pid) && one.priority !== BASE_PRIORITY.Normal).map(one => one.pid)
    if (current === 'low' && slowed.length > 0) changes.push(...boardChanges(slowed, cores))
    const kept = chatChanges(chats, applied, cores)
    // F44: back at Full, what Low left behind with its parent gone: what the board knows, and at Idle only with Low's cores read.
    let stranded = []
    // S8, chat 1's review: only in a restore pass, as before S8; a fence pass leaves orphans and their priority alone.
    if (current === 'full' && restore > 0) {
      const given = new Map(outside.map(one => [one.pid, one]))
      const candidates = strandedCandidates(list, found).filter(one => !given.has(one.pid))
      if (candidates.length > 0 && typeof processes.masks === 'function') {
        const masks = await processes.masks(candidates.map(one => one.pid)).catch(() => new Map())
        for (const one of strandedProcesses(list, masks, cores, { chosen: found, roots: [...given.keys()] })) if (!given.has(one.pid)) given.set(one.pid, one)
      }
      // F87: what Full adopted is in `chosen`: its restore (with the fence) is in `changes`, never overwritten with all cores here.
      const inChosen = new Set(chosen.map(one => one.pid))
      stranded = fullChanges([...given.values()].filter(one => !inChosen.has(one.pid)).map(one => ({ ...one, key: keyOf(one) })), applied, cores, { isRestore: true, heavy, heavyMask }).changes
    }
    // The chats first: a pass cut short must not leave them starved.
    const sets = [...kept, ...changes, ...stranded]
    let done = []
    if (sets.length > 0) {
      try {
        done = await processes.set(sets)
      } catch {
        // Each process is tried once per level; the next level, or a new process, tries again. A chat's own process is tried each pass.
      }
    }
    if (stranded.length > 0) tell(`CPU for Claude: ${stranded.length} process${stranded.length === 1 ? '' : 'es'} Low left behind ${stranded.length === 1 ? 'is' : 'are'} given back.`)
    const alive = new Set(list.map(keyOf))
    loose = new Set([...loose, ...(current === 'low' ? outside.map(one => one.key) : stranded.map(one => one.key))].filter(key => alive.has(key)))
    const inUse = new Set([...chosen, ...chats].map(one => one.key))
    applied = new Map([...applied].filter(([key]) => inUse.has(key)))
    for (const change of changes) applied.set(change.key, current)
    for (const change of kept) if (Array.isArray(done) && done.includes(change.pid)) applied.set(change.key, CHAT_KEPT)
    count = current === 'full' ? 0 : chosen.length
    if (current === 'full') {
      restore = Math.max(0, restore - 1)
      // S8: Full remembers only what it fenced and Windows took, so the next pass sets only new processes; Low's marks go.
      applied = new Map([...applied].filter(([key, value]) => value === FENCED && inUse.has(key)))
      for (const change of changes) if (fenceMask !== null && change.affinity === fenceMask && Array.isArray(done) && done.includes(change.pid)) applied.set(change.key, FENCED)
    }
  }

  /** One pass at a time; a call while one runs waits for it and then runs anew, also when that one failed (its own caller hears it). */
  async function apply() {
    while (running !== null) await running.catch(() => {})
    running = once().finally(() => { running = null })
    return running
  }

  const slotsView = () => { const counts = testSlots(); return { testSlots: counts, testSlotsWhy: testSlotsWhy(counts, { level, away }) } }
  const view = () => ({ available, level: level ?? 'full', count, fault, cores, lowCores: lowCores(cores), since, who, coreMap: note(), away, awayNote: awayNote(), awayInfo: awayInfo(), awayAvailable: available && awayHere, unsaved, ...slotsView() })

  return {
    available,
    apply,
    view,
    async set(value, by = null) {
      const next = parseLevel(value)
      if (next === null) return { ok: false, status: 400, why: 'The level is full or low.' }
      if (!available) return { ok: false, status: 409, why: 'Not available here: the board sets the CPU on Windows only.' }
      const before = await load()
      level = next
      since = now()
      who = typeof by === 'string' && by !== '' ? by : null
      // Low ends Away; Full keeps it as it is.
      if (next === 'low') endAway('low', who)
      if (next === 'low' && before !== 'low') lowSince = since
      if (next === 'full' && before !== 'full') {
        restore = RESTORE_PASSES
        isFreed = false
      }
      return clicked()
    },
    /** The Away switch: on implies Full (a switch from Low restores as `set('full')` does); off keeps the level. */
    async away(call, by = null) {
      const parsed = parseAway(call, now())
      if (!parsed.ok) return parsed
      if (!available) return { ok: false, status: 409, why: 'Not available here: the board sets the CPU on Windows only.' }
      if (parsed.on && !awayHere) return { ok: false, status: 409, why: "Away runs on the PC's first board: switch it there." }
      const before = await load()
      const name = typeof by === 'string' && by !== '' ? by : null
      if (parsed.on) {
        if (before !== 'full') {
          level = 'full'
          since = now()
          who = name
          restore = RESTORE_PASSES
          isFreed = false
        }
        // Review 8: an Away whose until has passed ended by it first; one still on keeps its start and who, only its end and week stop change.
        if (away !== null && away.until !== null && away.until <= now()) endAway('until')
        away = away === null ? { since: now(), who: name, until: parsed.until, weekStopAt: parsed.weekStopAt } : { ...away, until: parsed.until, weekStopAt: parsed.weekStopAt }
      } else {
        endAway('off', name)
      }
      return clicked()
    },
    async ready() {
      await load()
    },
    /** Whether cpu.json has been read: until then the level and Away of `view()` only stand in for what is kept. */
    isRead: () => level !== null,
  }
}

/** S4: a chat's name or session as a call may carry it: printable, short. */
const CALLER = /^[\w .:()-]{1,80}$/

/**
 * S4 (F69's open part: who switched the level): the caller of a level change, from the call's headers and body. A chat's
 * name or session when the call carries one (the body's `chat` or `session`, or the X-Board-Chat or X-Board-Session
 * header), else "the board page" for a browser, else "a script" with its User-Agent.
 */
export function levelWho(headers = {}, body = {}) {
  const said = [body?.chat, headers['x-board-chat']].find(value => typeof value === 'string' && CALLER.test(value.trim()))
  if (said) return `chat ${said.trim()}`
  const session = [body?.session, headers['x-board-session']].find(value => typeof value === 'string' && SESSION.test(value.trim()))
  if (session) return `chat session ${session.trim()}`
  const agent = typeof headers['user-agent'] === 'string' ? headers['user-agent'].trim() : ''
  if (/^Mozilla\//.test(agent)) return 'the board page'
  return `a script (${agent === '' ? 'no User-Agent' : agent.slice(0, 40)})`
}
