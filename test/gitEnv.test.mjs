// F125 (2026-12-01): tests whose environment named another repository (GIT_DIR) wrote their settings, commits and branches into it.
// Each case here has a made-up second repository, in a temporary folder of its own, that the environment names. Programs that run
// git for a folder of their own must leave every byte of the second one as it was: a test, the board's own git calls, a board that a
// test starts, both run tools, land.ps1 and install.ps1. Each case has a control: the same program without the import (or the
// line) must change it, so a case that proves nothing fails. No real repository is named anywhere.

import '../src/gitEnv.mjs' // first (F125)
import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import test, { after } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { GIT_PLACE, clearGitPlace, isGitPlace } from '../src/gitEnv.mjs'
import { gitRunner as carryGit } from '../src/carry/git.mjs'
import * as queue from '../tools/one-at-a-time.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const CLEARS = pathToFileURL(join(ROOT, 'src', 'gitEnv.mjs')).href
const onWindows = { skip: process.platform !== 'win32' && 'Windows PowerShell', timeout: 90000 }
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
const differing = (before, now) => [...new Set([...Object.keys(before), ...Object.keys(now)])].filter(file => before[file] !== now[file]).map(file => file.replaceAll('\\', '/'))

/** A path as git writes it. With backslashes before .git, `git init` takes the repository for a bare one, and the rest stops early. */
const slashed = (...parts) => join(...parts).replaceAll('\\', '/')
/** The ways the environment can name the second repository, each with what it names. */
const WAYS = {
  'GIT_DIR': dir => ({ GIT_DIR: slashed(dir, '.git') }),
  'GIT_DIR and GIT_WORK_TREE': dir => ({ GIT_DIR: slashed(dir, '.git'), GIT_WORK_TREE: slashed(dir) }),
  'GIT_INDEX_FILE': dir => ({ GIT_INDEX_FILE: slashed(dir, '.git', 'index') }),
  'GIT_OBJECT_DIRECTORY': dir => ({ GIT_OBJECT_DIRECTORY: slashed(dir, '.git', 'objects') }),
  'GIT_COMMON_DIR with GIT_DIR': dir => ({ GIT_DIR: slashed(dir, '.git'), GIT_COMMON_DIR: slashed(dir, '.git') }),
}

/** Runs `program` with an environment that names a new second repository; answers what changed in that one, its exit code and its words. */
function runs(way, program, args, { cwd = scratch, env = {} } = {}) {
  const named = second()
  const before = every(named)
  const out = spawnSync(program, args, { cwd, env: { ...own, MADE_IN: folder('made'), ...env, ...way(named) }, encoding: 'utf8', windowsHide: true, timeout: 60000 })
  return { changed: differing(before, every(named)), status: out.status, said: `${out.stdout}${out.stderr}` }
}
/** A repository of its own, for the git calls of a program. */
const mine = () => {
  const dir = folder('mine')
  execFileSync('git', ['-C', dir, 'init', '-q', '-b', 'main'], { env: own, windowsHide: true })
  return dir
}

