// F134 (2026-12-01): a test's demo board ends once the process that asked for it has gone (src/testOwner.mjs). A queue run that gives way is
// ended with its tree (taskkill /T /F): a test's own clean-up never runs, and a keeper made by WMI is in nobody's tree, so it stayed up.
// Here: the rule with made-up looks, signal 0 as this PC answers it, and real boards of a copy in a folder of its own: started through WMI
// and left by an owner that is ended as the queue does it, an owner that stays, a keeper that ends alone, an owner that had gone
// before the start, and a REAL board (no --demo) with an owner that has gone, which must stay up. And the guard: every demo in the tests that
// is started outside the test's own tree names its owner.

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { cp, mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { createConnection, createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test, { after, before, describe } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { startEnv } from '../src/keeper.mjs'
import { GONE_LOOKS, LOOK_MS, ownerRule, ownerWord, watchOwner } from '../src/testOwner.mjs'
import { sharedPs } from './psHost.mjs'
import { removeDir } from './tempDir.mjs'

/** F147 part 1 (P2): a look through this file's one PowerShell (test/psHost.mjs); the handle holder below keeps a PowerShell of its own. */
const look = command => sharedPs().run(command)

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const windows = { skip: process.platform !== 'win32' ? 'Windows only' : false, timeout: 240_000 }
const failWith = code => () => { throw Object.assign(new Error(String(code)), { code }) }

/** A watch on made-up looks (each a function that answers or throws): what it did after each of them. */
function watched(looks, pid = 4242) {
  const seen = { gone: 0, stopped: 0, asked: [], everyMs: null }
  let tick = null
  watchOwner({
    pid,
    gone: () => { seen.gone += 1 },
    look: one => { seen.asked.push(one); return looks[seen.asked.length - 1]() },
    every: (run, ms) => { tick = run; seen.everyMs = ms; return 'timer' },
    stop: timer => { assert.equal(timer, 'timer'); seen.stopped += 1 },
  })
  const after_ = looks.map(() => { tick(); return seen.gone })
  return { ...seen, after: after_ }
}
const there = () => true
const none = failWith('ESRCH')

test('the word: a whole number above 0 is the owner; the word and its value go, every other word stays as it is', () => {
  assert.deepEqual(ownerWord(['--demo', '--port', '4311']), { isGiven: false, pid: null, rest: ['--demo', '--port', '4311'] })
  assert.deepEqual(ownerWord(['--demo', '--port', '4311', '--owner', '77']), { isGiven: true, pid: 77, rest: ['--demo', '--port', '4311'] })
  assert.deepEqual(ownerWord(['--owner', '77', '--demo']), { isGiven: true, pid: 77, rest: ['--demo'] })
  assert.deepEqual(ownerWord(['--demo', '--owner', '2147483647']), { isGiven: true, pid: 2147483647, rest: ['--demo'] }, 'the largest pid signal 0 takes')
  for (const bad of ['0', '-5', '1.5', '12x', ' 12', '', 'x', '012', '99999999999', '2147483648', '4294967295']) {
    assert.deepEqual(ownerWord(['--demo', '--owner', bad]), { isGiven: true, pid: null, rest: ['--demo'] }, `"${bad}"`)
  }
  assert.deepEqual(ownerWord(['--demo', '--owner']), { isGiven: true, pid: null, rest: ['--demo'] })
  assert.deepEqual(ownerWord(['--owner', '--demo']), { isGiven: true, pid: null, rest: ['--demo'] }, 'the next word is no value')
})

test('only "no such process" at two looks in a row means gone, and it is said once', () => {
  assert.deepEqual([LOOK_MS, GONE_LOOKS], [2000, 2])
  const two = watched([there, none, none])
  assert.deepEqual([two.after, two.stopped, two.everyMs, two.asked], [[0, 0, 1], 1, 2000, [4242, 4242, 4242]])
  // Gone before the first look: the same two looks.
  assert.deepEqual(watched([none, none]).after, [0, 1])
})

test('every other answer means it stays, and starts the count over', () => {
  assert.deepEqual(watched([none, there, none, there, none]).after, [0, 0, 0, 0, 0], 'there in between')
  for (const [what, other] of [['EPERM', failWith('EPERM')], ['an unknown code', failWith('EUNKNOWN')], ['a throw with no code', failWith(undefined)], ['a throw of nothing', () => { throw undefined }]]) {
    assert.deepEqual(watched([other, other, other, other]).after, [0, 0, 0, 0], `${what}, again and again`)
    assert.deepEqual(watched([none, other, none, other, none, none]).after, [0, 0, 0, 0, 0, 1], `${what} starts the count over`)
  }
  // A pid that is used again (the number is there, the process is another one): the board stays.
  assert.deepEqual(watched(Array(50).fill(there)).after, Array(50).fill(0))
})

test('the keeper\'s rule: only a demo with a good number is watched; a real board and a bad number say one line and stay; without the word nothing happens', () => {
  const run = args => {
    const seen = { lines: [], pids: [], gone: 0 }
    const rule = ownerRule({ args, say: line => seen.lines.push(line), watch: ({ pid, gone }) => { seen.pids.push(pid); seen.end = gone } })
    rule.start(() => { seen.gone += 1 })
    return { ...seen, rest: rule.rest, seen }
  }
  const demo = run(['--demo', '--port', '4311', '--owner', '77'])
  assert.deepEqual([demo.pids, demo.lines, demo.gone, demo.rest], [[77], [], 0, ['--demo', '--port', '4311']])
  demo.end()
  assert.deepEqual([demo.seen.gone, demo.seen.lines], [1, ['The process that asked for this demo board (77) has gone: the keeper ends its board and itself.']])
  for (const args of [['--owner', '77'], ['--port', '4310', '--owner', '77'], ['--started-by', 'watcher', '--owner', '77']]) {
    const real = run(args)
    assert.deepEqual([real.pids, real.lines, real.rest], [[], ['--owner is for a demo board of a test only: it is ignored, and this board stays up.'], args.slice(0, -2)])
  }
  const bad = run(['--demo', '--owner', '0'])
  assert.deepEqual([bad.pids, bad.lines, bad.rest], [[], ['--owner needs the number of a process: it is ignored, and this board stays up.'], ['--demo']])
  for (const args of [[], ['--demo', '--port', '4311'], ['--started-by', 'watcher']]) {
    const plain = run(args)
    assert.deepEqual([plain.pids, plain.lines, plain.rest], [[], [], args])
  }
})

const isThere = pid => { try { process.kill(pid, 0); return 'there' } catch (error) { return error.code } }
async function until(check, ms = 60_000, every = 100) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(every)) if (await check()) return true
  return false
}
/** Runs a PowerShell line; its words. */
const ps = command => new Promise((done, fail) => {
  const child = spawn('powershell', ['-NoProfile', '-NonInteractive', '-Command', command], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  let [out, errors] = ['', '']
  child.stdout.setEncoding('utf8').on('data', chunk => { out += chunk })
  child.stderr.setEncoding('utf8').on('data', chunk => { errors += chunk })
  child.once('close', code => (code === 0 ? done(out.trim()) : fail(new Error(`PowerShell ended with ${code}: ${errors}`))))
})

test('signal 0 on this PC: "there" while it runs; "no such process" once it has ended, also while another program still holds a handle to it', windows, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'board-owner-signal-'))
  t.after(() => removeDir(dir))
  // The target ends by itself: on `end`, when its folder is gone, or after a minute. A launcher that ends starts it, so this test holds no handle.
  const target = `const { existsSync } = require('fs'); const end = Date.now() + 60000; setInterval(() => { if (existsSync(${JSON.stringify(join(dir, 'end'))}) || !existsSync(${JSON.stringify(dir)}) || Date.now() > end) process.exit(0) }, 50)`
  const launcher = spawn(process.execPath, ['-e', `const one = require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(target)}], { detached: true, stdio: 'ignore', windowsHide: true }); one.unref(); console.log(one.pid)`], { windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'] })
  let said = ''
  launcher.stdout.on('data', chunk => { said += chunk })
  await new Promise(done => launcher.once('close', done))
  const pid = Number(said.trim())
  assert.ok(Number.isInteger(pid) && pid > 0, said)
  assert.equal(isThere(pid), 'there')
  const quoted = dir.replaceAll("'", "''")
  const holder = ps(`$d = '${quoted}'; $p = [Diagnostics.Process]::GetProcessById(${pid}); $h = $p.Handle; [IO.File]::WriteAllText("$d\\held", "$h"); $until = (Get-Date).AddSeconds(60); while (-not (Test-Path -LiteralPath "$d\\release") -and (Test-Path -LiteralPath $d) -and (Get-Date) -lt $until) { if ($p.HasExited -and -not (Test-Path -LiteralPath "$d\\seen")) { [IO.File]::WriteAllText("$d\\seen", 'ended') }; Start-Sleep -Milliseconds 50 }; $p.Dispose(); 'released'`)
  let isReleased = false
  holder.then(() => { isReleased = true }, () => { isReleased = true })
  assert.ok(await until(() => existsSync(join(dir, 'held'))), 'the handle is open')
  assert.equal(isThere(pid), 'there', 'it runs, and its handle is held')
  writeFileSync(join(dir, 'end'), '')
  assert.ok(await until(() => existsSync(join(dir, 'seen'))), 'the holder saw it end')
  assert.deepEqual([isThere(pid), isReleased], ['ESRCH', false], 'it has ended, and the handle is still held')
  writeFileSync(join(dir, 'release'), '')
  assert.equal(await holder, 'released')
  assert.equal(isThere(pid), 'ESRCH', 'it has ended, and no handle is held')
})

