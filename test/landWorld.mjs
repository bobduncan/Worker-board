// The go-live script, tools/land.ps1 (2026-11-04), run for real in Windows PowerShell against made-up things only: a temporary
// bare remote, a temporary "main checkout" with a made-up board in it (fixtures/land/server.mjs, a small http server that
// answers what the script asks of a board), a temporary "trial" clone with the remote `local`, and made-up gates (fixtures/land/
// gate.mjs). Never against the real boards on 4310 and 4314: the ports are free ones, the folders are temporary, and the
// script's own settings (-Config) say so. Each landing takes some ten seconds (PowerShell, a worktree, the PC's process list).
//
// B1595 (2026-11-28): the made-up world of the two landing test files. test/landScript.test.mjs runs in every go-live (the happy
// landing, one refusal before anything changes, the rollback with one revert, and the checks of the script's text);
// test/landScriptFull.test.mjs holds every other real run, for a go-live that changes the go-live code, and once a day
// (src/goliveFiles.mjs).
import '../src/gitEnv.mjs' // first (F125)
import assert from 'node:assert/strict'
import { execFile, execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { cp, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { basename, dirname, join, posix } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

import { copyTemplate, templateOf } from './gitFixture.mjs'
import { endRuns, runTree } from './runTree.mjs'

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
export const SCRIPT = join(ROOT, 'tools', 'land.ps1')
export const FIXTURES = join(ROOT, 'fixtures', 'land')
/**
 * F95 (chat 1's review): the files land.ps1 copies aside, from its own Copy-Item lines, so no made-up checkout misses one: `from`,
 * the file's path in this repository, and `to`, its path in the run's own folder.
 */
export const copiedAside = () => [...readFileSync(SCRIPT, 'utf8').replace(/\r\n/g, '\n').matchAll(/^ *Copy-Item -LiteralPath \(Join-Path \$PSScriptRoot '([^']+)'\) -Destination \(Join-Path \$script:work '([^']+)'\)$/gm)]
  .map(one => ({ from: posix.join('tools', one[1].replace(/\\/g, '/')), to: one[2].replace(/\\/g, '/') }))
export const isWindows = process.platform === 'win32'
export const skip = isWindows ? false : 'tools/land.ps1 runs in Windows PowerShell only'
export const MIN = 60_000
export const LONG = { timeout: 400_000, skip }

// B1595: a port below the PC's dynamic range (49152 and up on Windows), never one handed out before in this test file. A port
// listen(0) gives comes from the range every outgoing connection draws from: with several landings at once (git, the gates,
// the boards' checks) one took a made-up board's port while it was free (before its start, or while a landing restarted it).
const handedOut = new Set()
const tryPort = port => new Promise(done => {
  const server = createServer()
  server.once('error', () => done(false))
  server.listen(port, '127.0.0.1', () => server.close(() => done(true)))
})
export const freePort = async () => {
  for (;;) {
    const port = 20000 + Math.floor(Math.random() * 28000)
    if (handedOut.has(port)) continue
    handedOut.add(port)
    if (await tryPort(port)) return port
  }
}
export const sleep = ms => new Promise(done => setTimeout(done, ms))
export const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', windowsHide: true }).trim()
// B1773: the cases of a test file share one thread, and a synchronous child call stops all of them for as long as it runs (3-8 s of
// each case was git and taskkill, one after the other; that, not the processor, held the real runs back). So what the world does at its
// start and end does not block: `git` above stays for the cases' own short looks.
const run = promisify(execFile)
const gitAway = async (dir, ...args) => (await run('git', ['-C', dir, ...args], { encoding: 'utf8', windowsHide: true })).stdout.trim()
/** Ends a process and its tree; one that is gone already makes taskkill fail: nothing to do. */
const taskkill = pid => run('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }).catch(() => {})
const powershell = async script => (await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true })).stdout.trim()
/** The command line of each of these processes that runs, by its number. */
const commandLines = async pids => new Map((await powershell(`Get-CimInstance Win32_Process -Filter "${pids.map(pid => `ProcessId=${Number(pid)}`).join(' or ')}" | ForEach-Object { "$($_.ProcessId) $($_.CommandLine)" }`))
  .split(/\r?\n/).filter(Boolean).map(line => [Number(line.slice(0, line.indexOf(' '))), line.slice(line.indexOf(' ') + 1)]))

/**
 * B1773 (its core review): ends what a world left running, and nothing else. With eight worlds at once a freed process number can be
 * another world's by now, and taskkill of it would end that world's landing. So of the children the test started only those node has
 * not seen end, and of the boards named in data/pid.txt only one whose command line names this world's folder; another is left and
 * counted (`world.leftAlone`).
 */
export async function endStarted(world, { kill = taskkill, commandsOf = commandLines } = {}) {
  const ours = world.started.filter(child => child.exitCode === null && child.signalCode === null).map(child => child.pid).filter(Boolean)
  const boards = [world.main, world.trial].map(dir => Number(existsSync(join(dir, 'data', 'pid.txt')) ? readFileSync(join(dir, 'data', 'pid.txt'), 'utf8') : 0))
    .filter(pid => pid && !world.started.some(child => child.pid === pid))
  // A list nobody could read leaves the boards: they end by themselves once this test file's process has gone (F134).
  const commands = boards.length > 0 ? await commandsOf(boards).catch(() => new Map()) : new Map()
  const name = basename(world.root).toLowerCase()
  const mine = boards.filter(pid => (commands.get(pid) ?? '').toLowerCase().includes(name))
  world.leftAlone = boards.filter(pid => commands.has(pid) && !mine.includes(pid)).length
  await Promise.all([...ours, ...mine].map(pid => kill(pid)))
}

/**
 * B1773: whether the process a fixture wrote down (its number, and the time `at` in ms at which it was already running) still runs.
 * A number that is used again belongs to a process that started later, so it is not that one.
 */
export async function stillRuns(pid, at) {
  const said = await powershell(`$one = Get-Process -Id ${Number(pid)} -ErrorAction SilentlyContinue; if (-not $one) { 'gone' } else { try { [long]($one.StartTime.ToUniversalTime() - [datetime]'1970-01-01').TotalMilliseconds } catch { 'another' } }`)
  if (said === 'gone' || said === 'another') return false
  if (!/^\d+$/.test(said)) throw new Error(`could not read when process ${pid} started: ${said}`)
  return Number(said) <= at + 100
}

/** What a fixture wrote into its pid file: `{ pid, at }`. */
export const written = file => {
  const [pid, at] = readFileSync(file, 'utf8').split(' ').map(Number)
  return { pid, at }
}

export const lines = text => text.replace(/\r/g, '').split('\n').filter(line => line !== '')

/**
 * B1595: asks `ask` until it answers (not null), `alive()` turns false or `ms` ran out; gives that first answer, or null.
 * The answer is kept: asking once more after it (the old wait) failed a case on a busy PC when the second ask missed, though
 * the board had answered (chat 1's reading of the 2026-11-30 go-live, three cases "did not start" well inside the wait).
 */
export async function firstAnswer(ask, { alive = () => true, ms, pauseMs = 100 }) {
  const until = Date.now() + ms
  for (;;) {
    const answer = await ask()
    if (answer !== null) return answer
    if (!alive() || Date.now() >= until) return null
    await sleep(pauseMs)
  }
}

/** What a made-up board answers: `{ commit, since }`, null when it does not answer. */
// B1595: 10 s per answer, not 3: with several landings at once a board that runs answered late, and a state read as
// "down" made a case fail. A board that is down refuses at once; no made-up board hangs.
export async function boardState(port) {
  try {
    const page = await (await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(10_000) })).text()
    const token = page.match(/name="board-token" content="([^"]+)"/)[1]
    // B1771: the light read first (a made-up board with `--slow-state` answers /api/state late); the state for an older board (a 404).
    const light = await fetch(`http://127.0.0.1:${port}/api/version`, { headers: { 'X-Board-Token': token }, signal: AbortSignal.timeout(10_000) })
    if (light.ok) return (await light.json()).version
    return (await (await fetch(`http://127.0.0.1:${port}/api/state`, { headers: { 'X-Board-Token': token }, signal: AbortSignal.timeout(10_000) })).json()).version
  } catch {
    return null
  }
}