/** What the tests of the incident do: a repository of their own, with settings, a commit, a branch and a bare one. */
const MAKES = `import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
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
const made = (name, first) => {
  const file = join(folder(name), 'made.test.mjs')
  writeFileSync(file, `${first}${MAKES}`)
  return file
}

/** A copy of what a board needs; `without`: with no import of src/gitEnv.mjs in it (the control). */
function copyOfBoard({ without = false, parts = ['server.mjs', 'run-game.mjs', 'start-board.mjs', 'package.json', 'src', 'public', 'roles', 'examples', 'fixtures'] } = {}) {
  const dir = folder('board')
  for (const part of parts) cpSync(join(ROOT, part), join(dir, part), { recursive: true })
  let taken = 0
  const walk = at => {
    for (const one of readdirSync(at, { withFileTypes: true })) {
      const file = join(at, one.name)
      if (one.isDirectory()) walk(file)
      else if (/\.mjs$/.test(one.name)) {
        const text = readFileSync(file, 'utf8')
        const now = text.replace(/^import '[./a-z]*\/gitEnv\.mjs'.*\r?\n/gm, () => { taken += 1; return '' })
        if (now !== text) writeFileSync(file, now)
      }
    }
  }
  if (without) {
    walk(dir)
    assert.ok(taken >= 6, `${taken} imports taken out`)
  }
  return dir
}

for (const [name, way] of Object.entries(WAYS)) {
  test(`${name}: a test file that imports src/gitEnv.mjs leaves the second repository byte for byte as it was; without the import it does not`, { timeout: 60000 }, () => {
    const safe = runs(way, process.execPath, ['--test', made('safe', `import '${CLEARS}'\n`)])
    assert.deepEqual([safe.changed, safe.status], [[], 0], safe.said)
    const control = runs(way, process.execPath, ['--test', made('control', '')])
    assert.notDeepEqual(control.changed, [], `the control changed nothing: ${control.said}`)
    // As on 2026-12-01: its settings, a branch, its log and its index.
    if (name === 'GIT_DIR') for (const file of ['.git/config', '.git/refs/heads/b6-paths', '.git/logs/HEAD', '.git/index']) assert.ok(control.changed.includes(file), `${file} of ${control.changed.join(', ')}: ${control.said}`)
  })
}

test('tools/test.mjs and one-at-a-time.mjs start their runs without the variables, also for a test file without the import', { timeout: 90000 }, () => {
  const bare = made('bare', '')
  const lock = () => ({ HEAVY_RUN_LOCK: join(folder('lock'), 'heavy.lock'), HEAVY_RUN_POLL_MS: '50' })
  const queued = [join(ROOT, 'tools', 'one-at-a-time.mjs'), 'f125', '--', 'node', '--test', bare]
  for (const [name, args, options] of [
    ['tools/test.mjs', [join(ROOT, 'tools', 'test.mjs'), bare], { cwd: ROOT, env: lock() }],
    ['one-at-a-time.mjs', queued, { env: lock() }],
    ['one-at-a-time.mjs under another run', queued, { env: { ...lock(), HEAVY_RUN_HELD: '1' } }],
  ]) {
    const out = runs(WAYS.GIT_DIR, process.execPath, args, options)
    assert.deepEqual([out.changed, out.status], [[], 0], `${name}: ${out.said}`)
  }
})

// The three runners everything in src and the board uses. src/folders.mjs starts git in a thread, which has the environment of its start.
test("the board's own git calls work on the folder they are given, not on the second repository; without the imports they do not", { timeout: 90000 }, () => {
  const calls = board => {
    const at = file => JSON.stringify(pathToFileURL(join(board, 'src', file)).href)
    return {
      'src/folders.mjs': `const { gitRunner } = await import(${at('folders.mjs')}); await gitRunner()(['-C', process.env.MINE, 'config', 'user.name', 'Board'])`,
      'src/goliveRunner.mjs': `const { gitCall } = await import(${at('goliveRunner.mjs')}); await gitCall(['config', 'user.name', 'Board'], { cwd: process.env.MINE })`,
      'src/carry/git.mjs': `const { gitRunner } = await import(${at('carry/git.mjs')}); await gitRunner()(process.env.MINE, ['config', 'user.name', 'Board'])`,
    }
  }
  const parts = ['src', 'package.json', 'tools']
  const call = (code, dir) => runs(WAYS.GIT_DIR, process.execPath, ['--input-type=module', '-e', `${code}; process.exit(0)`], { env: { MINE: dir } })
  const control = copyOfBoard({ without: true, parts })
  for (const [name, code] of Object.entries(calls(ROOT))) {
    const dir = mine()
    const safe = call(code, dir)
    assert.deepEqual([safe.changed, safe.status], [[], 0], `${name}: ${safe.said}`)
    assert.match(readFileSync(join(dir, '.git', 'config'), 'utf8'), /name = Board/, `${name}: its own folder got it`)
    const bare = call(calls(control)[name], mine())
    assert.deepEqual(bare.changed, ['.git/config'], `${name}, the control: ${bare.said}`)
  }
})

test('a variable that one call needs, given to that call alone, still works (src/carry/git.mjs gives ls-remote its GIT_CONFIG_PARAMETERS)', async () => {
  const dir = mine()
  const git = carryGit()
  assert.equal((await git(dir, ['config', 'f125.value'], { extraEnv: { GIT_CONFIG_PARAMETERS: "'f125.value=given'" } })).out.trim(), 'given')
  assert.notEqual((await git(dir, ['config', 'f125.value'])).code, 0, 'the next call has it no more')
})

test("a board that a test starts (its environment is the test's) starts git without the variables; without the imports it does not", { timeout: 90000 }, async () => {
  // The probe is loaded into the board itself. Once the board listens, it does what any git call of the board does, and ends it.
  const probe = join(folder('probe'), 'probe.mjs')
  writeFileSync(probe, `import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { Server } from 'node:net'
