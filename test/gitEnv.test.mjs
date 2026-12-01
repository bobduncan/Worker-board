// F125 (2026-12-01): tests whose environment named another repository (GIT_DIR) wrote their settings, commits and branches into it.
// Each case here has a made-up second repository, in a temporary folder of its own, that the environment names. A program that makes
// a repository of its own must leave every byte of the second one as it was. The same program without the protection changes it
// (the control of each case), so a case that proves nothing fails. No real repository is named anywhere.

import './noGitEnv.mjs'

import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import test, { after } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { GIT_PLACE, clearGitPlace, isGitPlace } from '../src/gitEnv.mjs'
import * as queue from '../tools/one-at-a-time.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const HELPER = pathToFileURL(join(ROOT, 'test', 'noGitEnv.mjs')).href
const scratch = mkdtempSync(join(realpathSync.native(tmpdir()), 'git-env-test-'))
let counter = 0
after(() => rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }))

const { NODE_TEST_CONTEXT: _context, ...own } = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('HEAVY_RUN_') && name !== 'GOLIVE_EVENTS'))
const folder = name => {
  const dir = join(scratch, `${name}-${++counter}`)
  mkdirSync(dir)
  return dir
}

/** The made-up second repository: a commit, a branch and settings of its own. */
function second() {
  const dir = folder('second')
  const git = (...args) => execFileSync('git', ['-C', dir, '-c', 'commit.gpgsign=false', ...args], { env: own, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  git('init', '-q', '-b', 'main')
  git('config', 'user.name', 'Second')
  git('config', 'user.email', 'second@example.invalid')
  writeFileSync(join(dir, 'kept.txt'), 'kept\n')
  git('add', '-A')
  git('commit', '-q', '-m', 'the second repository')
  git('branch', 'kept')
  return dir
}

/** Every file of `dir` (its .git too) with its content's hash, and every folder. */
function every(dir) {
  const all = {}
  const walk = at => {
    for (const one of readdirSync(at, { withFileTypes: true })) {
      const file = join(at, one.name)
      if (one.isDirectory()) { all[`${relative(dir, file)}/`] = 'a folder'; walk(file) } else all[relative(dir, file)] = createHash('sha256').update(readFileSync(file)).digest('hex')
    }
  }
  walk(dir)
  return all
}

/** What the tests of the incident do: a repository of their own, with settings, a commit, a branch and a bare one. */
const MAKES = `import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
test('makes a repository of its own', () => {
  const dir = mkdtempSync(join(process.env.MADE_IN, 'own-'))
  const git = (...args) => execFileSync('git', ['-C', dir, '-c', 'commit.gpgsign=false', ...args], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  git('init', '-q', '-b', 'main')
  git('config', 'user.name', 'Gardener')
  git('config', 'user.email', 'gardener@example.com')
  git('config', 'core.autocrlf', 'false')
  writeFileSync(join(dir, 'own.txt'), 'own')
  git('add', '-A')
  git('commit', '-q', '-m', 'first')
  git('branch', 'b6-paths')
  git('init', '-q', '--bare', join(dir, 'remote.git'))
})
`

/** A path as git writes it. With backslashes before .git, `git init` takes the repository for a bare one, and the rest stops early. */
const slashed = (...parts) => join(...parts).replaceAll(String.fromCharCode(92), '/')
/** The ways the environment can name the second repository, each with what it names. */
const WAYS = {
  'GIT_DIR': dir => ({ GIT_DIR: slashed(dir, '.git') }),
  'GIT_DIR and GIT_WORK_TREE': dir => ({ GIT_DIR: slashed(dir, '.git'), GIT_WORK_TREE: slashed(dir) }),
  'GIT_INDEX_FILE': dir => ({ GIT_INDEX_FILE: slashed(dir, '.git', 'index') }),
  'GIT_OBJECT_DIRECTORY': dir => ({ GIT_OBJECT_DIRECTORY: slashed(dir, '.git', 'objects') }),
  'GIT_COMMON_DIR with GIT_DIR': dir => ({ GIT_DIR: slashed(dir, '.git'), GIT_COMMON_DIR: slashed(dir, '.git') }),
}

/** Runs `args` with node in `dir`, its environment naming the second repository `way` says; answers whether that one is unchanged, and what was said. */
function runs(way, args, { cwd, env = {} } = {}) {
  const named = second()
  const before = every(named)
  const out = spawnSync(process.execPath, args, { cwd: cwd ?? scratch, env: { ...own, MADE_IN: folder('made'), ...env, ...way(named) }, encoding: 'utf8', windowsHide: true, timeout: 60000 })
  const now = every(named)
  return { same: JSON.stringify(now) === JSON.stringify(before), changed: [...new Set([...Object.keys(before), ...Object.keys(now)])].filter(file => before[file] !== now[file]), status: out.status, said: `${out.stdout}${out.stderr}` }
}

const made = (name, first) => {
  const file = join(folder(name), 'made.test.mjs')
  writeFileSync(file, `${first}${MAKES}`)
  return file
}

for (const [name, way] of Object.entries(WAYS)) {
  test(`${name}: a test file with the helper first leaves the second repository byte for byte as it was; without the helper it does not`, { timeout: 60000 }, () => {
    const safe = runs(way, ['--test', made('safe', `import '${HELPER}'\n`)])
    assert.deepEqual(safe.changed, [], safe.said)
    assert.equal(safe.status, 0, safe.said)
    const control = runs(way, ['--test', made('control', '')])
    assert.equal(control.same, false, `the control changed nothing: ${control.said}`)
  })
}

test('GIT_DIR in the control: its settings, a branch, its log and its index, as on 2026-12-01', { timeout: 60000 }, () => {
  const { changed, said } = runs(WAYS.GIT_DIR, ['--test', made('control', '')])
  const git = changed.map(file => file.replaceAll('\\', '/'))
  for (const file of ['.git/config', '.git/refs/heads/b6-paths', '.git/logs/HEAD', '.git/index']) assert.ok(git.includes(file), `${file} of ${git.join(', ')}: ${said}`)
})

test('tools/test.mjs and one-at-a-time.mjs start their runs without the variables, also for a test file without the helper', { timeout: 90000 }, () => {
  const bare = made('bare', '')
  const byRunner = runs(WAYS.GIT_DIR, [join(ROOT, 'tools', 'test.mjs'), bare], { cwd: ROOT, env: { HEAVY_RUN_LOCK: join(folder('lock'), 'heavy.lock') } })
  assert.deepEqual([byRunner.changed, byRunner.status], [[], 0], byRunner.said)
  const byQueue = runs(WAYS.GIT_DIR, [join(ROOT, 'tools', 'one-at-a-time.mjs'), 'f125', '--', 'node', '--test', bare], { env: { HEAVY_RUN_LOCK: join(folder('lock'), 'heavy.lock'), HEAVY_RUN_POLL_MS: '50' } })
  assert.deepEqual([byQueue.changed, byQueue.status], [[], 0], byQueue.said)
  const inside = runs(WAYS.GIT_DIR, [join(ROOT, 'tools', 'one-at-a-time.mjs'), 'f125', '--', 'node', '--test', bare], { env: { HEAVY_RUN_LOCK: join(folder('lock'), 'heavy.lock'), HEAVY_RUN_HELD: '1' } })
  assert.deepEqual([inside.changed, inside.status], [[], 0], inside.said)
})

// The board's own git calls are not protected by themselves (layer 2 of F125): this shows what a board gets from the test that starts it.
test('a board that a test starts gets none of the variables: its environment is the test\'s own', { timeout: 60000 }, () => {
  const probe = join(folder('probe'), 'probe.mjs')
  writeFileSync(probe, `import { writeFileSync } from 'node:fs'
writeFileSync(process.env.PROBE_OUT, JSON.stringify({ main: process.argv[1], names: Object.keys(process.env).filter(name => /^GIT_(?:DIR|WORK_TREE|INDEX_FILE|CONFIG_COUNT|CONFIG_KEY_0)$/i.test(name)) }))
process.exit(0)
`)
  // As the board tests start one (whoamiBoard): server.mjs with the test's environment. The probe is loaded first and ends it there.
  const starts = first => `${first}import { spawnSync } from 'node:child_process'
import test from 'node:test'
test('starts a board', () => { spawnSync(process.execPath, ['--import', ${JSON.stringify(pathToFileURL(probe).href)}, ${JSON.stringify(join(ROOT, 'server.mjs'))}], { env: { ...process.env, WORKER_BOARD_CHILD: '1' }, windowsHide: true }) })
`
  const names = first => {
    const dir = folder('board')
    const file = join(dir, 'board.test.mjs')
    const out = join(dir, 'names.json')
    writeFileSync(file, starts(first))
    const ran = runs(at => ({ ...WAYS['GIT_DIR and GIT_WORK_TREE'](at), GIT_INDEX_FILE: join(at, '.git', 'index'), GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'user.name', GIT_CONFIG_VALUE_0: 'x' }), ['--test', file], { env: { PROBE_OUT: out } })
    assert.equal(ran.status, 0, ran.said)
    const said = JSON.parse(readFileSync(out, 'utf8'))
    assert.match(said.main, /server\.mjs$/)
    return said.names.map(name => name.toUpperCase()).sort()
  }
  assert.deepEqual(names(`import '${HELPER}'\n`), [])
  assert.deepEqual(names(''), ['GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_DIR', 'GIT_INDEX_FILE', 'GIT_WORK_TREE'], 'the control')
})

test('the list: all that git itself says names a repository, the same in both tools; what names none stays', () => {
  const git = execFileSync('git', ['rev-parse', '--local-env-vars'], { cwd: scratch, env: own, encoding: 'utf8', windowsHide: true }).trim().split(/\r?\n/)
  assert.ok(git.includes('GIT_DIR'))
  assert.deepEqual(git.filter(name => !isGitPlace(name)), [])
  assert.deepEqual(queue.GIT_PLACE, GIT_PLACE)
  assert.equal(new Set(GIT_PLACE).size, GIT_PLACE.length)
  const gone = { GIT_DIR: 'a', git_work_tree: 'b', GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'user.name', GIT_CONFIG_VALUE_12: 'x', GIT_NAMESPACE: 'n' }
  const stays = { GIT_EDITOR: 'true', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: 'file', GIT_SSH_COMMAND: 'ssh', GIT_AUTHOR_NAME: 'n', PATH: 'p', MY_GIT_DIR: 'm' }
  for (const isPlace of [isGitPlace, queue.isGitPlace]) {
    assert.deepEqual(Object.keys({ ...gone, ...stays }).filter(isPlace), Object.keys(gone))
  }
  const env = { ...gone, ...stays }
  assert.equal(clearGitPlace(env), env)
  assert.deepEqual(env, stays)
})
