// S9: the big suite. Every test file of main, in a worktree of its own in the temporary folder, through the PC's one-at-a-time queue:
// as `idle:big-suite` (it waits for an idle PC, S3), or as an ordinary `yield:big-suite` run when it is overdue (src/bigSuite.mjs labelFor;
// an idle run still waiting at that moment is stopped and started anew as an ordinary one). Both give way to a gate (P4) and start
// over after it. How it works: src/bigSuite.mjs.
//
//   node tools/big-suite.mjs --run <main checkout>   (the board starts it when it is due, server.mjs)
//   node tools/big-suite.mjs --status                 (a gate's start: a red run, the files on probation)
//
// Its worktree gets the main checkout's node_modules as a junction, as land.ps1's gate does, and loses it first, with rmdir (never a
// recursive delete through it); then `git worktree remove` without force, and only while the main checkout's node_modules still
// holds its marker package.
//
// B1573 (X264): the worktree is made at main's head when the run queues, but a run may wait hours for the PC. So the run's command is
// this file's `--slot` mode: once one-at-a-time gives the run its slot, it reads main's head of the main checkout, checks it out
// (detached) in the worktree and says `big suite: tests main at <commit>` before test.mjs starts. The run keeps its place in the queue;
// its record, its reruns alone and the probation all go by the commit that line names (none: the run could not run). The folder keeps
// the name of the commit it was made at (lost() and the clean-up go by that one), and the node_modules junction stays (no checkout
// touches an ignored folder).
//
// B1575: a stalled run reruns alone the files that failed before the stall (tools/test.mjs's "failed before the stall:" line); the
// files it left open stay red and are never rerun, and the record keeps them apart (`stalled`). A stall is never green.
//
// F95 (2026-11-30): a run that spans a sleep of the PC counts only for what was shown awake (src/awakeClock.mjs measures the sleep).
// It is `slept` (src/bigSuite.mjs recordRun: it counts for nothing) when it stalled or could not run (but never when it hit its own
// limit), when it names no failing file,
// when a failing file was never rerun (past RERUNS_MAX), or when a rerun alone that slept itself did not pass. A file that fails
// again in a rerun without a sleep is red as before. The real case: the run of 2026-11-30 08:41Z (asleep 08:57-13:02Z) stalled
// on landScript, and the PC's restart cut off carryTwoPc's rerun alone; both went on probation.
// Chat 1 (2026-11-30): the full run (`--slot`) and each rerun alone (`--alone`) end after 60 minutes awake in their slot
// (BIG_RUN_MAX_MS, runLimited): then the run "could not run". A run that settles after a give-way counts as queued (src/bigSuite.mjs).
import { spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { appendFileSync, existsSync, readFileSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  IDLE_LABEL, ORDINARY_LABEL, RERUN_LABEL, RUN_FOLDER, bigRunQueued, giveBackRunner, labelFor, readJson, recordRun, stateFiles, statusLines, takeRunner, touchRunner, writeJson,
} from '../src/bigSuite.mjs'
import { awakeClock } from '../src/awakeClock.mjs'
import { asRepoPath } from '../src/lightCheck.mjs'
import { failingFiles, gatePassed } from '../src/landing.mjs'
import { startEnv } from '../src/keeper.mjs'
import * as tool from './one-at-a-time.mjs'
import { boardFolders, openFiles, openNames, stopInside, stopTree } from './test.mjs'

/** The exit code one-at-a-time gives a run it stopped at its hold cap (S3): such a run could not run, it is no red of main. */
export const STOPPED = 124
const NODE_MODULES_MARKER = 'happy-dom'
const UPGRADE_LOOK_MS = 60 * 1000
/**
 * F95 (chat 1, 2026-11-30): a big run and a rerun alone hold their slot at most this long, awake. Past it the run "could not run",
 * so a go-live waits for a turn the big run keeps (after three give-ways) at most this long plus the stop. Kept inside the slot
 * (runLimited), never HEAVY_RUN_MAX_MS: a waiting run also judges other holders by that (whyStale), so with 60 minutes the big run
 * would free the slot of a live run after 70, and two heavy runs would run at once. BIG_SUITE_MAX_MS is the tests' seam.
 */
export const BIG_RUN_MAX_MS = 60 * 60 * 1000
/** F95: the line of a run stopped at its limit, in its log, and the one after it, with the files that were still open. */
export const LIMIT_LINE = /^big suite: stopped after (.+) awake, its limit\s*$/m
export const OPEN_LINE = /^big suite: still open at its limit: (.+)$/m
/** F95: at most this many characters of the open files go into the record's why (the log has them all). */
const OPEN_SAID = 400
/** F95: how long a run stopped at its limit may take to end before the wrapper ends without it. */
const LIMIT_STOP_WAIT_MS = 10 * 1000
/** F95: how often a run's awake clock is read (with every output and its end), so a sleep of the PC shows as a gap. */
const AWAKE_LOOK_MS = 30 * 1000
/**
 * P4 follow-up (B1579's rerun, 2026-11-28): the code a waiting big run queues with. A runner started at 12:43 (before P4 went live
 * at 13:34) queued again at 14:04 with its folder's old copy of one-at-a-time and the old label, so it never gave way, and took the
 * slot before a landing's rerun. A runner whose code main changed since its commit ends while it still waits; the board starts a
 * fresh one at its next look.
 */
export const RUNNER_CODE = ['tools/one-at-a-time.mjs', 'tools/big-suite.mjs', 'src/bigSuite.mjs']
/** Core review: at most this many failing files run again alone (a broken shared module fails dozens; the rest stay red). */
export const RERUNS_MAX = 10
/** Core review: the log beside the lock goes to `.old` past this size, so it never grows for good. */
const LOG_MAX_BYTES = 5 * 1024 * 1024

/** The log goes to `<log>.old` once it is past LOG_MAX_BYTES. */
export function rotateLog(log, maxBytes = LOG_MAX_BYTES) {
  try {
    if (statSync(log).size > maxBytes) renameSync(log, `${log}.old`)
  } catch {
    // no log yet, or held: it grows a little more
  }
}
/** one-at-a-time's line when a run takes its slot (F14): until then an idle run only waits, and may be started anew as ordinary. */
export const RUNS_NOW = /one-at-a-time: .+ runs now/
/**
 * P4, core review 5: one-at-a-time's lines of THIS run, by the run's own mark (HEAVY_RUN_MARK, made fresh for each run and never seen
 * by the tests: the helper keeps it from its command), at the start of a line. A test that fails and quotes a helper's "gives way" or
 * "runs now" words is not read as this run's.
 */
const escaped = mark => mark.replace(/[^0-9a-f]/gi, '')
export const runsNowOf = mark => new RegExp(`^one-at-a-time: .+ runs now \\(waited \\d+ s\\) \\[${escaped(mark)}\\]\\r?$`, 'm')
export const gaveWayOf = mark => new RegExp(`^one-at-a-time: .+ gives way to a gate .*\\[${escaped(mark)}\\]\\r?\\n`, 'gm')
/**
 * B1573: the line the `--slot` mode prints once it checked out main's newest commit in the run's worktree. P4 (chat 1's re-check,
 * 2026-11-27): with the run's mark last, as one-at-a-time's own lines, so a test that quotes such a line is never read as the run's.
 */
export const TESTS_LINE = /^big suite: tests main at ([0-9a-f]{7,40})(?: \[[0-9a-f]+\])?\s*$/m
const testsLinesOf = mark => (mark ? new RegExp(`^big suite: tests main at ([0-9a-f]{7,40}) \\[${escaped(mark)}\\]\\r?$`, 'gm') : new RegExp(TESTS_LINE.source, 'gm'))
/**
 * The commit a big run tested, from its last TESTS_LINE (with `mark`, the last with the run's own mark: after a give-way the run starts
 * over and says it again, so the newest half's commit counts even if a give-way line were missed); null when it never got that far. PURE.
 */
export const testedCommit = (output, mark = null) => [...String(output ?? '').matchAll(testsLinesOf(mark))].at(-1)?.[1] ?? null
const SELF = fileURLToPath(import.meta.url)
export { RERUN_LABEL }

export const git = (args, cwd) => spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true })

