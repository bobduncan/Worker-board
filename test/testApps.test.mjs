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
import { FALLBACK, TEST_APPS, appEnv, homeOf, isInside, isTestRun, outsideWords } from '../src/testApps.mjs'
import { findCodex } from '../src/codex.mjs'
import { runTests } from '../tools/test.mjs'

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
 * The tests' boards keep the marker: every start of server.mjs or start-board.mjs in test/ gives the board this process's
 * environment (no env, or one made from process.env). A start with an environment of its own is named here, with why it keeps it.
 */
const KEEPS = new Map([
  ['test/gitEnv.test.mjs', 'own: process.env without the GIT_* variables'],
  ['test/restartKeepsToken.test.mjs', 'env: process.env with its own app folders in Temp'],
  ['test/testOwner.test.mjs', 'env(board): process.env with its board\'s folders'],
])
const CALL = /\b(?:spawn|spawnSync|execFile|execFileSync|fork|exec)\s*\(/g
/** The text of each call that starts a board in `text`, from its name to its closing bracket (strings skipped). */
export function boardStarts(text) {
  const out = []
  for (const found of text.matchAll(CALL)) {
    let at = found.index + found[0].length
    let depth = 1
    let quote = null
    for (; at < text.length && depth > 0; at++) {
      const one = text[at]
      if (quote !== null) {
        if (one === '\\') at++
        else if (one === quote) quote = null
      } else if (one === "'" || one === '"' || one === '`') quote = one
      else if (one === '(') depth++
      else if (one === ')') depth--
    }
    const call = text.slice(found.index, at)
    if (/\b(?:server|start-board)\.mjs\b/.test(call)) out.push(call)
  }
  return out
}
/** Whether a board's start keeps this process's environment. */
export const keepsEnv = call => !/\benv\b\s*[:,}]/.test(call) || /\benv\s*:\s*\{\s*\.\.\.(?:process\.env|cleanEnv\(\)|outsideQueue\(process\.env\))/.test(call) || /\benv\s*:\s*startEnv\(process\.env\)/.test(call)

test('every board a test starts keeps the test\'s environment, and so the marker', () => {
  const walk = dir => readdirSync(dir, { withFileTypes: true }).flatMap(one => (one.isDirectory() ? walk(join(dir, one.name)) : [join(dir, one.name)]))
  const starts = walk(join(ROOT, 'test')).filter(file => /\.m?js$/.test(file) && file !== fileURLToPath(import.meta.url)).flatMap(file => boardStarts(readFileSync(file, 'utf8')).map(call => ({ file: named(file), call })))
  assert.ok(starts.length > 50, `the check finds the boards' starts: ${starts.length}`)
  const own = [...new Set(starts.filter(one => !keepsEnv(one.call)).map(one => one.file))].sort()
  assert.deepEqual(own, [...KEEPS.keys()].sort(), 'a test starts a board with an environment of its own: give it {...process.env, ...}, or name it in KEEPS with why it keeps the marker')
  // The check itself.
  assert.equal(keepsEnv("spawn(process.execPath, [join(board, 'server.mjs')], { env: { ...process.env, X: '1' } })"), true)
  assert.equal(keepsEnv("spawn(process.execPath, [join(board, 'server.mjs')], { stdio: 'ignore' })"), true)
  assert.equal(keepsEnv("spawn(process.execPath, [join(board, 'server.mjs')], { env: { PATH: process.env.PATH } })"), false)
  assert.equal(keepsEnv("spawn(process.execPath, [join(board, 'server.mjs')], { env, stdio: 'ignore' })"), false)
  assert.deepEqual(boardStarts("spawn('node', [')', join(b, 'server.mjs')], { env: {} })\nspawn('git', ['status'])"), ["spawn('node', [')', join(b, 'server.mjs')], { env: {} })"])
})
