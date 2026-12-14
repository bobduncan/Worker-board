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

import './gitEnv.mjs' // first (F125)
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { heavyRoot } from './heavyRoot.mjs'
import { runHere } from './spawnThread.mjs'
import { STALE_LOCK_MS, failingFiles, landingPidRuns, lockPidOf, pidRuns } from './landing.mjs'
import { absentAs, again } from './write.mjs'
import { isHolding, parsePause } from './work/pause.mjs'
import { isNoBranch } from './work/parked.mjs'
import { goAt, goBackWords, goFileOf, goFor, goWords, readGosStrict, takenBackAfter, waitsGoWords } from './work/goliveGo.mjs'
import { LINE_FILES, ROLLBACK_FAILED_WORDS, awakeMsOf, awakeRecordOf, clearsForNewHead, itemFor, landHeadOf, leftLineByHistory, shortWhy, lineBy, landingOf, landingResult, landingsOf, lineFileOf, parseLine, readLine as readLineOf, startHold, stoppedWords, updateLine as updateLineOf, withChange, withFault, withLineFault, withSettled, withoutItem } from './work/goliveLine.mjs'

/** How often the board looks at the line. */
export const LINE_EVERY_MS = 30_000

/**
 * The runner's `apply`: the work API as the board (`workAction`); after a change the board's kept reads are dropped (`reset`),
 * which waits for nothing. B1659: it sends no word and reads no state, so a read that hangs never holds the line: no answer of
 * the line's calls names a chat to wake (a step back with its round open gets the refine gate's word, src/refineGate.mjs). A
 * refused call drops nothing.
 */
export const lineApply = ({ workAction, reset }) => async body => {
  const done = await workAction(body, 'server')
  if (done.ok) reset()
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
    /** Part B's last check (2026-12-05, 2): whether the step's own History says it left the line after its last entry (`leftLineByHistory`); null when unreadable. */
    stepLeftLine: async id => {
      try {
        const file = await again(() => readItem(id)).catch(absentAs(null))
        loops.succeeded('golive-step')
        return file === null ? null : leftLineByHistory(file?.item?.sections?.get('History') ?? [])
      } catch (error) {
        loops.failed('golive-step', error)
        return null
      }
    },
    /** Review 10: the step's own Branch, read fresh, for a `work line` call that leaves `branch` out (the API's fallback); null when none. */
    stepBranch: async id => {
      try {
        const file = await again(() => readItem(id)).catch(absentAs(null))
        loops.succeeded('golive-step')
        const branch = file?.item?.head?.get('Branch') ?? null
        return isNoBranch(branch) ? null : String(branch).trim()
      } catch (error) {
        loops.failed('golive-step', error)
        return null
      }
    },
  }
}
const GIT_MS = 120_000
/** GONE_MS in words, for the look's answer. */
const GONE_WORDS = '20 minutes'
/** The states of a step that has left the line for good: its item goes. */
const CLOSED = ['done', 'dropped']
/**
 * The states of a step that left the line by its own file while its item is still in the line file: the line's write after the step's
 * move failed (a return or a landing whose `withoutItem` write threw: the driver's seeds 77 and 119, a write fault right after the
 * give-back), or the step was closed. The line's own moves are the only ones from 'in line' (api.mjs LINE_MOVES), so such an item is
 * nobody's: it goes at the next look, with no History line. A read from before the line ('in progress') keeps its item.
 */
const LEFT = ['refined', 'review', ...CLOSED]

/** The code of a git that did not run or was cut off (not started, killed, its time limit): one git itself never answers with. */
export const NO_ANSWER = -1
/**
 * git as the runner calls it: `{ code, out, err }`, never throwing; always hidden (no console window pops up). Part B's last check (6c): a
 * git that could not start or was ended by its limit answers NO_ANSWER with the reason in `err`, never a code git uses (1 is also
 * "not an ancestor"), so every reader counts it as no answer (`cannot`), never as a no. `run` (spawnThread.mjs `runHere`) for tests.
 * F156: on the board's one child runner, which answers at the child's 'close'. execFile with a time limit could call back with no error
 * and its output cut, when git ended with 0 just as the limit fired: a cut is `error` here ('timeout' even with code 0), never code 0.
 */
export async function gitCall(args, { cwd, timeout = GIT_MS, run = runHere } = {}) {
  const done = await run('git', ['--no-optional-locks', ...args], { cwd, timeoutMs: timeout, maxBuffer: 4 * 1024 * 1024 })
  const out = String(done.stdout ?? '').trim()
  const err = String(done.stderr ?? '').trim()
  if (done.error === null && Number.isInteger(done.code)) return { code: done.code, out, err }
  const why = done.error === 'timeout' ? `ended after ${timeout} ms` : done.error === 'maxBuffer' ? 'wrote more than 4 MB' : done.error ?? 'ended by a signal'
  return { code: NO_ANSWER, out, err: `git ${args[0] ?? ''} gave no answer (${why}): ${err}`.trim() }
}

/** The options land.ps1 is started with: its own process group (it outlives the board), no console window, no pipes held. */
export const LAND_SPAWN_OPTIONS = Object.freeze({ detached: true, windowsHide: true, stdio: 'ignore' })

/**
 * Starts `<board>/tools/land.ps1 <branch> -By "<by>" [-Head <sha>]` detached and hidden; its pid (null when it could not start). Part B's
 * last check, fault 2: the line passes the approved head, so land.ps1 lands exactly it and the main checkout's local branch decides
 * nothing (a builder's folder may move it meanwhile).
 */