/** The first line a git call said (its error when it could not start). */
const firstLine = out => String(out.stderr || out.stdout || out.error?.message || '').trim().split('\n')[0]

/**
 * F95: runs `command` in `folder` with this process's stdio, inside the slot it already holds. Past `maxMs` awake it says LIMIT_LINE
 * and the files still open (OPEN_LINE: the limit may come before the stall watchdog names them; tools/test.mjs writes its
 * reporter's lines to the file named in TEST_EVENTS_FILE), ends the command with its tree and what it started outside it inside
 * the folder, and resolves to 124 (STOPPED); else to its code.
 */
export function runLimited(command, { folder, say = line => console.log(line), maxMs = BIG_RUN_MAX_MS, lookMs = Math.min(AWAKE_LOOK_MS, maxMs / 4), now = Date.now, env = process.env }) {
  const began = Date.now()
  const events = path.join(os.tmpdir(), `big-suite-open-${process.pid}-${randomBytes(4).toString('hex')}.jsonl`)
  return new Promise((ended) => {
    const resolve = (code) => {
      try {
        rmSync(events, { force: true })
      } catch {
        // still held: the temporary file stays
      }
      ended(code)
    }
    const child = spawn(command[0], command.slice(1), { cwd: folder, stdio: 'inherit', windowsHide: true, env: { ...env, TEST_EVENTS_FILE: events } })
    const awake = awakeClock({ beatMs: lookMs, now })
    let stopped = false
    const look = setInterval(() => {
      if (awake.read() <= maxMs) return
      stopped = true
      clearInterval(look)
      say(`big suite: stopped after ${maxMs >= 60000 ? `${Math.round(maxMs / 60000)} minutes` : `${Math.round(maxMs / 1000)} seconds`} awake, its limit`)
      let text = ''
      try {
        text = readFileSync(events, 'utf8')
      } catch {
        // nothing reported yet
      }
      say(`big suite: still open at its limit: ${openNames(openFiles(text), folder)}`)
      stopTree(child)
      stopInside(folder, began, spawnSync, boardFolders(env))
      setTimeout(() => {
        child.unref()
        resolve(STOPPED)
      }, LIMIT_STOP_WAIT_MS).unref()
    }, lookMs)
    child.on('error', () => {
      clearInterval(look)
      resolve(127)
    })
    child.on('close', (code) => {
      clearInterval(look)
      resolve(stopped ? STOPPED : code ?? 1)
    })
  })
}

