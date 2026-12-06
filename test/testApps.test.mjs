// B1789 (2026-12-06): a test board never reads the person's Claude app. src/testApps.mjs says how: the runner's folder (or, in a direct
// `node --test` run, a folder in Temp) holds every test board's APPDATA and LOCALAPPDATA, and the app's search refuses a folder found
// outside Temp. In the guard stage (test/guard-files.json): fast, on made-up folders, nothing that waits on time.
import '../src/gitEnv.mjs' // first (F125)
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { dirname, join, relative } from 'node:path'
import { Writable } from 'node:stream'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { BrokenConfig, appFolder, followApp, loadConfig } from '../src/config.mjs'
import { keeperCommandLine, startKeeper, wmiCreateScript } from '../src/keeperStart.mjs'
import { CPU_OFF_ARG, CPU_SWITCH, FALLBACK, TEST_APPS, TEST_APPS_ARG, appEnv, cpuOff, homeOf, isInside, isTestRun, keeperTestArgs, outsideWords, takeCpuArg, takeTestArg } from '../src/testApps.mjs'
import { findCodex } from '../src/codex.mjs'
import { runTests } from '../tools/test.mjs'
import { namesWithoutStart, startsOf } from './boardStarts.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const named = file => relative(ROOT, file).replaceAll('\\', '/')

