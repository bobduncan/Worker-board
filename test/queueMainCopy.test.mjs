// F168 part B, P1 (chat 2, 2026-12-12; chat 1's four conditions of that day): real queue runs use the main checkout's copy of
// tools/one-at-a-time.mjs. B1643's gate waited 23 minutes behind a worktree's own copy from before B1901's bound: a worktree's copy may be
// days old. A worktree's copy whose lock is the PC's default (no HEAVY_RUN_LOCK, its folder the temp folder), that is no gate
// (HEAVY_RUN_FIRST: the branch's own copy, which land.ps1 checks out at the head in its gate worktree) and no run under another
// (HEAVY_RUN_HELD), runs the main checkout's copy in its own process (its exported cli), so a stop by command line or TaskStop reaches the
// lock holder. HEAVY_RUN_OWN_COPY=1 keeps its own copy, and says so.
// Every case runs in a temporary main checkout with a worktree of it; the PC's default lock is a temporary folder (HEAVY_RUN_LOCK_DIR, the
// seam, and the child's TEMP and TMP, so that it is the temp folder too), so no case ever meets the real lock.
import '../src/gitEnv.mjs' // first (F125)
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { LOCK_NAME, mainCopyOf, OWN_COPY_WHY, ownCopyWhy } from '../tools/one-at-a-time.mjs'
import { waitFor } from './waitFor.mjs'

const HELPER = fileURLToPath(new URL('../tools/one-at-a-time.mjs', import.meta.url))
const same = (one, other) => realpathSync(one).toLowerCase() === realpathSync(other).toLowerCase()
const gitIn = (dir, ...args) => {
  const ran = spawnSync('git', ['-C', dir, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { encoding: 'utf8', windowsHide: true })
  assert.equal(ran.status, 0, `git ${args.join(' ')}: ${ran.stderr}`)
  return ran.stdout.trim()
}

/** A main checkout with this copy of the queue committed, a worktree of it, and the folder of the PC's default lock, all temporary. */
function world(t) {
  const root = mkdtempSync(join(os.tmpdir(), 'queue-copy-'))
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }))
  const main = join(root, 'main')
  const wt = join(root, 'wt')
  const locks = join(root, 'locks')
  mkdirSync(join(main, 'tools'), { recursive: true })
  mkdirSync(locks)
  copyFileSync(HELPER, join(main, 'tools', 'one-at-a-time.mjs'))
  gitIn(main, 'init', '-q')
  gitIn(main, 'add', '-A')
  gitIn(main, 'commit', '-q', '-m', 'the queue')
  gitIn(main, 'worktree', 'add', '-q', '--detach', wt)
  return { root, main, wt, locks, mainCopy: join(main, 'tools', 'one-at-a-time.mjs'), wtCopy: join(wt, 'tools', 'one-at-a-time.mjs') }
}

/** No queue words of this run's own (a gate's fence, its lock, its first class) and no test context: the PC's default lock is `locks`. */
const envOf = (w, extra = {}) => {
  const plain = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(?:HEAVY_RUN|GOLIVE|NODE_TEST)_/i.test(name)))
  return { ...plain, HEAVY_RUN_LOCK_DIR: w.locks, TEMP: w.locks, TMP: w.locks, HEAVY_RUN_POLL_MS: '50', HEAVY_RUN_SLOTS: '1', ...extra }
}
const run = (copy, args, env, cwd) => spawnSync(process.execPath, [copy, ...args], { cwd, env, encoding: 'utf8', windowsHide: true, timeout: 60_000 })
const OWN = ['node', '-e', "console.log('own copy ran')"]
/** Whether the command ran (its own line; the made-up main copy quotes the command, never as a line of its own). */
const ranOwn = (out) => out.split(/\r?\n/).includes('own copy ran')
/** A made-up main copy: it says what it was given and in which process, and ends with 7. */
const MADE_UP = 'export async function cli(argv) { console.log(JSON.stringify({ main: true, argv, pid: process.pid })); return 7 }\n'

test('F168 P1: which copy runs: a gate, a run under another, a lock of its own and HEAVY_RUN_OWN_COPY keep their own; anything else on the PC\'s default lock goes to the main checkout\'s', () => {
  assert.equal(ownCopyWhy({}), null)
  // Chat 1's review, P1-4: a lock folder that is not the temp folder is a test's (the same folder in other words is the temp folder).
  assert.equal(ownCopyWhy({ HEAVY_RUN_LOCK_DIR: 'C:/somewhere' }, 'C:\\Somewhere\\'), null)
  assert.match(ownCopyWhy({ HEAVY_RUN_LOCK_DIR: 'C:/somewhere' }, 'C:/temp'), /lock folder of its own/)
  assert.equal(ownCopyWhy({ HEAVY_RUN_LOCK_DIR: os.tmpdir() }), null)
  assert.match(ownCopyWhy({ HEAVY_RUN_FIRST: '1' }), /gate/)
  assert.match(ownCopyWhy({ HEAVY_RUN_HELD: '1' }), /under another/)
  assert.match(ownCopyWhy({ HEAVY_RUN_LOCK: 'C:/elsewhere/heavy.lock' }), /lock of its own/)
  assert.equal(ownCopyWhy({ HEAVY_RUN_OWN_COPY: '1' }), OWN_COPY_WHY)
  assert.equal(ownCopyWhy({ HEAVY_RUN_FIRST: '0', HEAVY_RUN_HELD: '0', HEAVY_RUN_OWN_COPY: '0' }), null)
})