/**
 * F159 (b), chat 1's rule: whether a node command line runs the server.mjs of the copy `dir`. Only a copy under this PC's temporary
 * folder counts, by its own absolute path: never a line that only says server.mjs, another copy, or the live board's folder (4310, 4314).
 */
function ofCopy(line, dir) {
  const norm = path => String(path).replaceAll('/', '\\').toLowerCase()
  return typeof line === 'string' && norm(dir).startsWith(`${norm(tmpdir())}\\`) && norm(line).includes(norm(join(dir, 'server.mjs')))
}
/** This PC's node processes: `{ pid, parent, line }`. */
const nodeProcesses = async () => [].concat(JSON.parse(await look("ConvertTo-Json -Compress @(Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | ForEach-Object { @{ pid = [int]$_.ProcessId; parent = [int]$_.ParentProcessId; line = [string]$_.CommandLine } })") || '[]')).flat()
/** The node processes that run the server.mjs of the copy `dir` (ofCopy). */
const runningIn = async dir => (await nodeProcesses()).filter(one => ofCopy(one.line, dir)).map(one => one.pid)
/**
 * F159 (a): why a copy's board is still up after its keeper and board have ended: each server.mjs of the copy that runs (its parent and
 * command line) and the copy's data/board.log lines around a crash restart or a keeper's disconnect. For the failing check's words.
 */