/** A made-up PC in Temp: its own temp folder `temp`, and the person's app folders outside it (`person`), with a list of chats. */
function pc(t) {
  const root = mkdtempSync(join(os.tmpdir(), 'b1789-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const temp = join(root, 'temp')
  const roaming = join(root, 'person', 'Roaming')
  const local = join(root, 'person', 'Local')
  const app = join(local, 'Claude-Data', 'id1')
  for (const folder of [temp, join(roaming, 'Claude', 'claude-code-sessions'), join(app, 'claude-code-sessions')]) mkdirSync(folder, { recursive: true })
  const env = { [TEST_APPS]: join(temp, 'apps'), TEMP: temp, APPDATA: roaming, LOCALAPPDATA: local }
  return { root, temp, roaming, local, app, env }
}

test('a test is the runner\'s marker or node --test\'s own variable; its board\'s app folders lie in Temp, each only where it pointed outside', () => {
  assert.equal(isTestRun({}), false)
  assert.equal(isTestRun({ [TEST_APPS]: '' }), false)
  assert.equal(isTestRun({ [TEST_APPS]: 'C:\\t\\apps' }), true)
  assert.equal(isTestRun({ NODE_TEST_CONTEXT: 'child-v8' }), true)
  assert.equal(isTestRun({ worker_board_test_apps: 'C:\\t\\apps' }), true, 'any letter case')

  const person = { APPDATA: 'C:\\Users\\p\\AppData\\Roaming', LOCALAPPDATA: 'C:\\Users\\p\\AppData\\Local', TEMP: 'C:\\Users\\p\\AppData\\Local\\Temp', PATH: 'C:\\bin' }
  assert.equal(appEnv(person, { pid: 7, platform: 'win32' }), person, 'no test: the same, untouched')
  const run = { ...person, [TEST_APPS]: 'C:\\Users\\p\\AppData\\Local\\Temp\\test-apps-x' }
  assert.deepEqual(appEnv(run, { pid: 7, platform: 'win32' }), { ...run, APPDATA: join(run[TEST_APPS], '7', 'Roaming'), LOCALAPPDATA: join(run[TEST_APPS], '7', 'Local') })
  // A direct node --test run: the fallback folder in Temp.
  const direct = { ...person, NODE_TEST_CONTEXT: 'child-v8' }
  assert.equal(homeOf(direct, 9), join(person.TEMP, FALLBACK, '9'))
  assert.equal(appEnv(direct, { pid: 9, platform: 'win32' }).LOCALAPPDATA, join(person.TEMP, FALLBACK, '9', 'Local'))
  // A test's own app folder in Temp stays; one that is missing is given; another letter case is replaced, not doubled.
  const own = { ...run, APPDATA: join(person.TEMP, 'mine', 'roaming') }
  delete own.LOCALAPPDATA
  assert.deepEqual(appEnv(own, { pid: 7, platform: 'win32' }), { ...own, LOCALAPPDATA: join(run[TEST_APPS], '7', 'Local') })
  const lower = { [TEST_APPS]: run[TEST_APPS], TEMP: person.TEMP, LocalAppData: person.LOCALAPPDATA, APPDATA: person.APPDATA }
  const swapped = appEnv(lower, { pid: 7, platform: 'win32' })
  assert.deepEqual(Object.keys(swapped).filter(name => name.toUpperCase() === 'LOCALAPPDATA'), ['LOCALAPPDATA'])
  assert.deepEqual(appEnv(swapped, { pid: 7, platform: 'win32' }), swapped, 'twice is once')
  assert.equal(isInside('C:\\USERS\\p\\appdata\\local\\temp\\x', person.TEMP, 'win32'), true)
  assert.equal(isInside('C:\\Users\\p\\AppData\\Local\\Temporary', person.TEMP, 'win32'), false)
})

test('one owner per folder: a value in another process\'s folder of the same home moves to this one\'s own', () => {
  const temp = 'C:\\Users\\p\\AppData\\Local\\Temp'
  const base = join(temp, 'test-apps-x')
  const env = { [TEST_APPS]: base, TEMP: temp, APPDATA: join(base, '5', 'Roaming'), LOCALAPPDATA: join(base, '5', 'Local') }
  assert.deepEqual(appEnv(env, { pid: 7, platform: 'win32' }), { ...env, APPDATA: join(base, '7', 'Roaming'), LOCALAPPDATA: join(base, '7', 'Local') })
  const mine = { ...env, APPDATA: join(base, '7', 'Roaming'), LOCALAPPDATA: join(base, '7', 'Local') }
  assert.equal(appEnv(mine, { pid: 7, platform: 'win32' }).APPDATA, mine.APPDATA, 'its own stays')
  assert.equal(appEnv({ ...env, APPDATA: join(temp, 'mine') }, { pid: 7, platform: 'win32' }).APPDATA, join(temp, 'mine'), 'a test\'s own folder in Temp stays')
})

test('a keeper started through WMI: under test its command line carries the folder, which it takes back out; a real start\'s is as on main', async () => {
  assert.deepEqual(keeperTestArgs({}), [])
  assert.deepEqual(keeperTestArgs({ [TEST_APPS]: 'C:\\t\\apps' }), [TEST_APPS_ARG, 'C:\\t\\apps'])
  assert.deepEqual(keeperTestArgs({ NODE_TEST_CONTEXT: 'child-v8', TEMP: 'C:\\t' }), [TEST_APPS_ARG, join('C:\\t', FALLBACK)])
  const scripts = []
  const asks = env => startKeeper({ dir: 'C:\\b', args: ['--port', '4999'], node: 'C:\\node.exe', env, platform: 'win32', run: async script => { scripts.push(script); return 'ret=0 pid=42' }, log: () => {} })
  await asks({ PATH: 'x' })
  assert.equal(scripts[0], wmiCreateScript(keeperCommandLine({ node: 'C:\\node.exe', dir: 'C:\\b', args: ['--port', '4999'] }), 'C:\\b'), 'a real start: byte for byte')
  assert.equal(keeperCommandLine({ node: 'C:\\node.exe', dir: 'C:\\b', args: ['--port', '4999'] }), '"C:\\node.exe" "C:\\b\\server.mjs" --log --port 4999')
  await asks({ [TEST_APPS]: 'C:\\t\\test apps' })
  assert.equal(scripts[1], wmiCreateScript('"C:\\node.exe" "C:\\b\\server.mjs" --log --port 4999 --test-apps "C:\\t\\test apps"', 'C:\\b'))
  // The keeper takes it back out, so its board never gets it.
  const argv = ['node', 'server.mjs', '--log', '--port', '4999', TEST_APPS_ARG, 'C:\\t\\test apps']
  const env = {}
  assert.equal(takeTestArg(argv, env), true)
  assert.deepEqual([argv, env], [['node', 'server.mjs', '--log', '--port', '4999'], { [TEST_APPS]: 'C:\\t\\test apps' }])
  assert.equal(takeTestArg(['node', 'server.mjs', '--log'], env), false)
})

// S6 (PC plan; chat 1, 2026-12-06): the runner's WORKER_BOARD_CPU=off (tools/test.mjs) gets past WMI as the folder does: a keeper started through
// WMI gets the person's logon environment and would run the CPU limiter, PowerShell every few seconds, in a test board.
test('S6: the CPU limiter\'s off switch: the runner\'s word, carried past WMI by an argument the keeper takes back out', async () => {
  assert.equal(CPU_SWITCH, 'WORKER_BOARD_CPU')
  const inTest = { [TEST_APPS]: 'C:\\t\\apps' }
  assert.deepEqual([inTest, { ...inTest, [CPU_SWITCH]: 'off' }, { ...inTest, worker_board_cpu: 'off' }, { NODE_TEST_CONTEXT: 'child-v8', [CPU_SWITCH]: 'off' }, { ...inTest, [CPU_SWITCH]: 'on' }, { ...inTest, [CPU_SWITCH]: '' }].map(cpuOff),
    [false, true, true, true, false, false])
  assert.deepEqual(keeperTestArgs({ ...inTest, [CPU_SWITCH]: 'off' }), [TEST_APPS_ARG, 'C:\\t\\apps', CPU_OFF_ARG])
  assert.deepEqual(keeperTestArgs({ ...inTest, [CPU_SWITCH]: 'on' }), [TEST_APPS_ARG, 'C:\\t\\apps'])
  const scripts = []
  await startKeeper({ dir: 'C:\\b', args: ['--port', '4999'], node: 'C:\\node.exe', env: { [TEST_APPS]: 'C:\\t\\apps', [CPU_SWITCH]: 'off' }, platform: 'win32', run: async script => { scripts.push(script); return 'ret=0 pid=42' }, log: () => {} })
  assert.equal(scripts[0], wmiCreateScript(`"C:\\node.exe" "C:\\b\\server.mjs" --log --port 4999 --test-apps C:\\t\\apps ${CPU_OFF_ARG}`, 'C:\\b'))
  const argv = ['node', 'server.mjs', '--log', TEST_APPS_ARG, 'C:\\t\\apps', CPU_OFF_ARG, '--port', '4999']
  const env = {}
  takeTestArg(argv, env)
  assert.equal(takeCpuArg(argv, env), true)
  assert.deepEqual([argv, env], [['node', 'server.mjs', '--log', '--port', '4999'], { [TEST_APPS]: 'C:\\t\\apps', [CPU_SWITCH]: 'off' }])
  assert.equal(takeCpuArg(['node', 'server.mjs', '--log'], env), false)
  assert.match(readFileSync(join(ROOT, 'tools', 'test.mjs'), 'utf8'), new RegExp(`\\b${CPU_SWITCH}: 'off'`), 'the runner names the switch as src/testApps.mjs does')
  // A board's first import after gitEnv (src/testAppsHome.mjs) takes it out, so the keeper's board gets the switch, never the argument.
  const plain = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.toUpperCase() !== CPU_SWITCH))
  const code = `await import(${JSON.stringify(pathToFileURL(join(ROOT, 'src', 'testAppsHome.mjs')).href)}); console.log(JSON.stringify([process.argv.slice(1), process.env.${CPU_SWITCH} ?? null]))`
  const seen = spawnSync(process.execPath, ['--input-type=module', '-e', code, '--', '--port', '4999', CPU_OFF_ARG], { encoding: 'utf8', env: plain, windowsHide: true })
  assert.deepEqual(JSON.parse(seen.stdout.trim().split('\n').at(-1)), [['--port', '4999'], 'off'], seen.stderr)
})

