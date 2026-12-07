// Source 5: the game's working folders, from git. Only commands that read: `worktree list`, `status`,
// `rev-list --count` and `log -1` (when the last commit was made, its short name and its first line). Nothing here commits, switches, merges, fetches or pushes.

import './gitEnv.mjs' // first (F125)
import { outsideCall, waitPart } from './callTrace.mjs'
import { runHere } from './spawnThread.mjs'

const GIT_SECONDS = 5

/** The blocks of `git worktree list --porcelain`. A folder that is on no branch has `branch: null`. */
export function parseWorktrees(text) {
  const folders = []
  let folder = null
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\r$/, '')
    if (line.startsWith('worktree ')) {
      folder = { path: line.slice('worktree '.length), head: null, branch: null }
      folders.push(folder)
    } else if (folder !== null && line.startsWith('HEAD ')) {
      folder.head = line.slice('HEAD '.length)
    } else if (folder !== null && line.startsWith('branch ')) {
      folder.branch = line.slice('branch '.length).replace(/^refs\/heads\//, '')
    }
  }
  return folders
}

const baseName = path => path.split(/[\\/]/).filter(part => part !== '').pop() ?? path

const count = text => (text === null ? null : text.split('\n').filter(line => line.trim() !== '').length)

function numberIn(text) {
  const value = text === null ? NaN : Number(text.trim())
  return Number.isFinite(value) ? value : null
}

/**
 * The working folders with what git says about each. `run(args)` answers git's output, or null when git failed or
 * took too long; a null shows on the page as unknown for that one fact.
 */
export async function readFolders(gameRepo, run, base = 'main') {
  const list = await run(['-C', gameRepo, 'worktree', 'list', '--porcelain'])
  if (list === null) return null
  const folders = parseWorktrees(list)
  // The first folder is the repository itself. The others are usually named after it ("game-units"): the part
  // after its name says which one it is.
  const prefix = folders.length === 0 ? '' : `${baseName(folders[0].path)}-`
  return Promise.all(folders.map(async ({ path, branch }) => {
    const [status, ahead, last] = await Promise.all([
      run(['-C', path, 'status', '--porcelain']),
      branch === null ? null : branch === base ? '0' : run(['-C', gameRepo, 'rev-list', '--count', `${base}..${branch}`]),
      run(['-C', path, 'log', '-1', '--format=%ct %h %s']),
    ])
    const [when = '', hash = '', ...subject] = (last ?? '').trim().split(' ')
    const seconds = numberIn(last === null ? null : when)
    return {
      path,
      name: baseName(path).startsWith(prefix) ? baseName(path).slice(prefix.length) : baseName(path),
      branch,
      ahead: numberIn(ahead),
      uncommitted: count(status),
      lastCommitAt: seconds === null ? null : seconds * 1000,
      lastCommit: seconds === null || hash === '' ? null : { hash, subject: subject.join(' ').slice(0, 120) },
    }
  }))
}

/**
 * B110: the local branches of the repositories the board knows (the game's, the board's own), as one list. Null
 * when git did not answer for one of them: the board then cannot tell whether a branch is still there.
 */
export async function readBranches(repos, run) {
  const lists = await Promise.all(repos.map(repo => run(['-C', repo, 'for-each-ref', '--format=%(refname:short)', 'refs/heads'])))
  if (lists.some(list => typeof list !== 'string')) return null
  return [...new Set(lists.flatMap(list => list.split('\n').map(line => line.trim()).filter(line => line !== '')))]
}

/**
 * Runs git without a shell. `--no-optional-locks` keeps `status` from taking the index lock a chat may need. Answers its output, or
 * null when it failed. B1603: every git start goes through the board's one child runner (src/spawnThread.mjs `runChild`, windowsHide):
 * `run` the children's thread's `run` (sync: its start never holds the board's loop), or by default `runHere`, in this process (the
 * state thread's git reads, already off the loop there; the board's other looks, as before).
 */
export function gitRunner(run = runHere) {
  const start = typeof run === 'function' ? run : runHere
  // B1718: timed as the wait `git` for the work call under way (callTrace.mjs).
  return args => waitPart('git', async () => {
    const done = await start('git', ['--no-optional-locks', ...args], { timeoutMs: GIT_SECONDS * 1000, maxBuffer: 4 * 1024 * 1024 })
    return done.error === null && done.code === 0 ? done.stdout : null
  })
}

/**
 * Keeps an answer for `ttlMs`, so the page's refresh does not start git again each time. B736 (X89: on 2026-10-27 the
 * board answered calls minutes late while every reset started a whole read beside the one under way): one read at a
 * time; a reset while one is under way has the next read wait for it, shared by every caller meanwhile.
 * B1718: `part`, a wait of callTrace.mjs (`build` for the board's state): a caller that waits for a read (its own, or one under way)
 * has that wait timed for its work call; a kept answer is no wait.
 */
export function cached(read, ttlMs, now = Date.now, { part = null } = {}) {
  let value
  let latest
  let latestAt = -Infinity
  let readAt = -Infinity
  let running = null
  let queued = null
  let round = 0
  let revalidateAfter = false
  const start = () => {
    const mine = round
    const reading = read().then(answer => {
      latest = answer
      latestAt = now()
      // An answer that was asked for before `reset` is given to who waited for it, but not kept.
      if (mine === round) {
        value = answer
        readAt = now()
      }
      return answer
    }).finally(() => {
      if (running?.reading === reading) running = null
      if (revalidateAfter && running === null) {
        revalidateAfter = false
        // Its failure is a read's like any other: the next caller reads again. B1718: a read in the background is no call's work.
        outsideCall(() => start().catch(() => {}))
      }
    })
    running = { reading, round: mine, at: now() }
    return reading
  }
  const readNow = () => {
    if (running === null) return start()
    if (running.round === round) return running.reading
    queued ??= running.reading.catch(() => {}).then(() => {
      queued = null
      return fresh()
    })
    return queued
  }
  const fresh = () => {
    if (now() - readAt < ttlMs) return Promise.resolve(value)
    return part === null ? readNow() : waitPart(part, readNow)
  }
  /** Forgets the kept answer: the next call reads again, after the read under way (whose answer is not kept). */
  fresh.reset = () => {
    round += 1
    readAt = -Infinity
  }
  /**
   * B1502 (chat 1's review): a read in the background whose answer replaces the kept one when it lands (stale while revalidate).
   * Unlike `reset`, it leaves the kept answer and its `readAt` as they are, so every caller meanwhile is served the kept answer and
   * nothing reads as written since (`readAt` stays finite). At most one read at a time: none starts while one is under way. The
   * read's promise (its failure is the caller's to record), or null when none started.
   */
  fresh.revalidate = () => {
    if (running === null) return start()
    // B1535 (chat 1's core review): with the build in its thread a read runs most of the time. One that began before this ask may
    // have missed what the ask is for (B1502: a card moved meanwhile): the read in the background starts once it lands (one, however
    // often it was asked meanwhile). One that began at this very time (the same clock reading) has it, and none is started.
    if (now() > running.at) revalidateAfter = true
    return null
  }
  /** B736: the newest answer any read gave, however old, or undefined before the first: for what must not wait for a read. */
  fresh.last = () => latest
  /** F42: when that newest answer came (-Infinity before the first); unlike `readAt`, a reset does not forget it. */
  fresh.lastAt = () => latestAt
  /** B978: when the kept answer was read (-Infinity when none is kept: the next call reads anyway). */
  fresh.readAt = () => readAt
  return fresh
}