async function whyLeft(board, known) {
  const left = (await nodeProcesses()).filter(one => ofCopy(one.line, board))
  const lines = existsSync(join(board, 'data', 'board.log')) ? readFileSync(join(board, 'data', 'board.log'), 'utf8').split(/\r?\n/) : []
  const near = new Set()
  lines.forEach((line, at) => { if (/crash|disconnect|keeper/i.test(line)) for (let one = Math.max(0, at - 2); one <= Math.min(lines.length - 1, at + 2); one += 1) near.add(one) })
  return [
    `known: ${known.join(', ')}; still running: ${left.map(one => `${one.pid} (parent ${one.parent}): ${one.line}`).join(' | ') || 'none'}`,
    `board.log (${lines.length} lines), around crash/disconnect/keeper:`,
    ...[...near].sort((a, b) => a - b).map(at => `  ${at + 1}: ${lines[at]}`),
  ].join('\n')
}
/** Ends what still runs of a made-up board's own temporary folder. */
const endIn = async dir => { for (const pid of await runningIn(dir)) try { process.kill(pid) } catch {} }

test('F159 (b): the clean-up ends only a copy\'s own server.mjs: never a line with server.mjs alone, another copy, or the live board', () => {
  const dir = join(tmpdir(), 'board-owner-x', 'stays')
  for (const line of [`"C:\\Program Files\\nodejs\\node.exe" ${join(dir, 'server.mjs')} --demo --port 5000`, `node ${join(dir, 'server.mjs').replaceAll('\\', '/')} --demo`]) assert.equal(ofCopy(line, dir), true, line)
  // The live board's folder as the guard sees one: a checkout outside the temporary folder (this one), and a made-up trial board.
  const live = ROOT
  for (const line of [`"C:\\Program Files\\nodejs\\node.exe" ${join(live, 'server.mjs')} --port 4310`, 'node D:\\trial\\worker-board\\server.mjs --port 4314', 'node server.mjs --port 4310', `node ${join(`${dir}2`, 'server.mjs')}`, `node ${join(dir, 'start-board.mjs')}`, '', null, undefined]) assert.equal(ofCopy(line, dir), false, String(line))
  assert.equal(ofCopy(`node ${join(live, 'server.mjs')} --port 4310`, live), false, 'a folder outside the temporary folder is never a copy, even its own line')
})