// Chat 1's review of S6 (2026-12-06): the off switch never reaches a real board, even one started from a process that carries it.
test('S6: the off switch never reaches a real board: outside a test it means nothing, a real keeper\'s start carries nothing, and only src/testApps.mjs reads it', async () => {
  const carried = { [CPU_SWITCH]: 'off', PATH: 'x' }
  assert.equal(cpuOff(carried), false, 'a board started by a process that carries it, outside a test, runs its limiter')
  assert.deepEqual(keeperTestArgs(carried), [])
  // land.ps1 starts a board that does not answer, and a cold restart, with start-board.mjs (its warm restart is the keeper's own); watch-boards
  // with startKeeper and its START_ARGS. Both go through startKeeper: the WMI start of a real board, byte for byte, without the argument.
  const land = readFileSync(join(ROOT, 'tools', 'land.ps1'), 'utf8')
  assert.ok(/Invoke-Native \$node @\('start-board\.mjs'/.test(land) && !/@\('server\.mjs'/.test(land), 'land.ps1 starts boards through start-board.mjs alone')
  assert.match(readFileSync(join(ROOT, 'tools', 'watch-boards.mjs'), 'utf8'), /startKeeper\(\{ dir, args: START_ARGS \}\)/)
  const scripts = []
  for (const args of [['--quiet'], ['--started-by', 'watcher']]) {
    await startKeeper({ dir: 'C:\\b', args, node: 'C:\\node.exe', env: carried, platform: 'win32', run: async script => { scripts.push(script); return 'ret=0 pid=42' }, log: () => {} })
  }
  assert.deepEqual(scripts, [wmiCreateScript('"C:\\node.exe" "C:\\b\\server.mjs" --log --quiet', 'C:\\b'), wmiCreateScript('"C:\\node.exe" "C:\\b\\server.mjs" --log --started-by watcher', 'C:\\b')])
  // One place: the switch's name is read in src/testApps.mjs alone (tools/test.mjs only gives it; server.mjs asks cpuOff).
  for (const file of ['server.mjs', 'start-board.mjs', join('tools', 'land.ps1'), join('tools', 'watch-boards.mjs'), join('src', 'keeperStart.mjs'), join('src', 'keeper.mjs'), join('src', 'cpu.mjs')]) {
    const code = readFileSync(join(ROOT, file), 'utf8').split('\n').filter(line => !/^\s*(\/\/|\*|#)/.test(line) && !/why: 'This board sets no CPU/.test(line)).join('\n')
    assert.doesNotMatch(code, new RegExp(CPU_SWITCH), file)
  }
  assert.equal(readFileSync(join(ROOT, 'server.mjs'), 'utf8').split('cpuOff(process.env)').length - 1, 1, 'server.mjs asks cpuOff once')
})

test('the guard: under test, an app folder found outside Temp is refused, with words that say so; in Temp, or outside a test, never', () => {
  const temp = 'C:\\Users\\p\\AppData\\Local\\Temp'
  const env = { [TEST_APPS]: join(temp, 'apps'), TEMP: temp }
  const words = outsideWords('C:\\Users\\p\\AppData\\Local\\Claude-Data\\id1', env, 'win32')
  assert.match(words, /^A test board found the Claude app's folder C:\\Users\\p\\AppData\\Local\\Claude-Data\\id1, outside its temp folder C:\\Users\\p\\AppData\\Local\\Temp: a test board never reads the person's app \(B1789\)/)
  assert.equal(outsideWords(join(temp, 'x', 'Claude'), env, 'win32'), null)
  assert.equal(outsideWords(null, env, 'win32'), null)
  assert.equal(outsideWords('C:\\Users\\p\\AppData\\Roaming\\Claude', { TEMP: temp }, 'win32'), null, 'no test')
})

test('under test the app\'s search goes in Temp: the person\'s folders are not found, and one found outside throws', async t => {
  const one = pc(t)
  // Outside a test the same search finds the person's folder: the made-up PC is right.
  const { [TEST_APPS]: _marker, ...plain } = one.env
  assert.equal(await appFolder(plain, 'win32'), join(one.roaming, 'Claude'))
  // A refusal is no answer here: without the swap the guard would refuse the person's folder, and this says which.
  assert.equal(await appFolder(one.env, 'win32').catch(error => error.message), null)
  // A test's own app folder in Temp is found.
  const mine = join(one.temp, 'mine')
  mkdirSync(join(mine, 'Claude', 'claude-code-sessions'), { recursive: true })
  assert.equal(await appFolder({ ...one.env, APPDATA: mine }, 'win32'), join(mine, 'Claude'))
  // The guard on its own: HOME, which the swap leaves alone (a Mac or Linux), leads outside Temp.
  const home = join(one.root, 'person', 'home')
  mkdirSync(join(home, '.config', 'Claude', 'claude-code-sessions'), { recursive: true })
  assert.equal(await appFolder({ HOME: home }, 'linux'), join(home, '.config', 'Claude'))
  await assert.rejects(appFolder({ ...one.env, HOME: home }, 'linux'), error => error instanceof BrokenConfig && /^A test board found the Claude app's folder .*outside its temp folder/.test(error.message))
})

test('a test board\'s settings: no app folder of the person\'s, its usage file in Temp; following the app finds nothing outside', async t => {
  const one = pc(t)
  const file = join(one.root, 'config.json')
  writeFileSync(file, JSON.stringify({ project: one.root, port: 4999 }))
  const config = await loadConfig(file, one.env, 'win32')
  assert.equal(config.appSessions, '')
  assert.ok(isInside(config.usageHistory, one.temp, 'win32'), config.usageHistory)
  const { [TEST_APPS]: _marker, ...plain } = one.env
  assert.equal((await loadConfig(file, plain, 'win32')).appSessions, join(one.roaming, 'Claude', 'claude-code-sessions'), 'outside a test the person\'s')
  // B273's follow: a list of chats that is gone.
  const gone = () => ({ appSessions: join(one.root, 'gone', 'claude-code-sessions'), usageHistory: join(one.root, 'gone', 'usage.json') })
  const under = gone()
  assert.equal(await followApp(under, one.env, 'win32'), false)
  assert.equal(under.appSessions, gone().appSessions)
  assert.equal(await followApp(gone(), plain, 'win32'), true, 'outside a test it follows')
})

test('the runner gives node --test its own folder in Temp as the marker, and takes it away after the run', async () => {
  const calls = []
  const start = (program, args, options) => {
    const child = new EventEmitter()
    child.pid = 4242
    calls.push({ options, there: existsSync(options.env[TEST_APPS]) })
    setImmediate(() => child.emit('exit', 0))
    return child
  }
  const sink = new Writable({ write: (chunk, encoding, done) => done() })
  assert.equal(await runTests({ files: ['test/a.test.mjs'], cores: 2, start, setPriority: () => {}, getPriority: () => 0, node: 'node.exe', env: {}, out: sink, err: sink }), 0)
  const folder = calls[0].options.env[TEST_APPS]
  assert.ok(calls[0].there, 'there while the run goes')
  assert.ok(isInside(folder, os.tmpdir()) && folder !== os.tmpdir(), folder)
  assert.equal(calls[0].options.env.PATH ?? calls[0].options.env.Path, process.env.PATH ?? process.env.Path, 'the rest of the environment as it was')
  assert.equal(existsSync(folder), false, 'gone after it')
  assert.match(readFileSync(join(ROOT, 'tools', 'test.mjs'), 'utf8'), new RegExp(`\\b${TEST_APPS}: apps\\b`), 'the runner names the marker as src/testApps.mjs does')
})

test('a test board never asks the Store for the person\'s Codex (it found the person\'s through LOCALAPPDATA before; PowerShell took seconds)', async t => {
  const one = pc(t)
  const asked = []
  const store = (...args) => {
    asked.push(args[0])
    args.at(-1)(null, '', '')
  }
  const env = { ...one.env, LOCALAPPDATA: join(one.temp, 'apps', '1', 'Local'), PATH: join(one.root, 'no-path') }
  assert.equal(await findCodex({ env, platform: 'win32', execFile: store }), null)
  assert.deepEqual(asked, [])
  const { [TEST_APPS]: _marker, ...plain } = env
  await findCodex({ env: plain, platform: 'win32', execFile: store })
  assert.equal(asked.length, 1, 'outside a test it asks')
})

test('the runner takes its app folder away also when its own events folder cannot be (held)', async () => {
  const seen = []
  const start = (program, args, options) => {
    const child = new EventEmitter()
    child.pid = 4243
    seen.push(options.env[TEST_APPS])
    setImmediate(() => child.emit('exit', 0))
    return child
  }
  const held = []
  const remove = (path, options) => {
    if (path !== seen[0]) {
      held.push(path)
      throw Object.assign(new Error('held'), { code: 'EBUSY' })
    }
    rmSync(path, options)
  }
  const sink = new Writable({ write: (chunk, encoding, done) => done() })
  assert.equal(await runTests({ files: ['test/a.test.mjs'], cores: 2, start, setPriority: () => {}, getPriority: () => 0, node: 'node.exe', env: {}, out: sink, err: sink, remove }), 0)
  assert.equal(held.length, 1, 'its events folder could not be taken away')
  assert.equal(existsSync(seen[0]), false, 'the app folder is gone all the same')
  rmSync(held[0], { recursive: true, force: true })
})

/** The imports of `text` in their order, without its comments. */
const importsOf = text => [...text.replace(/^[ \t]*\/\/.*$/gm, '').replace(/^[ \t]*\/\*[\s\S]*?\*\//gm, '').matchAll(/^\s*import\b(?:[^'"`;()]*?\bfrom)?\s*(['"])([^'"]+)\1/gm)].map(one => one[2])

test('every board imports src/testAppsHome.mjs right after src/gitEnv.mjs', () => {
  for (const file of ['server.mjs', 'start-board.mjs']) assert.deepEqual(importsOf(readFileSync(join(ROOT, file), 'utf8')).slice(0, 2), ['./src/gitEnv.mjs', './src/testAppsHome.mjs'], file)
})

/** Under test (a direct run: node --test's variable, no marker) a board's start moves its app folders to Temp, and leaves nothing there. */
test('a board\'s start under a direct run: its app folders in Temp, the person\'s untouched, and nothing left after it', () => {
  const env = { ...process.env, NODE_TEST_CONTEXT: 'child-v8' }
  for (const name of Object.keys(env)) if (name.toUpperCase() === TEST_APPS) delete env[name]
  const script = `import(${JSON.stringify(pathToFileURL(join(ROOT, 'src', 'testAppsHome.mjs')).href)}).then(() => {
    const fs = require('node:fs'); const path = require('node:path')
    fs.mkdirSync(path.join(process.env.LOCALAPPDATA, 'worker-board', 'codex-home'), { recursive: true })
    const { Worker } = require('node:worker_threads')
    const git = require('node:child_process').spawnSync('git', ['config', '--list', '--show-origin', '--show-scope'], { cwd: require('node:os').tmpdir(), encoding: 'utf8', windowsHide: true }).stdout
    new Worker("require('node:worker_threads').parentPort.postMessage(process.env.LOCALAPPDATA)", { eval: true }).once('message', thread => {
      console.log(JSON.stringify({ pid: process.pid, roaming: process.env.APPDATA, local: process.env.LOCALAPPDATA, thread, git }))
    })
  })`
  const run = spawnSync(process.execPath, ['-e', script], { env, encoding: 'utf8', windowsHide: true })
  assert.equal(run.status, 0, run.stderr)
  const seen = JSON.parse(run.stdout)
  const home = join(os.tmpdir(), FALLBACK, String(seen.pid))
  assert.deepEqual([seen.roaming, seen.local], [join(home, 'Roaming'), join(home, 'Local')])
  // A thread of the board (the state thread) shares them; git reads the same settings as without (HOME, not these folders).
  assert.equal(seen.thread, seen.local)
  const git = spawnSync('git', ['config', '--list', '--show-origin', '--show-scope'], { cwd: os.tmpdir(), encoding: 'utf8', windowsHide: true }).stdout
  assert.equal(seen.git, git)
  assert.equal(existsSync(home), false, 'it took away what it made')
  assert.ok(!existsSync(dirname(home)) || readdirSync(dirname(home)).length > 0, 'and the folder of all of them, when no other board has one there')
  // Without a test it changes nothing.
  const { NODE_TEST_CONTEXT: _context, ...plain } = env
  const bare = spawnSync(process.execPath, ['-e', script.replace("fs.mkdirSync(path.join(process.env.LOCALAPPDATA, 'worker-board', 'codex-home'), { recursive: true })", '')], { env: plain, encoding: 'utf8', windowsHide: true })
  assert.equal(JSON.parse(bare.stdout).local, process.env.LOCALAPPDATA)
})

/**
 * The tests' boards keep the marker (test/boardStarts.mjs says how a start and its environment are read; what it cannot read is lost).
 * A start that cannot be read is named here, with the call's first words and why it keeps the marker or is no start.
 */
const KEEPS = [
  { file: 'test/startBoard.test.mjs', call: 'spawnSync(process.execPath, [${JSON.stringify(SCRIPT)}', why: 'the shell script shellScript writes; jobKill runs it through tools/job-kill.ps1 with { ...startEnv(process.env), ...env }' },
  { file: 'test/testOwner.test.mjs', call: "spawnSync(process.execPath, [join(folder, 'start-board.mjs')]", why: "the script written to run.mjs, run by spawn(process.execPath, [file], { env: { ...startEnv(process.env), TEMP, TMP } }); its boards are landWorld's made-up ones" },
  { file: 'test/testOwner.test.mjs', call: "spawn(process.execPath, ['-e', script, join(HERE, 'server.mjs')\")", why: 'a line of code the guard of that file compares, never run' },
  { file: 'test/testOwner.test.mjs', call: "spawn('cmd.exe', ['/c', 'start', '/LOW', '/AFFINITY', x, join(ROOT, 'server.mjs')", why: 'a line of code the guard of that file compares, never run' },
  { file: 'test/windowsHide.test.mjs', call: "spawn(process.execPath, ['server.mjs'], {\"", why: 'lines of code the windowsHide guard reads, never run' },
]

test('every board a test starts keeps the test\'s environment, and so the marker; a start that cannot be read is lost', () => {
  const walk = dir => readdirSync(dir, { withFileTypes: true }).flatMap(one => (one.isDirectory() ? walk(join(dir, one.name)) : [join(dir, one.name)]))
  const own = new Set([fileURLToPath(import.meta.url), join(ROOT, 'test', 'boardStarts.mjs')])
  const starts = walk(join(ROOT, 'test')).filter(file => /\.m?js$/.test(file) && !own.has(file)).flatMap(file => startsOf(readFileSync(file, 'utf8')).map(one => ({ file: named(file), ...one })))
  assert.ok(starts.length > 80, `the check finds the boards' starts: ${starts.length}`)
  for (const [file, least] of [['test/startBoard.test.mjs', 12], ['test/testOwner.test.mjs', 5], ['test/testAppsKeeper.test.mjs', 2], ['test/cpuStartIdle.test.mjs', 3]]) {
    assert.ok(starts.filter(one => one.file === file).length >= least, `${file}: also its starts through SCRIPT, a helper, a script or a positional env`)
  }
  const kept = one => KEEPS.some(keep => keep.file === one.file && one.call.startsWith(keep.call))
  const lost = starts.filter(one => !one.kept && !kept(one)).map(one => `${one.file}: ${one.call.replace(/\s+/g, ' ').slice(0, 140)}`)
  assert.deepEqual(lost, [], 'a test starts a board with an environment the check cannot read as the test\'s own: give it {...process.env, ...} where it is read, or name it in KEEPS with why it keeps the marker')
  const unused = KEEPS.filter(keep => !starts.some(one => one.file === keep.file && one.call.startsWith(keep.call) && !one.kept))
  assert.deepEqual(unused, [], 'a KEEPS line that names no lost start: take it out')
  // The floor (H): a file that names a board's file and starts a process, yet shows no board start, has a shape the reader cannot read.
  const files = walk(join(ROOT, 'test')).filter(file => /\.m?js$/.test(file) && !own.has(file))
  const unread = files.filter(file => namesWithoutStart(readFileSync(file, 'utf8'))).map(named).sort()
  assert.deepEqual(unread.filter(file => !NAMES_ONLY.has(file)), [], 'names server.mjs or start-board.mjs and starts a process, but no board start is read: make the start readable, or name the file in NAMES_ONLY with why it starts none')
  assert.deepEqual([...NAMES_ONLY.keys()].filter(file => !unread.includes(file)), [], 'a NAMES_ONLY line for a file that has a start now, or names no board: take it out')
})

/** Test files that name a board's file and start some process, but never a board, each with why (the floor's list). */
const NAMES_ONLY = new Map([
  ['test/compareWithMain.test.mjs', 'file lists; it starts git'],
  ['test/gitEnvGuard.test.mjs', 'the list of files that start git; it starts git'],
  ['test/goliveDaily.test.mjs', 'reads server.mjs as text; it starts the runner on a made-up repository'],
  ['test/goliveFiles.test.mjs', 'file lists; it starts copies of tools/test.mjs'],
  ['test/install.test.mjs', 'writes an empty server.mjs into a made-up install; it starts PowerShell'],
  ['test/landing.test.mjs', 'made-up process lists; it starts git'],
  ['test/landingCli.test.mjs', 'made-up process lists; it starts the landing tool'],
  ['test/landScriptFull.test.mjs', 'made-up process lists and land.ps1\'s words; its boards start through test/landWorld.mjs (read there)'],
  ['test/newProject.test.mjs', 'a made-up shortcut and launch entry; it starts git and PowerShell'],
  ['test/supervisor/boundary.test.mjs', 'the import boundary\'s words; it starts git'],
  ['test/testRun.test.mjs', 'a folder pattern\'s cases; it starts made-up test runs'],
  ['test/testSlotsAway.test.mjs', 'reads server.mjs as text; it starts the test queue tool'],
  ['test/watcherSetup.test.mjs', 'a made-up process list; it starts PowerShell'],
  ['test/work/worktrees.test.mjs', 'reads server.mjs as text; it starts git'],
])

test('the start check itself: what it reads, what it follows, and what it counts as lost', () => {
  const verdicts = text => startsOf(text).map(one => one.kept)
  const script = "const SCRIPT = join(HERE, '..', 'start-board.mjs')\n"
  // Direct starts of this process.
  assert.deepEqual(verdicts("spawn(process.execPath, [join(board, 'server.mjs')], { env: { ...process.env, X: '1' } })"), [true])
  assert.deepEqual(verdicts("spawn(process.execPath, [join(board, 'server.mjs')], { stdio: 'ignore' })"), [true], 'none given: inherited')
  assert.deepEqual(verdicts("spawn(process.execPath, [join(board, 'server.mjs')])"), [true])
  assert.deepEqual(verdicts("spawn(process.execPath, [join(board, 'server.mjs')], { env: { PATH: process.env.PATH } })"), [false])
  assert.deepEqual(verdicts("spawn(process.execPath, [join(board, 'server.mjs')], { env: { ...own, WORKER_BOARD_TEST_APPS: join(home, 'apps') } })"), [true])
  assert.deepEqual(verdicts("spawn(process.execPath, [join(board, 'server.mjs')], { env: { ...own, WORKER_BOARD_TEST_APPS: '' } })"), [false], 'an empty marker')
  assert.deepEqual(verdicts("spawn(process.execPath, [join(board, 'server.mjs')], options)"), [false], 'options it cannot read')
  assert.deepEqual(verdicts("const options = { cwd: x }\nspawn(process.execPath, [join(board, 'server.mjs')], options)"), [true], 'an options variable, followed')
  // Through a name of the file, a const, a function.
  assert.deepEqual(verdicts(`${script}const said = await spawnAsync(process.execPath, [SCRIPT, '--port'], { env: startEnv(process.env) })\nfunction spawnAsync(command, args, { timeout = 1, env = process.env } = {}) { return spawn(command, args, { env }) }`), [true])
  assert.deepEqual(verdicts(`${script}spawn(process.execPath, [SCRIPT, '--port'], { env: { PATH: process.env.PATH } })`), [false], 'a SCRIPT start with a fresh env')
  assert.deepEqual(verdicts(`${script}const env = { ...process.env, A: '1' }\nspawn(process.execPath, [SCRIPT], { env })`), [true])
  assert.deepEqual(verdicts(`${script}const env = { A: '1' }\nspawn(process.execPath, [SCRIPT], { env })`), [false])
  assert.deepEqual(verdicts(`${script}const env = board => ({ ...startEnv(process.env), B: board })\nspawn(process.execPath, [SCRIPT], { env: env(b) })`), [true])
  assert.deepEqual(verdicts(`${script}function coldEnv(board) {\n  const env = { ...process.env, B: board }\n  return env\n}\nspawn(process.execPath, [SCRIPT], { env: coldEnv(b) })`), [true])
  // A helper of the file: its parameter, followed to every call.
  const helper = calls => `${script}function spawnAsync(command, args, { env = process.env } = {}) { return spawn(command, args, { env }) }\nasync function runWatchingLog(args, env, words) {\n  return spawnAsync(process.execPath, [SCRIPT, ...args], { env })\n}\n${calls}`
  assert.deepEqual(verdicts(helper("await runWatchingLog(['--port'], { ...startEnv(process.env), X: '1' }, 'w')\nawait runWatchingLog([], startEnv(process.env), 'v')")), [true])
  assert.deepEqual(verdicts(helper("await runWatchingLog(['--port'], { ...startEnv(process.env) }, 'w')\nawait runWatchingLog([], { PATH: 'x' }, 'v')")), [false], 'one call of the helper with an env of its own')
  // Chat 1's three shapes (the short check of 9c620846, finding A): each lost.
  assert.deepEqual(verdicts(`${script}function run(args, env) { return spawn(process.execPath, args, { env }) }\nrun([SCRIPT, '--port'], { PATH: 'x' })`), [false], 'a positional env')
  assert.deepEqual(verdicts(`const script = \`spawnSync(process.execPath, [${JSON.stringify('C:\\b\\start-board.mjs')}], {})\`\nspawn(process.execPath, ['-e', script], { env: { PATH: 'x' } })`), [false, false], 'a start in a script run with an env of its own')
  assert.deepEqual(verdicts(helper("await runWatchingLog(\n  ['--port'],\n  { PATH: 'x' },\n  'w')")), [false], 'a helper call over several lines')
  // And their kept forms.
  assert.deepEqual(verdicts(`${script}function run(args, env) { return spawn(process.execPath, args, { env }) }\nrun([SCRIPT, '--port'], startEnv(process.env))`), [true])
  assert.deepEqual(verdicts(`const script = \`spawnSync(process.execPath, [${JSON.stringify('C:\\b\\start-board.mjs')}], {})\`\nspawn(process.execPath, ['-e', script], { env: env(board) })\nconst env = board => ({ ...process.env, B: board })`), [false, false], 'env(board) defined after the start is not read')
  assert.deepEqual(verdicts("writeFileSync(file, `spawnSync(process.execPath, ['C:/b/start-board.mjs'])`)"), [false], 'a start in a string nothing here runs')
  assert.deepEqual(verdicts(helper("await runWatchingLog(\n  ['--port'],\n  startEnv(process.env),\n  'w')")), [true])
  assert.deepEqual(verdicts("unknownHelper([join(board, 'server.mjs')], {})"), [], 'a call that starts nothing (no function of the file, not node\'s) is no start')
  // Chat 1's third round. H: helpers written as an arrow without brackets, or with a body over several lines, are read.
  assert.deepEqual(verdicts(`${script}const run = async args => spawn(process.execPath, args, { env: { PATH: 'x' } })\nrun([SCRIPT])`), [false], 'a bracketless arrow helper')
  assert.deepEqual(verdicts(`${script}const run = async args => spawn(process.execPath, args, { env: { ...process.env } })\nrun([SCRIPT])`), [true])
  assert.deepEqual(verdicts(`${script}const run = (args, env) => new Promise(done => {\n  const child = spawn(process.execPath, args, { env })\n  child.once('exit', done)\n})\nrun([SCRIPT], { PATH: 'x' })`), [false], 'a helper whose body runs over several lines')
  assert.deepEqual(verdicts(`${script}const run = (args, env) => new Promise(done => {\n  const child = spawn(process.execPath, args, { env })\n  child.once('exit', done)\n})\nrun([SCRIPT], startEnv(process.env))`), [true])
  // H, the floor: a file that names a board and starts a process but in which no start is read is named.
  assert.equal(namesWithoutStart(`${script}const tools = await load()\nspawn('git', ['status'])\ntools.run([SCRIPT], { env: { PATH: 'x' } })`), true, 'a start the reader cannot see')
  assert.equal(namesWithoutStart(`${script}spawn(process.execPath, [SCRIPT], { env: { PATH: 'x' } })`), false, 'a start it reads (lost or kept) is no miss')
  assert.equal(namesWithoutStart("const text = readFileSync(join(ROOT, 'server.mjs'), 'utf8')"), false, 'naming without starting anything')
  // I: a start in code inside another start's arguments is judged by its own env, never by the outer one's.
  assert.deepEqual(verdicts("execFile(process.execPath, [join(board, 'server.mjs'), '--demo'], { env: { ...process.env } }, () => spawn(process.execPath, [join(board, 'server.mjs')], { env: { PATH: process.env.PATH } }))"), [true, false])
  assert.deepEqual(verdicts(`${script}const x = join(SCRIPT, 'a')\ncp(join(ROOT, 'server.mjs'), to)\nspawn('git', ['status'])\nconst words = ['server.mjs', /'x/]`), [], 'a path, a copy, git and a list are no start')
})
