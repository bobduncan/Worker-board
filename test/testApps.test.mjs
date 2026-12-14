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

import { BrokenConfig, appFolder, followApp, loadConfig, transcriptsOf } from '../src/config.mjs'
import { readCodeJobs } from '../src/codeJobs.mjs'
import { startTaskIds } from '../src/hands.mjs'
import { claudeHomeOf, retroSkillOf, scheduledTaskOf } from '../src/projectPaths.mjs'
import { marketsFile, pluginsFile } from '../src/setup.mjs'
import { keeperCommandLine, startKeeper, wmiCreateScript } from '../src/keeperStart.mjs'
import { CPU_OFF_ARG, CPU_SWITCH, FALLBACK, TEST_APPS, TEST_APPS_ARG, appEnv, cpuOff, homeOf, isInside, isTestRun, keeperTestArgs, outsideWords, takeCpuArg, takeTestArg } from '../src/testApps.mjs'
import { findCodex } from '../src/codex.mjs'
import { runTests } from '../tools/test.mjs'
import { closeOf, codeOf, namesWithoutStart, startsOf } from './boardStarts.mjs'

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
  assert.deepEqual(appEnv(run, { pid: 7, platform: 'win32' }), { ...run, APPDATA: join(run[TEST_APPS], '7', 'Roaming'), LOCALAPPDATA: join(run[TEST_APPS], '7', 'Local'), CLAUDE_CONFIG_DIR: join(run[TEST_APPS], '7', 'claude'), CODEX_HOME: join(run[TEST_APPS], '7', 'codex') })
  // A direct node --test run: the fallback folder in Temp.
  const direct = { ...person, NODE_TEST_CONTEXT: 'child-v8' }
  assert.equal(homeOf(direct, 9), join(person.TEMP, FALLBACK, '9'))
  assert.equal(appEnv(direct, { pid: 9, platform: 'win32' }).LOCALAPPDATA, join(person.TEMP, FALLBACK, '9', 'Local'))
  // A test's own app folder in Temp stays; one that is missing is given; another letter case is replaced, not doubled.
  const own = { ...run, APPDATA: join(person.TEMP, 'mine', 'roaming') }
  delete own.LOCALAPPDATA
  assert.deepEqual(appEnv(own, { pid: 7, platform: 'win32' }), { ...own, LOCALAPPDATA: join(run[TEST_APPS], '7', 'Local'), CLAUDE_CONFIG_DIR: join(run[TEST_APPS], '7', 'claude'), CODEX_HOME: join(run[TEST_APPS], '7', 'codex') })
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
  assert.deepEqual(appEnv(env, { pid: 7, platform: 'win32' }), { ...env, APPDATA: join(base, '7', 'Roaming'), LOCALAPPDATA: join(base, '7', 'Local'), CLAUDE_CONFIG_DIR: join(base, '7', 'claude'), CODEX_HOME: join(base, '7', 'codex') })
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
  assert.equal(await runTests({ files: ['test/a.test.mjs'], cores: 2, start, setPriority: () => {}, getPriority: () => 0, node: 'node.exe', env: {}, out: sink, err: sink, temp: os.tmpdir() }), 0)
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
  assert.equal(await runTests({ files: ['test/a.test.mjs'], cores: 2, start, setPriority: () => {}, getPriority: () => 0, node: 'node.exe', env: {}, out: sink, err: sink, remove, temp: os.tmpdir() }), 0)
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

/**
 * The lost starts no KEEPS line excuses, the KEEPS lines that name none, and (clean-up 3, the B1789 review's K) the lines whose first
 * words begin more lost starts than they count (`count`, else 1): a new start with the same words is never excused by an old line.
 */
function unexcused(starts, keeps) {
  const covers = (keep, one) => keep.file === one.file && one.call.startsWith(keep.call) && !one.kept
  const kept = one => keeps.some(keep => covers(keep, one))
  const lost = starts.filter(one => !one.kept && !kept(one)).map(one => `${one.file}: ${one.call.replace(/\s+/g, ' ').slice(0, 140)}`)
  const unused = keeps.filter(keep => !starts.some(one => covers(keep, one)))
  const over = keeps.flatMap(keep => {
    const n = starts.filter(one => covers(keep, one)).length
    return n > 0 && n !== (keep.count ?? 1) ? [`${keep.file}: ${keep.call} covers ${n} lost starts, not ${keep.count ?? 1}`] : []
  })
  return { lost, unused, over }
}