const listen = Server.prototype.listen
let done = false
Server.prototype.listen = function (...args) {
  this.once('listening', () => {
    if (done || this.address()?.port !== Number(process.env.PROBE_PORT)) return
    done = true
    execFileSync('git', ['-C', process.env.MINE, 'config', 'user.name', 'Board'], { windowsHide: true })
    writeFileSync(process.env.PROBE_OUT, JSON.stringify(Object.keys(process.env).filter(name => /^GIT_(?:DIR|WORK_TREE|INDEX_FILE|CONFIG_COUNT|CONFIG_KEY_0)$/i.test(name))))
    process.exit(0)
  })
  return listen.apply(this, args)
}
`)
  const freePort = () => new Promise(resolve => {
    const server = createServer().listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })
  const start = async board => {
    const named = second()
    const before = every(named)
    const home = folder('home')
    const port = await freePort()
    const PROBE_OUT = join(home, 'names.json')
    const named5 = { ...WAYS['GIT_DIR and GIT_WORK_TREE'](named), GIT_INDEX_FILE: slashed(named, '.git', 'index'), GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'f125.x', GIT_CONFIG_VALUE_0: 'x' }
    // As the board tests start one (whoamiBoard): a copy, a home and a Claude folder of its own; --demo reads no real project. `own` has no
    // NODE_TEST_CONTEXT, so the board gets a marker of its own, home/apps (B1789): also in a direct run its app folders lie in Temp.
    const child = spawn(process.execPath, ['--import', pathToFileURL(probe).href, join(board, 'server.mjs'), '--demo', '--port', String(port)], {
      cwd: board, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...own, ...named5, MINE: mine(), PROBE_OUT, PROBE_PORT: String(port), USERPROFILE: home, HOME: home, CLAUDE_CONFIG_DIR: join(home, 'claude'), WORKER_BOARD_TEST_APPS: join(home, 'apps'), WORKER_BOARD_CHILD: '1' },
    })
    let said = ''
    for (const pipe of [child.stdout, child.stderr]) pipe.on('data', data => (said += data))
    const late = setTimeout(() => child.kill('SIGKILL'), 30000)
    await new Promise(resolve => child.once('close', resolve))
    clearTimeout(late)
    assert.ok(existsSync(PROBE_OUT), `the board did not listen: ${said}`)
    return { names: JSON.parse(readFileSync(PROBE_OUT, 'utf8')).map(name => name.toUpperCase()).sort(), changed: differing(before, every(named)), said }
  }
  const safe = await start(copyOfBoard())
  assert.deepEqual([safe.names, safe.changed], [[], []], safe.said)
  const control = await start(copyOfBoard({ without: true }))
  assert.deepEqual(control.names, ['GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_DIR', 'GIT_INDEX_FILE', 'GIT_WORK_TREE'], control.said)
  assert.ok(control.changed.includes('.git/config'), `${control.changed.join(', ')}: ${control.said}`)
})

// The scripts themselves would go live or install something: here only their start, up to and with the line, and then one git.
test('land.ps1 and install.ps1 take them out at their start, so their git leaves the second repository alone; without the line it does not', onWindows, () => {
  for (const name of ['land.ps1', 'install.ps1']) {
    const lines = readFileSync(join(ROOT, 'tools', name), 'utf8').split(/\r?\n/)
    const at = lines.findIndex(line => line.trim().startsWith('Get-ChildItem Env: |'))
    assert.ok(at > 0, name)
    const git = "& git -C $env:MINE config user.name Script; if ($LASTEXITCODE -ne 0) { exit 3 }; 'left: ' + (@(Get-ChildItem Env: | Where-Object { $_.Name -like 'GIT_*' } | ForEach-Object { $_.Name }) -join ' ')"
    const script = with_ => {
      const file = join(folder('script'), name)
      writeFileSync(file, [...lines.slice(0, at), ...(with_ ? [lines[at]] : []), git, ...(name === 'install.ps1' ? ['}'] : [])].join('\r\n'))
      return runs(dir => ({ ...WAYS.GIT_DIR(dir), GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'f125.x', GIT_CONFIG_VALUE_0: 'x', GIT_EDITOR: 'true' }), 'powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file, ...(name === 'land.ps1' ? ['a-branch'] : [])], { env: { MINE: mine() } })
    }
    const safe = script(true)
    assert.deepEqual([safe.changed, safe.status], [[], 0], `${name}: ${safe.said}`)
    const left = /left: (.*)/.exec(safe.said)?.[1].split(' ') ?? []
    assert.ok(left.includes('GIT_EDITOR'), `what names no repository stays: ${safe.said}`)
    assert.deepEqual(left.filter(isGitPlace), [], name)
    const control = script(false)
    assert.deepEqual(control.changed, ['.git/config'], `${name}, the control: ${control.said}`)
  }
})

test('the list: all that git itself says names a repository, the same in the queue tool; what names none stays', () => {
  const git = execFileSync('git', ['rev-parse', '--local-env-vars'], { cwd: scratch, env: own, encoding: 'utf8', windowsHide: true }).trim().split(/\r?\n/)
  assert.ok(git.includes('GIT_DIR'))
  assert.deepEqual(git.filter(name => !isGitPlace(name)), [])
  assert.deepEqual(queue.GIT_PLACE, GIT_PLACE)
  assert.equal(new Set(GIT_PLACE).size, GIT_PLACE.length)
  const gone = { GIT_DIR: 'a', git_work_tree: 'b', GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'user.name', GIT_CONFIG_VALUE_12: 'x', GIT_NAMESPACE: 'n' }
  const stays = { GIT_EDITOR: 'true', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: 'file', GIT_CEILING_DIRECTORIES: 'c', GIT_SSH_COMMAND: 'ssh', GIT_AUTHOR_NAME: 'n', PATH: 'p', MY_GIT_DIR: 'm' }
  for (const isPlace of [isGitPlace, queue.isGitPlace]) assert.deepEqual(Object.keys({ ...gone, ...stays }).filter(isPlace), Object.keys(gone))
  const env = { ...gone, ...stays }
  assert.equal(clearGitPlace(env), env)
  assert.deepEqual(env, stays)
})