export function startLand({ boardDir, branch, by, head, start = spawn }) {
  // The line starts land.ps1 only with the full head it lands (never without, never a short or empty one: land.ps1 would refuse an empty
  // -Head, and without -Head it would land the local branch, which the line never means).
  if (!/^[0-9a-f]{40}$/i.test(String(head ?? ''))) throw new Error(`the go-live line starts land.ps1 only with the full head it lands, not "${head}"`)
  const child = start('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(boardDir, 'tools', 'land.ps1'), branch, '-By', by, '-Head', String(head).toLowerCase()], { cwd: boardDir, ...LAND_SPAWN_OPTIONS })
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
/** The heads that may have landed for the item, lower case, once each: its head and every head the runner pushed (`pushed`): for landedOnMain alone. */
export const ownHeadsOf = item => [...new Set([item.head, item.pushing, ...(Array.isArray(item.pushed) ? item.pushed : [])].filter(one => typeof one === 'string' && one !== '').map(one => one.toLowerCase()))]

// S12: its worktree goes where the board's heavy temporary files go (src/heavyRoot.mjs).
export async function mergeMain(item, { git = gitCall, boardDir, tempRoot = heavyRoot(boardDir), id = () => randomBytes(4).toString('hex'), onPush = async () => {}, onPushed = async () => {} }) {
  // The merge is made in a worktree of the board's checkout on origin's head; the merged head is pushed to origin and handed to land.ps1.
  // The branch is looked at alone first, never in one fetch with main: a branch gone from origin fails nothing else.
  const listed = await git(['ls-remote', 'origin', `refs/heads/${item.branch}`], { cwd: boardDir })
  if (listed.code !== 0) return { ok: false, why: `origin could not be read: ${listed.err || listed.out || `code ${listed.code}`}` }
  const remote = (listed.out.split(/\s+/)[0] ?? '').toLowerCase()
  // Gone between the look's ls-remote and this one: a move during the look, looked at again (the look gives a branch back only when it is
  // missing in two looks in a row).
  if (remote === '') return { again: true, why: `${item.branch} is gone from origin since the look: looked at again`, files: [] }
  // The one fact (chat 1's small check): the item's head IS origin's head as the look read it; origin elsewhere now means a move during
  // the look: nothing is merged, the next look takes that head (`again`).
  const base = remote === item.head.toLowerCase() ? remote : null
  if (base === null) return { again: true, why: `${item.branch} moved on origin during the look (${remote.slice(0, 8)}, not ${item.head.slice(0, 8)}): looked at again`, files: [] }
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
      // Recorded right after the push (chat 1's small check): a head origin took is known even when the rest fails.
      await onPushed(head)
    }
    // Part B's last check, fault 2: the main checkout's local branch is never moved (a builder's folder may have it; an unpushed commit
    // there would drop off it): land.ps1 gets the merged head itself (-Head), and the local branch decides nothing.
    return { ok: true, head }
  } finally {
    await git(['worktree', 'remove', '--force', dir], { cwd: boardDir })
    await git(['worktree', 'prune'], { cwd: boardDir })
  }
}

/**
 * Chat 1's read of the one-fact head (2026-12-01), 2: a landing that runs without its pid on the item (the pid's write failed, or the board
 * stopped right after land.ps1 started) would be marked gone and count as a fault after 20 minutes while land.ps1 still waits for its
 * slot. land.ps1 holds data/landing.lock with its -By, which is this item's `lineBy`: a fresh lock (the age rule of `lockPidOf`) with that
 * by IS this landing, and its pid is the lock's. Null for no lock, a stale one, another chat's or one without a pid.
 */
export const lockPidFor = (item, holder, { staleMs = STALE_LOCK_MS } = {}) => (holder !== null && holder !== undefined && String(holder.by ?? '').trim() === lineBy(item) ? lockPidOf(holder, { staleMs }) : null)

/**
 * Chat 1's third look (C): whether origin/main already holds one of `heads` and kept it (part B's last check, fault 3: the item's current
 * head alone by default, also for a branch gone from origin (a merge the line pushed for it holds it); its pushed heads too for the
 * landing that just ran, whose line was lost): `{ landed: true, merged }` (merged: the head,
 * a commit of main since land.ps1 only fast-forwards), `{ landed: false }`, or `{ error }` (git did not answer). Kept means no landing
 * revert of this branch followed it on main: land.ps1 is the one way a board change goes live and the one that reverts a landing, always
 * with the subject "Revert the landing of <branch> (...)" (tools/land.ps1 Invoke-Rollback), so its subject after the head says it. Fetches
 * main itself (alone, never with the branch).
 */
