// Part B's last check (chat 1's review of 7e4d78a4, 2026-12-01), 7: the reviewer's driver as a test helper. The REAL runner
// (src/goliveRunner.mjs) on made-up git repositories (an origin, an author's clone, the board's clone with a builder's linked worktree),
// with random orders of events from a fixed seed: gos and withdrawals, pushes of every kind (plain, a merge of main, a conflict, a force
// push, from the builder's worktree, during a landing), unpushed commits in that worktree, main moving (plain, a conflict, a revert),
// origin's bad answers (no net, an empty list, one without main), a failed read and a failed write of the line at any point, every
// landing result and a landing that ends without its line (with and without a pid or a lock), a lock that appears only later, holds,
// pauses, Low, a put-out and a put-in-again, and restarts of the board. The clock is its own (looks 30 s apart, no waiting). Everything
// lives in one temp folder of its own; git's environment is cleaned first (F125).
//
// What it checks at every step and at the end (`problems`, each "<kind>: <words>"): only a head covered by the newest standing go
// starts, never while something stops it (a pause, Low, a hold, the line stopped, another landing); the head that starts is origin's head
// for the branch; once the faults stop, every approved, unheld item starts within a set number of looks; nothing is lost from the line,
// landed twice or given back wrongly; no approved head is missing from main when its step is done; the builder's own folder, its local
// branch and its unpushed commits are never changed; every warning clears once its cause is gone; and nothing starts or changes without
// an event. The kinds name the fault of the review they catch (fault1 ... fault5) where one does.
import '../../src/gitEnv.mjs' // first (F125)
import { execFile, execFileSync } from 'node:child_process'
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { goliveRunner } from '../../src/goliveRunner.mjs'
import * as L from '../../src/work/goliveLine.mjs'
import * as G from '../../src/work/goliveGo.mjs'
import { recordGo } from '../../tools/go.mjs'

/** git as a process: `{ code, out, err }`, every commit by `who` (the author's name tells the checks whose commit it is). */
export const run = (who, args, cwd) => new Promise(done => execFile('git', ['-c', `user.name=${who}`, '-c', 'user.email=t@t.test', '-c', 'core.autocrlf=false', '-c', 'gc.auto=0', '--no-optional-locks', ...args], { cwd, windowsHide: true, encoding: 'utf8', timeout: 60_000, maxBuffer: 1e7 }, (error, out, err) => done({ code: error === null ? 0 : (Number.isInteger(error.code) ? error.code : 1), out: String(out ?? '').trim(), err: String(err ?? '').trim() })))
/**
 * A git read that a check compares before and after a look: a failed or timed-out read (its code not 0) is tried again; after `tries`
 * it answers null, no answer, never a value. So a read that failed can never pass for a move (seed 8 of 2026-12-06: an empty read
 * before the look, while the PC slept, was reported as the board's local branches moving).
 */
export const readOrNull = async (read, tries = 3) => {
  for (let at = 0; at < tries; at += 1) {
    const got = await read()
    if (got.code === 0) return got.out
  }
  return null
}
/** One state before and after a look: null when the same; `driver-unreadable` when a read gave no answer; else what `moved` says. */
export const stateProblem = (name, before, now, moved) => {
  if (before === null || now === null) return { kind: 'driver-unreadable', why: `${name}: a git read gave no answer after its tries (${before === null ? 'before' : 'after'} the look); nothing was compared` }
  return before === now ? null : moved(before, now)
}
const must = async (who, args, cwd) => { const done = await run(who, args, cwd); if (done.code !== 0) throw new Error(`setup: git ${args.join(' ')} in ${cwd}: ${done.err || done.out}`); return done.out }

/**
 * The template every seed starts from, under `root`: origin.git with main and b1, b2, b3; the author's clone; the board's clone with
 * the three branches as local refs (as a board has them) and the builder's linked worktree of b1 (its task folder). Copied per seed.
 */
export async function makeTemplate(root) {
  const t = join(root, 'tpl')
  await mkdir(t, { recursive: true })
  await must('main', ['init', '-q', '--bare', '-b', 'main', join(t, 'origin.git')], t)
  const a = join(t, 'author')
  await must('main', ['init', '-q', '-b', 'main', a], t)
  await writeFile(join(a, 'conf.txt'), 'base\n')
  await writeFile(join(a, 'm0.txt'), 'm0\n')
  await must('main', ['add', '-A'], a)
  await must('main', ['commit', '-q', '-m', 'base'], a)
  await must('main', ['remote', 'add', 'origin', join(t, 'origin.git')], a)
  await must('main', ['push', '-q', 'origin', 'main'], a)
  for (const b of ['b1', 'b2', 'b3']) {
    await must('builder', ['checkout', '-q', '-b', b, 'main'], a)
    await writeFile(join(a, `${b}.txt`), `${b}\n`)
    await must('builder', ['add', '-A'], a)
    await must('builder', ['commit', '-q', '-m', b], a)
    await must('builder', ['push', '-q', 'origin', b], a)
  }
  await must('main', ['checkout', '-q', 'main'], a)
  const board = join(t, 'board')
  await must('main', ['init', '-q', '-b', 'main', board], t)
  await must('main', ['remote', 'add', 'origin', join(t, 'origin.git')], board)
  await must('main', ['fetch', '-q', 'origin'], board)
  await must('main', ['reset', '-q', '--hard', 'origin/main'], board)
  for (const b of ['b1', 'b2', 'b3']) await must('main', ['update-ref', `refs/heads/${b}`, `refs/remotes/origin/${b}`], board)
  return t
}

