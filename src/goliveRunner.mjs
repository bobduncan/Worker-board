// P3, the go-live line's runner (chat 1's go, 2026-11-28): a loop of the board that writes the CPU mode file (the person's board), every
// ~30 s. It never starts a landing while the line is stopped, while Pause all is on, while the CPU mode is not full, or while a landing
// holds data/landing.lock. It takes the first item of the line not held, merges origin/main into its branch itself (a temporary worktree
// in the OS temp folder, merge, push, removed again), then starts tools/land.ps1 detached and hidden, so the landing outlives the board's
// own restart that land.ps1 makes. The result is read from data/landings.jsonl by branch and head at or after the start, also after a
// restart of the board (the line's file keeps the landing's pid and start). The plain rules are src/work/goliveLine.mjs; everything that
// touches the PC is a seam here (`git`, `runLand`, `readLandings`, `now`, ...), so the tests replay a line with fakes.
//
// Chat 1's core review (2026-11-28): the line's file is the truth. An item leaves it only by a work action or by a result read here; the
// step's state is read fresh from its own file (`stepState`), never from a kept store read. Only the change's own refusal or a merge
// conflict returns a step; a fault (any other refusal, a rollback, git that did not answer, a landing that ended without a line) keeps
// the item first and tries again later, and three in a row stop the line with a note to Main.

