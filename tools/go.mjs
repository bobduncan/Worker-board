// Chat 1's go, kept on the board (src/work/goliveGo.mjs): records that a reviewed board branch may be landed by the go-live line at a
// head, or takes such a go back. Run in the board checkout; writes data/golive-gos.json; prints one line; exit 0 ok, 1 refused, 2 a
// wrong call. Workers never run it (roles/worker.md): chat 1 does, once its review and the tests are done.
//
//   node tools/go.mjs <branch> <head> --by "chat 1" [--step B<n>]
//   node tools/go.mjs <branch> <head> --by "chat 1" --withdraw
//
// The head must be on origin at that branch (git ls-remote): a go for a head nobody pushed is refused.
// Part B's review (2026-12-01), 7: the ls-remote comes FIRST; then the file is read, changed and written under a lock shared by every
// run (`golive-gos.json.lock`), so two runs side by side lose nothing and a withdrawal that ends during another run's ls-remote stands.
// Only a missing file is empty: a torn file, or one that cannot be read now, is refused with its words and left as it is.
import '../src/gitEnv.mjs' // first (F125)
import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { again } from '../src/write.mjs'
import { goFileOf, readGosStrict, withGo, withWithdrawn, writeGos } from '../src/work/goliveGo.mjs'

const HERE = dirname(dirname(fileURLToPath(import.meta.url)))
/** A lock older than this is a run that died: taken over. */
export const LOCK_STALE_MS = 30_000

function options(args) {
  const words = []
  const found = {}
  for (let at = 0; at < args.length; at += 1) {
    if (args[at] === '--withdraw') found.withdraw = true
    else if (args[at].startsWith('--')) { found[args[at].slice(2)] = args[at + 1] ?? ''; at += 1 }
    else words.push(args[at])
  }
  return { words, found }
}

const git = (args, cwd) => new Promise(done => execFile('git', args, { cwd, windowsHide: true, encoding: 'utf8', timeout: 30_000 }, (error, out, err) => done({ code: error ? (error.code ?? 1) : 0, out: String(out ?? '').trim(), err: String(err ?? '').trim() })))

/** What makes a lock busy and not an error: it is there (EEXIST), or Windows holds it for a moment (EPERM, EACCES, EBUSY, ENOTEMPTY). */
const BUSY = ['EEXIST', 'EPERM', 'EACCES', 'EBUSY', 'ENOTEMPTY']
/** The lock's files, as a seam for the tests. */
export const LOCK_FILES = { mkdir, writeFile, readFile, rm, stat }
/**
 * The lock of the gos file taken (a folder, made by one run alone, with an `owner` file naming this run), or an error after the wait;
 * `release()` gives it back: only its own (a lock another run took over after a stale check is left to that run), true when it did.
 * Chat 1's small check (2026-12-01), 6: EPERM, EACCES and EBUSY are busy, not errors; a stale lock is checked again right before it is
 * taken over (its owner and age as they are NOW), so a lock just renewed or taken by another run is never removed.
 */
export async function lockGos(file, { now = Date.now, staleMs = LOCK_STALE_MS, tries = 60, waitMs = 100, owner = `${process.pid}-${randomBytes(4).toString('hex')}`, fs = LOCK_FILES } = {}) {
  const lock = `${file}.lock`
  const mark = join(lock, 'owner')
  const ownerOf = () => fs.readFile(mark, 'utf8').then(one => one.trim(), () => null)
  const ageOf = () => fs.stat(lock).then(one => now() - one.mtimeMs, () => null)
  const release = async () => {
    if (await ownerOf() !== owner) return false
    await fs.rm(lock, { recursive: true, force: true })
    return true
  }
  for (let tried = 0; tried < tries; tried += 1) {
    try {
      await fs.mkdir(lock)
    } catch (error) {
      if (!BUSY.includes(error?.code)) return { error: `the gos file's lock could not be taken (${error?.code ?? error?.message})` }
      const age = await ageOf()
      const who = await ownerOf()
      if (age !== null && age > staleMs) {
        // The fresh check: the same owner, still stale, right before the takeover.
        const [ageNow, whoNow] = [await ageOf(), await ownerOf()]
        if (ageNow !== null && ageNow > staleMs && whoNow === who) await fs.rm(lock, { recursive: true, force: true }).catch(() => {})
        continue
      }
      await new Promise(done => setTimeout(done, waitMs))
      continue
    }
    try {
      await fs.writeFile(mark, owner)
    } catch (error) {
      await fs.rm(lock, { recursive: true, force: true }).catch(() => {})
      return { error: `the gos file's lock could not be marked (${error?.code ?? error?.message})` }
    }
    return { release, owner }
  }
  return { error: 'another run of go.mjs holds the gos file: try again in a moment' }
}