/**
 * B1773: what the made-up board on `port` answers, asked until it does. One ask of `boardState` (10 s) that came late on a busy PC read
 * as null and failed a comparison of a board that runs. A board that never answers still fails, after `ms`.
 */
export async function boardAnswer(port, ms = 120_000) {
  const state = await firstAnswer(() => boardState(port), { ms })
  assert.notEqual(state, null, `the made-up board on ${port} did not answer within ${ms / 1000} s`)
  return state
}
/** Both made-up boards of a world, each asked until it answers: what a case compares before and after a landing. */
export const boardAnswers = world => Promise.all(world.ports.map(port => boardAnswer(port)))

/**
 * This process's environment without the queue's and the go-live's own variables. A test runs inside a run of the test queue in every
 * go-live, and that gives it HEAVY_RUN_HELD=1: a queue tool it starts would then take no slot and say no "runs now" (the core review
 * of 2026-11-30: a test of the mod check's slot would have failed in every go-live, and passed when run by itself).
 * F132: nor what a test run gives its files (NODE_TEST_CONTEXT, NODE_TEST_WORKER_ID) or its own limits (TEST_STALL_MS and so on). No test run
 * starts a real go-live. With NODE_TEST_CONTEXT, a test run that the go-live starts skips every file: code 0 and no summary.
 */