import { execFile, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { failingFiles, pidRuns } from './landing.mjs'
import { absentAs, again } from './write.mjs'
import { isHolding, parsePause } from './work/pause.mjs'
import { goAt, goBackWords, goFileOf, goFor, goWords, readGos as readGosFile, takenBackAfter, waitsGoWords } from './work/goliveGo.mjs'
import { ROLLBACK_FAILED_WORDS, awakeMsOf, itemFor, lineBy, landingOf, landingResult, landingsOf, lineFileOf, parseLine, readLine, startHold, stoppedWords, updateLine, withChange, withFault, withLineFault, withSettled, withoutItem } from './work/goliveLine.mjs'

/** How often the board looks at the line. */
export const LINE_EVERY_MS = 30_000

/**
 * Part B: the line's clock of awake time, by one-check's rule (src/awakeClock.mjs; the rule is tools/one-at-a-time.mjs `sleepGapOf`,
 * handed in as `sleepGapOf` by the server, since src imports nothing from tools: a board copy under test has no tools folder and keeps
 * wall time), read at every pass of the runner (its beat is the line's look): a gap between two reads well over the beat is a sleep of
 * the PC, of which only the beat counts. `record()` is the sleeps as data (`{ beatMs, sleeps: [{ from, to, lost }] }`, for the state:
 * goliveLine.mjs `awakeMsOf` makes the clock of it in the thread and the view), `awakeMs(since, now)` that clock here. A moment before
 * this process's first read counts as wall time (its sleeps are not known): a landing or a go wait from before a restart is judged no
 * later than before.
 */
export function lineAwake({ beatMs = LINE_EVERY_MS, now = Date.now, sleepGapOf = null } = {}) {
  const gapMs = typeof sleepGapOf === 'function' ? sleepGapOf(beatMs) : null
  const sleeps = []
  let last = null
  const record = () => ({ beatMs, sleeps: sleeps.slice() })
  return {
    /** A read: a gap since the last one over the sleep gap is a sleep (the beat of it counts); the oldest sleeps go at 1,000. */
    read() {
      const wall = now()
      if (gapMs !== null && last !== null && wall - last > gapMs) {
        sleeps.push({ from: last, to: wall, lost: wall - last - beatMs })
        if (sleeps.length > 1000) sleeps.splice(0, sleeps.length - 1000)
      }
      last = wall
    },
    record,
    awakeMs: (since, at) => awakeMsOf(record())(since, at),
  }
}

/**
 * The runner's `apply`: the work API as the board (`workAction`); after a change the board's kept reads are dropped (`reset`), and
 * (B1629) the chats its answer wakes are told (`wake`, server.mjs `sendWakes` as a loop of its own): a step that comes back from the
 * line with its refine round open wakes the partner. A refused call resets and wakes nothing.
 */
export const lineApply = ({ workAction, reset, wake }) => async body => {
  const done = await workAction(body, 'server')
  if (done.ok) {
    reset()
    await wake(done)
  }
  return done
}

/**
 * Chat 1's core review of the combo (2026-11-30): the runner's two reads between its looks, the pause file (`pauseFile`, pause.mjs
 * PAUSE_FILE) and a step's own file (`readItem(id)`, store `readItemFile`): tried again while Windows holds the file (write.mjs
 * `again`), a missing file as none, and each read a loop of its own ('golive-pause', 'golive-step'): a failure is on the page until
 * the next good read clears it (B467). An unreadable pause file counts as PAUSED, so no landing starts on a read that failed.
 */
export function lineReads({ pauseFile = null, readItem = async () => null, loops, fs = { readFile }, lineFile = null }) {
  return {
    /** The line itself for the page's state (server.mjs withAssets): a busy file tried again, a failure logged as 'golive-line-read' until the next good read. */
    line: async () => {
      try {
        const text = await again(() => fs.readFile(lineFile, 'utf8')).catch(absentAs(''))
        loops.succeeded('golive-line-read')
        return parseLine(text)
      } catch (error) {
        loops.failed('golive-line-read', error)
        return null
      }
    },
    paused: async () => {
      try {
        const text = await again(() => fs.readFile(pauseFile, 'utf8')).catch(absentAs(null))
        loops.succeeded('golive-pause')
        return isHolding(parsePause(text))
      } catch (error) {
        loops.failed('golive-pause', error)
        return true
      }
    },
    stepState: async id => {
      try {
        const file = await again(() => readItem(id)).catch(absentAs(null))
        loops.succeeded('golive-step')
        return file?.item?.head?.get('State') ?? null
      } catch (error) {
        loops.failed('golive-step', error)
        return null
      }
    },
  }
}
const GIT_MS = 120_000
/** The states of a step that has left the line for good: its item goes. */
const CLOSED = ['done', 'dropped']

/** git as the runner calls it: `{ code, out, err }`, never throwing; always hidden (no console window pops up). */
export function gitCall(args, { cwd, timeout = GIT_MS } = {}) {
  return new Promise(resolve => {
    execFile('git', ['--no-optional-locks', ...args], { cwd, timeout, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
      resolve({ code: error === null ? 0 : (Number.isInteger(error.code) ? error.code : 1), out: String(stdout ?? '').trim(), err: String(stderr ?? '').trim() })
    })
  })
}

/** The options land.ps1 is started with: its own process group (it outlives the board), no console window, no pipes held. */
export const LAND_SPAWN_OPTIONS = Object.freeze({ detached: true, windowsHide: true, stdio: 'ignore' })

/** Starts `<board>/tools/land.ps1 <branch> -By "<by>"` detached and hidden; its pid (null when it could not start). */
export function startLand({ boardDir, branch, by, start = spawn }) {
  const child = start('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(boardDir, 'tools', 'land.ps1'), branch, '-By', by], { cwd: boardDir, ...LAND_SPAWN_OPTIONS })
  child.on?.('error', () => {})
  child.unref?.()
  return Number.isInteger(child.pid) ? child.pid : null
}

/** The `-By` of a landing the line starts, ASCII only (it goes through a command line): "go-live line - <step> - <worker>". */
// The -By of the line's land.ps1 lives with the line's reading of the landings lines (goliveLine.mjs): the same words on both sides.
export { lineBy } from './work/goliveLine.mjs'

/**
 * Merges origin/main into the item's head in a temporary worktree and pushes the result to the branch: `{ ok: true, head }` (the head
 * that lands: the merge, or the item's own head when main is in it already), `{ conflict: true, why, files }` (this item's own trouble:
 * the merge conflicts, its branch is gone from origin or moved since it went in the line: only it is returned), or `{ ok: false, why }`
 * (git did not answer: a fault, tried again later). The branch is looked at first, alone (`ls-remote`), so a branch gone from origin
 * never fails the fetch of main for the whole line. A head the runner pushed itself before (`item.pushing`, recorded before the push) is
 * the item's too. `onPush(head)` records the head before it is pushed. The main checkout's own branch is set to the head that lands
 * (land.ps1 lands `refs/heads/<branch>` of the main checkout).
 */
/** The heads that are the item's own, lower case, once each: its head, the push under way (`pushing`) and every head the runner pushed (`pushed`). */
export const ownHeadsOf = item => [...new Set([item.head, item.pushing, ...(Array.isArray(item.pushed) ? item.pushed : [])].filter(one => typeof one === 'string' && one !== '').map(one => one.toLowerCase()))]

export async function mergeMain(item, { git = gitCall, boardDir, tempRoot = tmpdir(), id = () => randomBytes(4).toString('hex'), onPush = async () => {} }) {
  // The branch is looked at alone first, never in one fetch with main: a branch gone from origin fails nothing else.
  const listed = await git(['ls-remote', 'origin', `refs/heads/${item.branch}`], { cwd: boardDir })
  if (listed.code !== 0) return { ok: false, why: `origin could not be read: ${listed.err || listed.out || `code ${listed.code}`}` }
  const remote = (listed.out.split(/\s+/)[0] ?? '').toLowerCase()
  if (remote === '') return { conflict: true, why: `${item.branch} is gone from origin`, files: [] }
  // Review 8 (2026-12-01): every head the runner pushed itself (`pushed`, kept until the item leaves the line) is the item's too, so a push that
  // fails later never returns the step as 'moved on origin' for a merge of the runner's own.
  const base = ownHeadsOf(item).includes(remote) ? remote : null
  if (base === null) return { conflict: true, why: `${item.branch} moved on origin after it went in the line (${remote.slice(0, 8)}, not ${item.head.slice(0, 8)}): put it in the line again`, files: [] }
  const fetched = await git(['fetch', '-q', 'origin', item.branch], { cwd: boardDir })
  if (fetched.code !== 0) return { ok: false, why: `fetch of ${item.branch} from origin failed: ${fetched.err || fetched.out || `code ${fetched.code}`}` }
  const dir = join(tempRoot, `golive-${item.step}-${id()}`)
  const added = await git(['worktree', 'add', '-q', '--detach', dir, base], { cwd: boardDir })
  if (added.code !== 0) return { ok: false, why: `a merge worktree could not be made: ${added.err || added.out}` }
  try {
    const merged = await git(['merge', '--no-edit', '-q', 'origin/main'], { cwd: dir })
    if (merged.code !== 0) {
      const unmerged = await git(['diff', '--name-only', '--diff-filter=U'], { cwd: dir })
      const files = unmerged.out === '' ? [] : unmerged.out.split(/\r?\n/).map(one => one.trim()).filter(Boolean)
      await git(['merge', '--abort'], { cwd: dir })
      if (files.length === 0) return { ok: false, why: `the merge of origin/main into ${item.branch} failed without a conflict: ${merged.err || merged.out}` }
      return { conflict: true, why: `merging origin/main into ${item.branch} conflicts in ${files.join(', ')}`, files }
    }
    const head = (await git(['rev-parse', 'HEAD'], { cwd: dir })).out.toLowerCase()
    if (!/^[0-9a-f]{40}$/.test(head)) return { ok: false, why: 'the merged head could not be read' }
    // Chat 1's third look (A): never push a merge that no longer holds the item's own changes: its head must be in the merge, and the
    // merge's tree must differ from main's (a main that reverted this very change fast-forwards the branch onto the revert).
    const holds = await git(['merge-base', '--is-ancestor', base, head], { cwd: dir })
    if (holds.code !== 0) return { ok: false, why: `the merge of ${item.branch} does not hold its own head ${base.slice(0, 8)}` }
    const trees = await Promise.all([git(['rev-parse', `${head}^{tree}`], { cwd: dir }), git(['rev-parse', 'refs/remotes/origin/main^{tree}'], { cwd: dir })])
    if (trees.some(one => one.code !== 0 || one.out === '')) return { ok: false, why: 'the trees of the merge and of main could not be read' }
    if (trees[0].out === trees[1].out) return { conflict: true, why: `merging origin/main into ${item.branch} leaves none of its own changes (main holds them, or a revert of them): nothing was pushed`, files: [] }
    if (head !== remote) {
      await onPush(head)
      const pushed = await git(['push', '-q', 'origin', `HEAD:refs/heads/${item.branch}`], { cwd: dir })
      if (pushed.code !== 0) return { ok: false, why: `the merge could not be pushed: ${pushed.err || pushed.out}` }
    }
    const set = await git(['update-ref', `refs/heads/${item.branch}`, head], { cwd: boardDir })
    if (set.code !== 0) return { ok: false, why: `the branch could not be set to the merge: ${set.err || set.out}` }
    return { ok: true, head }
  } finally {
    await git(['worktree', 'remove', '--force', dir], { cwd: boardDir })
    await git(['worktree', 'prune'], { cwd: boardDir })
  }
}

/**
 * Chat 1's third look (C): whether origin/main already holds the item's head and kept it: `{ landed: true, merged }` (merged: the head,
 * a commit of main since land.ps1 only fast-forwards), `{ landed: false }`, or `{ error }` (git did not answer). Kept means no landing
 * revert of this branch followed it on main: land.ps1 is the one way a board change goes live and the one that reverts a landing, always
 * with the subject "Revert the landing of <branch> (...)" (tools/land.ps1 Invoke-Rollback), so its subject after the head says it. Fetches
 * main itself (alone, never with the branch).
 */
export async function landedOnMain(item, { git = gitCall, boardDir }) {
  const fetched = await git(['fetch', '-q', 'origin', 'main'], { cwd: boardDir })
  if (fetched.code !== 0) return { error: `fetch of main from origin failed: ${fetched.err || fetched.out || `code ${fetched.code}`}` }
  const heads = ownHeadsOf(item)
  let reverted = null
  for (const head of heads) {
    const known = await git(['merge-base', '--is-ancestor', head, 'refs/remotes/origin/main'], { cwd: boardDir })
    if (known.code !== 0 && known.code !== 1) return { error: `main could not be compared with ${head.slice(0, 8)}` }
    // Chat 1's third check (4): main's commits that the head lacks, newest first: a landing revert of this branch there, not reverted
    // itself, means main took the branch's earlier landing back (whether this head is on main or not).
    const after = await git(['log', '--format=%H%x09%s', `${head}..refs/remotes/origin/main`], { cwd: boardDir })
    if (after.code !== 0) return { error: 'main\'s log could not be read' }
    const revert = revertOf(after.out, item.branch)
    if (known.code === 0) return revert === null ? { landed: true, merged: head } : { landed: false, reverted: revert }
    reverted = reverted ?? revert
  }
  return reverted === null ? { landed: false } : { landed: false, reverted }
}

/**
 * The landing revert of `branch` that stands on main, from main's log (`<sha>\t<subject>` lines, newest first): the sha of the newest
 * "Revert the landing of <branch> (" (land.ps1 Invoke-Rollback's subject) unless a newer "Revert "Revert the landing of <branch> (" undid
 * it; null for none.
 */
export function revertOf(log, branch) {
  const undo = `Revert "Revert the landing of ${branch} (`
  const revert = `Revert the landing of ${branch} (`
  for (const line of String(log ?? '').split(/\r?\n/)) {
    const [sha, ...words] = line.split('\t')
    const subject = words.join('\t')
    if (subject.startsWith(undo)) return null
    if (subject.startsWith(revert)) return sha
  }
  return null
}

/**
 * Chat 1's go kept on the board (goliveGo.mjs): whether the go `go` (its head on the branch) covers `head`, the head the line would land:
 * the same head, or that head plus merges of main only: every commit between them that is not main's own is a merge with a parent on
 * origin/main, resolved by git alone (`git show --remerge-diff` names no file but DESIGN.md, whose sections every go-live appends, and
 * marks no conflict kept by hand). A new commit that is no such merge needs a new go; what git cannot tell holds the item.
 * Review 1 (2026-12-01): main is fetched first and its own commits are left out of the listing (`^refs/remotes/origin/main`): a range
 * `go..head` alone lists every commit of main the merge brought, and the first plain one refused every real merge. A modify/delete
 * conflict kept by hand names no file in `--name-only`, only a "remerge CONFLICT" line in the full output: both are read. Review 4: a
 * head whose own go was taken back after `go` was recorded (`gos`) is refused, also when `go` would cover it.
 * `{ covered: true }` or `{ covered: false, why }`.
 */
export async function goCoverage({ branch, head }, go, { git = gitCall, boardDir, gos = null }) {
  const want = String(head ?? '').toLowerCase()
  if (go === null || go === undefined || typeof go.head !== 'string') return { covered: false, why: waitsGoWords(want) }
  const cannot = what => ({ covered: false, why: `${waitsGoWords(want)}: git cannot tell whether the go on ${go.head.slice(0, 8)} covers it (${what})` })
  const same = (a, b) => a === b || (a.startsWith(b) && b.length >= 7) || (b.startsWith(a) && a.length >= 7)
  if (same(want, go.head) && !(gos !== null && takenBackAfter(gos, branch, go).some(back => same(want, back.head)))) return { covered: true }
  const fetchedMain = await git(['fetch', '-q', 'origin', 'main'], { cwd: boardDir })
  if (fetchedMain.code !== 0) return cannot('fetch of main failed')
  const fetched = await git(['fetch', '-q', 'origin', branch], { cwd: boardDir })
  if (fetched.code !== 0) return cannot(`fetch of ${branch} failed`)
  // Review 4: a go taken back after this one, at this head or one it holds: refused, whatever an older go would cover.
  for (const back of gos === null ? [] : takenBackAfter(gos, branch, go)) {
    if (same(want, back.head)) return { covered: false, why: `${goBackWords(back)}: ${waitsGoWords(want)}` }
    const holds = await git(['merge-base', '--is-ancestor', back.head, want], { cwd: boardDir })
    if (holds.code === 0) return { covered: false, why: `${goBackWords(back)}, and ${want.slice(0, 8)} holds that head: ${waitsGoWords(want)}` }
    if (holds.code !== 1) return cannot(`${want.slice(0, 8)} could not be compared with the go taken back on ${back.head.slice(0, 8)}`)
  }
  if (same(want, go.head)) return { covered: true }
  const holds = await git(['merge-base', '--is-ancestor', go.head, want], { cwd: boardDir })
  if (holds.code === 1) return { covered: false, why: `${waitsGoWords(want)}: it does not hold the head ${go.head.slice(0, 8)} the go names` }
  if (holds.code !== 0) return cannot('the heads could not be compared')
  const listed = await git(['rev-list', '--parents', `${go.head}..${want}`, '^refs/remotes/origin/main'], { cwd: boardDir })
  if (listed.code !== 0) return cannot('the commits since the go could not be listed')
  for (const line of listed.out.split(/\r?\n/).map(one => one.trim()).filter(Boolean)) {
    const [sha, ...parents] = line.split(/\s+/)
    if (parents.length < 2) return { covered: false, why: `${waitsGoWords(want)}: ${sha.slice(0, 8)} is a new commit after the go on ${go.head.slice(0, 8)}, not a merge of main` }
    const onMain = await Promise.all(parents.map(parent => git(['merge-base', '--is-ancestor', parent, 'refs/remotes/origin/main'], { cwd: boardDir })))
    if (onMain.some(one => one.code !== 0 && one.code !== 1)) return cannot(`the parents of ${sha.slice(0, 8)} could not be placed`)
    if (!onMain.some(one => one.code === 0)) return { covered: false, why: `${waitsGoWords(want)}: ${sha.slice(0, 8)} merges something other than main` }
    const shown = await git(['show', '--remerge-diff', '--format=', sha], { cwd: boardDir })
    if (shown.code !== 0) return cannot(`the merge ${sha.slice(0, 8)} could not be re-merged`)
    const byHand = byHandOf(shown.out)
    if (byHand.length > 0) return { covered: false, why: `${waitsGoWords(want)}: the merge ${sha.slice(0, 8)} was resolved by hand in ${byHand.join(', ')}` }
  }
  return { covered: true }
}

/**
 * What a merge's re-merge (`git show --remerge-diff --format=`) says was done by hand: the files whose diff it prints (DESIGN.md apart:
 * every go-live appends a section there), and a file of a conflict kept by hand without a diff of its own ("remerge CONFLICT ... in
 * <file>", a modify/delete kept, which `--name-only` never names). Names, in order, once each.
 */
export function byHandOf(output) {
  const files = []
  for (const line of String(output ?? '').split(/\r?\n/)) {
    const diff = /^diff --git a\/(.+?) b\//.exec(line)
    // "remerge CONFLICT (modify/delete): f deleted in ..." and "remerge CONFLICT (content): Merge conflict in f" (git 2.47).
    const conflict = /^remerge CONFLICT \([^)]*\): (?:Merge conflict in (\S+)|(\S+) )/.exec(line)
    const file = diff?.[1] ?? conflict?.[1] ?? conflict?.[2] ?? null
    if (file !== null && file !== 'DESIGN.md' && !files.includes(file)) files.push(file)
  }
  return files
}

/**
 * The runner. `pass()` makes one look and answers what it did: `{ did, step?, why? }` (`did`: 'none', 'landing', 'started', 'landed',
 * 'again', 'returned', 'gone', 'fault', 'stopped', 'error'). Seams: `git`, `runLand({ branch, by })` → pid, `readLandings()` → landings
 * lines (goliveLine.mjs `landingsOf`), `now()`, `paused()`, `level()`, `lockBusy()` (words of who lands, or null), `runs(pid)`,
 * `stepState(id)` (the step's state read fresh from its own file; null when it cannot be read), `apply(body)` (the work API as the
 * board), `readLog(path)` (a gate log's text, or null).
 */
export function goliveRunner({ dataDir, boardDir, sleepGapOf = null, git = gitCall, runLand = ({ branch, by }) => startLand({ boardDir, branch, by }), readLandings = async () => landingsOf(await readFile(join(dataDir, 'landings.jsonl'), 'utf8').catch(() => '')),
  now = Date.now, paused = async () => false, level = async () => 'full', lockBusy = () => null, lockPid = () => undefined, runs = pidRuns, stepState = async () => null, apply,
  readGos = async () => readGosFile(goFileOf(dataDir)), readLog = path => readFile(path, 'utf8').catch(() => null), tempRoot = tmpdir() }) {
  const file = lineFileOf(dataDir)
  let running = null
  const awake = lineAwake({ now, sleepGapOf })

  /**
   * The files that refused a go-live, and the log to open. Idea 2: its landing line has them when red files were run again (none, when
   * something else refused it after that); the gate log names every file that was ever red, also one that then passed or was excused.
   * Else those of the gate log; when it names none and the guard stage (F89) wrote its one "guards: N file(s) red" line, the guard
   * output beside it (`<gate log>.guards.log`) and that file's path (chat 1's core review).
   */
  const failingOf = async ({ line, gateLog }) => {
    if (Array.isArray(line?.failing)) return { failing: line.failing, gateLog: typeof gateLog === 'string' && gateLog !== '' ? gateLog : null }
    if (typeof gateLog !== 'string' || gateLog === '') return { failing: [], gateLog: null }
    const text = await readLog(gateLog)
    const named = typeof text === 'string' ? failingFiles(text) : []
    if (named.length > 0 || typeof text !== 'string' || !/^guards: \d+ file\(s\) red\b/m.test(text)) return { failing: named, gateLog }
    const guards = await readLog(`${gateLog}.guards.log`)
    const fromGuards = typeof guards === 'string' ? failingFiles(guards) : []
    return fromGuards.length > 0 ? { failing: fromGuards, gateLog: `${gateLog}.guards.log` } : { failing: [], gateLog }
  }
  /** The work API's answer means the step is no longer in the line (refused as not in line, or gone): its item may go. */
  const isLeft = done => done?.ok === true || ((done?.status === 409 || done?.status === 404) && /not in the go-live line|no such item/.test(String(done?.why ?? '')))
  /** Gives the step back (its own trouble); the faults in a row start again from none. */
  const giveBack = async (item, { why, gateLog = null, failing = [], settles = true }) => {
    const done = await apply({ action: 'line-returned', id: item.step, why, gateLog, failing })
    // The change's own trouble settles the faults in a row; a rollback (settles false) counts as one instead.
    if (isLeft(done)) await updateLine(file, line => (settles ? withSettled(withoutItem(line, item.step)) : withoutItem(line, item.step)))
    return { did: done?.ok === true ? 'returned' : 'error', step: item.step, why: done?.ok === true ? why : done?.why ?? 'line-returned was refused' }
  }
  /** A fault of the PC or the checkout: the item stays first and waits; the third in a row stops the line and Main is told. */
  const fault = async (item, why) => {
    const line = await updateLine(file, kept => withFault(kept, item.step, why, now()))
    if (line.stopped !== null && line.stopped !== undefined) {
      await apply({ action: 'line-stopped', why })
      return { did: 'stopped', step: item.step, why }
    }
    return { did: 'fault', step: item.step, why }
  }
  /**
   * Chat 1's third check (3): a rollback returns the step (its words, never its gate's failing files) and is a fault of the line too: it
   * counts toward the stop, with a note to Main. A failed rollback (main or a board may be broken) stops the line at once.
   */
  const rolledBack = async (item, result) => {
    const back = await giveBack(item, { why: result.why, gateLog: result.gateLog, failing: [], settles: false })
    const stopNow = result.stop === true
    const why = stopNow ? ROLLBACK_FAILED_WORDS : result.why
    // Counted and told once per landing: a give-back the store refused leaves the item for the next pass, marked with its start.
    let counts = false
    const line = await updateLine(file, kept => {
      const still = itemFor(kept, item.step)
      if (item.counted === item.startedAt || (still !== null && still.counted === item.startedAt)) return kept
      counts = true
      const next = withLineFault(kept, why, now(), stopNow, stopNow ? 'rollback-failed' : 'faults')
      return still === null ? next : withChange(next, item.step, { counted: item.startedAt })
    })
    const isStopped = line.stopped !== null && line.stopped !== undefined
    if (counts && isStopped) await apply({ action: 'line-stopped', why, text: stoppedWords(why, line.stopped.reason) })
    else if (counts) await apply({ action: 'line-stopped', why, text: `The go-live line rolled ${item.step} back (${result.why}); it went back to its builder. ${line.faults} fault(s) in a row now: the line stops at three.` })
    return { ...back, did: isStopped ? 'stopped' : back.did }
  }
  const landed = async (item, merged, at) => {
    const done = await apply({ action: 'line-landed', id: item.step, merged, at, result: item.result, whole: item.whole, inLineAt: item.at })
    if (isLeft(done)) await updateLine(file, line => withSettled(withoutItem(line, item.step)))
    return { did: done?.ok === true ? 'landed' : 'error', step: item.step, ...(done?.ok === true ? {} : { why: done?.why ?? 'line-landed was refused' }) }
  }

  const settle = async item => {
    const result = landingResult(item, await readLandings(), { now: now(), runs, lockPid: lockPid(), awakeMs: awake.awakeMs })
    if (result === null) {
      // Review 9: seen running again after a gap (a live lock looks old for up to a minute after a sleep): its gone mark goes.
      if (Number.isFinite(item.goneAt)) await updateLine(file, line => withChange(line, item.step, { goneAt: undefined }))
      return { did: 'landing', step: item.step }
    }
    if (result.kind === 'gone') {
      await updateLine(file, line => withChange(line, item.step, { goneAt: now() }))
      return { did: 'gone', step: item.step }
    }
    if (result.kind === 'again') {
      // Only the slot was busy: it stays first, waiting, and is tried at the next pass.
      await updateLine(file, line => withChange(line, item.step, { state: 'waiting', pid: undefined, startedAt: undefined, goneAt: undefined }))
      return { did: 'again', step: item.step, why: result.line.why }
    }
    if (result.kind === 'unchecked') return unchecked(item, result)
    if (result.kind === 'landed') return landed(item, result.line.after ?? item.head, result.line.at)
    if (result.rollback === true) return rolledBack(item, result)
    if (result.kind === 'returned') {
      const named = await failingOf(result)
      return giveBack(item, { why: result.why, gateLog: named.gateLog, failing: named.failing })
    }
    // A landing that ended with no line may have landed all the same: origin/main holds its head, kept.
    if (result.line === null) {
      const onMain = await landedOnMain(item, { git, boardDir })
      if (onMain.landed === true) return landed(item, onMain.merged, now())
    }
    return fault(item, result.why)
  }

  /**
   * could-not-check (chat 1, 2026-11-30, with one-check): the run reached its limit or stalled, so the change is not to blame. The first
   * time the item goes back, first in the line and waiting, with no fault counted; the second time it is held, its History says why,
   * and Main is told once with the files the check left open. The other items go on meanwhile.
   */
  const unchecked = async (item, result) => {
    const times = (item.unchecked ?? 0) + 1
    const open = result.open.length === 0 ? 'no open file named' : `open: ${result.open.join(', ')}`
    if (times === 1) {
      await updateLine(file, kept => withChange(kept, item.step, { state: 'waiting', pid: undefined, startedAt: undefined, goneAt: undefined, unchecked: 1 }))
      return { did: 'unchecked', step: item.step, why: `${result.why} (${open}): tried once more, first in the line` }
    }
    const why = `${result.why} twice (${open}): held; Main, tell chat 1`
    // The second could-not-check is a hold (the one rule: one of the three holds, no go changes it); the History says so, held written below.
    await apply({ action: 'line-said', id: item.step, why: `held in the go-live line (${why})` })
    if (item.uncheckedTold !== true) await apply({ action: 'line-stopped', why: result.why, text: `The go-live line could not check ${item.step} (${item.branch}) twice: ${result.why}; ${open}${result.gateLog ? ` (see ${result.gateLog})` : ''}. It is held; the other items go on. Tell chat 1; line-hold off lets it try again.` })
    await updateLine(file, kept => withChange(kept, item.step, { state: 'waiting', pid: undefined, startedAt: undefined, goneAt: undefined, held: true, unchecked: times, uncheckedTold: true }))
    return { did: 'unchecked-held', step: item.step, why }
  }

  /**
   * The one rule (part B's review, 2026-12-01): a go is no hold. `held` is a hold by Main, the person or a second could-not-check, and no
   * go changes it; `waitsGo`, `waitsGoSince` and `goWhy` only tell the status and review-held what to show, no decision reads them. ONE
   * function says whether an item may land now: waiting, not held, the line not stopped, its step in line by its own file, and a go
   * that stands for its branch (goliveGo.mjs `goFor`: the newest decision) covering the exact head that would land (`goCoverage`).
   * `{ ok: true, go }`, or `{ ok: false, why, go }` (`go` the standing go, or null).
   */
  const mayLand = async (item, line, head, gos) => {
    if (item === null || item === undefined) return { ok: false, why: 'the item left the line', go: null }
    if (item.state !== 'waiting') return { ok: false, why: `${item.step} is not waiting (${item.state})`, go: null }
    if (item.held) return { ok: false, why: `${item.step} is held`, go: null }
    if (line.stopped !== null && line.stopped !== undefined) return { ok: false, why: 'the line is stopped', go: null }
    const state = await stepState(item.step)
    if (state !== 'in line') return { ok: false, why: `${item.step} is not in line by its own file (${state ?? 'unreadable'})`, go: null }
    const go = goFor(gos, item.branch)
    if (go === null) return { ok: false, why: waitsGoWords(head), go: null }
    const cover = await goCoverage({ branch: item.branch, head }, go, { git, boardDir, gos })
    return cover.covered ? { ok: true, go } : { ok: false, why: cover.why, go }
  }

  /** The first item that may land now (`mayLand` on the head it would land from); a closed step's item goes. Null for none. */
  const pick = async (line, gos) => {
    for (const one of line.items) {
      if (one.state !== 'waiting' || one.held) continue
      const state = await stepState(one.step)
      if (CLOSED.includes(state)) {
        await updateLine(file, kept => withoutItem(kept, one.step))
        continue
      }
      const may = await mayLand(one, line, one.pushing ?? one.head, gos)
      if (may.ok) return one
    }
    return null
  }

  /**
   * What the status and review-held show of each waiting item's go (display alone, the one rule above): `waitsGo` with its since and
   * why while no go covers the head the item would land, none once one does (`goHead` names it); each change is one History line
   * (`line-said`, which changes no hold). A go taken back while the item lands is said once (`goBackTold`, cleared at every start): the
   * landing goes on, land.ps1 cannot be stopped halfway. Restart-safe: every fact is in the two files and the step.
   */
  const settleGos = async (line, gos) => {
    for (const one of line.items) {
      if (one.state === 'landing') {
        if (one.goBackTold === true) continue
        const back = typeof one.goHead === 'string' ? goAt(gos, one.branch, one.goHead) : null
        if (back === null || back.withdrawn === null) continue
        const done = await apply({ action: 'line-said', id: one.step, why: `${goBackWords(back)} while it lands: the landing goes on; Main, tell chat 1` })
        if (done?.ok === true) await updateLine(file, kept => withChange(kept, one.step, { goBackTold: true }))
        continue
      }
      if (one.state !== 'waiting') continue
      const head = one.pushing ?? one.head
      const go = goFor(gos, one.branch)
      const cover = go === null ? { covered: false, why: waitsGoWords(head) } : await goCoverage({ branch: one.branch, head }, go, { git, boardDir, gos })
      if (cover.covered) {
        if (one.waitsGo !== true && one.goHead === go.head) continue
        const done = await apply({ action: 'line-said', id: one.step, why: `${goWords(go, head)}: the line lands it` })
        if (done?.ok !== true) continue
        await updateLine(file, kept => withChange(kept, one.step, { waitsGo: undefined, waitsGoSince: undefined, goWhy: undefined, goHead: go.head }))
      } else {
        if (one.waitsGo === true && one.goWhy === cover.why) continue
        const done = await apply({ action: 'line-said', id: one.step, why: cover.why })
        if (done?.ok !== true) continue
        await updateLine(file, kept => withChange(kept, one.step, { waitsGo: true, waitsGoSince: one.waitsGo === true && Number.isFinite(one.waitsGoSince) ? one.waitsGoSince : now(), goWhy: cover.why, goHead: undefined }))
      }
    }
    return readLine(file)
  }

  /** The reads just before land.ps1, with no network after them (review 5): the item, the line, the step, the go, the pause, the mode and the lock. */
  const lastLook = async (step, head, go) => {
    const line = await readLine(file)
    const item = itemFor(line, step)
    const may = item === null ? { ok: false, why: `${step} left the line while it merged` } : item.held ? { ok: false, why: `${step} is held` } : item.state !== 'waiting' ? { ok: false, why: `${step} is ${item.state}` } : line.stopped !== null ? { ok: false, why: 'the line is stopped' } : null
    if (may !== null) return may
    if (await stepState(step) !== 'in line') return { ok: false, why: `${step} left the line while it merged` }
    const standing = goFor(await readGos(), item.branch)
    if (standing === null || standing.head !== go.head || standing.at !== go.at) return { ok: false, why: standing === null ? `${goBackWords({ ...go, withdrawn: { by: 'chat 1', at: now() } })}: ${waitsGoWords(head)}` : `chat 1's go changed to ${standing.head.slice(0, 8)} meanwhile: ${waitsGoWords(head)}`, hold: true }
    const hold = startHold({ stopped: line.stopped, paused: await paused(), level: await level(), lockBusy: lockBusy() })
    if (hold !== null) return { ok: false, why: `${hold} (after the merge: ${step} waits with its merged head ${String(head).slice(0, 8)})` }
    const ref = await git(['rev-parse', `refs/heads/${item.branch}`], { cwd: boardDir })
    if (ref.code !== 0 || ref.out.toLowerCase() !== String(head).toLowerCase()) return { ok: false, why: `the board's ${item.branch} is not at the merged head ${String(head).slice(0, 8)}: tried again at the next look` }
    return { ok: true, item }
  }

  const once = async () => {
    awake.read()
    const gos = await readGos()
    const line = await settleGos(await readLine(file), gos)
    const landing = landingOf(line)
    if (landing !== null) return settle(landing)
    const hold = startHold({ stopped: line.stopped, paused: await paused(), level: await level(), lockBusy: lockBusy() })
    if (hold !== null) return { did: 'none', why: hold }
    const next = await pick(line, gos)
    if (next === null) return { did: 'none', why: line.items.length === 0 ? 'the line is empty' : 'no item may land now' }
    // A fault's wait: the item stays first and the line waits for it.
    if (Number.isFinite(next.retryAt) && now() < next.retryAt) return { did: 'none', step: next.step, why: `${next.step} is tried again after its fault (${next.lastError ?? 'a fault'})` }
    // C: already on origin/main and kept (its line was lost, or it landed by hand): landed, before any merge or return.
    const onMain = await landedOnMain(next, { git, boardDir })
    if (typeof onMain.error === 'string') return fault(next, onMain.error)
    if (onMain.landed === true) return landed(next, onMain.merged, now())
    // Third check (4): main took this branch's earlier landing back: merging main would undo the change on its own branch. Never merged.
    if (typeof onMain.reverted === 'string') return giveBack(next, { why: `main reverted your earlier landing (${onMain.reverted.slice(0, 8)}): revert that revert on your branch first` })
    const merged = await mergeMain(next, { git, boardDir, tempRoot, onPush: head => updateLine(file, kept => withChange(kept, next.step, { pushing: head })) })
    if (merged.conflict === true) return giveBack(next, { why: merged.why })
    if (merged.ok !== true) return fault(next, merged.why)
    // Review 8: a head the runner pushed is kept as the item's own until it leaves the line; `pushing` is only the push under way.
    await updateLine(file, kept => withChange(kept, next.step, { pushing: undefined, pushed: [...new Set([...(itemFor(kept, next.step)?.pushed ?? []), merged.head])] }))
    // The one rule, on the merged head: the git work (goCoverage's fetches) comes FIRST (review 5); then the last look with no network.
    const go = goFor(gos, next.branch)
    const cover = go === null ? { covered: false, why: waitsGoWords(merged.head) } : await goCoverage({ branch: next.branch, head: merged.head }, go, { git, boardDir, gos })
    if (!cover.covered) {
      await apply({ action: 'line-said', id: next.step, why: cover.why })
      await updateLine(file, kept => withChange(kept, next.step, { waitsGo: true, waitsGoSince: now(), goWhy: cover.why, goHead: undefined }))
      return { did: 'none', step: next.step, why: `${next.step} waits: ${cover.why}` }
    }
    const last = await lastLook(next.step, merged.head, go)
    if (!last.ok) {
      if (last.hold === true) {
        await apply({ action: 'line-said', id: next.step, why: last.why })
        await updateLine(file, kept => withChange(kept, next.step, { waitsGo: true, waitsGoSince: now(), goWhy: last.why, goHead: undefined }))
      }
      return { did: 'none', step: next.step, why: last.why }
    }
    // The History names the go that covers the head that lands (its own head, or clean merges of main on it), once per start.
    await apply({ action: 'line-said', id: next.step, why: `${goWords(go, merged.head)}: the line lands it now` })
    const startedAt = now()
    const pid = await runLand({ branch: next.branch, by: lineBy(next) })
    await updateLine(file, kept => withChange(kept, next.step, { state: 'landing', head: merged.head, pid: Number.isInteger(pid) ? pid : null, startedAt, lastError: undefined, retryAt: undefined, goHead: go.head, goBackTold: undefined, waitsGo: undefined, waitsGoSince: undefined, goWhy: undefined }))
    return { did: 'started', step: next.step, pid }
  }

  return {
    file,
    /** Part B: the line's record of sleeps (data), for the state: the status and the watch rules show the go waits in awake time by it. */
    awake: awake.record,
    awakeMs: awake.awakeMs,
    /** One look; a look while one runs waits for it and answers its result. */
    pass() {
      if (running === null) running = once().finally(() => { running = null })
      return running
    },
  }
}

/** The CPU mode the runner goes by: the heavy-run queue's mode file (`level` full or low), else the board's own level. */
export async function modeLevel({ modeFile, fallback = () => 'full', read = path => readFile(path, 'utf8') }) {
  try {
    const level = JSON.parse(String(await read(modeFile)).replace(/^﻿/, ''))?.level
    if (level === 'full' || level === 'low') return level
  } catch {
    // no mode file (no core map): the board's own level
  }
  return fallback()
}

export { stoppedWords }