test('F168 P1: a worktree\'s copy knows the main checkout\'s; the main checkout itself and a clone have none', (t) => {
  const w = world(t)
  assert.ok(same(mainCopyOf(w.wtCopy).copy, w.mainCopy), JSON.stringify(mainCopyOf(w.wtCopy)))
  assert.equal(mainCopyOf(w.mainCopy), null)
  const clone = join(w.root, 'clone')
  gitIn(w.root, 'clone', '-q', w.main, clone)
  assert.equal(mainCopyOf(join(clone, 'tools', 'one-at-a-time.mjs')), null)
  // A bare repository's worktree: no main checkout (its parent folder is none).
  const bare = join(w.root, 'bare.git')
  gitIn(w.root, 'clone', '-q', '--bare', w.main, bare)
  gitIn(bare, 'worktree', 'add', '-q', '--detach', join(w.root, 'bare-wt'))
  assert.equal(mainCopyOf(join(w.root, 'bare-wt', 'tools', 'one-at-a-time.mjs')), null)
  // A main checkout without the file: no copy, and why.
  rmSync(w.mainCopy)
  assert.deepEqual([mainCopyOf(w.wtCopy).copy, /has no tools/.test(mainCopyOf(w.wtCopy).why)], [null, true])
})

test('F168 P1: on the PC\'s default lock a worktree\'s copy runs the main checkout\'s, in its own process, with the same words, and ends with its code', (t) => {
  const w = world(t)
  writeFileSync(w.mainCopy, MADE_UP)
  const args = ['yield:try', '--', ...OWN]
  const ran = run(w.wtCopy, args, envOf(w), w.wt)
  assert.equal(ran.status, 7, ran.stderr)
  assert.deepEqual(JSON.parse(ran.stdout.trim().split('\n').at(-1)), { main: true, argv: args, pid: ran.pid })
  assert.equal(ranOwn(ran.stdout), false)
  assert.match(ran.stderr, /^one-at-a-time: yield:try runs the main checkout's copy of the queue \(.+one-at-a-time\.mjs\)$/m)
})

test('F168 P1: a gate and its rerun alone (HEAVY_RUN_FIRST), a run under another, a lock of its own, a lock folder other than the temp folder and HEAVY_RUN_OWN_COPY run their own copy; only HEAVY_RUN_OWN_COPY says so', (t) => {
  const w = world(t)
  writeFileSync(w.mainCopy, MADE_UP)
  mkdirSync(join(w.locks, 'elsewhere'))
  for (const [label, extra] of [['gate', { HEAVY_RUN_FIRST: '1' }], ['rerun', { HEAVY_RUN_FIRST: '1' }], ['inner', { HEAVY_RUN_HELD: '1' }], ['test', { HEAVY_RUN_LOCK: join(w.locks, 'own.lock') }], ['seam', { HEAVY_RUN_LOCK_DIR: join(w.locks, 'elsewhere') }], ['yield:rules', { HEAVY_RUN_OWN_COPY: '1' }]]) {
    const ran = run(w.wtCopy, [label, '--', ...OWN], envOf(w, extra), w.wt)
    assert.equal(ran.status, 0, `${label}: ${ran.stderr}`)
    assert.ok(ranOwn(ran.stdout), label)
    assert.doesNotMatch(`${ran.stdout}${ran.stderr}`, /"main":true|runs the main checkout's copy/, label)
    const says = /runs this worktree's own copy of the queue \(HEAVY_RUN_OWN_COPY=1\), not the main checkout's/.test(ran.stderr)
    assert.equal(says, label === 'yield:rules', `${label}: ${ran.stderr}`)
  }
})

test('F168 P1: a main checkout\'s copy from before this rule (no cli) or one that cannot be loaded leaves the worktree\'s copy to run, and it says why', (t) => {
  const w = world(t)
  for (const [text, why] of [['export const OLD = 1\n', /the main checkout's copy is older \(it has no cli\)/], ['this is no module {\n', /could not load the main checkout's copy/]]) {
    writeFileSync(w.mainCopy, text)
    const ran = run(w.wtCopy, ['yield:try', '--', ...OWN], envOf(w), w.wt)
    assert.equal(ran.status, 0, ran.stderr)
    assert.ok(ranOwn(ran.stdout))
    assert.match(ran.stderr, why)
  }
})

test('F168 P1: the lock holder is the process that was started (a stop by command line or TaskStop reaches it), and the lock names the main checkout\'s copy', async (t) => {
  const w = world(t)
  const flag = join(w.root, 'flag')
  const child = spawn(process.execPath, [w.wtCopy, 'yield:hold', '--', 'node', '-e', `const fs = require('fs'); const end = Date.now() + 60000; (function look() { if (fs.existsSync(${JSON.stringify(flag)}) || Date.now() > end) return; setTimeout(look, 50) })()`], { cwd: w.wt, env: envOf(w), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  let err = ''
  child.stderr.on('data', (chunk) => (err += chunk))
  const ended = new Promise((done) => child.on('close', (code) => done(code)))
  // The world's folder goes in its own after hook, which runs first: the flag only while it is there.
  t.after(() => {
    if (existsSync(w.root)) writeFileSync(flag, '')
    child.kill()
  })
  const lockFile = join(w.locks, LOCK_NAME)
  const held = await waitFor(() => {
    try {
      return JSON.parse(readFileSync(lockFile, 'utf8'))
    } catch {
      return null
    }
  }, `the lock in ${lockFile} (${err})`, 30_000)
  assert.equal(held.pid, child.pid)
  assert.ok(same(held.script, w.mainCopy), held.script)
  assert.match(err, /runs the main checkout's copy of the queue/)
  writeFileSync(flag, '')
  assert.equal(await ended, 0, err)
  assert.equal(existsSync(lockFile), false, 'the lock is given back')
})

test('F168 P1: the copy refuses an unknown argument loudly and never reads a flag as a value, on its own and through the main checkout\'s', (t) => {
  const w = world(t)
  const own = envOf(w, { HEAVY_RUN_LOCK: join(w.locks, 'own.lock') })
  for (const [args, why] of [
    [['--frob', '--', ...OWN], /unknown argument "--frob"/],
    [['--hold-place', '50', '--bogus', '1'], /unknown argument "--bogus"/],
    [['--hold-place', '50', '--watch'], /--watch has no value/],
    [['--hold-place', '50', '--lock', '--max-ms', '5'], /--lock has no value/],
    [['--hold-place', '50', '--max-ms', '5', '--max-ms', '6'], /--max-ms is given twice/],
  ]) {
    const ran = run(w.wtCopy, args, own, w.wt)
    assert.equal(ran.status, 2, `${args.join(' ')}: ${ran.stderr}`)
    assert.match(ran.stderr, why, args.join(' '))
    assert.equal(ranOwn(ran.stdout), false)
  }
  // Through the main checkout's copy (the real one): a run with no command is refused there too.
  const through = run(w.wtCopy, ['yield:try', '--'], envOf(w), w.wt)
  assert.equal(through.status, 2, through.stderr)
  assert.match(through.stderr, /runs the main checkout's copy of the queue/)
  assert.match(through.stderr, /Usage: node tools\/one-at-a-time\.mjs <label> -- <command and its arguments>/)
})

// Chat 1 (2026-12-12, on B1920's switches file): the check also refuses a switch name it does not know, in the switches file beside the copy
// that runs (the main checkout's, through P1). Mutant: the switches file's names not checked.
test('F168 P1: a switches file that names a switch the copy does not know is refused, beside its own copy and beside the main checkout\'s; a known one runs', (t) => {
  const w = world(t)
  const own = envOf(w, { HEAVY_RUN_LOCK: join(w.locks, 'own.lock') })
  const beside = (copy) => join(copy, '..', 'one-at-a-time.switches.json')
  writeFileSync(beside(w.wtCopy), '{ "HEAVY_RUN_LOW_START": "1", "HEAVY_RUN_NEW_RULE": "1" }\n')
  const refused = run(w.wtCopy, ['test', '--', ...OWN], own, w.wt)
  assert.equal(refused.status, 2, refused.stderr)
  assert.match(refused.stderr, /names a switch this copy does not know \(HEAVY_RUN_NEW_RULE\): nothing was started/)
  assert.equal(ranOwn(refused.stdout), false)
  writeFileSync(beside(w.wtCopy), '{ "HEAVY_RUN_LOW_START": "1" }\n')
  const known = run(w.wtCopy, ['test', '--', ...OWN], own, w.wt)
  assert.equal(known.status, 0, known.stderr)
  assert.ok(ranOwn(known.stdout))
  // Through the main checkout's copy: its own switches file counts.
  writeFileSync(beside(w.mainCopy), '{ "HEAVY_RUN_OTHER": "0" }\n')
  const through = run(w.wtCopy, ['yield:try', '--', ...OWN], envOf(w), w.wt)
  assert.equal(through.status, 2, through.stderr)
  assert.match(through.stderr, /runs the main checkout's copy of the queue/)
  assert.match(through.stderr, /names a switch this copy does not know \(HEAVY_RUN_OTHER\)/)
})