export const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(?:HEAVY_RUN|GOLIVE|NODE_TEST|TEST)_/i.test(name)))

/**
 * The made-up board's main checkout, its bare remote and the trial checkout (a clone of main, with the remote as origin), in `root`:
 * the template every world copies (F147 part 1). Its main head, as `head`.
 */
async function buildRepos(root) {
  const main = join(root, 'main')
  const remote = join(root, 'remote.git')
  const trial = join(root, 'trial')
  mkdirSync(main)
  await gitAway(main, 'init', '-q', '-b', 'main')
  for (const [name, value] of [['user.name', 'Land Test'], ['user.email', 'land@test.invalid']]) await gitAway(main, 'config', name, value)
  await cp(join(FIXTURES, 'server.mjs'), join(main, 'server.mjs'))
  await cp(join(FIXTURES, 'start-board.mjs'), join(main, 'start-board.mjs'))
  await writeFile(join(main, '.gitignore'), 'data/\nnode_modules/\n')
  await writeFile(join(main, 'README.md'), 'a made-up worker board\n')
  await gitAway(main, 'add', '-A')
  await gitAway(main, 'commit', '-q', '-m', 'the made-up board')
  await gitAway(root, 'init', '-q', '--bare', '-b', 'main', remote)
  await gitAway(main, 'remote', 'add', 'origin', remote)
  await gitAway(main, 'push', '-q', 'origin', 'main')
  await gitAway(root, 'clone', '-q', '-o', 'local', main, trial)
  await gitAway(trial, 'remote', 'add', 'origin', remote)
  for (const [name, value] of [['user.name', 'Land Test'], ['user.email', 'land@test.invalid']]) await gitAway(trial, 'config', name, value)
  return { head: await gitAway(main, 'rev-parse', 'HEAD') }
}