export async function landedOnMain(item, { git = gitCall, boardDir, heads = [String(item.head ?? '').toLowerCase()].filter(one => one !== '') }) {
  const fetched = await git(['fetch', '-q', 'origin', 'main'], { cwd: boardDir })
  if (fetched.code !== 0) return { error: `fetch of main from origin failed: ${fetched.err || fetched.out || `code ${fetched.code}`}` }
  let reverted = null
  let fetchedBranch = false
  for (const head of heads) {
    let known = await git(['merge-base', '--is-ancestor', head, 'refs/remotes/origin/main'], { cwd: boardDir })
    if (known.code !== 0 && known.code !== 1 && !fetchedBranch) {
      // The one fact: the head is origin's, and the checkout may not hold it yet (a builder's push after the entry): the branch fetched
      // once, alone (never with main: a gone branch fails nothing else). A head still unknown after it is not on main (main was fetched).
      fetchedBranch = true
      if ((await git(['fetch', '-q', 'origin', item.branch], { cwd: boardDir })).code === 0) known = await git(['merge-base', '--is-ancestor', head, 'refs/remotes/origin/main'], { cwd: boardDir })
    }
    if (known.code === NO_ANSWER) return { error: `main could not be compared with ${head.slice(0, 8)}: ${known.err}` }
    if (known.code !== 0 && known.code !== 1) continue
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
export async function goCoverage({ branch, head }, go, { git = gitCall, boardDir, gos = null, fetchMain = true, fetchBranch = true }) {
  const want = String(head ?? '').toLowerCase()
  if (go === null || go === undefined || typeof go.head !== 'string') return { covered: false, why: waitsGoWords(want) }
  // `cannot`: git gave no answer (chat 1's read, 3): the caller shows nothing new and tries again at its next look.
  const cannot = what => ({ covered: false, cannot: true, why: shortWhy(`${waitsGoWords(want)}: git cannot tell whether the go on ${go.head.slice(0, 8)} covers it (${what})`) })
  const no = why => ({ covered: false, why: shortWhy(why) })
  const same = (a, b) => a === b || (a.startsWith(b) && b.length >= 7) || (b.startsWith(a) && a.length >= 7)
  if (same(want, go.head) && !(gos !== null && takenBackAfter(gos, branch, go).some(back => same(want, back.head)))) return { covered: true }
  // Chat 1's read, 4: the look fetches main once for every item (`fetchMain` false then), and a head the checkout holds needs no fetch of its branch.
  if (fetchMain) {
    const fetchedMain = await git(['fetch', '-q', 'origin', 'main'], { cwd: boardDir })
    if (fetchedMain.code !== 0) return cannot('fetch of main failed')
  }
  // `known`: 0 the checkout holds the commit, 1 it does not, NO_ANSWER git did not answer (6c: a cannot, never a no).
  const known = async sha => { const seen = await git(['cat-file', '-e', `${sha}^{commit}`], { cwd: boardDir }); return seen.code === NO_ANSWER ? NO_ANSWER : seen.code === 0 ? 0 : 1 }
  // The branch is fetched once when the head to land, the go's head or a head taken back is missing here (chat 1's small check, 3); a head
  // still unknown after that is a real answer: it needs a new go.
  let fetchedBranch = !fetchBranch
  const have = async (sha, what) => {
    let seen = await known(sha)
    if (seen === NO_ANSWER) return cannot(`${what} ${sha.slice(0, 8)} could not be looked up`)
    if (seen === 0) return null
    if (!fetchedBranch) {
      fetchedBranch = true
      const fetched = await git(['fetch', '-q', 'origin', branch], { cwd: boardDir })
      if (fetched.code !== 0) return cannot(`fetch of ${branch} failed`)
      seen = await known(sha)
      if (seen === NO_ANSWER) return cannot(`${what} ${sha.slice(0, 8)} could not be looked up`)
      if (seen === 0) return null
    }
    return no(`${waitsGoWords(want)}: ${what} ${sha.slice(0, 8)} is not in the board's checkout: it needs a new go`)
  }
  const missing = (await have(want, 'the head')) ?? (await have(go.head, "the go's head"))
  if (missing !== null) return missing
  // Review 4: a go taken back after this one, at this head or one it holds: refused, whatever an older go would cover.
  for (const back of gos === null ? [] : takenBackAfter(gos, branch, go)) {
    if (same(want, back.head)) return no(`${goBackWords(back)}: ${waitsGoWords(want)}`)
    const there = await have(back.head, 'the head taken back')
    if (there !== null) return there
    const holds = await git(['merge-base', '--is-ancestor', back.head, want], { cwd: boardDir })
    if (holds.code === 0) return no(`${goBackWords(back)}, and ${want.slice(0, 8)} holds that head: ${waitsGoWords(want)}`)
    if (holds.code !== 1) return cannot(`${want.slice(0, 8)} could not be compared with the go taken back on ${back.head.slice(0, 8)}`)
  }
  if (same(want, go.head)) return { covered: true }
  const holds = await git(['merge-base', '--is-ancestor', go.head, want], { cwd: boardDir })
  if (holds.code === 1) return no(`${waitsGoWords(want)}: it does not hold the head ${go.head.slice(0, 8)} the go names`)
  if (holds.code !== 0) return cannot('the heads could not be compared')
  const listed = await git(['rev-list', '--parents', `${go.head}..${want}`, '^refs/remotes/origin/main'], { cwd: boardDir })
  if (listed.code !== 0) return cannot('the commits since the go could not be listed')
  for (const line of listed.out.split(/\r?\n/).map(one => one.trim()).filter(Boolean)) {
    const [sha, ...parents] = line.split(/\s+/)
    if (parents.length < 2) return no(`${waitsGoWords(want)}: ${sha.slice(0, 8)} is a new commit after the go on ${go.head.slice(0, 8)}, not a merge of main`)
    // Chat 1's small check, 4: a merge of main has exactly two parents; git shows no re-merge for an octopus merge.
    if (parents.length !== 2) return no(`${waitsGoWords(want)}: ${sha.slice(0, 8)} has ${parents.length} parents, not a merge of main alone`)
    const onMain = await Promise.all(parents.map(parent => git(['merge-base', '--is-ancestor', parent, 'refs/remotes/origin/main'], { cwd: boardDir })))
    if (onMain.some(one => one.code !== 0 && one.code !== 1)) return cannot(`the parents of ${sha.slice(0, 8)} could not be placed`)
    if (!onMain.some(one => one.code === 0)) return no(`${waitsGoWords(want)}: ${sha.slice(0, 8)} merges something other than main`)
    const status = await git(['show', '--remerge-diff', '--name-status', '-z', '--no-renames', '--format=', sha], { cwd: boardDir })
    if (status.code !== 0) return cannot(`the merge ${sha.slice(0, 8)} could not be re-merged`)
    const full = await git(['show', '--remerge-diff', '--format=', sha], { cwd: boardDir })
    if (full.code !== 0) return cannot(`the merge ${sha.slice(0, 8)} could not be re-merged`)
    const byHand = byHandOf({ status: status.out, full: full.out })
    if (byHand.length > 0) return no(`${waitsGoWords(want)}: the merge ${sha.slice(0, 8)} was resolved by hand in ${fewOf(byHand)}`)
  }
  return { covered: true }
}

/** The first three names, then "and N more" (the reason stays short and in one form). */
export const fewOf = names => (names.length <= 3 ? names.join(', ') : `${names.slice(0, 3).join(', ')} and ${names.length - 3} more`)

/**
 * What a merge's re-merge says was done by hand (chat 1's small check, 4: refused unless known to be clean). `status`: the output of
 * `git show --remerge-diff --name-status -z --no-renames --format=` (status, NUL, path, NUL, ...: names never quoted); only a plain
 * change (M) of DESIGN.md itself is clean (every go-live appends a section there). `full`: the plain re-merge output; any "remerge"
 * line (a conflict kept by hand, "remerge CONFLICT ...") or any warning (an octopus merge: "diff: warning: Skipping remerge-diff ...",
 * or anything git could not show) counts as done by hand. Names, in order, once each; a line without a name is named by its words.
 */
export function byHandOf({ status = '', full = '' } = {}) {
  const files = []
  const add = name => { if (!files.includes(name)) files.push(name) }
  const parts = String(status ?? '').split('\0').filter(one => one !== '')
  for (let at = 0; at + 1 < parts.length; at += 2) {
    const [kind, path] = [parts[at], parts[at + 1]]
    if (!(kind === 'M' && path === 'DESIGN.md')) add(path)
  }
  if (parts.length % 2 === 1) add(`an unreadable entry (${parts[parts.length - 1].slice(0, 40)})`)
  for (const line of String(full ?? '').split(/\r?\n/)) {
    // Part B's last check (6d): file content (the lines of a hunk: '+', '-', ' ', and the hunk's own lines) is never read; only git's own
    // lines count: a re-merge conflict, any other remerge line, and a warning git prints (e.g. "diff: warning: Skipping remerge-diff ...").
    if (/^[+\- @]/.test(line) || /^(?:diff |index |--- |\+\+\+ |similarity |rename |new file|deleted file|old mode|new mode|Binary files)/.test(line)) continue
    const conflict = /^remerge CONFLICT \([^)]*\): (?:Merge conflict in (\S+)|(\S+) )/.exec(line)
    if (conflict !== null) add(conflict[1] ?? conflict[2])
    else if (/^remerge /.test(line) || /^(?:[a-z-]+: )*warning:/i.test(line)) add(line.trim().slice(0, 80))
  }
  return files
}

/**
 * The runner. `pass()` makes one look and answers what it did: `{ did, step?, why? }` (`did`: 'none', 'landing', 'started', 'landed',
 * 'again', 'returned', 'gone', 'fault', 'stopped', 'error'). Seams: `git`, `runLand({ branch, by })` → pid, `readLandings()` → landings
 * lines (goliveLine.mjs `landingsOf`), `now()`, `paused()`, `level()`, `lockBusy()` (words of who lands, or null), `runs(pid)`,
 * `stepState(id)` (the step's state read fresh from its own file; null when it cannot be read), `apply(body)` (the work API as the
 * board), `readLog(path)` (a gate log's text, or null), `lockHolder()` (data/landing.lock as landing.mjs `lockHolder` reads it, or
 * null), `warn(step, why)` (a step git gave no coverage answer for CANNOT_LOOKS looks in a row, at every look from then; `warn(null)`
 * once every step has an answer again), `lineFs` (the line file's writes).
 */
export function goliveRunner({ dataDir, boardDir, gaps = () => [], git = gitCall, runLand = ({ branch, by, head }) => startLand({ boardDir, branch, by, head }), readLandings = async () => landingsOf(await readFile(join(dataDir, 'landings.jsonl'), 'utf8').catch(() => '')),
  now = Date.now, paused = async () => false, level = async () => 'full', lockBusy = () => null, lockHolder = () => null, lockPid = () => lockPidOf(lockHolder()), runs = pidRuns, stepState = async () => null, stepLeftLine = async () => null, lineOn = async () => true, apply,
  readGos = async () => readGosStrict(goFileOf(dataDir)), readLog = path => readFile(path, 'utf8').catch(() => null), tempRoot = heavyRoot(boardDir), warn = () => {}, lineFs = LINE_FILES }) {
  const file = lineFileOf(dataDir)
  // Chat 1's small check, 2: every read and write of the line goes through one seam (`lineFs`), so a failed one at each point is tested.
  const updateLine = (path, change) => updateLineOf(path, change, lineFs)
  const readLine = path => readLineOf(path, lineFs)
  let running = null
  // Review 6: the awake clock from the board's off stretches (`gaps`, server.mjs: afterSleep.mjs gapsNow), the same record the state shows.
  const awake = { record: () => awakeRecordOf(gaps()), awakeMs: (since, at) => awakeMsOf(awakeRecordOf(gaps()))(since, at) }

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
  /** The work API refused the call because the step is no longer in the line (not in line, or gone): its item is nobody's. */
  const leftWords = done => (done?.status === 409 || done?.status === 404) && /not in the go-live line|no such item/.test(String(done?.why ?? ''))
  /** The work API's answer means the step is no longer in the line (done, refused as not in line, or gone): its item may go. */
  const isLeft = done => done?.ok === true || leftWords(done)
  /**
   * Part B's last check (2026-12-05, 2): the line's own History line on a step (`line-said`); a step the API says is not in line any more
   * has a leftover item (the line's write after its move failed), which goes at once with nothing said. The API's answer.
   */
  const say = async (item, why) => {
    const done = await apply({ action: 'line-said', id: item.step, why })
    if (leftWords(done)) await updateLine(file, kept => withoutItem(kept, item.step)).catch(() => {})
    return done
  }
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
  /**
   * The landing is recorded on the step (`line-landed`: in line → review, the report's done-path; a step dropped or closed while it landed
   * gets its Went live line and Main a note, part B's last check 2026-12-05, 4). A step that left the line otherwise (in review already:
   * the landing recorded once, whose line write failed) has a leftover item, which goes with nothing said (`left`).
   */
  const landed = async (item, merged, at) => {
    const done = await apply({ action: 'line-landed', id: item.step, merged, at, result: item.result, whole: item.whole, inLineAt: item.at })
    if (isLeft(done)) await updateLine(file, line => withSettled(withoutItem(line, item.step)))
    if (done?.ok === true) return { did: 'landed', step: item.step }
    return leftWords(done) ? { did: 'left', step: item.step, why: `${done.why}: its item went` } : { did: 'error', step: item.step, why: done?.why ?? 'line-landed was refused' }
  }

  /** Main asked this landing item out (api.mjs lineOut; part B's last check 2026-12-05, 1). */
  const asked = item => item.outAsked !== null && typeof item.outAsked === 'object'
  /**
   * Whether the item's land.ps1 may still run, for an ask without a line: a fresh lock carrying its -By always; its pid running too, but ONLY
   * within the 20 minutes of the gone mark (`pidCounts`): a slow branch sweep holds no lock for minutes and then lands (the finding's form
   * a), while a pid another program got after a restart runs for ever: at the 20-minute answer the pid alone is no proof (as landingResult
   * judges a landing without a lock past the grace) and the ask is settled, as the plain 20-minute rule would have ended the landing.
   */
  // F170, review P2: the pid by the board's one rule (landing.mjs landingPidRuns: the lock's start time when the lock names this pid).
  const stillRuns = (item, { pidCounts = true } = {}) => {
    const holder = lockHolder()
    return (pidCounts && Number.isInteger(item.pid) && landingPidRuns(item.pid, holder, { runs })) || lockPidFor(item, holder) !== null
  }
  /**
   * The ask settled: a head of the item on main is recorded as landed; else the step goes back as taken out. Origin unreadable: at the next
   * look, counted through `cannotLooks` like every other look without an answer (chat 1's round 3: a fetch of main that keeps failing
   * would otherwise leave the asked item 'landing' for good with no loop error).
   */
  const settleAsk = async item => {
    const onMain = await landedOnMain(item, { git, boardDir, heads: ownHeadsOf(item) })
    if (typeof onMain.error === 'string') {
      cannotLooks += 1
      const why = `${onMain.error}: ${item.step}, asked out, is settled at the next look`
      return cannotLooks >= CANNOT_LOOKS ? { did: 'error', step: item.step, why: `${why} (no answer for several looks in a row)` } : { did: 'none', step: item.step, why }
    }
    cannotLooks = 0
    if (onMain.landed === true) return landed(item, onMain.merged, now())
    return giveBack(item, { why: `taken out of the line by ${item.outAsked?.by ?? 'Main'}` })
  }

  const settle = async item => {
    // F170, review P2: the item's pid by the board's one rule: the lock's start time when the lock names this pid (landing.mjs landingPidRuns).
    const holderNow = lockHolder()
    const result = landingResult(item, await readLandings(), { now: now(), runs: pid => landingPidRuns(pid, holderNow, { runs }), lockPid: lockPid(), awakeMs: awake.awakeMs })
    // Chat 1's small check, 2, and its read of the one-fact head, 2: a landing without its pid (the pid's write failed, or the board stopped
    // right after land.ps1 started) is found by the lock's -By (`lockPidFor`): asked at EVERY look while it has no pid, also while its gone
    // mark stands (land.ps1 takes its lock only after its branch sweep; part B's last check, fault 1). Found: the pid is written and the
    // mark cleared together. Its own line, or the 20-minute rule, ends it.
    if ((result === null || result.kind === 'gone') && item.pid === null) {
      const pid = lockPidFor(item, lockHolder())
      if (pid !== null) {
        await updateLine(file, line => withChange(line, item.step, { pid, goneAt: undefined })).catch(() => {})
        return { did: 'landing', step: item.step }
      }
    }
    if (result?.kind === 'running') {
      // Review 9: seen running again after a gap (a live lock looks old for up to a minute after a sleep): its gone mark goes. Fault 1: ONLY
      // 'running' clears it; 'gone and marked, the 20 minutes not over' (null) changes nothing, so the 20-minute rule can fire.
      if (Number.isFinite(item.goneAt)) await updateLine(file, line => withChange(line, item.step, { goneAt: undefined }))
      return { did: 'landing', step: item.step }
    }
    // Part B's last check (2026-12-05, 1, and its short check): Main asked the gone landing out (api.mjs lineOut `outAsked`). The ask is
    // settled on EVERY result but landed and returned (those end the item anyway): a slot-busy, own-merge, pc-fault or could-not-check
    // line, no line at all, and the 20-minute answer, so the item never goes back to 'waiting' with the ask lost (itemOf keeps it on a
    // landing item alone) and relands on the old go. Without a line, nothing is taken out while land.ps1 may still run, judged as
    // landingResult judges it: its pid runs AND holds the lock (or is within the start grace), or a fresh lock carries its -By; 'gone'
    // alone means no lock by its pid after the grace, and land.ps1 takes its lock only after network calls of up to 300 s each. Then: a
    // head on main (its own, or one the line pushed for it) is landed, never returned; else the step goes back at once as taken out.
    if (asked(item) && result?.kind !== 'landed' && result?.kind !== 'returned' && result?.rollback !== true) {
      const noLine = result === null || result.kind === 'gone' || result.line === null
      const twentyMinutes = result?.kind === 'fault' && result.line === null
      if (noLine && stillRuns(item, { pidCounts: !twentyMinutes })) {
        if (result?.kind === 'gone' && !Number.isFinite(item.goneAt)) await updateLine(file, line => withChange(line, item.step, { goneAt: now() }))
        return { did: 'gone', step: item.step, why: `${item.step}'s land.ps1 still runs (no lock yet): nothing is taken out until it ends` }
      }
      return settleAsk(item)
    }
    if (result === null) return { did: 'gone', step: item.step, why: `${item.step}'s land.ps1 is gone; a fault after ${GONE_WORDS} without its line` }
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
    if (result.kind === 'landed') return afterLanding(item, result.line.after ?? item.head, result.line.at)
    if (result.rollback === true) return rolledBack(item, result)
    if (result.kind === 'returned') {
      const named = await failingOf(result)
      return giveBack(item, { why: result.why, gateLog: named.gateLog, failing: named.failing })
    }
    // A landing that ended with no line may have landed all the same: origin/main holds its head (or a head the line pushed for it), kept.
    if (result.line === null) {
      const onMain = await landedOnMain(item, { git, boardDir, heads: ownHeadsOf(item) })
      if (onMain.landed === true) return afterLanding(item, onMain.merged, now())
    }
    return fault(item, result.why)
  }

  /**
   * Part B's last check, fault 3: a landing ended as landed. Before anything is recorded, origin's head for the branch is read once (main in
   * the same answer): gone, or already on main: landed, as always. Another head there (a fix pushed while the earlier head landed): the
   * item stays in the line with that head and waits for a go on it; one History line says which head went live and which comes next. No
   * good answer: nothing is recorded, the item stays 'landing' (nothing else starts meanwhile) and the next look asks again; a loop error
   * after CANNOT_LOOKS.
   */
  const afterLanding = async (item, merged, at) => {
    // Part B's last check (2026-12-05, 2): the step's own state first: one not in line any more (in review from this very landing, whose
    // line write failed; dropped or closed meanwhile) is recorded the landed() way, never told that it stays in the line. A state that could
    // not be read (null) decides nothing: origin is read first, as before (the short check, 4).
    // Part B's last check (2026-12-05, 5, and its short check): the looks without an answer start from none again only on a path that
    // RECORDS something (the state path, landed, or the next head), never before a landedOnMain that may still fail: a fetch of main that
    // keeps failing after a builder's push still comes to the loop error after CANNOT_LOOKS looks, instead of a silent stall.
    const record = () => { cannotLooks = 0 }
    const state = await stepState(item.step)
    if (state !== null && state !== 'in line') { record(); return landed(item, merged, at) }
    const origin = await originHeads({ items: [{ ...item, state: 'waiting' }] })
    const cannot = why => {
      cannotLooks += 1
      return cannotLooks >= CANNOT_LOOKS ? { did: 'error', step: item.step, why: `${why}: the landing of ${item.branch} (${String(merged).slice(0, 8)}) is not recorded yet, for several looks in a row` } : { did: 'none', step: item.step, why: `${why}: the landing of ${item.branch} is recorded at the next look` }
    }
    if (typeof origin.error === 'string') return cannot(origin.error)
    const head = origin.heads.get(item.branch)
    if (head === undefined || head === String(merged).toLowerCase()) { record(); return landed(item, merged, at) }
    const onMain = await landedOnMain(item, { git, boardDir, heads: [head] })
    if (typeof onMain.error === 'string') return cannot(onMain.error)
    record()
    if (onMain.landed === true) return landed(item, merged, at)
    // The short check, 1: Main asked this landing out, so nothing of it stays in the line: what went live (`merged`) is recorded as landed,
    // and the builder's newer head is theirs, out of the line.
    if (asked(item)) return landed(item, merged, at)
    const why = `${String(merged).slice(0, 8)} went live; origin has ${item.branch} at ${head.slice(0, 8)} now: it stays in the line and ${waitsGoWords(head)}`
    const said = await say(item, why)
    if (said?.ok !== true) return { did: leftWords(said) ? 'left' : 'none', step: item.step, why: `${item.step}: ${said?.why ?? 'line-said was refused'}${leftWords(said) ? ': its item went' : ': tried again at the next look'}` }
    await updateLine(file, kept => withSettled(withChange(kept, item.step, clearsForNewHead({ state: 'waiting', head, waitsGo: true, waitsGoSince: now(), goWhy: waitsGoWords(head) }))))
    return { did: 'next', step: item.step, why }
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
   * that stands for its branch (goliveGo.mjs `goFor`: the newest decision) covering the head it lands: the head origin has (the one
   * fact, `originHeads`, written on the item as `head`). `{ ok: true, go }`, or `{ ok: false, why, go, cannot? }`.
   * `coverage(item, head, go)` is the look's own (fetched once, remembered: chat 1's read, 4).
   */
  const mayLand = async (item, line, gos, coverage) => {
    if (item === null || item === undefined) return { ok: false, why: 'the item left the line', go: null }
    if (item.state !== 'waiting') return { ok: false, why: `${item.step} is not waiting (${item.state})`, go: null }
    if (item.held) return { ok: false, why: `${item.step} is held`, go: null }
    if (line.stopped !== null && line.stopped !== undefined) return { ok: false, why: 'the line is stopped', go: null }
    // Chat 1's read of the one-fact head, 1: missing from origin's answer at this look: looked at again, never merged or given back now.
    if (item.goneOrigin === true) return { ok: false, why: `${item.branch} was missing from origin's answer: looked at again`, go: null }
    const state = await stepState(item.step)
    if (state !== 'in line') return { ok: false, why: `${item.step} is not in line by its own file (${state ?? 'unreadable'})`, go: null }
    const go = goFor(gos, item.branch)
    if (go === null) return { ok: false, why: waitsGoWords(item.head), go: null }
    const cover = await coverage(item, item.head, go)
    return cover.covered ? { ok: true, go } : { ok: false, why: cover.why, go, cannot: cover.cannot === true }
  }

  /**
   * The one fact (chat 1's small check): the head an item lands is the head ORIGIN has for its branch, read once per look for every
   * waiting item in one ls-remote. `{ heads: Map branch -> head }` (a branch origin does not have is absent), or `{ error }` when origin
   * could not be read: then nothing changes and nothing starts.
   */
  const originHeads = async line => {
    const branches = [...new Set(line.items.filter(one => one.state === 'waiting').map(one => one.branch))]
    if (branches.length === 0) return { heads: new Map() }
    // Chat 1's read of the one-fact head, 1: main is asked in the same call. ls-remote can end with code 0 and list nothing (a wrong or
    // half answer); then every waiting branch would look gone. An answer without main is no answer: origin counts as unreadable.
    const listed = await git(['ls-remote', 'origin', 'refs/heads/main', ...branches.map(one => `refs/heads/${one}`)], { cwd: boardDir })
    if (listed.code !== 0) return { error: `origin could not be read: ${listed.err || listed.out || `code ${listed.code}`}` }
    const heads = new Map()
    for (const row of listed.out.split(/\r?\n/)) {
      const [sha, ref] = row.trim().split(/\s+/)
      if (typeof ref === 'string' && ref.startsWith('refs/heads/') && /^[0-9a-f]{40}$/i.test(sha ?? '')) heads.set(ref.slice('refs/heads/'.length), sha.toLowerCase())
    }
    if (!heads.has('main')) return { error: `origin's answer named no main (${listed.out.trim() === '' ? 'nothing listed' : 'a half answer'}): not read` }
    return { heads }
  }

  /**
   * Every waiting item takes origin's head: the runner's own merge, a push whose answer was lost and a builder's new commit are all the same
   * case (one History line says so); the go must then cover exactly that head. A branch gone from origin still goes back: gone in TWO looks
   * in a row (chat 1's read of the one-fact head, 1), and never while the line is stopped or paused or the item is held; one whose head
   * went live is landed all the same. A fault's wait (`retryAt`) is cleared for a builder's commit, kept for the line's own merge (its
   * read, 3: a push whose answer is lost at every look while main moves would otherwise be a retry every 30 seconds). The line read again.
   */
  const takeOriginHeads = async (line, heads) => {
    for (const one of line.items) {
      if (one.state !== 'waiting') continue
      const head = heads.get(one.branch)
      if (head === undefined) {
        // Third look C: a branch gone from origin because its head went live (land.ps1 removes the branch) is landed, never given back.
        // One event per look: what became of it is the look's answer.
        const onMain = await landedOnMain(one, { git, boardDir })
        if (onMain.landed === true) return { did: await landed(one, onMain.merged, now()) }
        if (typeof onMain.error === 'string') continue
        if (one.held || (line.stopped !== null && line.stopped !== undefined) || await paused()) continue
        if (one.goneOrigin !== true) {
          await updateLine(file, kept => withChange(kept, one.step, { goneOrigin: true }))
          continue
        }
        return { did: await giveBack(one, { why: `${one.branch} is gone from origin (two looks in a row)` }) }
      }
      if (one.goneOrigin === true) await updateLine(file, kept => withChange(kept, one.step, { goneOrigin: undefined }))
      if (head === one.head.toLowerCase()) continue
      const own = ownHeadsOf(one).includes(head)
      const done = await say(one, `takes the head origin has for ${one.branch} now: ${head.slice(0, 8)} (was ${one.head.slice(0, 8)}${own ? '; the line\'s own merge, whose answer was lost' : ''}); a go for that head lands it`)
      if (done?.ok !== true) continue
      // Fault 4: a builder's head clears the one shared list (nothing of the old head decides: its pushed heads, go, wait, fault, could-not-check
      // marks); the line's own merge is the same change: it keeps the fault and could-not-check marks, and clears only the go's fields.
      cannots.delete(one.step)
      await updateLine(file, kept => withChange(kept, one.step, own ? { head, pushing: undefined, goHead: undefined, goWhy: undefined, waitsGo: undefined, waitsGoSince: undefined, goBackTold: undefined } : clearsForNewHead({ head })))
    }
    return { line: await readLine(file) }
  }

  /**
   * Chat 1's read of the fixes, 3 and 4: the look's coverage answers. Main is fetched ONCE per look, before the first question; a head the
   * checkout holds needs no fetch of its branch; and an answer is remembered by what it was about (the branch, the head, the go and
   * origin/main's head), so an item nothing changed for asks git nothing at the next look. An answer git could not give (`cannot`) is not
   * kept: the last real answer stands and nothing shown changes. Counted per step (chat 1's small check, 3): a step without an answer for
   * CANNOT_LOOKS looks in a row is shown as a failure with its id and git's words (`warn`), and the others go on; only a failed fetch of
   * main, or origin unreadable, concerns the whole line.
   */
  const answers = new Map()
  const cannots = new Map()
  let cannotLooks = 0
  const lookCoverage = async gos => {
    let mainHead = null
    let mainFetched = false
    let mainFailed = false
    const fetchMainOnce = async () => {
      if (mainFetched) return mainHead !== null
      mainFetched = true
      const fetched = await git(['fetch', '-q', 'origin', 'main'], { cwd: boardDir })
      if (fetched.code !== 0) { mainFailed = true; return false }
      const read = await git(['rev-parse', 'refs/remotes/origin/main'], { cwd: boardDir })
      mainHead = read.code === 0 && /^[0-9a-f]{40}$/i.test(read.out) ? read.out.toLowerCase() : null
      if (mainHead === null) mainFailed = true
      return mainHead !== null
    }
    const coverage = async (item, head, go) => {
      const want = String(head ?? '').toLowerCase()
      const same = want === go.head || (want.startsWith(go.head) && go.head.length >= 7)
      // The very head, nothing taken back after: no git at all.
      if (same && takenBackAfter(gos, item.branch, go).length === 0) return { covered: true }
      if (!(await fetchMainOnce())) return { covered: false, cannot: true, why: shortWhy(`${waitsGoWords(want)}: git cannot tell whether the go on ${go.head.slice(0, 8)} covers it (fetch of main failed)`) }
      const key = [item.branch, want, go.head, go.at, mainHead, ...takenBackAfter(gos, item.branch, go).map(one => `${one.head}@${one.withdrawn?.at}`)].join('|')
      const kept = answers.get(item.step)
      if (kept !== undefined && kept.key === key) return kept.answer
      const answer = await goCoverage({ branch: item.branch, head: want }, go, { git, boardDir, gos, fetchMain: false })
      if (answer.cannot !== true) answers.set(item.step, { key, answer })
      return answer
    }
    coverage.mainFailed = () => mainFailed
    return coverage
  }
  const CANNOT_LOOKS = 4

  /**
   * The first item that may land now (`mayLand`); the item of a step that left the line by its own file goes: its state says so (`LEFT`), or
   * its History does (`stepLeftLine`: its newest move out of 'in line' is after its entry, so a returned step the hand-out moved on already,
   * queued, taken or in progress again, is no exception; part B's last check 2026-12-05, 2). Null for none.
   */
  const pick = async (line, gos, coverage) => {
    for (const one of line.items) {
      const state = await stepState(one.step)
      if (LEFT.includes(state) || (await stepLeftLine(one.step)) === true) {
        await updateLine(file, kept => withoutItem(kept, one.step))
        continue
      }
      if (one.state !== 'waiting' || one.held) continue
      const may = await mayLand(one, line, gos, coverage)
      if (may.ok) return one
    }
    return null
  }

  /**
   * What the status and review-held show of each waiting item's go (display alone, the one rule above): `waitsGo` with its since and
   * why while no go covers the head it lands, none once one does (`goHead` names it); each change is one History line (`line-said`,
   * which changes no hold). An answer git could not give changes nothing (counted per step, held items left out). The reason is kept and
   * compared in one form (`shortWhy`). Restart-safe: every fact is in the two files and the step. `{ line, cannot }`.
   */
  const settleGos = async (line, gos, coverage) => {
    // 6a: a step that left the line, is held or is not waiting has no count: its warning clears, and it hides no other step's all-clear.
    for (const step of [...cannots.keys()]) {
      const kept = itemFor(line, step)
      if (kept === null || kept.state !== 'waiting' || kept.held === true) cannots.delete(step)
    }
    for (const one of line.items) {
      if (one.state !== 'waiting') continue
      const go = goFor(gos, one.branch)
      const cover = go === null ? { covered: false, why: waitsGoWords(one.head) } : await coverage(one, one.head, go)
      if (cover.cannot === true) {
        if (one.held) continue
        const count = (cannots.get(one.step) ?? 0) + 1
        cannots.set(one.step, count)
        if (count >= CANNOT_LOOKS) warn(one.step, `${one.step}: git gave the go-live line no answer for several looks in a row: ${cover.why}`)
        continue
      }
      cannots.delete(one.step)
      if (cover.covered) {
        if (one.waitsGo !== true && one.goHead === go.head) continue
        const done = await say(one, `${goWords(go, one.head)}: the line lands it`)
        if (done?.ok !== true) continue
        await updateLine(file, kept => withChange(kept, one.step, { waitsGo: undefined, waitsGoSince: undefined, goWhy: undefined, goHead: go.head }))
      } else {
        const why = shortWhy(cover.why)
        if (one.waitsGo === true && one.goWhy === why) continue
        const done = await say(one, why)
        if (done?.ok !== true) continue
        await updateLine(file, kept => withChange(kept, one.step, { waitsGo: true, waitsGoSince: one.waitsGo === true && Number.isFinite(one.waitsGoSince) ? one.waitsGoSince : now(), goWhy: why, goHead: undefined }))
      }
    }
    if (![...cannots.values()].some(count => count >= CANNOT_LOOKS)) warn(null)
    return { line: await readLine(file), cannot: coverage.mainFailed() }
  }

  /** A go taken back while the item lands is said once (`goBackTold`, cleared at every start): the landing goes on, land.ps1 cannot be stopped halfway. */
  const sayGoBack = async (item, gos) => {
    if (gos === null || item.goBackTold === true || typeof item.goHead !== 'string') return
    const back = goAt(gos, item.branch, item.goHead)
    if (back === null || back.withdrawn === null) return
    const done = await apply({ action: 'line-said', id: item.step, why: `${goBackWords(back)} while it lands: the landing goes on; Main, tell chat 1` })
    if (done?.ok === true) await updateLine(file, kept => withChange(kept, item.step, { goBackTold: true }))
  }

  /**
   * The reads just before land.ps1 (review 5, and chat 1's read, 2): the step's file, the item and the line, and LAST the go, the pause,
   * the mode and the lock. Nothing is awaited between its last read and land.ps1.
   * The item is already written 'landing' (starting: no pid yet) when this runs (chat 1's small check, 2).
   */
  const lastLook = async (step, head, go) => {
    // Fault 2: the board's local branch is not read (land.ps1 gets the head itself); the step's own file comes first.
    if (await stepState(step) !== 'in line') return { ok: false, why: `${step} left the line while it merged` }
    const line = await readLine(file)
    const item = itemFor(line, step)
    const may = item === null ? { ok: false, why: `${step} left the line while it merged` } : item.held ? { ok: false, why: `${step} is held` } : item.state !== 'landing' || Number.isInteger(item.pid) ? { ok: false, why: `${step} is ${item.state} (${Number.isInteger(item.pid) ? 'its landing has a pid' : 'not starting'})` } : line.stopped !== null ? { ok: false, why: 'the line is stopped' } : null
    if (may !== null) return may
    const read = await readGos()
    if (typeof read.error === 'string') return { ok: false, why: `${read.error}: tried again at the next look` }
    const standing = goFor(read.gos, item.branch)
    if (standing === null || standing.head !== go.head || standing.at !== go.at) return { ok: false, why: standing === null ? `${goBackWords({ ...go, withdrawn: { by: 'chat 1', at: now() } })}: ${waitsGoWords(head)}` : `chat 1's go changed to ${standing.head.slice(0, 8)} meanwhile: ${waitsGoWords(head)}`, hold: true }
    const hold = startHold({ stopped: line.stopped, paused: await paused(), level: await level(), lockBusy: lockBusy() })
    if (hold !== null) return { ok: false, why: `${hold} (after the merge: ${step} waits with its merged head ${String(head).slice(0, 8)})` }
    // The short check of 2026-12-05 (3): the line's switch read again, right before land.ps1: switched off during the merge, nothing starts.
    if (!(await lineOn())) return { ok: false, why: `the go-live line is off (switched off during the merge: ${step} waits with its merged head ${String(head).slice(0, 8)})` }
    return { ok: true, item }
  }
  let branches = new Map()
  const itemBranch = step => branches.get(step) ?? ''
  /** The start taken back: the item waits again (the last look said no). */
  const notStarted = (step, more = {}) => updateLine(file, kept => withChange(kept, step, { state: 'waiting', startedAt: undefined, pid: undefined, ...more }))

  const once = async () => {
    const line0 = await readLine(file)
    branches = new Map(line0.items.map(one => [one.step, one.branch]))
    const read = await readGos()
    const gos = typeof read.error === 'string' ? null : read.gos
    // Chat 1's read, 4: a landing that runs is settled first, before anything that asks the network.
    const landing = landingOf(line0)
    if (landing !== null) {
      await sayGoBack(landing, gos)
      return settle(landing)
    }
    // Part B's last check (2026-12-05, 3): the line's switch (`lineOn`: api.mjs lineIsOn, the person's flow.json holding the line's moves),
    // read fresh at every look. Off: nothing new starts and nothing is asked of origin; a landing already running is settled above all the
    // same (its moves are the line's own, api.mjs lineLanded/lineReturned, whatever the flow says).
    if (!(await lineOn())) return { did: 'none', why: 'the go-live line is off (flow.json holds no go-live line): nothing starts; a landing already running is settled' }
    // Chat 1's read, 3: a gos file that cannot be read now changes nothing shown and starts nothing; for long, the loop shows it.
    if (gos === null) {
      cannotLooks += 1
      return cannotLooks >= CANNOT_LOOKS ? { did: 'error', why: read.error } : { did: 'none', why: `${read.error}: tried again at the next look` }
    }
    // The one fact: origin's heads, once for every waiting item; unreadable, nothing changes and nothing starts.
    const origin = await originHeads(line0)
    if (typeof origin.error === 'string') {
      cannotLooks += 1
      return cannotLooks >= CANNOT_LOOKS ? { did: 'error', why: `${origin.error}, for several looks in a row` } : { did: 'none', why: `${origin.error}: tried again at the next look` }
    }
    const taken = await takeOriginHeads(line0, origin.heads)
    if (taken.did !== undefined) return taken.did
    const line1 = taken.line
    const coverage = await lookCoverage(gos)
    const settled = await settleGos(line1, gos, coverage)
    const line = settled.line
    if (settled.cannot) {
      cannotLooks += 1
      if (cannotLooks >= CANNOT_LOOKS) return { did: 'error', why: 'the fetch of main failed for several looks in a row' }
    } else cannotLooks = 0
    const hold = startHold({ stopped: line.stopped, paused: await paused(), level: await level(), lockBusy: lockBusy() })
    if (hold !== null) return { did: 'none', why: hold }
    const next = await pick(line, gos, coverage)
    if (next === null) return { did: 'none', why: line.items.length === 0 ? 'the line is empty' : 'no item may land now' }
    // A fault's wait: the item stays first and the line waits for it.
    if (Number.isFinite(next.retryAt) && now() < next.retryAt) return { did: 'none', step: next.step, why: `${next.step} is tried again after its fault (${next.lastError ?? 'a fault'})` }
    // C: already on origin/main and kept (its line was lost, or it landed by hand): landed, before any merge or return. Fault 3: the item's
    // current head alone counts here (an older head the line pushed for it says nothing about a fix approved on top of it).
    const onMain = await landedOnMain(next, { git, boardDir })
    if (typeof onMain.error === 'string') return fault(next, onMain.error)
    if (onMain.landed === true) return landed(next, onMain.merged, now())
    // Third check (4): main took this branch's earlier landing back: merging main would undo the change on its own branch. Never merged.
    if (typeof onMain.reverted === 'string') return giveBack(next, { why: `main reverted your earlier landing (${onMain.reverted.slice(0, 8)}): revert that revert on your branch first` })
    const merged = await mergeMain(next, {
      git, boardDir, tempRoot,
      onPush: head => updateLine(file, kept => withChange(kept, next.step, { pushing: head })),
      // The pushed merge is origin's head now: the item takes it at once (the one fact), kept in `pushed` for landedOnMain.
      onPushed: head => updateLine(file, kept => withChange(kept, next.step, { head, pushing: undefined, pushed: [...new Set([...(itemFor(kept, next.step)?.pushed ?? []), head])] })),
    })
    if (merged.again === true) return { did: 'none', step: next.step, why: merged.why }
    if (merged.conflict === true) return giveBack(next, { why: merged.why })
    if (merged.ok !== true) return fault(next, merged.why)
    // The one rule, on the merged head: the git work (goCoverage) comes FIRST (review 5); the merge is in the checkout, so no fetch of it.
    const go = goFor(gos, next.branch)
    const cover = go === null ? { covered: false, why: waitsGoWords(merged.head) } : await goCoverage({ branch: next.branch, head: merged.head }, go, { git, boardDir, gos, fetchMain: false, fetchBranch: false })
    if (cover.cannot === true) return { did: 'none', step: next.step, why: `${cover.why}: tried again at the next look` }
    if (!cover.covered) {
      const why = shortWhy(cover.why)
      await apply({ action: 'line-said', id: next.step, why })
      await updateLine(file, kept => withChange(kept, next.step, { waitsGo: true, waitsGoSince: now(), goWhy: why, goHead: undefined }))
      return { did: 'none', step: next.step, why: `${next.step} waits: ${why}` }
    }
    // Chat 1's small check, 2: the start is written BEFORE the last look ('landing', no pid yet), so a write that fails after land.ps1
    // started can never forget a running landing; the last look's no takes it back to waiting.
    const startedAt = now()
    await updateLine(file, kept => withChange(kept, next.step, { state: 'landing', head: merged.head, pid: null, startedAt, lastError: undefined, retryAt: undefined, goHead: go.head, goBackTold: undefined, waitsGo: undefined, waitsGoSince: undefined, goWhy: undefined }))
    // Part B's last check, fault 5: until land.ps1 has been started, ANY error of the last look (a read that fails, a runLand that throws at
    // once) is a no: the item goes back to 'waiting' (notStarted, with the writes' usual retries) and the next look tries again. Once
    // land.ps1 started, the start is never taken back.
    let pid
    try {
      const last = await lastLook(next.step, merged.head, go)
      if (!last.ok) {
        await notStarted(next.step)
        if (last.hold === true) {
          await apply({ action: 'line-said', id: next.step, why: last.why })
          await updateLine(file, kept => withChange(kept, next.step, { waitsGo: true, waitsGoSince: now(), goWhy: shortWhy(last.why), goHead: undefined }))
        }
        return { did: 'none', step: next.step, why: last.why }
      }
      // Fault 2: land.ps1 gets the merged head itself (-Head): the main checkout's local branch decides nothing.
      pid = runLand({ branch: next.branch, by: lineBy(next), head: merged.head })
    } catch (error) {
      await notStarted(next.step).catch(() => {})
      return { did: 'none', step: next.step, why: `${next.step} was not started (${error?.message ?? error}): tried again at the next look` }
    }
    // The pid, written with retries (writeLine moves the file in place); a write that still fails leaves the start written: the landing's
    // own line, or the 20-minute rule, settles it (landingResult: by branch, head, -By and the start time).
    await updateLine(file, kept => withChange(kept, next.step, { pid: Number.isInteger(pid) ? pid : null })).catch(() => {})
    // The History names the go that covers the head that lands (its own head, or clean merges of main on it), once per start, after it.
    await apply({ action: 'line-said', id: next.step, why: `${goWords(go, merged.head)}: the line lands it now` })
    return { did: 'started', step: next.step, pid }
  }

  return {
    file,
    /** Part B: the line's record of sleeps (data, from the board's gaps), the clock of the landing's age and the go waits. */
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
