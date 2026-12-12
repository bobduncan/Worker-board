// S12 (2026-12-06): a run's temporary files go to the project's own .heavy folder beside the main checkout, when it exists, so the
// person can exclude that one folder from the virus scan (Defender took 2.5 cores mean, 5.3 at most, during a go-live check). Both
// rules, tools/test.mjs heavyRoot and land.ps1 Get-HeavyRoot, give the same folder. Made-up repositories in a scratch folder only.
// Mutants: the .heavy folder never used; the TMP/TEMP of the run not set; land.ps1's default left at the system temp; the queue's
// lock folder not passed on, or not read (chat 1's review: a test child would meet another lock and run beside a gate).
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { basename, dirname, join } from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { modeFileOf } from '../src/cpuTopology.mjs'
import { lockPath, runLogPath } from '../tools/one-at-a-time.mjs'
import { heavyRoot } from '../src/heavyRoot.mjs'
import { runTests } from '../tools/test.mjs'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name)))
const git = (dir, ...args) => {
  const out = spawnSync('git', ['-C', dir, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args], { env, encoding: 'utf8', windowsHide: true })
  assert.equal(out.status, 0, out.stderr)
}
const same = path => realpathSync.native(path).toLowerCase()

/** A made-up project: proj/repo (a repository with one commit) and proj/wt (a worktree of it); `heavy` makes proj/.heavy. */
function project(heavy) {
  const top = mkdtempSync(join(os.tmpdir(), 'heavy-root-'))
  const repo = join(top, 'repo')
  mkdirSync(repo)
  git(repo, 'init', '-q')
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'one')
  git(repo, 'worktree', 'add', '-q', '--detach', join(top, 'wt'))
  if (heavy) mkdirSync(join(top, '.heavy'))
  return { top, repo, wt: join(top, 'wt'), heavy: join(top, '.heavy') }
}

test('heavyRoot: the project\'s .heavy folder beside the main checkout, from the checkout and from a worktree; the system temp without it', { timeout: 60_000 }, () => {
  const made = project(true)
  const bare = project(false)
  try {
    assert.equal(same(heavyRoot(made.repo)), same(made.heavy))
    assert.equal(same(heavyRoot(made.wt)), same(made.heavy), 'a worktree (a go-live\'s own checkout) finds the same folder')
    assert.equal(heavyRoot(bare.repo), os.tmpdir())
    assert.equal(heavyRoot(bare.wt), os.tmpdir())
    // No repository, or git does not answer: the system temp.
    assert.equal(heavyRoot(made.top, { run: () => ({ status: 128, stdout: '' }) }), os.tmpdir())
    assert.equal(heavyRoot(made.top, { run: () => { throw new Error('no git') } }), os.tmpdir())
  } finally {
    for (const one of [made, bare]) rmSync(one.top, { recursive: true, force: true })
  }
})