/**
 * B1573: the `--slot` mode, run by one-at-a-time inside the big run's slot: checks out main's head of `repo` (detached) in `folder`,
 * prints TESTS_LINE, then runs `command` there with this process's stdio (runLimited, with `limits`: F95). Resolves to its exit code;
 * 127 (no TESTS_LINE) when main cannot be read or checked out.
 */
export function slotRun(repo, folder, command, say = line => console.log(line), mark = '', limits = {}) {
  const head = git(['rev-parse', 'refs/heads/main'], repo)
  if (head.status !== 0) {
    say(`big suite: could not read main of ${repo}: ${firstLine(head)}`)
    return Promise.resolve(127)
  }
  const commit = head.stdout.trim()
  const moved = git(['checkout', '--quiet', '--detach', commit], folder)
  if (moved.status !== 0) {
    say(`big suite: could not check out main at ${commit.slice(0, 7)}: ${firstLine(moved)}`)
    return Promise.resolve(127)
  }
  say(`big suite: tests main at ${commit}${mark ? ` [${escaped(mark)}]` : ''}`)
  return runLimited(command, { folder, say, ...limits })
}

/**
 * A test file as the light check names it (core review: node prints `test at test\a.test.mjs` on Windows, and a `location:` line may give
 * the whole path in the run's worktree): "/" between folders, from the repository's root. PURE.
 */
export function repoTestPath(file, folder = null) {
  const path = asRepoPath(file)
  const root = folder === null ? null : `${asRepoPath(folder).replace(/\/+$/, '')}/`
  if (root !== null && path.toLowerCase().startsWith(root.toLowerCase())) return path.slice(root.length)
  if (/^(?:[a-z]:)?\//i.test(path)) {
    const at = path.lastIndexOf('/test/')
    if (at >= 0) return path.slice(at + 1)
  }
  return path
}

