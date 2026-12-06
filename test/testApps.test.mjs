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
import { FALLBACK, TEST_APPS, TEST_APPS_ARG, appEnv, homeOf, isInside, isTestRun, keeperTestArgs, outsideWords, takeTestArg } from '../src/testApps.mjs'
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
 * The tests' boards keep the marker: every start of server.mjs or start-board.mjs in test/ gives the board this process's environment
 * (none, or one made from process.env), or names the marker itself. A start is a call with an array (its program's words) that holds
 * the board's file, written out or through a name given it in that file (`const SCRIPT = join(..., 'start-board.mjs')`), also inside a
 * helper (spawnAsync). Its environment is followed through a name of the file (`const env = ...`, `env(board)`) and through a helper's
 * parameter to every call of that helper (runWatchingLog(args, env, words)). A start-board start that keeps it hands the marker to
 * its keeper (`--test-apps`, the WMI case below). A start with an environment of its own is named in KEEPS, with why it keeps it.
 */
const KEEPS = new Map()
/** An environment made from the test's own (a spread of it, startEnv's or cleanEnv's copy, or itself), or one that names the marker. */
const KEPT = /\.\.\.\s*(?:process\.env\b(?!\s*\.)|startEnv\(process\.env\)|cleanEnv\(\)|outsideQueue\(process\.env\))|^\s*(?:startEnv\(process\.env\)|process\.env)\s*$|\bWORKER_BOARD_TEST_APPS\b/

/** From `open` (just after an opening bracket) to its closing one, strings skipped: the index after it. */
function closeOf(text, open, pairs = '()') {
  let depth = 1
  let quote = null
  let at = open
  for (; at < text.length && depth > 0; at++) {
    const one = text[at]
    if (quote !== null) {
      if (one === '\\') at++
      else if (one === quote) quote = null
    } else if (one === "'" || one === '"' || one === '`') quote = one
    else if ('([{'.includes(one)) depth++
    else if (')]}'.includes(one)) depth--
  }
  return at
}
/** An expression that starts at `from`: up to the first comma or closing bracket at its own depth. */
function expressionAt(text, from) {
  let depth = 0
  let quote = null
  for (let at = from; at < text.length; at++) {
    const one = text[at]
    if (quote !== null) {
      if (one === '\\') at++
      else if (one === quote) quote = null
    } else if (one === "'" || one === '"' || one === '`') quote = one
    else if ('([{'.includes(one)) depth++
    else if (')]}'.includes(one)) {
      if (depth === 0) return text.slice(from, at).trim()
      depth--
    } else if ((one === ',' || one === ';' || one === '\n') && depth === 0) return text.slice(from, at).trim()
  }
  return text.slice(from).trim()
}

/** The board starts of a file's `text`: `{ call, at }`, each call from its name to its closing bracket. */
export function boardStarts(text) {
  const names = [...text.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=[^\n;]*\b(?:server|start-board)\.mjs\b/g)].map(one => one[1])
  const board = new RegExp(`\\[[^\\]]*(?:\\b(?:server|start-board)\\.mjs\\b${names.length > 0 ? `|\\b(?:${names.join('|')})\\b` : ''})`)
  const out = []
  for (const found of text.matchAll(/(?<!function\s+)\b[A-Za-z_$][\w$]*\s*\(/g)) {
    const call = text.slice(found.index, closeOf(text, found.index + found[0].length))
    if (board.test(call)) out.push({ call, at: found.index })
  }
  // The innermost: a test(...) or a helper's body around a start is no start of its own.
  return out.filter(one => !out.some(other => other !== one && one.at <= other.at && other.at + other.call.length <= one.at + one.call.length))
}

/** The text that defines `name` last before `at` (a const or let, or a function, to its end), or null. */
function definitionOf(text, name, at) {
  const found = [...text.slice(0, at).matchAll(new RegExp(`\\b(?:(?:const|let|var)\\s+${name}\\s*=|function\\s+${name}\\s*\\()`, 'g'))].at(-1)
  if (found === undefined) return null
  const from = found.index + found[0].length
  const body = text.indexOf('{', from)
  return /^\s*(?:\(|[A-Za-z_$][\w$]*\s*=>)/.test(text.slice(from)) || found[0].startsWith('function') ? text.slice(found.index, closeOf(text, body + 1)) : expressionAt(text, from)
}
/** The function around `at` that has `name` among its parameters: its name, and where its parameter stands, or null. */
function helperOf(text, name, at) {
  const heads = [...text.slice(0, at).matchAll(/(?:function\s+([A-Za-z_$][\w$]*)\s*\(|(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?\()/g)]
  for (const head of heads.reverse()) {
    const open = head.index + head[0].length
    const shut = closeOf(text, open)
    const params = text.slice(open, shut - 1)
    // Only a function `at` stands in: its body (a block, or an arrow's expression) holds it.
    const body = text.slice(shut).match(/^\s*(?:=>\s*)?([{(]?)/)
    const end = body[1] === '' ? text.indexOf('\n', shut) : closeOf(text, shut + body[0].length)
    if (at > end) continue
    const index = params.split(',').findIndex(one => new RegExp(`^\\s*(?:\\{[^}]*\\b${name}\\b|${name}\\b)`).test(one) || new RegExp(`\\b${name}\\b`).test(one))
    if (index >= 0) return { name: head[1] ?? head[2], index, open, destructured: params.split(',')[index].includes('{') }
  }
  return null
}

/** Whether the environment `expression` (as it stands at `at` in `text`) is the test's own, followed as the header says. */
export function keptAt(text, expression, at, seen = new Set()) {
  if (KEPT.test(expression)) return true
  const name = expression.match(/^([A-Za-z_$][\w$]*)(?:\s*\(.*\))?$/s)?.[1]
  if (name === undefined || seen.has(`${name}@${at}`)) return false
  seen.add(`${name}@${at}`)
  const helper = helperOf(text, name, at)
  if (helper !== null && helper.name !== undefined) {
    // A parameter: every call of its function gives one that is kept (or none, where it falls back to process.env).
    const calls = [...text.matchAll(new RegExp(`(?<!function\\s+)\\b${helper.name}\\s*\\(`, 'g'))].filter(one => one.index + one[0].length !== helper.open)
    return calls.length > 0 && calls.every(one => {
      const args = []
      for (let from = one.index + one[0].length; args.length <= helper.index;) {
        const arg = expressionAt(text, from)
        args.push(arg)
        from = text.indexOf(arg, from) + arg.length
        if (text[from] !== ',') break
        from += 1
      }
      const given = args[helper.index]
      // None given: the helper's own default (spawnAsync's is process.env); a destructured one ({ env }) goes by the whole object.
      return given === undefined || given === '' || keptAt(text, given, one.index, seen) || (helper.destructured && /^\{/.test(given) && !/\benv\b/.test(given))
    })
  }
  const defined = definitionOf(text, name, at)
  return defined !== null && (KEPT.test(defined) || keptAt(text, defined.replace(/^[^=]*=\s*/, ''), at, seen))
}

/** Whether a board's start `call` (at `at` in `text`) keeps the test's environment. */
export function keepsEnv(call, text = call, at = text.indexOf(call)) {
  const key = call.match(/[{,]\s*env\s*:\s*/)
  if (key !== null) return keptAt(text, expressionAt(call, key.index + key[0].length), at)
  if (/[{,]\s*env\s*[,}]/.test(call)) return keptAt(text, 'env', at)
  return true
}

test('every board a test starts keeps the test\'s environment, and so the marker, also through a name or a helper', () => {
  const walk = dir => readdirSync(dir, { withFileTypes: true }).flatMap(one => (one.isDirectory() ? walk(join(dir, one.name)) : [join(dir, one.name)]))
  const starts = walk(join(ROOT, 'test')).filter(file => /\.m?js$/.test(file) && file !== fileURLToPath(import.meta.url)).flatMap(file => {
    const text = readFileSync(file, 'utf8')
    return boardStarts(text).map(one => ({ file: named(file), ...one, kept: keepsEnv(one.call, text, one.at) }))
  })
  assert.ok(starts.length > 70, `the check finds the boards' starts: ${starts.length}`)
  assert.ok(starts.filter(one => one.file === 'test/startBoard.test.mjs').length >= 10, 'also those through SCRIPT and spawnAsync')
  const own = [...new Set(starts.filter(one => !one.kept).map(one => `${one.file}: ${one.call.slice(0, 120)}`))].sort()
  assert.deepEqual(own.filter(one => !KEEPS.has(one.split(':')[0])), [], 'a test starts a board with an environment of its own: give it {...process.env, ...}, or name it in KEEPS with why it keeps the marker')

  // The check itself.
  const kept = text => boardStarts(text).map(one => keepsEnv(one.call, text, one.at))
  assert.deepEqual(kept("spawn(process.execPath, [join(board, 'server.mjs')], { env: { ...process.env, X: '1' } })"), [true])
  assert.deepEqual(kept("spawn(process.execPath, [join(board, 'server.mjs')], { stdio: 'ignore' })"), [true])
  assert.deepEqual(kept("spawn(process.execPath, [join(board, 'server.mjs')], { env: { PATH: process.env.PATH } })"), [false])
  assert.deepEqual(kept("spawn(process.execPath, [join(board, 'server.mjs')], { env: { ...own, WORKER_BOARD_TEST_APPS: join(home, 'apps') } })"), [true])
  const script = "const SCRIPT = join(HERE, '..', 'start-board.mjs')\n"
  assert.deepEqual(kept(`${script}const said = await spawnAsync(process.execPath, [SCRIPT, '--demo'], { env: startEnv(process.env) })`), [true])
  assert.deepEqual(kept(`${script}const said = await spawnAsync(process.execPath, [SCRIPT, '--demo'], { env: { PATH: process.env.PATH } })`), [false], 'a SCRIPT start with a fresh env')
  assert.deepEqual(kept(`${script}const env = { ...process.env, A: '1' }\nspawn(process.execPath, [SCRIPT], { env })`), [true])
  assert.deepEqual(kept(`${script}const env = { A: '1' }\nspawn(process.execPath, [SCRIPT], { env })`), [false])
  assert.deepEqual(kept(`${script}const env = board => ({ ...startEnv(process.env), B: board })\nspawn(process.execPath, [SCRIPT], { env: env(b) })`), [true])
  const helper = calls => `${script}async function runWatchingLog(args, env, words) {\n  return spawnAsync(process.execPath, [SCRIPT, ...args], { env })\n}\n${calls}`
  assert.deepEqual(kept(helper("await runWatchingLog(['--demo'], { ...startEnv(process.env), X: '1' }, 'w')\nawait runWatchingLog([], startEnv(process.env), 'v')")), [true])
  assert.deepEqual(kept(helper("await runWatchingLog(['--demo'], { ...startEnv(process.env) }, 'w')\nawait runWatchingLog([], { PATH: 'x' }, 'v')")), [false], 'one call of the helper with an env of its own')
  assert.deepEqual(boardStarts(`${script}const x = join(SCRIPT, 'a')\ncp(join(ROOT, 'server.mjs'), to)\nspawn('git', ['status'])`), [], 'a path, a copy and git are no start')
})