test('every board a test starts keeps the test\'s environment, and so the marker; a start that cannot be read is lost', () => {
  const walk = dir => readdirSync(dir, { withFileTypes: true }).flatMap(one => (one.isDirectory() ? walk(join(dir, one.name)) : [join(dir, one.name)]))
  const own = new Set([fileURLToPath(import.meta.url), join(ROOT, 'test', 'boardStarts.mjs')])
  const starts = walk(join(ROOT, 'test')).filter(file => /\.m?js$/.test(file) && !own.has(file)).flatMap(file => startsOf(readFileSync(file, 'utf8')).map(one => ({ file: named(file), ...one })))
  assert.ok(starts.length > 80, `the check finds the boards' starts: ${starts.length}`)
  for (const [file, least] of [['test/startBoard.test.mjs', 12], ['test/testOwner.test.mjs', 5], ['test/testAppsKeeper.test.mjs', 2], ['test/cpuStartIdle.test.mjs', 3]]) {
    assert.ok(starts.filter(one => one.file === file).length >= least, `${file}: also its starts through SCRIPT, a helper, a script or a positional env`)
  }
  // The reader takes outsideQueue's copy for the test's own env by its name: right only for lineServerBoard.test.mjs's own, which
  // drops the queue's HEAVY_RUN_* names and keeps the marker (chat 1's check of clean-up 3). Another file's would be read unseen.
  const outside = walk(join(ROOT, 'test')).filter(file => /\.m?js$/.test(file) && !own.has(file) && /\boutsideQueue\(\s*process\.env\s*\)/.test(codeOf(readFileSync(file, 'utf8')))).map(named)
  assert.deepEqual(outside, ['test/lineServerBoard.test.mjs'], 'outsideQueue(process.env) is accepted as the test\'s own env in lineServerBoard.test.mjs only')
  const { lost, unused, over } = unexcused(starts, KEEPS)
  assert.deepEqual(lost, [], 'a test starts a board with an environment the check cannot read as the test\'s own: give it {...process.env, ...} where it is read, or name it in KEEPS with why it keeps the marker')
  assert.deepEqual(unused, [], 'a KEEPS line that names no lost start: take it out')
  assert.deepEqual(over, [], 'a KEEPS line whose words begin more lost starts than it counts: a new start with the same first words is not excused by it')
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
  ['test/liveBoard.test.mjs', 'F151: an empty server.mjs in a made-up repository; it starts git'],
  ['test/landingCli.test.mjs', 'made-up process lists; it starts the landing tool'],
  ['test/landingStart.test.mjs', 'F170: reads server.mjs, src/goliveRunner.mjs and tools/sleepDaily.mjs as text (the go-live line\'s wiring, jobAlive\'s reader); it starts the landing tool and one PowerShell read'],
  ['test/landScriptFull.test.mjs', 'made-up process lists and land.ps1\'s words; its boards start through test/landWorld.mjs (read there)'],
  ['test/newProject.test.mjs', 'a made-up shortcut and launch entry; it starts git and PowerShell'],
  ['test/opener.test.mjs', 'F166: reads server.mjs as text; it starts node -e to read the opener\'s timers'],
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

test('clean-up 3 (the B1789 review\'s C, L, M, N): the reader reads an env in order, in its scope, and never takes cleanEnv for the test\'s', () => {
  const verdicts = text => startsOf(text).map(one => one.kept)
  const script = "const SCRIPT = join(HERE, '..', 'start-board.mjs')\n"
  const start = env => `spawn(process.execPath, [join(board, 'server.mjs')], { env: ${env} })`
  // C: a later key or spread that can set the marker undoes a kept spread; a later spread is followed to its object.
  assert.deepEqual(verdicts(start("{ ...process.env, WORKER_BOARD_TEST_APPS: '' }")), [false], 'the marker emptied after the spread')
  assert.deepEqual(verdicts(start("{ ...process.env, NODE_TEST_CONTEXT: undefined }")), [false], 'node\'s marker taken away after the spread')
  assert.deepEqual(verdicts(`const extra = { WORKER_BOARD_TEST_APPS: '', NODE_TEST_CONTEXT: '' }\n${start('{ ...process.env, ...extra }')}`), [false], 'a later spread that empties both')
  assert.deepEqual(verdicts(`const extra = { A: '1' }\n${start('{ ...process.env, ...extra }')}`), [true], 'a later spread that sets neither')
  assert.deepEqual(verdicts(start('{ ...process.env, ...more }')), [false], 'a later spread it cannot read')
  assert.deepEqual(verdicts(start("{ WORKER_BOARD_TEST_APPS: '', ...process.env }")), [true], 'the spread after the key decides')
  assert.deepEqual(verdicts(start("{ PATH: 'x', WORKER_BOARD_TEST_APPS: join(home, 'apps') }")), [true], 'a marker of its own')
  assert.deepEqual(verdicts(start("{ ...process.env, ...(fast ? { WORKER_BOARD_TEST_APPS: '' } : {}) }")), [false], 'a choice whose one branch empties it')
  assert.deepEqual(verdicts(start("{ ...process.env, ...(fast ? { A: '1' } : {}) }")), [true], 'a choice that sets neither')
  const helper = calls => `function run(env) {\n  ${start('{ ...process.env, ...env, B: 1 }')}\n}\n${calls}`
  assert.deepEqual(verdicts(helper("run({ A: '1' })\nrun({})")), [true], 'a helper\'s spread parameter, followed to its calls')
  assert.deepEqual(verdicts(helper("run({ A: '1' })\nrun({ NODE_TEST_CONTEXT: '' })")), [false], 'one call empties it')
  // Chat 1's check of clean-up 3: a spread of what a call left out adds nothing; a function never called keeps nothing.
  assert.deepEqual(verdicts(`${script}function run(args, env) { return spawn(process.execPath, args, { env: { ...env, FORCE_COLOR: '0' } }) }\nrun([SCRIPT])`), [false], 'a helper\'s env left out at its call')
  assert.deepEqual(verdicts(`function run(env) {\n  ${start("{ PATH: 'x', ...env }")}\n}\nrun()`), [false], 'a spread parameter left out')
  assert.deepEqual(verdicts(`function run(env) {\n  ${start('{ ...process.env, ...env }')}\n}\nrun()`), [true], 'left out after the test\'s own')
  assert.deepEqual(verdicts(`function run(env) {\n  ${start("{ PATH: 'x', ...env }")}\n}\nrun(process.env)`), [true], 'a spread parameter given the test\'s own')
  assert.deepEqual(verdicts(`function run(env) {\n  ${start('{ ...env }')}\n}`), [false], 'a function never called')
  assert.deepEqual(verdicts(start("{ ...process.env, ...(fast ? {} : { WORKER_BOARD_TEST_APPS: '' }) }")), [false], 'the mirrored choice')
  // Fail-safe: a var or let, a const changed before the start, and a computed key other than TEST_APPS are not read.
  for (const [code, kept, why] of [
    ['var env = { ...process.env }', false, 'a var'],
    ['let env = { ...process.env }', false, 'a let'],
    ['function f() {\n  var env = 1\n}\nconst env = { ...process.env }', false, 'a var of that name elsewhere'],
    ['const env = { ...process.env }\nenv = {}', false, 'given again'],
    ['const env = { ...process.env }\ndelete env.NODE_TEST_CONTEXT', false, 'a delete'],
    ["const env = { ...process.env }\nenv.WORKER_BOARD_TEST_APPS = ''", false, 'a marker set'],
    ["const env = { ...process.env }\nenv[name] = ''", false, 'a key set'],
    ['const env = { ...process.env }\nObject.assign(env, more)', false, 'an Object.assign'],
    ["const env = { ...process.env }\nenv.PATH = 'x'", true, 'another name set'],
    ["const env = { ...process.env }\nif (env === x) go()", true, 'a comparison'],
  ]) assert.deepEqual(verdicts(`${code}\n${start('env')}`), [kept], why)
  assert.deepEqual(verdicts(start('{ ...process.env, [name]: value }')), [false], 'a computed key')
  assert.deepEqual(verdicts(start('{ ...process.env, [TEST_APPS]: apps }')), [true], 'the marker by its name in src/testApps.mjs')
  assert.deepEqual(verdicts(start("{ ...process.env, [TEST_APPS]: '' }")), [false], 'emptied by that name')
  // N: cleanEnv's copy drops NODE_TEST_CONTEXT, the marker of a direct node --test run.
  assert.deepEqual(verdicts(start('{ ...cleanEnv() }')), [false])
  // L: a const only in the block that holds the start; a callback's parameter is not read.
  assert.deepEqual(verdicts("test('a', () => { const env = { ...process.env, A: '1' } })\ntest('b', () => { [{ PATH: 'x' }].forEach(env => spawn(process.execPath, [join(board, 'server.mjs')], { env })) })"), [false], 'a callback parameter')
  assert.deepEqual(verdicts("const env = { ...process.env }\n[{ PATH: 'x' }].forEach(env => spawn(process.execPath, [join(board, 'server.mjs')], { env }))"), [false], 'a callback parameter over a kept const of the same name')
  assert.deepEqual(verdicts(`function a() {\n  const env = { ...process.env }\n}\n${start('env')}`), [false], 'a const of another function')
  assert.deepEqual(verdicts(`const env = { ...process.env }\nfunction b() {\n  ${start('env')}\n}`), [true], 'a const of the block around it')
  // M: the options' keys and spreads in their order; the last that can set env decides.
  assert.deepEqual(verdicts(`${script}function begin(options) { return spawn(process.execPath, [SCRIPT], { env: process.env, ...options }) }\nbegin({ env: { PATH: 'x' } })`), [false], 'a spread after the env key replaces it')
  assert.deepEqual(verdicts(`${script}function begin(options) { return spawn(process.execPath, [SCRIPT], { env: process.env, ...options }) }\nbegin({ cwd: 'x' })`), [true], 'a spread that sets no env')
  assert.deepEqual(verdicts(`${script}function begin(options) { return spawn(process.execPath, [SCRIPT], { env: process.env, ...options }) }\nbegin(opts)`), [false], 'a spread it cannot read after the env key')
  assert.deepEqual(verdicts(`${script}function run(args, { env = process.env } = {}) { return spawn(process.execPath, args, { env }) }\nrun([SCRIPT], { env: process.env, ...more })`), [false], 'a helper\'s options: a spread after the member')
})

test('clean-up 3 (the B1789 review\'s P): the live WMI case takes its board copy away however it fails, its clean-up registered before the copy', () => {
  const text = readFileSync(join(ROOT, 'test', 'testAppsKeeper.test.mjs'), 'utf8')
  const made = text.indexOf("const root = mkdtempSync(join(os.tmpdir(), 'b1789-keeper-'))")
  assert.ok(made > 0, 'the case makes its folder')
  const after = text.indexOf('t.after(', made)
  for (const early of ['cpSync(', 'await freePort()', 'assert.ok(server.includes(homeLine))']) {
    assert.ok(after > 0 && after < text.indexOf(early, made), `the clean-up is registered before ${early}`)
  }
  // The removal stands in the clean-up's own body, at its first depth, on a line of its own after a whole statement (chat 1's check).
  const body = text.slice(after, closeOf(text, text.indexOf('{', after) + 1))
  const removal = body.indexOf('rmSync(root, ')
  assert.ok(removal > 0, 'and it removes the whole folder')
  let depth = 0
  for (const one of body.slice(0, removal)) depth += one === '{' ? 1 : one === '}' ? -1 : 0
  assert.equal(depth, 1, 'in no block of its own')
  const lines = body.slice(0, removal).split('\n')
  assert.match(lines.at(-1), /^\s*$/, 'at the start of its line')
  const before = lines.at(-2).trim()
  const header = before.match(/^(?:if|for|while)\s*\(/)
  assert.ok(!/^else\b/.test(before) && (header === null || before.slice(closeOf(before, header[0].length)).trim() !== ''), `after a whole statement, not under ${before}`)
})

test('clean-up 3 (the B1789 review\'s K): a KEEPS line covers exactly the lost starts it counts, no more and no fewer', () => {
  const lostOf = (starts, keeps) => unexcused(starts, keeps)
  const one = (call, kept = false) => ({ file: 'test/x.test.mjs', call, kept })
  const keeps = [{ file: 'test/x.test.mjs', call: 'spawnSync(a', why: 'w' }]
  assert.deepEqual(lostOf([one('spawnSync(a, 1)')], keeps), { lost: [], unused: [], over: [] })
  const twice = lostOf([one('spawnSync(a, 1)'), one('spawnSync(a, 2)')], keeps)
  assert.deepEqual(twice.over, ['test/x.test.mjs: spawnSync(a covers 2 lost starts, not 1'], 'a second lost start with the same words is not excused')
  assert.deepEqual(lostOf([one('spawnSync(a, 1)'), one('spawnSync(a, 2)')], [{ ...keeps[0], count: 2 }]).over, [])
  assert.deepEqual(lostOf([one('spawnSync(a, 1)')], [{ ...keeps[0], count: 2 }]).over, ['test/x.test.mjs: spawnSync(a covers 1 lost starts, not 2'], 'a count is exact')
  assert.deepEqual(lostOf([one('spawnSync(a, 1)', true)], keeps).unused.length, 1)
})

// B1811: a test board never reads the person's ~/.claude or ~/.codex either. src/testApps.mjs gives it CLAUDE_CONFIG_DIR and CODEX_HOME in
// its test folder; projectPaths.mjs claudeHomeOf is the one rule that every reader of ~/.claude follows; findCodex takes no Codex outside Temp.
test('B1811: a test board gets CLAUDE_CONFIG_DIR and CODEX_HOME in its own folder, each only where it pointed outside Temp; a real board gets none', () => {
  const temp = 'C:\\Users\\p\\AppData\\Local\\Temp'
  const person = { TEMP: temp, CLAUDE_CONFIG_DIR: 'C:\\Users\\p\\.claude-other', CODEX_HOME: 'D:\\codex' }
  const run = { ...person, [TEST_APPS]: join(temp, 'apps') }
  const swapped = appEnv(run, { pid: 7, platform: 'win32' })
  assert.equal(swapped.CLAUDE_CONFIG_DIR, join(temp, 'apps', '7', 'claude'))
  assert.equal(swapped.CODEX_HOME, join(temp, 'apps', '7', 'codex'))
  assert.equal(appEnv({ TEMP: temp, [TEST_APPS]: join(temp, 'apps') }, { pid: 7, platform: 'win32' }).CODEX_HOME, join(temp, 'apps', '7', 'codex'), 'not set: given')
  const own = { ...run, CLAUDE_CONFIG_DIR: join(temp, 'mine', 'claude'), CODEX_HOME: join(temp, 'mine', 'codex') }
  assert.equal(appEnv(own, { pid: 7, platform: 'win32' }).CLAUDE_CONFIG_DIR, own.CLAUDE_CONFIG_DIR, "a test's own folder in Temp stays")
  assert.equal(appEnv(own, { pid: 7, platform: 'win32' }).CODEX_HOME, own.CODEX_HOME)
  assert.equal(appEnv(person, { pid: 7, platform: 'win32' }), person, 'a real board: the same object, nothing set')
  assert.deepEqual(appEnv({ TEMP: temp }, { pid: 7, platform: 'win32' }), { TEMP: temp })
})

test("B1811: claudeHomeOf is the one rule: CLAUDE_CONFIG_DIR, else the home's .claude; every reader of it follows", async () => {
  assert.equal(claudeHomeOf({ CLAUDE_CONFIG_DIR: 'E:\\c', USERPROFILE: 'C:\\u' }), 'E:\\c')
  assert.equal(claudeHomeOf({ claude_config_dir: 'E:\\c' }), 'E:\\c', 'any letter case')
  assert.equal(claudeHomeOf({ USERPROFILE: 'C:\\u', HOME: '/h' }), join('C:\\u', '.claude'))
  assert.equal(claudeHomeOf({ HOME: '/h' }), join('/h', '.claude'))
  assert.equal(claudeHomeOf({ CLAUDE_CONFIG_DIR: '', HOME: '/h' }, '/given'), join('/given', '.claude'), "empty is not set; a given home wins over the env's")
  assert.equal(claudeHomeOf({}), '')
  assert.equal(transcriptsOf('C:/x', { CLAUDE_CONFIG_DIR: 'E:\\c', USERPROFILE: 'C:\\u' }), join('E:\\c', 'projects', 'C--x'))
  assert.equal(transcriptsOf('C:/x', { USERPROFILE: 'C:\\u' }), join('C:\\u', '.claude', 'projects', 'C--x'), 'unset: as before')
  assert.equal(pluginsFile({ CLAUDE_CONFIG_DIR: 'E:\\c' }), join('E:\\c', 'plugins', 'installed_plugins.json'))
  assert.equal(marketsFile({ CLAUDE_CONFIG_DIR: 'E:\\c' }), join('E:\\c', 'plugins', 'known_marketplaces.json'))
  assert.equal(retroSkillOf('E:\\c'), join('E:\\c', 'scheduled-tasks', 'lava-weekly-retrospective', 'SKILL.md'))
  const files = []
  const fs = { readFile: async path => (files.push(path), ''), stat: async path => (files.push(path), Promise.reject(new Error('none'))) }
  await readCodeJobs({ project: 'P', folder: 'f', maxWorkers: 1, claude: 'E:\\c', fs })
  assert.ok(files.includes(join('E:\\c', 'settings.json')) && files.includes(scheduledTaskOf('E:\\c', startTaskIds('f')[0])), files.join(' | '))
  files.length = 0
  await readCodeJobs({ project: 'P', folder: 'f', maxWorkers: 1, home: 'H', fs })
  assert.ok(files.includes(join('H', '.claude', 'settings.json')) && files.includes(scheduledTaskOf(join('H', '.claude'), startTaskIds('f')[0])), "a given home: its .claude, as before")
})

test('B1811: findCodex under test takes no Codex outside Temp, from the settings or the PATH; a stand-in in Temp works; a real board is unchanged', async t => {
  const one = pc(t)
  const outside = join(one.root, 'person', 'bin')
  const inside = join(one.temp, 'bin')
  for (const folder of [outside, inside]) mkdirSync(folder, { recursive: true })
  const outsideCodex = join(outside, 'codex.exe')
  const insideCodex = join(inside, 'codex.exe')
  writeFileSync(outsideCodex, '')
  writeFileSync(insideCodex, '')
  const env = { ...one.env, LOCALAPPDATA: join(one.temp, 'apps', '1', 'Local') }
  const none = () => {}
  assert.equal(await findCodex({ env: { ...env, PATH: outside }, platform: 'win32', execFile: none }), null, 'the PATH outside Temp')
  assert.equal(await findCodex({ given: outsideCodex, env: { ...env, PATH: '' }, platform: 'win32', execFile: none }), null, "the settings' path outside Temp")
  assert.equal(await findCodex({ env: { ...env, PATH: `${outside};${inside}` }, platform: 'win32', execFile: none }), insideCodex, 'one in Temp is found')
  assert.equal(await findCodex({ given: insideCodex, env: { ...env, PATH: '' }, platform: 'win32', execFile: none }), insideCodex)
  const { [TEST_APPS]: _marker, ...plain } = env
  assert.equal(await findCodex({ env: { ...plain, PATH: outside }, platform: 'win32', execFile: none }), outsideCodex, 'a real board: the PATH as before')
  assert.equal(await findCodex({ given: outsideCodex, env: { ...plain, PATH: '' }, platform: 'win32', execFile: none }), outsideCodex)
})

test("B1811: the real case: a made-up person's home outside the test's Temp; a test board sees none of it, the same board without the marker sees all", t => {
  const root = mkdtempSync(join(os.tmpdir(), 'b1811-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const person = join(root, 'person')
  const temp = join(root, 'temp')
  const project = join(person, 'proj')
  const bin = join(person, 'bin')
  const routine = startTaskIds('my-project')[0]
  const rule = 'mcp__ccd_session_mgmt__send_message'
  for (const folder of [temp, bin, project, join(person, '.claude', 'scheduled-tasks', routine), join(person, '.claude', 'projects', 'x'), join(person, '.codex')]) mkdirSync(folder, { recursive: true })
  writeFileSync(join(person, '.claude', 'settings.json'), JSON.stringify({ permissions: { allow: [rule] } }))
  writeFileSync(join(person, '.claude', 'scheduled-tasks', routine, 'SKILL.md'), 'x')
  writeFileSync(join(person, '.codex', 'auth.json'), '{"person":"login"}')
  for (const name of ['codex.exe', 'codex.cmd', 'codex']) writeFileSync(join(bin, name), '')
  const url = name => JSON.stringify(pathToFileURL(join(ROOT, 'src', name)).href)
  const script = `await import(${url('testAppsHome.mjs')})
    const { readCodeJobs } = await import(${url('codeJobs.mjs')})
    const { transcriptsOf } = await import(${url('config.mjs')})
    const { findCodex, prepareCodexHome } = await import(${url('codex.mjs')})
    const { join } = await import('node:path')
    const { existsSync } = await import('node:fs')
    const jobs = await readCodeJobs({ project: ${JSON.stringify(project)}, folder: 'my-project', maxWorkers: 1 })
    const codexHome = join(process.env.TEMP, 'codex-home-' + process.pid)
    await prepareCodexHome({ home: codexHome })
    console.log(JSON.stringify({ allowed: [...jobs.allowed], tasks: jobs.tasks, transcripts: transcriptsOf(${JSON.stringify(project)}, process.env), codex: await findCodex({ env: process.env }), login: existsSync(join(codexHome, 'auth.json')) }))`
  const start = extra => {
    const env = { ...process.env, USERPROFILE: person, HOME: person, TEMP: temp, TMP: temp, APPDATA: join(temp, 'Roaming'), LOCALAPPDATA: join(temp, 'Local'), PATH: bin }
    for (const name of Object.keys(env)) if (['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'NODE_TEST_CONTEXT', TEST_APPS].includes(name.toUpperCase())) delete env[name]
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], { env: { ...env, ...extra }, encoding: 'utf8', windowsHide: true })
    assert.equal(run.status, 0, run.stderr)
    return JSON.parse(run.stdout)
  }
  const control = start({})
  assert.deepEqual(control.allowed, [rule], "the control sees the person's allow rule")
  assert.deepEqual(control.tasks, [routine], 'and the stored routine')
  assert.equal(control.transcripts, join(person, '.claude', 'projects', project.replace(/[^a-zA-Z0-9]/g, '-')), 'and the transcripts')
  assert.ok(isInside(control.codex, bin, process.platform), 'and the Codex on the PATH')
  assert.equal(control.login, true, 'and its login is copied')
  const seen = start({ [TEST_APPS]: join(temp, 'apps') })
  assert.deepEqual(seen.allowed, [], 'a test board sees no allow rule')
  assert.deepEqual(seen.tasks, [], 'no routine')
  assert.ok(isInside(seen.transcripts, temp, process.platform), `no transcripts of the person's: ${seen.transcripts}`)
  assert.equal(seen.codex, null, 'no Codex')
  assert.equal(seen.login, false, 'no copy of the login')
})

test('B1833 remark 5 (chat 1, from chat 3\'s run): a same-file call in a helper counts as a start only when it starts a process; one that starts a board without the marker still reads as not kept', () => {
  const verdicts = text => startsOf(text).map(one => one.kept)
  const board = "[join(board, 'server.mjs')]"
  const kept = 'spawn(process.execPath, words, { env: { ...process.env, DIR: dir } })'
  // A helper that also calls a plain function of its file (it starts nothing) and starts a board with the test's environment: kept (red before the fix).
  const plain = 'const childTemp = label => join(tmpdir(), label)\n'
  const helper = (extra = '') => `function boot(label, words) {\n  const dir = childTemp(label)\n${extra}  return ${kept}\n}\n`
  assert.deepEqual(verdicts(`${plain}${helper()}boot('a', ${board})`), [true], 'a plain same-file call beside a kept start')
  // No false green: a same-file call that starts a board without the marker is still a start and still judged.
  const launch = "const launch = words => spawn(process.execPath, words, { env: { PATH: 'x' } })\n"
  assert.deepEqual(verdicts(`${plain}${launch}${helper('  launch(words)\n')}boot('a', ${board})`), [false], 'a same-file call that starts without the marker')
  assert.deepEqual(verdicts(`${launch}function boot(label, words) {\n  return launch(words)\n}\nboot('a', ${board})`), [false], 'the only start is a same-file helper without it')
  // A start two helpers deep is a start too.
  const via = 'const via = words => launch(words)\nconst tmp = () => 1\n'
  assert.deepEqual(verdicts(`${launch}${via}function boot(label, words) {\n  const dir = tmp()\n  return via(words)\n}\nboot('a', ${board})`), [false], 'a start two helpers deep')
})