/** The files a stalled run left open, from test.mjs's stall line ("files still open: a (…), b (…)"). PURE. */
export function stalledFiles(output, folder = null) {
  const line = /^stalled: .*files still open: (.+)$/m.exec(output)?.[1] ?? ''
  return line.split(/,\s*/).map(part => repoTestPath(part.replace(/\s*\(.*$/, '').trim(), folder)).filter(part => part.startsWith('test/'))
}

/** B1575: the files that failed before a stall, from tools/test.mjs's line after the stall line ("failed before the stall: a, b"). PURE. */
export function failedBeforeStall(output, folder = null) {
  const line = /^failed before the stall: (.+)$/m.exec(output)?.[1] ?? ''
  return [...new Set(line.split(/,\s*/).map(part => repoTestPath(part.trim(), folder)))].filter(part => part.startsWith('test/'))
}

/**
 * F95: the files a run's own last lines show as run and passed: those with a time (they ended) but not among its "test files that
 * failed" (tools/test.mjs timeLines, both from its reporter). [] when either is missing. PURE.
 */
export function passedFiles(output, folder = null) {
  const lines = String(output).replace(/\r\n/g, '\n').split('\n')
  const at = lines.findLastIndex(line => /^test files by time \(seconds\), \d+ files:$/.test(line))
  if (at < 0) return []
  const ran = []
  let next = at + 1
  for (; /^ *\d+\.\d {2}\S/.test(lines[next] ?? ''); next += 1) ran.push(repoTestPath(lines[next].replace(/^ *\d+\.\d {2}/, ''), folder))
  const said = /^test files that failed: (.+)$/.exec(lines[next] ?? '')?.[1]
  if (said === undefined) return []
  const failed = new Set(said === 'none' ? [] : said.split(', ').map(file => repoTestPath(file, folder)))
  return ran.filter(file => !failed.has(file))
}

/**
 * The verdict of a big run from its whole output and exit code: `{ outcome, failed, why }`, the files as repository paths (`limit` true
 * for a run stopped at its own limit). Stopped at
 * the queue's hold cap or its own limit (F95, LIMIT_LINE; 124, or one-at-a-time's line): could not run, never red. A stall is red with the files left open (`stalled`)
 * and the ones that failed before it (`before`, B1575), both in `failed`. PURE.
 */
export function verdictOf(output, code, folder = null) {
  if (code === STOPPED || /^one-at-a-time: .+ ran longer than \d+ minutes and was stopped\s*$/m.test(output)) {
    const limit = LIMIT_LINE.exec(output)
    if (limit === null) return { outcome: 'could not run', failed: [], why: 'stopped at the test queue\'s hold cap (code 124)' }
    const open = OPEN_LINE.exec(output)?.[1].trim() ?? 'none named'
    return { outcome: 'could not run', failed: [], why: `stopped after ${limit[1]} awake, its limit; files still open: ${open.length > OPEN_SAID ? `${open.slice(0, OPEN_SAID)}...` : open}`, limit: true }
  }
  const passed = gatePassed(output, 'board', code)
  if (passed.ok) return { outcome: 'passed', failed: [], why: null }
  if (passed.stalled) {
    // B1575: the files left open stay red and are never rerun; the ones that failed before the stall (tools/test.mjs's second
    // line) are rerun alone as in a run that ended.
    const stalled = stalledFiles(output, folder)
    const before = failedBeforeStall(output, folder).filter(file => !stalled.includes(file))
    return { outcome: 'failed', failed: [...stalled, ...before], why: passed.why, stalled, before }
  }
  if (/no summary line/.test(passed.why) && code !== 0 && !/^ℹ tests \d+/m.test(output)) return { outcome: 'could not run', failed: [], why: passed.why }
  // Only test files (verifier: a `location:` line in a helper module is no file to run again alone).
  const failed = [...new Set(failingFiles(output).map(file => repoTestPath(file, folder)))].filter(file => file.startsWith('test/'))
  return { outcome: 'failed', failed, why: passed.why }
}

/**
 * Whether a run's ticket waits in the idle room (`room`): only then is an idle run that is overdue stopped and started again as an
 * ordinary one (it has not taken a slot). A room that cannot be read counts as waiting (verifier: else an overdue run waited for good).
 */
export function waitsInRoom(room, label, folder) {
  try {
    return readdirSync(room).some(name => {
      const ticket = readJson(path.join(room, name), null)
      return ticket?.label === label && path.resolve(String(ticket.cwd ?? '')).toLowerCase() === path.resolve(folder).toLowerCase()
    })
  } catch {
    return true
  }
}

/** Whether a run still waits for its turn: in the idle room, the queue, or (F95) the settle room after a give-way (where there is one). */
export function stillWaits(lock, label, folder) {
  const settle = tool.settleRoomOf(lock)
  return waitsInRoom(tool.idleRoomOf(lock), label, folder) || waitsInRoom(`${lock}.queue`, label, folder) || (existsSync(settle) && waitsInRoom(settle, label, folder))
}

/** What the runner does outside its own bookkeeping: the seam the tests give their own. */
export function bigSuiteSteps(repo, env = process.env) {
  const lock = tool.lockPath(env)
  const files = stateFiles(lock)
  return {
    mainHead: () => {
      const out = git(['rev-parse', 'refs/heads/main'], repo)
      return out.status === 0 ? out.stdout.trim() : null
    },
    /** P4 follow-up: whether main's RUNNER_CODE differs from `commit`'s (git diff exits 1); a git that fails says no. */
    codeMoved(commit) {
      return git(['diff', '--quiet', commit, 'refs/heads/main', '--', ...RUNNER_CODE], repo).status === 1
    },
    prepare(folder, commit) {
      if (existsSync(folder)) this.cleanUp(folder)
      git(['worktree', 'prune'], repo)
      const add = git(['worktree', 'add', '--detach', folder, commit], repo)
      if (add.status !== 0) throw new Error(`git worktree add failed: ${(add.stderr || add.stdout).trim().split('\n')[0]}`)
      const link = spawnSync('cmd.exe', ['/c', 'mklink', '/J', path.join(folder, 'node_modules'), path.join(repo, 'node_modules')], { encoding: 'utf8', windowsHide: true })
      if (link.status !== 0) throw new Error(`mklink failed: ${(link.stderr || link.stdout).trim()}`)
    },
    /**
     * Runs the suite in `folder` with `label` (`only` the test files, none for every file); resolves to `{ code, output, ranAt, slept }`,
     * `ranAt` when it took its slot, `slept` (F95) how long the PC slept since then (ms; `now` is the tests' wall clock). `upgrade()` true stops an idle run that still waits in the idle room (and only then: core review). `slot`
     * (B1573): the run first checks out main's newest commit in its slot (the big run; a rerun alone keeps the commit tested).
     */
    run(folder, label, { upgrade, only = [], slot = false, stale = () => false, now = Date.now, awakeLookMs = AWAKE_LOOK_MS }) {
      return new Promise((resolve) => {
        rotateLog(files.log)
        appendFileSync(files.log, `\n===== big suite ${label} in ${folder} at ${new Date().toISOString()} =====\n`)
        // P4: every big run is safe to kill and run again (HEAVY_RUN_YIELD), so it gives way to a gate, the idle one too; its own mark.
        // B1573: a run that gave way starts over with its whole command, so the `--slot` mode reads main's head again at its next turn.
        // B1567: the board starts this runner from its own process, so `env` holds what a keeper hands its board (WORKER_BOARD_CHILD,
        // its key and token): a test's board or keeper would take them for its own (a keeper that never starts its board, F24b).
        const mark = randomBytes(8).toString('hex')
        const runsNow = runsNowOf(mark)
        const gaveWay = gaveWayOf(mark)
        const tests = ['node', 'tools/test.mjs', ...only]
        const command = ['node', SELF, ...(slot ? ['--slot', repo, '--mark', mark] : ['--alone']), '--', ...tests]
        const child = spawn(process.execPath, [path.join(folder, 'tools', 'one-at-a-time.mjs'), label, '--', ...command], { cwd: folder, env: { ...startEnv(env), HEAVY_RUN_YIELD: '1', HEAVY_RUN_MARK: mark }, windowsHide: true })
        let output = ''
        let ranAt = null
        // F95: the time asleep since the run took its slot: before it, a run only waited, and one that gave way starts over.
        const awake = awakeClock({ beatMs: awakeLookMs, now })
        let sleptBefore = 0
        const slept = () => {
          awake.read()
          const asleep = ranAt === null ? 0 : awake.slept() - sleptBefore
          if (asleep > 0) appendFileSync(files.log, `\nbig suite: the PC slept ${Math.max(1, Math.round(asleep / 60000))} min while ${label} held its slot\n`)
          return asleep
        }
        const awakeLook = setInterval(() => awake.read(), awakeLookMs)
        awakeLook.unref()
        const take = (chunk) => {
          const text = String(chunk)
          awake.read()
          output += text
          // P4: a run that gave way to a gate starts over: what it said before (the half of a stopped suite) is no part of its verdict,
          // and it holds no slot until its next "runs now" (so an idle one may be started anew as ordinary again). Core review 6: what
          // the stopped half started outside its tree inside the folder (a keeper or board a test made through WMI) is ended now,
          // before the command starts over and beside no gate.
          const gave = [...output.matchAll(gaveWay)].at(-1)
          if (gave !== undefined) {
            if (Number.isFinite(ranAt)) stopInside(folder, ranAt, spawnSync, boardFolders(env))
            output = output.slice(gave.index + gave[0].length)
            ranAt = null
          }
          // On the whole output, not the chunk: the line may come in two pieces (verifier).
          if (ranAt === null && runsNow.test(output)) {
            ranAt = Date.now()
            sleptBefore = awake.slept()
          }
          appendFileSync(files.log, text)
        }
        child.stdout.on('data', take)
        child.stderr.on('data', take)
        // Its ticket in the idle room: the run has not taken a slot yet (its "runs now" line may be on its way: never kill on that alone).
        const look = setInterval(() => {
          if (ranAt === null && upgrade() && waitsInRoom(tool.idleRoomOf(lock), label, folder)) {
            clearInterval(look)
            spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
            resolve({ code: null, output, upgraded: true, ranAt })
            return
          }
          // P4 follow-up: a run that still waits (stillWaits, no slot taken) on code main has changed is ended.
          if (ranAt === null && stale() && stillWaits(lock, label, folder)) {
            clearInterval(look)
            spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
            resolve({ code: null, output, stale: true, ranAt })
          }
        }, UPGRADE_LOOK_MS)
        look.unref()
        child.on('error', () => {
          clearInterval(look)
          clearInterval(awakeLook)
          resolve({ code: 127, output, ranAt, mark, slept: slept() })
        })
        child.on('close', (code) => {
          clearInterval(look)
          clearInterval(awakeLook)
          resolve({ code: code ?? 1, output, ranAt, mark, slept: slept() })
        })
      })
    },
    /** F95: which of `names` the folder's commit no longer has (renamed, deleted); none when the folder has no tests to tell by. */
    missing(folder, names) {
      return existsSync(path.join(folder, 'test')) ? names.filter(name => !existsSync(path.join(folder, name))) : []
    },
    cleanUp(folder) {
      // P4, core review 6: first what the run started outside its tree inside the folder and left running (a WMI keeper), made since
      // the folder was: git cannot remove a folder a process still holds.
      let since = NaN
      try {
        since = statSync(folder).birthtimeMs
      } catch {
        // no folder
      }
      if (Number.isFinite(since)) stopInside(folder, since, spawnSync, boardFolders(env))
      const junction = path.join(folder, 'node_modules')
      if (existsSync(junction)) {
        spawnSync('cmd.exe', ['/c', 'rmdir', junction], { windowsHide: true })
        if (existsSync(junction)) throw new Error(`the junction ${junction} could not be removed: remove it with cmd /c rmdir, never a recursive delete`)
      }
      if (!existsSync(path.join(repo, 'node_modules', NODE_MODULES_MARKER))) throw new Error(`the main checkout's node_modules lost ${NODE_MODULES_MARKER}: the worktree ${folder} was left`)
      const removed = git(['worktree', 'remove', folder], repo)
      if (removed.status !== 0) {
        // Verifier: a folder git does not know as a worktree (its entry pruned, a half-made one) would fail every run of its commit.
        // Its junction is gone (checked above), so nothing outside it is reached: it goes as a plain folder.
        const known = git(['worktree', 'list', '--porcelain'], repo).stdout ?? ''
        const ours = known.split('\n').some(line => line.startsWith('worktree ') && path.resolve(line.slice(9)).toLowerCase() === path.resolve(folder).toLowerCase())
        if (ours || existsSync(junction)) throw new Error(`git worktree remove failed: ${(removed.stderr || removed.stdout).trim().split('\n')[0]}`)
        rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
      }
      git(['worktree', 'prune'], repo)
    },
    /** Core review: the folders of big runs a killed runner left (a sleep, a reboot), each cleaned as a run's own: the junction first. */
    sweep(root = os.tmpdir()) {
      let names = []
      try {
        names = readdirSync(root).filter(name => name.startsWith(RUN_FOLDER))
      } catch {
        // no temporary folder to read
      }
      for (const name of names) {
        try {
          this.cleanUp(path.join(root, name))
        } catch (error) {
          appendFileSync(files.log, `big suite: could not sweep ${name}: ${error.message}\n`)
        }
      }
    },
  }
}

/**
 * One big run of main's head (B1573: its newest at the moment the run took its slot): the runner file renewed before each phase (a runner that lost it stops at once; it removes the folder it
 * made unless the new runner plays the same commit), the run in its worktree, each failing file run again alone once (core review: as
 * land.ps1 does; one that passes alone is flaky, not red), the verdict recorded, the folder removed. Resolves to what it recorded, or
 * null when nothing ran (no main, another runner).
 */
export async function playOnce({ files, steps, now = Date.now }) {
  // The commit the folder is made at (its name; lost() and the clean-up go by it); the run records the one it tested (B1573).
  const queued = steps.mainHead()
  if (!queued) return null
  if (!touchRunner(files.runner)) return null
  let commit = queued
  const folder = path.join(os.tmpdir(), `${RUN_FOLDER}${queued.slice(0, 9)}`)
  const lost = () => {
    if (steps.mainHead() !== queued) {
      try {
        steps.cleanUp(folder)
      } catch (error) {
        appendFileSync(files.log, `big suite: could not remove ${folder}: ${error.message}\n`)
      }
    }
    return null
  }
  const started = now()
  let began = started
  let verdict = { outcome: 'could not run', failed: [], why: null }
  // F95: how long the PC slept in the run's own parts (the full run, its reruns alone), and why what they say cannot be trusted.
  let sleptMs = 0
  let unsure = null
  let passed = []
  let { label, idleUntil } = labelFor({ results: readJson(files.results), now: started })
  // P4 follow-up (B1579's rerun): this runner's code and its folder's queue tool are `queued`'s; once main changed them, it ends
  // before it queues (again), and while it waits: the board starts a fresh runner on the new code.
  const stale = () => steps.codeMoved?.(queued) === true
  const ended = () => {
    appendFileSync(files.log, `big suite: main changed the queue code since ${queued.slice(0, 9)}: this runner ends while it waits; the board starts one on the new code\n`)
    return lost()
  }
  try {
    steps.prepare(folder, queued)
    if (!touchRunner(files.runner)) return lost()
    let ran = await steps.run(folder, label, { upgrade: () => label === IDLE_LABEL && now() >= idleUntil, slot: true, stale })
    if (ran.stale) return ended()
    if (ran.upgraded) {
      label = ORDINARY_LABEL
      if (!touchRunner(files.runner)) return lost()
      if (stale()) return ended()
      ran = await steps.run(folder, label, { upgrade: () => false, slot: true, stale })
      if (ran.stale) return ended()
    }
    // Core review: a run counts from when it took its slot (an idle run that waited from 23:00 and ran at 01:10 is the night run).
    if (Number.isFinite(ran.ranAt)) began = ran.ranAt
    verdict = verdictOf(ran.output, ran.code, folder)
    // Chat 1's review: none after a stall, whose results cannot show that a file passed (recordRun gives no green then either).
    passed = verdict.stalled ? [] : passedFiles(ran.output, folder)
    // A stall with no file to run again alone has its open files unchecked all the same.
    if (verdict.stalled) verdict = { ...verdict, unchecked: [...verdict.stalled] }
    const sleptRun = ran.slept > 0
    if (sleptRun) sleptMs += ran.slept
    // Chat 1's review: never a run stopped at its own limit. That counts time awake only, so no sleep caused the stop, and as `slept`
    // it would be due again and again with no step.
    if (sleptRun && verdict.outcome === 'could not run' && !verdict.limit) unsure = verdict.why
    if (sleptRun && verdict.stalled) unsure = verdict.why
    // B1573: the commit it tested; a run that names none never counts as a run of the queued commit.
    const tested = testedCommit(ran.output, ran.mark)
    if (tested) commit = tested
    else if (verdict.outcome !== 'could not run') {
      const why = 'the run named no commit it tested (no "big suite: tests main at" line)'
      if (!sleptRun) throw new Error(why)
      unsure ??= why
    }
    // B1575: a stalled run reruns alone only the files that failed before the stall; the open ones stay red.
    const rerun = verdict.stalled ? verdict.before : verdict.failed
    if (sleptRun && verdict.outcome === 'failed' && verdict.failed.length === 0) unsure = verdict.why
    if (sleptRun && rerun.length > RERUNS_MAX) unsure ??= `${rerun.length} files failed, and only ${RERUNS_MAX} run again alone`
    // F95: a run the sleep spoiled needs no reruns: it counts for nothing whatever they say.
    if (unsure === null && verdict.outcome === 'failed' && rerun.length > 0) {
      const again = verdict.stalled ? [...verdict.stalled] : []
      // F95: the files that stay red but that no rerun alone checked: those on probation keep their counts.
      const unchecked = verdict.stalled ? [...verdict.stalled] : []
      const flaky = []
      for (const [index, file] of rerun.entries()) {
        if (index >= RERUNS_MAX) {
          again.push(file)
          unchecked.push(file)
          continue
        }
        if (!touchRunner(files.runner)) return lost()
        const alone = await steps.run(folder, RERUN_LABEL, { upgrade: () => false, only: [file] })
        const aloneVerdict = verdictOf(alone.output, alone.code, folder)
        if (alone.slept > 0) sleptMs += alone.slept
        if (alone.slept > 0 && aloneVerdict.outcome !== 'passed' && !aloneVerdict.limit) {
          unsure = `the rerun alone of ${file}: ${aloneVerdict.why}`
          break
        }
        // Verifier: a rerun that could not run (the cap, a spawn that failed) proves nothing either way: the big run could not run.
        // Chat 1's review (B1575): after a stall the run is red anyway, so such a rerun stays red and the open files still go on
        // probation (a throw recorded the stall as "could not run" and kept the old green).
        if (aloneVerdict.outcome === 'could not run' && verdict.stalled) {
          again.push(file)
          unchecked.push(file)
          continue
        }
        if (aloneVerdict.outcome === 'could not run') throw new Error(`the rerun alone of ${file} could not run (${aloneVerdict.why})`)
        if (aloneVerdict.outcome === 'passed') flaky.push(file)
        else again.push(file)
      }
      // A stall stays red even when every file rerun passed (also one whose open files had no name).
      verdict = again.length > 0 || verdict.stalled
        ? { ...verdict, failed: again, flaky, unchecked }
        : { outcome: 'passed', failed: [], flaky, why: `${flaky.length} file(s) failed in the full run and passed alone` }
    }
  } catch (error) {
    // (Chat 1's review: also when an earlier part slept: this part did not, or it hit its own limit.)
    verdict = { outcome: 'could not run', failed: [], why: error.message }
  }
  if (unsure !== null) verdict = { outcome: 'slept', failed: [], why: `the PC slept ${Math.max(1, Math.round(sleptMs / 60000))} min during it: ${unsure}` }
  if (!touchRunner(files.runner)) return lost()
  // B1575: the record keeps the files a stall left open apart (`stalled`, also in `failed`); `before` was only the rerun's list.
  const { before: _before, ...kept } = verdict
  // Chat 1's review: the probation files the tested commit no longer has: no run can give them a green.
  const gone = ['passed', 'failed'].includes(verdict.outcome) ? steps.missing?.(folder, Object.keys(readJson(files.results).probation ?? {})) ?? [] : []
  // F95: what its own results show as passed, for the counts of a red run (never in the record: 660 names).
  const run = { commit, ...kept, passed, gone, label, at: new Date(began).toISOString(), seconds: Math.round((now() - began) / 1000) }
  writeJson(files.results, recordRun(readJson(files.results), run))
  // The result is in: the folder is this runner's (its fresh file keeps any other out, and nobody plays a commit just run).
  try {
    steps.cleanUp(folder)
  } catch (error) {
    appendFileSync(files.log, `big suite: could not remove ${folder}: ${error.message}\n`)
  }
  return run
}

/** The runner: takes the runner file (S3's rules), plays one run, gives the file back while it is its own. */
export async function runner(repo, env = process.env, steps = bigSuiteSteps(repo, env)) {
  const lock = tool.lockPath(env)
  const files = stateFiles(lock)
  try {
    os.setPriority(os.constants.priority.PRIORITY_BELOW_NORMAL)
  } catch {
    // not allowed here: normal priority
  }
  // Core review: never beside a big run of the queue, also one whose runner died (its one-at-a-time child may still run).
  if (bigRunQueued(lock, tool)) return null
  // (With no big run queued, a live runner's file is alive only by its age.)
  if (!takeRunner(files.runner, Date.now())) return null
  try {
    // Core review: what a killed runner left goes first (only this runner lives now).
    steps.sweep?.()
    return await playOnce({ files, steps })
  } finally {
    giveBackRunner(files.runner)
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2)
  const files = stateFiles(tool.lockPath())
  const { BIG_SUITE_MAX_MS: asked, ...plain } = process.env
  const limits = { env: plain, ...(Number(asked) > 0 ? { maxMs: Number(asked) } : {}) }
  if (argv.includes('--status')) {
    const results = readJson(files.results)
    const lines = statusLines(results, Date.now())
    for (const line of lines) console.log(line)
    if (lines.length === 0 && !argv.includes('--quiet')) console.log(results.last ? `big suite: ${results.last.outcome} on main at ${String(results.last.commit).slice(0, 7)} (${results.last.at})` : 'big suite: no run yet')
  } else if (argv[0] === '--slot') {
    const at = argv.indexOf('--')
    const head = at > 0 ? argv.slice(0, at) : argv
    const mark = head.includes('--mark') ? head[head.indexOf('--mark') + 1] ?? '' : ''
    slotRun(argv[1], process.cwd(), at > 0 ? argv.slice(at + 1) : [], undefined, mark, limits).then((code) => {
      process.exitCode = code
    })
  } else if (argv[0] === '--alone') {
    runLimited(argv.slice(argv.indexOf('--') + 1), { folder: process.cwd(), ...limits }).then((code) => {
      process.exitCode = code
    })
  } else if (argv.includes('--run')) {
    const repo = argv[argv.indexOf('--run') + 1]
    runner(repo).then((run) => {
      console.log(run ? `big suite: ${String(run.commit).slice(0, 7)} ${run.outcome}${run.why ? ` (${run.why})` : ''}` : 'big suite: nothing ran (another runner, or no main)')
    }, (error) => {
      console.log(`big suite: ${error.stack ?? error}`)
      process.exitCode = 1
    })
  } else {
    console.log('Usage: node tools/big-suite.mjs --run <main checkout> | --status [--quiet]')
    process.exitCode = 2
  }
}