/**
 * One seeded run: `{ problems, counts, log }`. `events`: how many random events (each followed by one or two looks); `quietLooks`: how
 * many looks at most after the faults stop; `verbose` keeps the whole log. The copy of the template is made under `root` and removed.
 */
export async function driveSeed(seed, { template, root, events = 16, quietLooks = 80, profile = 'all' }) {
  // `profile` 'settled': every landing ends with its own line, the lock is there from the start and no crash follows a start, so a lost
  // landing (fault 1) never masks what comes after one (faults 3 and 4 of the last check: a fix pushed while a head lands, a stall).
  const settled = profile === 'settled'
  let x = (seed * 2654435761) >>> 0 || 1
  const rnd = () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 4294967296 }
  const pick = list => list[Math.floor(rnd() * list.length)]
  const dir = join(root, `s${seed}`)
  await cp(template, dir, { recursive: true })
  const origin = join(dir, 'origin.git'), a = join(dir, 'author'), board = join(dir, 'board'), data = join(dir, 'data'), tmp = join(dir, 'tmp'), folder = join(dir, 'builder-b1')
  await mkdir(data)
  await mkdir(tmp)
  for (const one of [a, board]) await must('x', ['remote', 'set-url', 'origin', origin], one)
  // Git worktrees keep absolute paths: the copied board's worktree list is remade here.
  await run('x', ['worktree', 'prune'], board)
  await must('builder', ['worktree', 'add', '-q', folder, 'b1'], board)
  const log = []
  const say = words => { log.push(words) }
  const problems = []
  const bad = (kind, words) => { problems.push(`${kind}: ${words}`); log.push(`!!! ${kind}: ${words}`) }
  const counts = {}
  const count = name => { counts[name] = (counts[name] ?? 0) + 1 }
  let clock = 1_800_000_000_000
  let n = 0
  let lookN = 0
  let paused = false
  let level = 'full'
  let otherLock = null
  const steps = new Map(['B1', 'B2'].map((id, at) => [id, { id, branch: `b${at + 1}`, state: 'in line', landed: 0, said: 0, ccHeads: [], heldSeen: false }]))
  const landings = []
  let land = null
  let pidN = 5000
  const alive = new Set()
  const faults = { on: true }
  let dead = false
  const crash = { f: () => {} }
  const oHead = async b => { const r = await run('x', ['rev-parse', '--verify', '-q', `refs/heads/${b}`], origin); return r.code === 0 ? r.out : null }
  const lineFile = L.lineFileOf(data)
  const line = () => L.readLine(lineFile)
  let moving = false
  const landedHeads = []
  const lsR = b => run('x', ['ls-remote', 'origin', `refs/heads/${b}`], a)
  const headOf = cwd => run('x', ['rev-parse', 'HEAD'], cwd).then(one => one.out)
  /** Whether the author's clone holds the commit. */
  const has = async hash => (await run('x', ['cat-file', '-e', `${hash}^{commit}`], a)).code === 0
  /** The builder's folder as it stands: its HEAD (the branch line of status) and its changes, in one call; the runner must never change them. */
  const folderState = async () => { const out = await readOrNull(() => run('x', ['status', '--porcelain=2', '--branch'], folder)); return out === null ? null : out.split('\n').filter(one => one.startsWith('# branch.oid') || !one.startsWith('#')).join(' | ') }
  /** The board's local branches, in one call. */
  const boardRefs = () => readOrNull(() => run('x', ['for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads/b1', 'refs/heads/b2', 'refs/heads/b3'], board))
  let folderBefore = await folderState()
  let refsBefore = await boardRefs()
  const ext = {
    async go() { const s = pick([...steps.values()]); const h = await oHead(s.branch); if (!h) return; const r = await recordGo({ branch: s.branch, head: h, by: 'chat 1', now: clock, dataDir: data, lsRemote: lsR }); say(`go ${s.id} ${h.slice(0, 7)}: ${r.ok}`) },
    async withdraw() { const s = pick([...steps.values()]); const g = G.goFor(await G.readGos(G.goFileOf(data)), s.branch); if (!g) return; const r = await recordGo({ branch: s.branch, head: g.head, by: 'chat 1', now: clock, dataDir: data, withdraw: true }); say(`withdraw ${s.id} ${g.head.slice(0, 7)}: ${r.ok}`) },
    async bcommit(conf = false, force = false) {
      const s = pick([...steps.values()].filter(one => one.state !== 'review'))
      if (!s) return
      await run('x', ['fetch', '-q', '--prune', 'origin'], a)
      const h = await oHead(s.branch)
      // The builder's last head may live only in its folder (the board's store, `wpush`) or in a branch a landing removed: the author's
      // clone starts from it only when it has it, else from main (the landed state), as a builder does after a landing (seed 29, 2026-12-03).
      const base = force && h ? 'origin/main' : h ?? (s.lastHead && await has(s.lastHead) ? s.lastHead : 'origin/main')
      await must('builder', ['checkout', '-q', '-f', '--detach', base], a)
      const f = conf ? 'conf.txt' : `${s.branch}-${++n}.txt`
      await writeFile(join(a, f), `${s.branch} ${n++} ${seed}\n`)
      await must('builder', ['add', '-A'], a)
      await must('builder', ['commit', '-q', '-m', `${s.branch} own ${n}`], a)
      const p = await run('builder', ['push', '-q', ...(force ? ['--force'] : []), 'origin', `HEAD:refs/heads/${s.branch}`], a)
      s.lastHead = await headOf(a)
      if (p.code === 0) s.deleted = false
      say(`builder ${force ? 'force ' : ''}${conf ? 'conf ' : ''}commit ${s.id} ${s.lastHead.slice(0, 7)} push ${p.code}`)
    },
    async bmerge() {
      const s = pick([...steps.values()].filter(one => one.state !== 'review'))
      if (!s) return
      await run('x', ['fetch', '-q', '--prune', 'origin'], a)
      const h = await oHead(s.branch)
      if (!h) return
      await must('clean', ['checkout', '-q', '-f', '--detach', h], a)
      const m = await run('clean', ['merge', '-q', '--no-edit', '--no-ff', 'origin/main'], a)
      if (m.code !== 0) { await run('x', ['merge', '--abort'], a); return }
      const p = await run('clean', ['push', '-q', 'origin', `HEAD:refs/heads/${s.branch}`], a)
      say(`builder merge main ${s.id} ${(await headOf(a)).slice(0, 7)} push ${p.code}`)
    },
    // The builder's folder (the linked worktree of b1): a commit there is unpushed until `wpush`; the runner must change neither.
    async wcommit() {
      const s = steps.get('B1')
      if (s.state === 'review') return
      await writeFile(join(folder, `wt-${++n}.txt`), `wt ${n} ${seed}\n`)
      await must('builder', ['add', '-A'], folder)
      await must('builder', ['commit', '-q', '-m', `b1 in the folder ${n}`], folder)
      say(`folder commit b1 ${(await headOf(folder)).slice(0, 7)} (unpushed)`)
    },
    async wpush() {
      const s = steps.get('B1')
      if (s.state === 'review') return
      const p = await run('builder', ['push', '-q', 'origin', 'HEAD:refs/heads/b1'], folder)
      if (p.code === 0) { s.deleted = false; s.lastHead = await headOf(folder) }
      say(`folder push b1 ${(await headOf(folder)).slice(0, 7)}: ${p.code}`)
    },
    async main(conf = false) {
      await run('x', ['fetch', '-q', '--prune', 'origin'], a)
      await must('main', ['checkout', '-q', '-f', '--detach', 'origin/main'], a)
      if (!conf && rnd() < 0.25) {
        const parents = (await run('x', ['log', '-1', '--format=%P'], a)).out.split(' ').filter(Boolean)
        if (parents.length !== 1) return
        const r = await run('main', ['revert', '--no-edit', 'HEAD'], a)
        if (r.code !== 0) { await run('x', ['revert', '--abort'], a); return }
      } else {
        await writeFile(join(a, conf ? 'conf.txt' : `main-${++n}.txt`), `main ${n++}\n`)
        await must('main', ['add', '-A'], a)
        await must('main', ['commit', '-q', '-m', `main ${n}`], a)
      }
      await must('main', ['push', '-q', 'origin', 'HEAD:refs/heads/main'], a)
      say('main moves')
    },
    async pause() { paused = !paused; say(`paused ${paused}`) },
    async low() { level = level === 'full' ? 'low' : 'full'; say(`level ${level}`) },
    async hold() { const s = pick([...steps.keys()]); const k = L.itemFor(await line(), s); if (!k) return; await L.updateLine(lineFile, l => L.withHeld(l, s, !k.held)); say(`hold ${s} ${!k.held}`) },
    async goon() { await L.updateLine(lineFile, l => L.withGoOn(l)); say('line-go') },
    async move() { const s = pick([...steps.keys()]); const l = await line(); if (l.items.length < 2 || l.items[0].step === s || l.items[0].state === 'landing' || L.itemFor(l, s)?.state === 'landing') return; await L.updateLine(lineFile, k => L.withMoved(k, s, k.items[0].step)); say(`move ${s} first`) },
    async out() { const s = pick([...steps.values()].filter(one => one.state === 'in line')); if (!s) return; const k = L.itemFor(await line(), s.id); if (k === null || (k.state === 'landing' && !Number.isFinite(k.goneAt))) return; s.state = 'refined'; await L.updateLine(lineFile, l => L.withoutItem(l, s.id)); say(`line-out ${s.id}`) },
    async gone() { const s = pick([...steps.values()].filter(one => one.state !== 'review')); if (!s) return; const h = await oHead(s.branch); if (!h) return; s.lastHead = h; await run('x', ['push', '-q', 'origin', '--delete', s.branch], a); s.deleted = true; say(`branch ${s.branch} deleted`) },
    async back() { const s = pick([...steps.values()].filter(one => one.deleted && one.state !== 'review')); if (!s || await oHead(s.branch)) return; await run('builder', ['push', '-q', 'origin', `${s.lastHead}:refs/heads/${s.branch}`], a); s.deleted = false; say(`branch ${s.branch} back`) },
    async put() { const s = pick([...steps.values()].filter(one => one.state === 'refined')); if (s) await putIn(s) },
    async other() { otherLock = otherLock === null && land === null ? { by: 'chat 1', branch: 'zz', pid: 99, ageMs: 1000 } : null; say(`other lock ${otherLock !== null}`) },
    async jump() { clock += 11 * 60_000; say('11 minutes pass') },
    async restart() { runner = make(); say('restart') },
    async landEnd() { await endLanding() },
    /** The landing ends as could-not-check (the run stalled): the item's one free retry, or its hold (fault 4 of the last check). */
    async landStall() { await endLanding('could-not-check') },
    /** A fix pushed to the branch that lands right now (fault 3 of the last check), from the author's clone. */
    async landPush() {
      if (land === null) return
      const s = steps.get(land.step)
      await run('x', ['fetch', '-q', '--prune', 'origin'], a)
      const h = await oHead(s.branch)
      if (!h) return
      await must('builder', ['checkout', '-q', '-f', '--detach', h], a)
      await writeFile(join(a, `${s.branch}-fix-${++n}.txt`), `fix ${n} ${seed}\n`)
      await must('builder', ['add', '-A'], a)
      await must('builder', ['commit', '-q', '-m', `${s.branch} fix while landing ${n}`], a)
      const p = await run('builder', ['push', '-q', 'origin', `HEAD:refs/heads/${s.branch}`], a)
      s.lastHead = await headOf(a)
      say(`builder pushes a fix to ${s.branch} while it lands ${s.lastHead.slice(0, 7)}: ${p.code}`)
      if (p.code === 0 && rnd() < 0.7) { const r = await recordGo({ branch: s.branch, head: s.lastHead, by: 'chat 1', now: clock, dataDir: data, lsRemote: lsR }); say(`go ${s.id} ${s.lastHead.slice(0, 7)} (the fix): ${r.ok}`) }
    },
  }
  async function putIn(s) {
    let h = await oHead(s.branch)
    if (!h) { await run('builder', ['push', '-q', 'origin', `${s.lastHead ?? 'main'}:refs/heads/${s.branch}`], a); h = await oHead(s.branch); if (!h) return }
    s.deleted = false
    const gos = await G.readGos(G.goFileOf(data))
    const g = G.goFor(gos, s.branch)
    const covered = g !== null && g.head === h
    s.state = 'in line'
    s.ccHeads = []
    s.heldSeen = false
    await L.updateLine(lineFile, l => L.withItem(l, { step: s.id, branch: s.branch, head: h, given: h, by: 'W', at: clock, go: '', result: 'r', held: false, ...(covered ? { goHead: g.head } : { waitsGo: true, waitsGoSince: clock, goWhy: 'w' }) }))
    say(`put in ${s.id} ${h.slice(0, 7)} ${covered ? 'covered' : ''}`)
  }
  /** The landing ends: a kind at random (or `kind`), origin's main moved when it landed, the branch sometimes removed as land.ps1 does. */
  async function endLanding(kind = null) {
    if (land === null) return
    const l = land
    const kinds = ['landed', 'landed', 'landed', 'slot-busy', 'could-not-check', 'could-not-check', 'own-gate', 'pc-fault', 'rolled-back', ...(settled ? ['landed'] : ['noline-dead', 'noline-dead', 'noline-landed', 'rollback-failed'])]
    let k = kind ?? pick(kinds)
    await run('x', ['fetch', '-q', 'origin'], a)
    const mainHead = await oHead('main')
    const contains = (await run('x', ['merge-base', '--is-ancestor', mainHead, l.head], board)).code === 0
    if (['landed', 'noline-landed', 'rolled-back'].includes(k) && (!contains || mainHead === l.head)) k = 'own-merge'
    let after = null
    if (['landed', 'noline-landed', 'rolled-back'].includes(k)) {
      await must('main', ['push', '-q', 'origin', `${l.head}:refs/heads/main`], board)
      after = l.head
      if (k === 'rolled-back') {
        await run('x', ['fetch', '-q', 'origin'], a)
        await must('main', ['checkout', '-q', '-f', '--detach', 'origin/main'], a)
        const tree = (await run('x', ['rev-parse', `${mainHead}^{tree}`], a)).out
        const c = await must('main', ['commit-tree', tree, '-p', l.head, '-m', `Revert the landing of ${l.branch} (x)`], a)
        await must('main', ['push', '-q', 'origin', `${c}:refs/heads/main`], a)
      } else {
        const cur = await oHead(l.branch)
        if (cur === l.head && rnd() < 0.8) await run('main', ['push', '-q', 'origin', '--delete', l.branch], board)
        landedHeads.push({ branch: l.branch, head: l.head })
      }
    }
    if (k === 'could-not-check') steps.get(l.step)?.ccHeads.push(l.head)
    alive.delete(l.pid)
    land = null
    if (!k.startsWith('noline')) landings.push({ at: clock, by: l.by, branch: l.branch, head: l.head, result: k === 'landed' ? 'landed' : k === 'rolled-back' ? 'rolled-back' : k === 'rollback-failed' ? 'rollback-failed' : 'refused', kind: k === 'own-merge' ? 'own-merge' : k, why: `why ${k}`, after, gateLog: null, open: [], failing: [] })
    count(`land ${k}`)
    say(`landing of ${l.branch} ended: ${k}`)
  }
  const EVENTS = ['go', 'go', 'go', 'go', 'go', 'bcommit', 'bcommit', 'bmerge', 'wcommit', 'wpush', 'main', 'main', 'mainc', 'bconf', 'force', 'withdraw', 'pause', 'pause', 'low', 'hold', 'hold', 'goon', 'move', 'out', 'gone', 'back', 'back', 'back', 'put', 'put', 'other', 'jump', 'jump', 'restart', 'landEnd', 'landEnd', 'landEnd', 'landStall', 'landStall', 'landPush', 'landPush']
  // Pause and Low end more often than they begin.
  const doEvent = async name => {
    if (moving) return
    moving = true
    try {
      if (name === 'mainc') await ext.main(true)
      else if (name === 'bconf') await ext.bcommit(true)
      else if (name === 'force') await ext.bcommit(false, true)
      else if (name === 'other' && otherLock === null && rnd() < 0.6) return
      else if (name === 'pause' && !paused && rnd() < 0.6) return
      else if (name === 'low' && level === 'full' && rnd() < 0.6) return
      else await ext[name]()
    } finally {
      moving = false
      // The driver's own change of the builder's folder or a branch (also one made in the middle of a look) is never the runner's.
      if (resnapshot !== null) await resnapshot()
    }
  }
  let resnapshot = null
  const never = () => new Promise(() => {})
  const git = async (args, { cwd } = {}) => {
    if (dead) return never()
    const cmd = args[0]
    if (faults.on && rnd() < 0.02) { eventInLook = true; await doEvent(pick(['bcommit', 'bmerge', 'wcommit', 'wpush', 'main', 'main', 'force', 'go', 'withdraw', 'pause', 'hold', 'out'])) }
    if (faults.on && rnd() < 0.004) { dead = true; say(`CRASH before git ${cmd}`); crash.f(); return never() }
    if (faults.on && cmd === 'ls-remote') {
      const r = rnd()
      if (r < 0.06) { say('ls fail'); return { code: 128, out: '', err: 'no net' } }
      if (r < 0.10) { say('ls empty'); return { code: 0, out: '', err: '' } }
      if (r < 0.13) { const d = await run('runner', args, cwd); say('ls no main'); return { ...d, out: d.out.split(/\r?\n/).filter(one => !one.endsWith('refs/heads/main')).join('\n') } }
    }
    if (faults.on && cmd === 'fetch' && rnd() < 0.05) { say('fetch fail'); return { code: 128, out: '', err: 'no net' } }
    if (faults.on && cmd === 'push') {
      const r = rnd()
      if (r < 0.2) { say('push fails before'); return { code: 1, out: '', err: 'lost' } }
      if (r < 0.4) { await run('runner', args, cwd); say('push answer lost'); return { code: 1, out: '', err: 'answer lost' } }
    }
    if (faults.on && ['merge-base', 'rev-list', 'show', 'cat-file', 'rev-parse', 'log'].includes(cmd) && rnd() < 0.01) { say(`${cmd} gives no answer`); return { code: -1, out: '', err: `git ${cmd} gave no answer (ended after 1 ms)` } }
    const d = await run('runner', args, cwd)
    if (dead) return never()
    if (faults.on && rnd() < 0.002) { dead = true; say(`CRASH after git ${cmd}`); crash.f(); return never() }
    return d
  }
  const ioFault = () => Object.assign(new Error('EIO'), { code: rnd() < 0.5 ? 'EIO' : 'EBUSY' })
  const stopped = () => Object.assign(new Error('board stopped'), { code: 'STOPPED' })
  const lineFs = {
    ...L.LINE_FILES,
    writeFile: async (...w) => { if (dead) throw stopped(); if (faults.on && rnd() < 0.04) { say('line write fails'); throw ioFault() } return L.LINE_FILES.writeFile(...w) },
    rename: async (...w) => { if (dead) throw stopped(); if (faults.on && rnd() < 0.02) { say('line rename fails'); throw ioFault() } return L.LINE_FILES.rename(...w) },
    readFile: async (...w) => { if (dead) throw stopped(); if (faults.on && rnd() < 0.03) { say('line read fails'); throw ioFault() } return readFile(...w) },
  }
  /** Whether the go covers `h`: its own head, or that plus commits by the runner or a clean builder's merge alone (an independent check). */
  const covers = async (g, h) => {
    if (g.head === h) return true
    if ((await run('x', ['merge-base', '--is-ancestor', g.head, h], board)).code !== 0) return false
    const who = (await run('x', ['log', '--format=%an', `${g.head}..${h}`, '^refs/remotes/origin/main'], board)).out.split('\n').filter(Boolean)
    return who.every(one => one === 'runner' || one === 'clean')
  }
  const startChecks = []
  const runLand = ({ branch, by, head }) => {
    let gosText = ''
    try { gosText = L.parseLine ? '' : '' } catch { gosText = '' }
    void gosText
    const st = [...steps.values()].find(one => one.branch === branch)
    if (paused) bad('started-while-stopped', `${branch} started while paused`)
    if (level !== 'full') bad('started-while-stopped', `${branch} started in Low`)
    if (otherLock !== null || land !== null) bad('started-beside-another', `${branch} started while another lands`)
    if (st.state !== 'in line') bad('started-out-of-line', `${branch} started while ${st.state}`)
    // The head that lands: the one the runner hands land.ps1 (fault 2); a runner without it (the old code) lands the board's local branch,
    // as the old land.ps1 did, so the landing is played with that head and the missing one is a problem of its own.
    let landHead = String(head ?? '')
    if (!/^[0-9a-f]{40}$/.test(landHead)) {
      bad('fault2-no-head', `${branch} started without the full head it lands (${head})`)
      landHead = execFileSync('git', ['rev-parse', `refs/heads/${branch}`], { cwd: board, encoding: 'utf8', windowsHide: true }).trim()
    }
    startChecks.push({ branch, head: landHead, at: lookN })
    const pid = ++pidN
    alive.add(pid)
    land = { step: st.id, branch, by, head: landHead, pid, lockFrom: settled || rnd() < 0.8 ? lookN : rnd() < 0.75 ? lookN + 2 : Infinity }
    st.startedHead = landHead
    say(`STARTED ${branch} ${landHead.slice(0, 7)}`)
    count('started')
    if (faults.on && !settled && rnd() < 0.06) { dead = true; say('CRASH right after the start'); crash.f() }
    return pid
  }
  const holder = () => (land !== null && lookN >= land.lockFrom ? { by: land.by, branch: land.branch, pid: land.pid, ageMs: 1000 } : otherLock)
  const apply = async body => {
    if (dead) return never()
    if (faults.on && rnd() < 0.05) { say(`api refuses ${body.action}`); return { ok: false, status: 409, why: 'the step file changed: read it again' } }
    const s = steps.get(body.id)
    if (body.action === 'line-stopped') { say(`note Main: ${body.why}`); return { ok: true } }
    if (body.action === 'line-said') {
      if (L.itemFor(await line(), body.id) === null) return { ok: false, status: 409, why: `${body.id} is not in the go-live line.` }
      // Part B's last check (2026-12-05, 2): as the API, the step itself must be in line (a leftover item is nobody's).
      if (s.state !== 'in line') return { ok: false, status: 409, why: `${body.id} is ${s.state}, not in the go-live line.` }
      say(`said ${body.id}: ${body.why}`)
      if (!faults.on) s.said += 1
      return { ok: true }
    }
    if (s.state !== 'in line') return { ok: false, status: 409, why: `${body.id} is ${s.state}, not in the go-live line.` }
    if (body.action === 'line-landed') {
      s.state = 'review'
      s.landed += 1
      say(`LANDED ${body.id} ${String(body.merged).slice(0, 7)}`)
      count('landed')
      await run('x', ['fetch', '-q', 'origin'], board)
      if ((await run('x', ['merge-base', '--is-ancestor', body.merged, 'origin/main'], board)).code !== 0) bad('landed-not-on-main', `${body.id} landed as ${body.merged.slice(0, 7)} but it is not on main`)
      const o = await oHead(s.branch)
      if (o !== null && (await run('x', ['merge-base', '--is-ancestor', o, 'refs/remotes/origin/main'], board)).code !== 0) bad('fault3-head-lost', `${body.id} said landed (${body.merged.slice(0, 7)}) while origin has ${s.branch} at ${o.slice(0, 7)}, which is not on main`)
      if (s.landed > 1) bad('landed-twice', `${body.id} landed twice`)
      return { ok: true }
    }
    if (body.action === 'line-returned') {
      s.state = 'refined'
      say(`RETURNED ${body.id}: ${body.why}`)
      const o = await oHead(s.branch)
      if (/gone from origin/.test(body.why)) {
        // (An event in the middle of this look may have brought the branch back after the runner read origin: no fault of the runner's.)
        if (o !== null && !eventInLook) bad('returned-wrongly', `${body.id} returned as gone, but origin has it`)
        if (paused || L.itemFor(await line(), body.id)?.held) bad('returned-wrongly', `${body.id} returned as gone while paused or held`)
        // Third look C: the head IN THE LINE went live: given back wrongly. A landed head the item moved on from (fault 3: a fix pushed while
        // it landed keeps the step in the line with the fix as its head) is told in History and decides nothing for the fix (seed 167).
        const lh = landedHeads.filter(one => one.branch === s.branch).at(-1)
        const headNow = L.itemFor(await line(), body.id)?.head ?? s.startedHead
        if (lh && lh.head === headNow) bad('returned-wrongly', `${body.id} returned as gone although ${lh.head.slice(0, 7)} is on main`)
      } else if (/conflicts in|leaves none of its own/.test(body.why) && o) {
        const t = await run('x', ['merge-tree', '--write-tree', 'refs/remotes/origin/main', o], board)
        if (/conflicts in/.test(body.why) && t.code === 0) bad('returned-wrongly', `${body.id} returned for a conflict that is none`)
      }
      return { ok: true }
    }
    return { ok: false, why: 'unknown' }
  }
  let cannotWarn = null
  const make = () => {
    dead = false
    cannotWarn = null
    return goliveRunner({
      dataDir: data, boardDir: board, git, runLand, readLandings: async () => landings.map(one => ({ ...one })), now: () => clock, paused: async () => paused, level: async () => level,
      lockBusy: () => { const h = holder(); return h === null ? null : `${h.by} lands ${h.branch}` }, lockHolder: holder, runs: pid => alive.has(pid) || pid === 99,
      stepState: async id => (faults.on && rnd() < 0.02 ? null : steps.get(id)?.state ?? null), apply, tempRoot: tmp, lineFs, warn: (step, words) => { cannotWarn = step === null ? null : words },
    })
  }
  let runner = make()
  /** Whether a could-not-check ending on `h` is of the same change as the item's `head` (the head, or the line's own merges on it). */
  const sameChange = async (h, head) => {
    if (h === head) return true
    if ((await run('x', ['merge-base', '--is-ancestor', h, head], board)).code !== 0) return false
    const who = (await run('x', ['log', '--format=%an', `${h}..${head}`, '^refs/remotes/origin/main'], board)).out.split('\n').filter(Boolean)
    return who.every(one => one === 'runner')
  }
  let eventInLook = false
  const look = async () => {
    clock += 30_000
    lookN += 1
    eventInLook = false
    const crashed = new Promise(resolve => { crash.f = () => resolve({ did: 'CRASH' }) })
    let out
    try { out = await Promise.race([runner.pass(), crashed]) } catch (error) { out = { did: 'threw', why: error.message } }
    if (out === undefined || out.did === undefined) bad('look-answer', `a look answered ${JSON.stringify(out)}`)
    if (dead) { await new Promise(resolve => setTimeout(resolve, 50)); runner = make(); say('restart after the crash') }
    if (out.did === 'threw' && !/EIO|EBUSY/.test(out.why)) bad('threw', out.why)
    for (const c of startChecks.splice(0)) {
      if (c.head === null) continue
      const gos = G.parseGos(await readFile(G.goFileOf(data), 'utf8').catch(() => ''))
      const g = G.goFor(gos, c.branch)
      if (g === null) bad('started-without-go', `${c.branch} started at ${c.head.slice(0, 7)} with no standing go`)
      else if (!(await covers(g, c.head))) bad('started-uncovered', `${c.branch} started at ${c.head.slice(0, 7)}, not covered by the go on ${g.head.slice(0, 7)}`)
    }
    say(`look ${lookN} -> ${out?.did} ${out?.step ?? ''} ${out?.why ?? ''}`)
    const l = await line()
    for (const s of steps.values()) {
      if (s.state === 'in line' && L.itemFor(l, s.id) === null) bad('lost', `${s.id} is in line but the line lost it`)
      const k = L.itemFor(l, s.id)
      if (k !== null && k.held && !s.heldSeen) {
        s.heldSeen = true
        // Fault 4: the line's own hold for could-not-check (`uncheckedTold`; Main's hold is another thing) needs two of them on the same
        // change; one on another head counts for nothing.
        if (k.uncheckedTold === true) {
          let same = 0
          for (const h of s.ccHeads) if (await sameChange(h, k.head)) same += 1
          if (same < 2) bad('fault4-held-early', `${s.id} held after ${same} could-not-check of its head ${k.head.slice(0, 7)} (${s.ccHeads.length} in all)`)
        }
      }
      if (k !== null && !k.held) s.heldSeen = false
    }
    // The builder's folder, its branch and the board's local refs: the runner changed none of them.
    const folderMoved = stateProblem("the builder's folder", folderBefore, await folderState(), (was, now) => ({ kind: 'fault2-folder-changed', why: `the builder's folder changed during a look: ${was.slice(0, 60)} -> ${now.slice(0, 60)}` }))
    if (folderMoved !== null) bad(folderMoved.kind, folderMoved.why)
    const refsMoved = stateProblem("the board's local branches", refsBefore, await boardRefs(), (was, now) => ({ kind: 'fault2-local-branch-moved', why: `the board's local branches moved during a look: ${was} -> ${now}` }))
    if (refsMoved !== null) bad(refsMoved.kind, refsMoved.why)
    count(`look ${out?.did}`)
    return out
  }
  const settleBefore = async () => { folderBefore = await folderState(); refsBefore = await boardRefs() }
  resnapshot = settleBefore
  if (rnd() < 0.8) for (let at = 0; at < 4; at += 1) await ext.go()
  if (rnd() < 0.6) await ext.main()
  for (const s of steps.values()) await putIn(s)
  await settleBefore()
  for (let at = 0; at < events; at += 1) {
    await doEvent(pick(EVENTS))
    if (rnd() < 0.5) await doEvent(pick(EVENTS))
    await settleBefore()
    await look()
    if (rnd() < 0.3) await look()
  }
  faults.on = false
  paused = false
  level = 'full'
  otherLock = null
  say('=== quiet')
  if (land !== null && rnd() < 0.7) await endLanding('landed')
  await L.updateLine(lineFile, l => { const k = L.withGoOn(l); return { ...k, items: k.items.map(one => ({ ...one, held: false })) } })
  if (rnd() < 0.6) {
    for (const s of steps.values()) {
      const h = await oHead(s.branch)
      if (h && s.state === 'in line') { const r = await recordGo({ branch: s.branch, head: h, by: 'chat 1', now: clock + 1, dataDir: data, lsRemote: lsR }); say(`final go ${s.id} ${h.slice(0, 7)} ${r.ok}`) }
    }
  }
  await settleBefore()
  let idle = 0
  let quiet = 0
  for (; quiet < quietLooks; quiet += 1) {
    if (land !== null && quiet % 2 === 1) await endLanding('landed')
    await settleBefore()
    const o = await look()
    const l = await line()
    if (l.stopped) await ext.goon()
    // A fault's wait is skipped (the clock jumps to it), so a retry never counts as idle time.
    const retry = l.items.map(one => one.retryAt).filter(at => Number.isFinite(at) && at > clock)
    if (retry.length > 0 && land === null) clock = Math.max(...retry)
    const waiting = l.items.every(one => one.state === 'waiting' && !(Number.isFinite(one.retryAt) && one.retryAt > clock))
    if (o.did === 'none' && land === null && waiting) idle += 1; else idle = 0
    if (idle >= 3) break
    if (l.items.length === 0 && quiet > 2) break
  }
  // Nothing changes without an event: three more looks say and start nothing.
  const saidBefore = [...steps.values()].map(one => one.said).join(',')
  for (let at = 0; at < 3; at += 1) { await settleBefore(); const o = await look(); if (o.did !== 'none' && o.did !== 'landing') bad('moves-without-event', `look ${lookN} did ${o.did} with nothing new`) }
  if ([...steps.values()].map(one => one.said).join(',') !== saidBefore) bad('says-without-event', 'History lines written with nothing new')
  const l = await line()
  const gos = await G.readGos(G.goFileOf(data))
  await run('x', ['fetch', '-q', 'origin'], board)
  for (const s of steps.values()) {
    const k = L.itemFor(l, s.id)
    if (s.state !== 'in line') { if (k !== null) bad('left-behind', `${s.id} is ${s.state} but still in the line file (${k.state})`); continue }
    if (k === null) { bad('lost', `${s.id}: lost`); continue }
    const h = await oHead(s.branch)
    const g = G.goFor(gos, s.branch)
    // A landing left behind: one whose land.ps1 never ran (no pid, no start seen for this head: fault 5), or one never settled (fault 1).
    if (k.state === 'landing' && k.pid === null && s.startedHead !== k.head) bad('fault5-landing-never-started', `${s.id} is 'landing' at the end without a pid, and nothing started for ${k.head.slice(0, 7)}`)
    else if (k.state === 'landing') bad('fault1-stuck-landing', `${s.id} is still landing at the end (pid ${k.pid}, goneAt ${k.goneAt})`)
    else if (k.held) say(`${s.id} held at the end (${k.unchecked})`)
    else if (h === null) bad('waits-without-branch', `${s.id} waits with no branch on origin`)
    else if (k.head !== h) bad('head-not-origins', `${s.id} head ${k.head.slice(0, 7)} is not origin's ${h.slice(0, 7)}`)
    else if (g !== null && await covers(g, h)) bad('approved-waits', `${s.id} approved (go ${g.head.slice(0, 7)} covers ${h.slice(0, 7)}) but waits: ${k.goWhy}`)
    else if (k.waitsGo !== true) bad('waits-without-words', `${s.id} waits without words: ${JSON.stringify(k)}`)
    else if (!k.goWhy.includes(h.slice(0, 8))) bad('waits-wrong-words', `${s.id} waits with words on another head: ${k.goWhy} (origin ${h.slice(0, 8)})`)
    if (s.said > 12) bad('says-too-much', `${s.id} got ${s.said} History lines in the quiet part`)
  }
  if (cannotWarn) bad('warning-stands', `a warning stands at the end: ${cannotWarn}`)
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {})
  return { problems, counts, log, looks: lookN }
}
