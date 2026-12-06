// B1789, chat 1's review (finding 1): start-board.mjs starts the keeper through WMI (F10), which gives it the person's logon
// environment, without the test's marker. Under test the keeper gets `--test-apps <folder>` on its command line, takes it back out
// and is a test board again, and so is its board. The proof: start-board.mjs of a copy of the board in Temp, on the WMI route, with
// no app folder in its settings: the board's log names none found, never the person's, and the keeper's command line carries the
// folder. Not in the guard stage (a real start takes seconds). Windows only. And (finding 2) one owner per folder: a process that
// started another and ended takes away only its own folder.
import '../src/gitEnv.mjs' // first (F125)
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import os from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { appFolder } from '../src/config.mjs'
import { startEnv } from '../src/keeper.mjs'
import { listNodeProcesses } from '../src/keeperStart.mjs'
import { TEST_APPS, TEST_APPS_ARG } from '../src/testApps.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const COPIED = ['server.mjs', 'run-game.mjs', 'start-board.mjs', 'package.json', 'src', 'public', 'roles', 'examples', 'fixtures']
const windows = { skip: process.platform !== 'win32' ? 'Windows only' : false }
const freePort = () => new Promise(done => {
  const server = createServer().listen(0, '127.0.0.1', () => {
    const { port } = server.address()
    server.close(() => done(port))
  })
})
/** A run of `args` with `env`: `{ status, stdout, stderr }`, killed at `timeout`. */
function run(args, env, timeout = 120_000) {
  return new Promise(done => {
    const child = spawn(process.execPath, args, { env, windowsHide: true })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
    const late = setTimeout(() => child.kill(), timeout)
    child.once('close', status => { clearTimeout(late); done({ status, stdout, stderr }) })
  })
}

test('a keeper start-board.mjs starts through WMI under test is a test board, and so is its board: no app folder of the person\'s', windows, async t => {
  const root = mkdtempSync(join(os.tmpdir(), 'b1789-keeper-'))
  const board = join(root, 'board')
  const apps = join(root, 'apps')
  for (const part of COPIED) cpSync(join(ROOT, part), join(board, part), { recursive: true })
  const port = await freePort()
  // No project (so no PC list of boards is written), no app folder: the board searches for one.
  writeFileSync(join(board, 'config.json'), JSON.stringify({ name: 'b1789', project: '', port, gamePort: await freePort(), gameRepo: '' }))
  const env = { ...startEnv(process.env), [TEST_APPS]: apps }
  for (const name of Object.keys(env)) if (name === 'WORKER_BOARD_START_ROUTE') delete env[name]
  t.after(async () => {
    await run([join(board, 'start-board.mjs'), '--stop', '--port', String(port)], env, 60_000)
    rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 })
  })
  const started = await run([join(board, 'start-board.mjs'), '--port', String(port)], env)
  assert.equal(started.status, 0, `${started.stdout}\n${started.stderr}`)
  const log = readFileSync(join(board, 'data', 'board.log'), 'utf8')
  assert.doesNotMatch(log, /started as a child of process/, 'the WMI route, not the child one')
  assert.match(log, /The Claude app's chats: \(none found: set "appSessions"\)/)
  assert.doesNotMatch(log, /A test board found the Claude app's folder/)
  const person = await appFolder(Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(?:WORKER_BOARD_TEST_APPS|NODE_TEST_CONTEXT)$/i.test(name))), 'win32')
  if (person !== null) assert.ok(!log.includes(person), `the person's folder ${person} in the board's log`)
  const keepers = (await listNodeProcesses()).processes.filter(one => typeof one.commandLine === 'string' && one.commandLine.toLowerCase().includes(join(board, 'server.mjs').toLowerCase()))
  assert.ok(keepers.some(one => one.commandLine.includes(`${TEST_APPS_ARG} ${apps}`)), keepers.map(one => one.commandLine).join('\n'))
})

test('one owner per folder: a process that started a board and ended takes away only its own folder; the board takes its own at its end', async t => {
  const root = mkdtempSync(join(os.tmpdir(), 'b1789-owner-'))
  let pid = null
  t.after(() => {
    writeFileSync(go, '')
    try {
      if (pid !== null) process.kill(pid)
    } catch {
      // ended already
    }
    rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 })
  })
  const apps = join(root, 'apps')
  const go = join(root, 'go')
  const home = pathToFileURL(join(ROOT, 'src', 'testAppsHome.mjs')).href
  // The board: its own folder, a file in it, then it waits for the word to end.
  const child = `import(${JSON.stringify(home)}).then(() => {
    const fs = require('node:fs'); const path = require('node:path')
    fs.mkdirSync(process.env.LOCALAPPDATA, { recursive: true }); fs.writeFileSync(path.join(process.env.LOCALAPPDATA, 'made'), 'x')
    console.log(process.env.LOCALAPPDATA)
    const wait = setInterval(() => { if (fs.existsSync(${JSON.stringify(go)})) clearInterval(wait) }, 50)
  })`
  // The launcher: its own folder with a file, starts the board with its environment, waits for its line, and ends.
  const launcher = `import(${JSON.stringify(home)}).then(() => {
    const fs = require('node:fs'); const path = require('node:path'); const { spawn } = require('node:child_process')
    fs.mkdirSync(process.env.LOCALAPPDATA, { recursive: true }); fs.writeFileSync(path.join(process.env.LOCALAPPDATA, 'made'), 'x')
    const board = spawn(process.execPath, ['-e', ${JSON.stringify(child)}], { env: process.env, detached: true, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
    board.stdout.setEncoding('utf8').once('data', line => { console.log(JSON.stringify({ own: process.env.LOCALAPPDATA, board: line.trim(), pid: board.pid })); board.stdout.destroy(); board.unref() })
  })`
  const { [TEST_APPS]: _marker, ...rest } = process.env
  const said = await run(['-e', launcher], { ...rest, [TEST_APPS]: apps })
  assert.equal(said.status, 0, said.stderr)
  const seen = JSON.parse(said.stdout)
  pid = seen.pid
  assert.notEqual(dirname(seen.board), dirname(seen.own), 'the board has a folder of its own')
  assert.equal(existsSync(dirname(seen.own)), false, 'the launcher took its own away')
  assert.ok(existsSync(join(seen.board, 'made')), 'and left the board\'s')
  writeFileSync(go, '')
  const gone = Date.now() + 20_000
  while (existsSync(dirname(seen.board)) && Date.now() < gone) await new Promise(done => setTimeout(done, 100))
  assert.equal(existsSync(dirname(seen.board)), false, 'the board took its own away at its end')
})