export async function recordGo({ branch, head, by, step = null, withdraw = false, now = Date.now(), dataDir = join(HERE, 'data'), lsRemote = async b => git(['ls-remote', 'origin', `refs/heads/${b}`], HERE), lock = lockGos } = {}) {
  if (typeof branch !== 'string' || !/^[A-Za-z0-9._][A-Za-z0-9._/-]*$/.test(branch)) return { ok: false, code: 2, line: `name the branch: got "${branch}"` }
  if (typeof head !== 'string' || !/^[0-9a-f]{7,40}$/i.test(head)) return { ok: false, code: 2, line: `name the head (7 to 40 hex characters): got "${head}"` }
  if (typeof by !== 'string' || by.trim() === '') return { ok: false, code: 2, line: 'say who records it: --by "chat 1"' }
  const file = goFileOf(dataDir)
  // The network first, outside the lock: a slow origin holds nobody's file.
  let remote = null
  if (!withdraw) {
    const listed = await lsRemote(branch)
    if (listed.code !== 0) return { ok: false, code: 1, line: `origin could not be read: ${listed.err || listed.out || `code ${listed.code}`}` }
    remote = (listed.out.split(/\s+/)[0] ?? '').toLowerCase()
    if (remote === '') return { ok: false, code: 1, line: `${branch} is not on origin: push it first` }
    if (!remote.startsWith(head.toLowerCase())) return { ok: false, code: 1, line: `origin has ${branch} at ${remote.slice(0, 8)}, not ${head.slice(0, 8)}: a go names the head that is pushed` }
  }
  await mkdir(dataDir, { recursive: true })
  const taken = await lock(file)
  if (typeof taken.error === 'string') return { ok: false, code: 1, line: taken.error }
  try {
    const read = await again(() => readGosStrict(file).then(one => { if (typeof one.error === 'string' && /could not be read now/.test(one.error)) throw Object.assign(new Error(one.error), { code: 'EBUSY' }); return one }))
      .catch(error => ({ error: error?.message ?? String(error) }))
    if (typeof read.error === 'string') return { ok: false, code: 1, line: read.error }
    const gos = read.gos
    if (withdraw) {
      const { gos: next, found } = withWithdrawn(gos, { branch, head, by, at: now })
      if (!found) return { ok: false, code: 1, line: `no go stands for ${branch} at ${head.slice(0, 8)}` }
      await writeGos(file, next)
      return { ok: true, code: 0, line: `the go for ${branch} at ${head.slice(0, 8)} is taken back by ${by} (every standing go of ${branch} with it); an item of the line that waited on it waits again` }
    }
    await writeGos(file, withGo(gos, { branch, head: remote, by, at: now, step }))
    return { ok: true, code: 0, line: `go recorded: ${branch} at ${remote.slice(0, 8)} by ${by}${step ? ` for ${step}` : ''}; the line lands the head origin has for ${branch} as soon as it is its turn, while that is this head or a clean merge of main on it (a new commit needs a new go)` }
  } finally {
    // A release that fails (Windows holding the folder) changes nothing of what was recorded: the lock goes stale and is taken over.
    await taken.release().catch(() => {})
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1].replace(/\\/g, '/').replace(/^([a-z]):/, (_, d) => `${d.toUpperCase()}:`) || process.argv[1]?.endsWith('go.mjs')) {
  const { words, found } = options(process.argv.slice(2))
  const result = await recordGo({ branch: words[0], head: words[1], by: found.by, step: found.step ?? null, withdraw: found.withdraw === true })
  console.log(result.line)
  process.exit(result.code)
}