/** Gives the made-up checkouts, remote, boards and settings of one test; everything is removed after it. */
export async function makeWorld(t, { live = false } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'land-script-'))
  const world = {
    root, main: join(root, 'main'), trial: join(root, 'trial'), remote: join(root, 'remote.git'), tmp: join(root, 'tmp'), systemTemp: join(root, 'system-temp'), configFile: join(root, 'config.json'),
    processesFile: join(root, 'processes.json'), connectionsFile: join(root, 'connections.json'), started: [], runs: new Set(), ports: [await freePort(), await freePort()],
  }
  world.data = join(world.main, 'data')
  t.after(async () => {
    endRuns(world.runs)
    await endStarted(world)
    if (world.leftAlone) t.diagnostic?.(`teardown: ${world.leftAlone} process(es) of data/pid.txt left alone: not this world's`)
    await sleep(300)
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
  })
  // F147 part 1 (G1): the checkouts and the remote are built once per test file and copied for each world (test/gitFixture.mjs).
  const template = await templateOf('land-world', buildRepos)
  await copyTemplate(template, root)
  mkdirSync(world.tmp)
  mkdirSync(world.systemTemp)
  mkdirSync(join(world.main, 'node_modules'))
  writeFileSync(join(world.main, 'node_modules', 'marker.txt'), 'the junction must show this and must never be emptied')
  for (const [dir, port] of [[world.main, world.ports[0]], [world.trial, world.ports[1]]]) {
    mkdirSync(join(dir, 'data'), { recursive: true })
    writeFileSync(join(dir, 'data', 'port.txt'), String(port))
    // F134: the made-up boards end once this test file's process has gone (start-board.mjs starts them outside its tree); the rule is the real one.
    writeFileSync(join(dir, 'data', 'owner.json'), JSON.stringify({ pid: process.pid }))
    await cp(join(ROOT, 'src', 'testOwner.mjs'), join(dir, 'data', 'testOwner.mjs'))
  }
  world.before = template.head
  writeFileSync(world.processesFile, '[]')
  writeFileSync(world.connectionsFile, '[]')

  world.gate = mode => `node "${join(FIXTURES, 'gate.mjs')}" ${mode}`
  /** Writes the script's settings (the PowerShell run reads them); `changes` replace the defaults. */
  world.config = (changes = {}) => {
    const settings = {
      main: world.main, boards: [{ dir: world.main, port: world.ports[0] }, { dir: world.trial, port: world.ports[1] }], remote: 'origin', trialRemote: 'local',
      gateBoard: world.gate('board-pass'), gateMod: world.gate('mod-pass'), gateFile: `${world.gate('board-fail')} {file}`, gateDaily: `${world.gate('board-pass')} {file}`, tempRoot: world.tmp, nodeModules: join(world.main, 'node_modules'), nodeModulesMarker: 'marker.txt',
      comeBackSeconds: 20, pollMs: 200, lockStaleMinutes: 15, ...(live ? {} : { processesFile: world.processesFile, connectionsFile: world.connectionsFile }), ...changes,
    }
    writeFileSync(world.configFile, JSON.stringify(settings))
  }
  world.config()
  /** Starts the made-up board of a folder as a board's process (its folder's server.mjs by full path) and waits until it answers. */
  world.board = async (dir, port, { args = [], nodeArgs = [] } = {}) => {
    // B1595: its error output is kept, so a board that ends at its start (a port taken meanwhile) says why.
    const child = spawn(process.execPath, [...nodeArgs, join(dir, 'server.mjs'), '--port', String(port), ...args], { cwd: dir, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true })
    let errors = ''
    child.stderr.on('data', chunk => { errors += chunk })
    world.started.push(child)
    // B1595: up to 2 minutes (it was 100 tries, about 10 s when it answers nothing at once): with several landings at once
    // on a busy PC a made-up board took longer to listen, and the case failed before its landing began.
    const state = await firstAnswer(() => boardState(port), { alive: () => child.exitCode === null, ms: 120_000 })
    const ended = child.exitCode === null ? '' : `; it ended with ${child.exitCode}: ${errors.trim().slice(-400)}`
    assert.notEqual(state, null, `the made-up board on ${port} did not start${ended}`)
    child.stderr.unref?.()
    return child
  }
  /** Both made-up boards; the first (the main checkout's) gets `first`'s options, the second (the trial copy's) `second`'s. */
  world.boards = async (first = {}, second = {}) => {
    await world.board(world.main, world.ports[0], first)
    await world.board(world.trial, world.ports[1], second)
  }
  /** The made-up remote takes no push whose commit says "Revert the landing": a hook of the bare repository. */
  world.rejectReverts = () => writeFileSync(join(world.remote, 'hooks', 'pre-receive'), [
    '#!/bin/sh', 'while read old new ref; do',
    '  if git log -1 --format=%s "$new" | grep -q "^Revert the landing"; then echo "the made-up remote takes no reverts" >&2; exit 1; fi',
    'done', '',
  ].join('\n'))
  /** The made-up remote answers a push only after `seconds`, when the ref is already updated (a push that times out on the client). */
  world.slowRemote = seconds => writeFileSync(join(world.remote, 'hooks', 'post-receive'), ['#!/bin/sh', `sleep ${seconds}`, ''].join('\n'))
  /** What the script is run with besides the PC's own environment. */
  // F39 (part 7): a heavy-run lock of this world's own, so nothing a landing here starts ever waits behind (or blocks) a real gate.
  // S12: and a system temp of its own, so the sweep of cut gates there (land.ps1 Remove-LeftoverGates) never reaches the PC's.
  world.env = { HEAVY_RUN_LOCK: join(root, 'heavy.lock'), TEMP: world.systemTemp, TMP: world.systemTemp }
  /** A branch from main's head with `files` in one commit; the checkout goes back to main. Gives the branch's head. */
  world.branch = (name, files = { 'feature.txt': `${name}\n` }) => {
    git(world.main, 'switch', '-q', '-c', name)
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(dirname(join(world.main, file)), { recursive: true })
      writeFileSync(join(world.main, file), text)
    }
    git(world.main, 'add', '-A')
    git(world.main, 'commit', '-q', '-m', `work on ${name}`)
    const head = git(world.main, 'rev-parse', 'HEAD')
    git(world.main, 'switch', '-q', 'main')
    return head
  }
  /** A commit on main itself with `files`, before any branch of the test; gives main's new head. */
  world.mainHas = (files) => {
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(dirname(join(world.main, file)), { recursive: true })
      writeFileSync(join(world.main, file), text)
    }
    git(world.main, 'add', '-A')
    git(world.main, 'commit', '-q', '-m', 'more of the made-up board')
    git(world.main, 'push', '-q', 'origin', 'main')
    world.before = git(world.main, 'rev-parse', 'HEAD')
    return world.before
  }
  /** A commit on main itself, so a branch made before it no longer contains main. */
  world.mainMoves = () => {
    writeFileSync(join(world.main, 'other.txt'), 'someone else landed\n')
    git(world.main, 'add', '-A')
    git(world.main, 'commit', '-q', '-m', 'another landing')
    git(world.main, 'push', '-q', 'origin', 'main')
    return git(world.main, 'rev-parse', 'HEAD')
  }
  /** Runs the script as a chat does, with the made-up settings. `{ status, out }`; the words as lines. */
  // B1575: a late landing is ended with its whole tree, and one still running at the clean-up too (test/runTree.mjs).
  world.land = (...args) => runTree('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT, ...args, '-Config', world.configFile], { cwd: root, env: { ...cleanEnv(), ...world.env } }, { lateMs: 380_000, runs: world.runs })
  world.landings = () => (existsSync(join(world.data, 'landings.jsonl')) ? readFileSync(join(world.data, 'landings.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : [])
  world.worktrees = () => git(world.main, 'worktree', 'list', '--porcelain').split('\n').filter(line => line.startsWith('worktree ')).length
  return world
}

/** What every run leaves behind however it ended: no gate worktree, no junction, no helper folder, no lock, node_modules whole. */
export function assertCleanedUp(world, more = '') {
  assert.deepEqual(readdirSync(world.tmp), [], `the temporary folders of the run are gone${more}`)
  assert.equal(world.worktrees(), 1, `the gate worktree is removed and pruned${more}`)
  assert.equal(existsSync(join(world.main, 'node_modules', 'marker.txt')), true, `the junction was removed with rmdir: the target is whole${more}`)
  assert.equal(existsSync(join(world.data, 'landing.lock')), false, `the lock is given back${more}`)
}