/** A pid that has just ended (a process of this test's own). */
async function endedPid() {
  const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore', windowsHide: true })
  await new Promise(done => child.once('close', done))
  assert.ok(await until(() => isThere(child.pid) === 'ESRCH', 5000), 'it has ended')
  return child.pid
}

describe('real boards of a copy', { ...windows, concurrency: 5 }, () => {
  const COPIED = ['server.mjs', 'run-game.mjs', 'start-board.mjs', 'package.json', 'src', 'public', 'roles', 'examples', 'fixtures']
  let dir
  const freePort = () => new Promise(done => {
    const server = createServer().listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => done(port))
    })
  })
  const listens = port => new Promise(done => {
    const socket = createConnection({ port, host: '127.0.0.1' })
    socket.once('connect', () => { socket.destroy(); done(true) })
    socket.once('error', () => done(false))
  })
  const answers = async port => {
    try {
      return (await (await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(5000) })).text()).includes('<title>Worker board</title>')
    } catch {
      return false
    }
  }
  /** A copy of its own; whatever still runs of it after the test is ended, by its own temporary folder. */
  async function copy(t, name) {
    const board = join(dir, name)
    t.after(() => endIn(board))
    for (const part of COPIED) await cp(join(ROOT, part), join(board, part), { recursive: true })
    await mkdir(join(board, 'data'), { recursive: true })
    return board
  }
  const env = board => ({ ...startEnv(process.env), CLAUDE_CONFIG_DIR: join(board, 'claude'), WORKER_BOARD_HOME: join(board, 'pc') })
  /** Runs start-board.mjs of the copy; its exit code and words. */
  const startBoard = (board, ...args) => new Promise(done => {
    const child = spawn(process.execPath, [join(board, 'start-board.mjs'), ...args], { cwd: board, env: env(board), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let said = ''
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', chunk => { said += chunk })
    child.once('close', status => done({ status, said }))
  })
  /** The copy's keeper, as a child of this test: `out` its words, `code` its exit code once it has ended. */
  function keeperOf(t, board, ...args) {
    const child = spawn(process.execPath, [join(board, 'server.mjs'), ...args], { cwd: board, env: env(board), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    t.after(() => child.kill())
    const run = { child, out: '', code: null }
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', chunk => { run.out += chunk })
    child.once('exit', code => { run.code = code })
    return run
  }

  before(async () => { dir = await mkdtemp(join(tmpdir(), 'board-owner-')) })
  after(async () => {
    // F159 (b): a board that came up after its test's own clean-up ran (a crash restart) is ended here, by its copy's own path.
    for (const name of existsSync(dir) ? readdirSync(dir) : []) await endIn(join(dir, name))
    await removeDir(dir)
  })

  test('a demo made by WMI ends, keeper and board, after its owner was ended as the queue ends a run (taskkill /T /F), and nothing starts it again', windows, async t => {
    const board = await copy(t, 'left')
    const port = await freePort()
    // The run: it asks for the board as a test file does, says what came of it, and stays.
    const script = `const { spawnSync } = require('child_process'); const run = spawnSync(process.execPath, [${JSON.stringify(join(board, 'start-board.mjs'))}, '--demo', '--port', '${port}', '--owner', String(process.pid)], { cwd: ${JSON.stringify(board)}, encoding: 'utf8' }); console.log(run.status + ' ' + run.stdout + run.stderr); setTimeout(() => {}, 120000)`
    const run = spawn(process.execPath, ['-e', script], { cwd: board, env: env(board), windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'] })
    t.after(() => run.kill())
    let said = ''
    run.stdout.setEncoding('utf8').on('data', chunk => { said += chunk })
    assert.ok(await until(() => /\n/.test(said), 120_000), 'the start ended')
    const keeper = Number(/^0 The worker board runs: .*\(process (\d+)/.exec(said)?.[1])
    assert.ok(Number.isInteger(keeper), said)
    assert.doesNotMatch(said, /started as a child, not through WMI/)
    assert.match(await look(`(Get-CimInstance Win32_Process -Filter ('ProcessId=' + (Get-CimInstance Win32_Process -Filter 'ProcessId=${keeper}').ParentProcessId)).Name`), /^WmiPrvSE\.exe$/, 'made by WMI: in nobody\'s tree')
    const pids = await runningIn(board)
    assert.deepEqual([pids.length, pids.includes(keeper)], [2, true], `the keeper and its board: ${pids}`)
    // The owner lives: the board stays, also past some looks.
    await sleep(3 * LOOK_MS) // real time on purpose: past the board's own looks at its owner it must stay up
    assert.deepEqual([await answers(port), isThere(keeper)], [true, 'there'])
    // This test's own child, not yet ended: its number is still its own.
    assert.deepEqual([run.exitCode, run.signalCode], [null, null])
    const began = Date.now()
    const killed = spawn('taskkill', ['/PID', String(run.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
    assert.equal(await new Promise(done => killed.once('close', done)), 0)
    assert.equal(isThere(keeper), 'there', 'the tree\'s end did not reach the keeper: that is the fault this rule is for')
    assert.ok(await until(() => pids.every(pid => isThere(pid) === 'ESRCH')), 'keeper and board have ended')
    t.diagnostic(`keeper and board were gone ${Date.now() - began} ms after the owner's end`)
    await sleep(3000) // real time on purpose: nothing may start the board again
    const leftAfterOwner = [await runningIn(board), await listens(port)]
    assert.deepEqual(leftAfterOwner, [[], false], leftAfterOwner[1] || leftAfterOwner[0].length > 0 ? `nothing is left, and nothing started it again\n${await whyLeft(board, pids)}` : 'nothing is left, and nothing started it again')
    assert.match(readFileSync(join(board, 'data', 'board.log'), 'utf8'), new RegExp(`keeper: The process that asked for this demo board \\(${run.pid}\\) has gone: the keeper ends its board and itself\\.`))
  })

  test('while its owner lives the demo stays up; a keeper that ends alone takes its board along', windows, async t => {
    const board = await copy(t, 'stays')
    const port = await freePort()
    const started = await startBoard(board, '--demo', '--port', String(port), '--owner', String(process.pid))
    const keeper = Number(/\(process (\d+)/.exec(started.said)?.[1])
    assert.deepEqual([started.status, Number.isInteger(keeper)], [0, true], started.said)
    const pids = await runningIn(board)
    assert.deepEqual([pids.length, pids.includes(keeper)], [2, true], `keeper and board: ${pids}`)
    const withWord = await look(`Get-CimInstance Win32_Process -Filter "${pids.map(pid => `ProcessId=${pid}`).join(' or ')}" | Where-Object { $_.CommandLine -like '*--owner*' } | ForEach-Object { $_.ProcessId }`)
    assert.equal(withWord, String(keeper), 'only the keeper has the word, never its board')
    await sleep(4 * LOOK_MS) // real time on purpose: past the board's own looks at its owner it must stay up
    assert.deepEqual([await answers(port), pids.map(isThere)], [true, ['there', 'there']], 'this test lives: it stays up')
    process.kill(keeper)
    assert.ok(await until(() => pids.every(pid => isThere(pid) === 'ESRCH')), 'the board ended with its keeper')
    const leftAfterKeeper = [await runningIn(board), await listens(port)]
    assert.deepEqual(leftAfterKeeper, [[], false], leftAfterKeeper[1] || leftAfterKeeper[0].length > 0 ? `the keeper's end took everything along\n${await whyLeft(board, pids)}` : undefined)
  })

  test('an owner that had gone before the start: the keeper ends by itself with 0, and its board with it', windows, async t => {
    const board = await copy(t, 'late')
    const port = await freePort()
    const owner = await endedPid()
    const run = keeperOf(t, board, '--demo', '--port', String(port), '--owner', String(owner))
    assert.ok(await until(() => run.code !== null), `the keeper has ended: ${run.out}`)
    assert.equal(run.code, 0, run.out)
    assert.match(run.out, new RegExp(`\\(${owner}\\) has gone`))
    assert.ok(await until(async () => (await runningIn(board)).length === 0), 'nothing is left')
    assert.equal(await listens(port), false)
  })

  test('a REAL board (no --demo) never ends by the word: with an owner that has gone it says so and stays up', windows, async t => {
    const board = await copy(t, 'real')
    const port = await freePort()
    const [project, empty] = [join(dir, 'real-project'), join(dir, 'real-app')]
    for (const one of [join(project, '.claude'), empty]) await mkdir(one, { recursive: true })
    await writeFile(join(board, 'config.json'), JSON.stringify({ name: 'plum', project, port, gamePort: 7640, gameRepo: '', appSessions: empty, transcripts: empty, usageHistory: join(empty, 'none.json') }))
    const run = keeperOf(t, board, '--port', String(port), '--owner', String(await endedPid()))
    assert.ok(await until(async () => run.code !== null || await answers(port), 120_000))
    assert.equal(run.code, null, `the keeper runs: ${run.out}`)
    const pids = await runningIn(board)
    await sleep(5 * LOOK_MS) // real time on purpose: past the board's own looks at its owner it must still be up
    assert.deepEqual([run.code, await answers(port), pids.length, pids.map(isThere)], [null, true, 2, ['there', 'there']], run.out)
    assert.match(run.out, /--owner is for a demo board of a test only: it is ignored, and this board stays up\./)
    assert.doesNotMatch(run.out, /has gone/)
  })
})

test('the landing tests: a run that is ended in the middle leaves none of its made-up boards behind, though start-board.mjs started them outside its tree', windows, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'board-owner-landing-'))
  let boards = []
  t.after(async () => {
    for (const { folder } of boards) await endIn(folder)
    await removeDir(dir)
  })
  // The run: a landing test as it stands in the middle of its case (its world, with both boards started by the made-up start-board.mjs, as a
  // landing starts a board that is down). Its clean-up is never reached. Its folders are made under this test's own.
  const [file, saidFile] = [join(dir, 'run.mjs'), join(dir, 'said.json')]
  writeFileSync(file, `import { spawnSync } from 'node:child_process'
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { makeWorld } from ${JSON.stringify(pathToFileURL(join(ROOT, 'test', 'landWorld.mjs')).href)}
const world = await makeWorld({ after: () => {} })
const boards = [world.main, world.trial].map(folder => {
  const run = spawnSync(process.execPath, [join(folder, 'start-board.mjs')], { cwd: folder, encoding: 'utf8', windowsHide: true })
  return { folder, status: run.status, errors: run.stderr, pid: Number(readFileSync(join(folder, 'data', 'pid.txt'), 'utf8')) }
})
writeFileSync(${JSON.stringify(`${saidFile}.part`)}, JSON.stringify(boards))
renameSync(${JSON.stringify(`${saidFile}.part`)}, ${JSON.stringify(saidFile)})
setTimeout(() => {}, 120000)
`)
  const run = spawn(process.execPath, [file], { cwd: dir, env: { ...startEnv(process.env), TEMP: dir, TMP: dir }, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] })
  t.after(() => run.kill())
  let errors = ''
  run.stderr.setEncoding('utf8').on('data', chunk => { errors += chunk })
  assert.ok(await until(() => existsSync(saidFile) || run.exitCode !== null, 120_000), errors)
  assert.ok(existsSync(saidFile), errors)
  boards = JSON.parse(readFileSync(saidFile, 'utf8'))
  assert.deepEqual(boards.map(board => [board.status, isThere(board.pid)]), [[0, 'there'], [0, 'there']], JSON.stringify(boards))
  await sleep(3 * LOOK_MS) // real time on purpose: past the boards' own looks at their owner they must stay up
  assert.deepEqual(boards.map(board => isThere(board.pid)), ['there', 'there'], 'while the run lives its boards stay')
  // This test's own child, not yet ended: its number is still its own.
  assert.deepEqual([run.exitCode, run.signalCode], [null, null])
  const killed = spawn('taskkill', ['/PID', String(run.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
  assert.equal(await new Promise(done => killed.once('close', done)), 0)
  assert.deepEqual(boards.map(board => isThere(board.pid)), ['there', 'there'], 'the end of the tree did not reach them')
  assert.ok(await until(() => boards.every(board => isThere(board.pid) === 'ESRCH')), 'both made-up boards have ended')
})

test('the guard: a demo that the tests start outside their own tree (start-board.mjs, or cmd\'s start) names its owner', () => {
  const asks = line => line.includes("'--demo'") && !/^\s*\/\//.test(line) && !line.includes("'--stop'")
    && /\bSCRIPT\b|start-board\.mjs|\brunAsync\(|\brunWatchingLog\(|\bstartBoard\(|'start', '\/LOW'|process\.execPath, \['-e', script/.test(line)
    // The made-up board of startBoard.test.mjs is the test's own child, with a demo's words on its command line; it starts nothing.
    && !line.includes("spawn(process.execPath, ['-e', script, join(HERE, 'server.mjs')")
  const named = line => line.includes("'--owner'")
  // The check itself, on lines as they were before the rule.
  for (const line of ["  const first = await runAsync('--demo', '--port', port)", "spawnAsync(process.execPath, [SCRIPT, '--demo', '--port', port], {})", "startLow([join(ROOT, 'start-board.mjs'), '--demo', '--port', String(port)], { cwd: ROOT })", "spawn('cmd.exe', ['/c', 'start', '/LOW', '/AFFINITY', x, join(ROOT, 'server.mjs'), '--demo'])"]) {
    assert.deepEqual([asks(line), named(line)], [true, false], line)
  }
  const found = []
  for (const file of readdirSync(join(ROOT, 'test'), { recursive: true }).filter(name => name.endsWith('.mjs') && name !== 'testOwner.test.mjs')) {
    readFileSync(join(ROOT, 'test', file), 'utf8').split('\n').forEach((line, at) => { if (asks(line)) found.push({ where: `${file}:${at + 1}`, isNamed: named(line) }) })
  }
  assert.ok(found.length >= 10, `the starts are found: ${found.length}`)
  assert.deepEqual(found.filter(one => !one.isNamed).map(one => one.where), [], 'give these an owner: \'--owner\', String(process.pid)')
})