test('runTests puts its folders in the temp it is given, and gives what it starts that TMP and TEMP', { timeout: 30_000 }, async () => {
  const temp = mkdtempSync(join(os.tmpdir(), 'heavy-run-'))
  try {
    const child = new EventEmitter()
    child.stdout = new PassThrough()
    child.stderr = new PassThrough()
    let given = null
    const out = new PassThrough().resume()
    const code = await runTests({
      files: ['test/a.test.mjs'], cores: 2, setPriority: () => {}, watchMs: 5, out, err: out, cwd: temp, temp,
      env: { WORKER_BOARD_HOME: join(temp, 'no-boards') },
      start: (_node, _args, options) => {
        given = options.env
        setImmediate(() => child.emit('close', 0))
        return child
      },
    })
    assert.equal(code, 0)
    assert.equal(given.TMP, temp)
    assert.equal(given.TEMP, temp)
    assert.ok(given.WORKER_BOARD_TEST_APPS.startsWith(join(temp, 'test-apps-')), given.WORKER_BOARD_TEST_APPS)
    // The queue's lock stays this PC's: what it starts meets the same lock file and mode file as this process.
    assert.equal(given.HEAVY_RUN_LOCK_DIR, process.env.HEAVY_RUN_LOCK_DIR || os.tmpdir())
    const kid = { ...given, HEAVY_RUN_LOCK: '' }
    assert.equal(lockPath(kid), lockPath({ ...process.env, HEAVY_RUN_LOCK: '' }))
    assert.equal(modeFileOf(kid), modeFileOf({ ...process.env, HEAVY_RUN_LOCK: '' }))
    // The folder is read, whatever the process's own temp is.
    const far = join(temp, 'pc-temp')
    assert.equal(lockPath({ HEAVY_RUN_LOCK_DIR: far }), join(far, 'one-heavy-run.lock'))
    assert.equal(modeFileOf({ HEAVY_RUN_LOCK_DIR: far }), join(far, 'one-heavy-run.lock.mode.json'))
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
})

test('runTests without a temp, in a project with a .heavy folder: its folders and what it starts are under .heavy (chat 1\'s review, 7)', { timeout: 60_000 }, async () => {
  const made = project(true)
  try {
    const child = new EventEmitter()
    child.stdout = new PassThrough()
    child.stderr = new PassThrough()
    let given = null
    const out = new PassThrough().resume()
    const code = await runTests({
      files: ['test/a.test.mjs'], cores: 2, setPriority: () => {}, watchMs: 5, out, err: out, cwd: made.wt,
      env: { WORKER_BOARD_HOME: join(made.top, 'no-boards') },
      start: (_node, _args, options) => {
        given = options.env
        setImmediate(() => child.emit('close', 0))
        return child
      },
    })
    assert.equal(code, 0)
    assert.equal(same(given.TEMP), same(made.heavy))
    assert.equal(same(given.TMP), same(made.heavy))
    // Gone after the run: its folder and its name.
    assert.equal(same(dirname(given.WORKER_BOARD_TEST_APPS)), same(made.heavy))
    assert.match(basename(given.WORKER_BOARD_TEST_APPS), /^test-apps-/)
  } finally {
    rmSync(made.top, { recursive: true, force: true })
  }
})

test('land.ps1 Get-HeavyRoot gives what heavyRoot gives, and is the default tempRoot', { timeout: 60_000, skip: process.platform !== 'win32' && 'land.ps1 is a Windows PowerShell script' }, () => {
  const land = readFileSync(join(ROOT, 'tools', 'land.ps1'), 'utf8').replace(/\r\n/g, '\n')
  const from = land.indexOf('function Get-HeavyRoot')
  assert.ok(from > 0)
  const fn = land.slice(from, land.indexOf('\n}\n', from) + 3)
  assert.match(land, /\$script:tempRoot = Get-Full \(Get-Setting 'tempRoot' \(Get-HeavyRoot \$script:mainDir\)\)/)
  const made = project(true)
  const bare = project(false)
  try {
    const harness = join(made.top, 'heavy.ps1')
    writeFileSync(harness, [fn, 'Get-HeavyRoot $args[0]', 'Get-HeavyRoot $args[1]'].join('\n'))
    const out = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', harness, made.repo, bare.repo], { encoding: 'utf8', windowsHide: true, timeout: 50_000 })
    assert.equal(out.status, 0, out.stderr)
    const [withHeavy, without] = out.stdout.trim().split(/\r?\n/)
    assert.equal(same(withHeavy), same(heavyRoot(made.repo)))
    assert.equal(same(without), same(process.env.TEMP))
  } finally {
    for (const one of [made, bare]) rmSync(one.top, { recursive: true, force: true })
  }
})

test('B1886 (B1824 remark 5): the lock, the mode file and the runs file sit side by side for HEAVY_RUN_LOCK, for HEAVY_RUN_LOCK_DIR and for neither', () => {
  // tools/one-at-a-time.mjs is copied byte for byte into the game (no src/ there), so src/cpuTopology.mjs keeps its own written-out copy of
  // the lock's place on purpose; this test holds the three places in one folder, so a place written out a second time that drifts fails here.
  const far = join(os.tmpdir(), 'b1886-far')
  const cases = [
    ['HEAVY_RUN_LOCK', { HEAVY_RUN_LOCK: join(far, 'own.lock'), HEAVY_RUN_LOCK_DIR: '' }, join(far, 'own.lock')],
    ['HEAVY_RUN_LOCK_DIR', { HEAVY_RUN_LOCK: '', HEAVY_RUN_LOCK_DIR: far }, join(far, 'one-heavy-run.lock')],
    ['neither', { HEAVY_RUN_LOCK: '', HEAVY_RUN_LOCK_DIR: '' }, join(os.tmpdir(), 'one-heavy-run.lock')],
  ]
  for (const [what, env, lock] of cases) {
    assert.equal(lockPath(env), lock, what)
    assert.equal(modeFileOf(env), `${lock}.mode.json`, what)
    assert.equal(runLogPath(env), `${lock}.runs.jsonl`, what)
  }
})
