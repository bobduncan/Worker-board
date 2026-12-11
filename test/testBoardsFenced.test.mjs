// S6 of the PC plan (chat 1, 2026-12-06): the boards the tests start stay in the heavy run's fence, and quiet.
// - A keeper started through WMI (src/keeperStart.mjs, F10) is a child of WmiPrvSE, not of the test: it ran at Normal on all cores, outside
//   the run's fence. Under a heavy run (HEAVY_RUN_MASK and HEAVY_RUN_PRIORITY of tools/one-at-a-time.mjs), and only for a test's keeper, the
//   same PowerShell call now makes it at the fence's priority and puts it on the fence's cores; its board, started later, inherits both.
//   Anything else is as before, byte for byte (the person's boards, land.ps1's restarts, watch-boards).
// - A test board runs no CPU limiter (WORKER_BOARD_CPU=off, given by tools/test.mjs): no PowerShell listing every few seconds per board.
//   The limiter's own board tests set it back on.
// - Clean-up (B1866): a case ends the whole tree it started (taskkill /T), waits until its processes are gone, then removes its folder with
//   long retries, also when it fails: a process still holding its folder under a loaded run left it in Temp.
import '../src/gitEnv.mjs' // first (F125)
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer, request } from 'node:http'
import { cpus, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { keeperCommandLine, keeperFence, parseCreated, powershell, startKeeper, wmiCreateScript } from '../src/keeperStart.mjs'

/** `pid` and every process under it now. Only a living `pid` has a tree: taskkill /T answers 'not found' for a dead one. */
async function treeOf(pid) {
  if (process.platform !== 'win32') return [pid]
  const rows = (await powershell('Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId)" }'))
    .split(/\r?\n/).map(line => line.trim().split(' ').map(Number))
  const tree = new Set([pid])
  for (let size = 0; size < tree.size;) {
    size = tree.size
    for (const [id, parent] of rows) if (tree.has(parent)) tree.add(id)
  }
  return [...tree]
}

/** B1866/B1880: ends the living `pid` and everything it started, and waits (up to 20 s) until they are gone: a process alive holds its working folder. */
async function killTree(pid) {
  if (pid === null || pid === undefined) return
  const tree = await treeOf(pid)
  spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
  const alive = id => { try { process.kill(id, 0); return true } catch (error) { return error.code === 'EPERM' } }
  for (const until = Date.now() + 20_000; tree.some(alive) && Date.now() < until;) await new Promise(done => setTimeout(done, 100))
}

/** B1866: removes a case's folder; a process that was just ended may hold a file a moment longer than tempDir.mjs's 5 tries of 100 ms. */
const removeDir = dir => rm(dir, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 })

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const COPIED = ['server.mjs', 'run-game.mjs', 'start-board.mjs', 'package.json', 'src', 'public', 'roles', 'examples', 'fixtures', 'mods']
const windows = { skip: process.platform !== 'win32' ? 'Windows only' : false, timeout: 180_000 }
const LINE = '"C:\\node.exe" "C:\\b\\server.mjs" --log'
// The WMI start as it was before S6, written out: outside a test's heavy run it stays exactly this.
const BEFORE = '$class = Get-CimClass -ClassName Win32_ProcessStartup; $startup = New-CimInstance -CimClass $class -ClientOnly -Property @{ ShowWindow = [uint16]0 }; '
  + `$made = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = '${LINE}'; CurrentDirectory = 'C:\\b'; ProcessStartupInformation = $startup }; `
  + 'Write-Output "ret=$($made.ReturnValue) pid=$($made.ProcessId)"'
// A test's environment (B1789's marker), and a heavy run's fence.
const IN_TEST = { WORKER_BOARD_TEST_APPS: 'C:\\t\\apps' }
const FENCE = { HEAVY_RUN_MASK: '0xFFFFF0', HEAVY_RUN_PRIORITY: 'BelowNormal' }
const TEST_LINE = keeperCommandLine({ node: 'C:\\node.exe', dir: 'C:\\b', args: ['--test-apps', 'C:\\t\\apps'] })

test('S6: the fence of the heavy run a test\'s keeper is started in: its mask and its priority, both or none; never a real keeper\'s', () => {
  assert.deepEqual(keeperFence({ ...IN_TEST, ...FENCE }), { mask: 0xFFFFF0n, priority: 'BelowNormal' })
  assert.deepEqual(keeperFence({ NODE_TEST_CONTEXT: 'child-v8', HEAVY_RUN_MASK: '0xf00000', HEAVY_RUN_PRIORITY: 'Idle' }), { mask: 0xF00000n, priority: 'Idle' })
  for (const env of [{}, { HEAVY_RUN_MASK: '0xFFFFF0' }, { HEAVY_RUN_PRIORITY: 'BelowNormal' }, { HEAVY_RUN_MASK: '0x0', HEAVY_RUN_PRIORITY: 'BelowNormal' },
    { HEAVY_RUN_MASK: 'FFFFF0', HEAVY_RUN_PRIORITY: 'BelowNormal' }, { HEAVY_RUN_MASK: '0xFFFFF0', HEAVY_RUN_PRIORITY: 'Normal' },
    { HEAVY_RUN_MASK: '0xFFFFF0', HEAVY_RUN_PRIORITY: 'constructor' }, { HEAVY_RUN_MASK: '0xFFFFF0', HEAVY_RUN_PRIORITY: 'toString' }]) {
    assert.equal(keeperFence({ ...IN_TEST, ...env }), null, JSON.stringify(env))
  }
  assert.equal(keeperFence(undefined), null)
  // A real board started by hand inside a queued run (no test marker): no fence (chat 1's review).
  assert.equal(keeperFence(FENCE), null, 'no test marker, no fence')
})

test('S6: the WMI start in a fence is made at its priority, then its own cores are set and read back; nothing found by its parent\'s pid; outside one, as before', async () => {
  assert.equal(wmiCreateScript(LINE, 'C:\\b'), BEFORE)
  assert.equal(wmiCreateScript(LINE, 'C:\\b', null), BEFORE)
  const fenced = wmiCreateScript(LINE, 'C:\\b', { mask: 0xFFFFF0n, priority: 'BelowNormal' })
  assert.match(fenced, /-Property @\{ ShowWindow = \[uint16\]0; PriorityClass = \[uint32\]16384 \};/)
  assert.match(wmiCreateScript(LINE, 'C:\\b', { mask: 0xF00000n, priority: 'Idle' }), /PriorityClass = \[uint32\]64 \};/)
  assert.match(fenced, /\$p\.ProcessorAffinity = \[IntPtr\]\[long\]16777200;/)
  assert.match(fenced, /if \(\$p\.ProcessorAffinity\.ToInt64\(\) -eq 16777200\) \{ \$fenced = 1 \}/, 'fenced=1 only when the cores read back as the fence\'s')
  assert.match(wmiCreateScript(LINE, 'C:\\b', { mask: 0xFFFFFFFFFFFFFFFFn, priority: 'Idle' }), /\[IntPtr\]\[long\]-1;.*-eq -1\)/, 'all 64 cores: the signed long')
  assert.ok(fenced.indexOf('Invoke-CimMethod') < fenced.indexOf('$p.ProcessorAffinity ='), 'made, then its cores set (its board, started later, inherits them)')
  // Chat 1's review: pids are given out again, and an orphan keeps its dead parent's pid: no process is looked up by its parent's.
  assert.doesNotMatch(fenced, /ParentProcessId/)
  assert.ok(fenced.endsWith('Write-Output "ret=$($made.ReturnValue) pid=$($made.ProcessId) fenced=$fenced"'), 'the answer startKeeper reads, with the fence\'s word')
  assert.deepEqual([parseCreated('ret=0 pid=42 fenced=1\r\n'), parseCreated('ret=0 pid=42 fenced=0'), parseCreated('ret=9 pid= fenced=0')], [{ ret: 0, pid: 42, fenced: true }, { ret: 0, pid: 42, fenced: false }, { ret: 9, pid: null, fenced: false }])
  assert.deepEqual(parseCreated('ret=0 pid=42'), { ret: 0, pid: 42 }, 'without a fence the answer is read as before')
  // startKeeper takes the fence from a test's environment only: with a fence and no marker (a real board started by hand inside a queued
  // run), the script before S6, byte for byte.
  const scripts = []
  const run = async script => { scripts.push(script); return script.includes('fenced=') ? 'ret=0 pid=42 fenced=1' : 'ret=0 pid=42' }
  const logged = []
  for (const env of [{ ...IN_TEST, ...FENCE }, IN_TEST, FENCE, {}]) {
    assert.deepEqual(await startKeeper({ dir: 'C:\\b', node: 'C:\\node.exe', env, platform: 'win32', run, log: (dir, text) => logged.push(text) }), { pid: 42, how: 'wmi', why: null })
  }
  assert.deepEqual(scripts, [wmiCreateScript(TEST_LINE, 'C:\\b', { mask: 0xFFFFF0n, priority: 'BelowNormal' }), wmiCreateScript(TEST_LINE, 'C:\\b'), BEFORE, BEFORE])
  assert.deepEqual(logged, [], 'a fence that took, or none asked for: no log line')
})

test('S6: a fence that did not take is one line in the board log; the keeper runs all the same, with no second try', async () => {
  for (const answer of ['ret=0 pid=42 fenced=0', 'ret=0 pid=42']) {
    const scripts = []
    const logged = []
    const started = await startKeeper({ dir: 'C:\\b', node: 'C:\\node.exe', env: { ...IN_TEST, ...FENCE }, platform: 'win32', run: async script => { scripts.push(script); return answer }, log: (dir, text) => logged.push([dir, text]) })
    assert.deepEqual(started, { pid: 42, how: 'wmi', why: null }, answer)
    assert.equal(scripts.length, 1, `${answer}: one start, no retry`)
    assert.equal(logged.length, 1, answer)
    assert.equal(logged[0][0], 'C:\\b')
    assert.match(logged[0][1], /keeper \(process 42\) runs outside the test run's fence: its cores could not be set to fffff0/)
  }
})

/** `pid` and its node children (not the console host Windows gives a process made without one) as `<pid> <priority class> <affinity>`. */
async function stateOf(pid) {
  const text = await powershell(`$ids = @(${pid}) + @(Get-CimInstance Win32_Process -Filter "ParentProcessId=${pid} AND Name='node.exe'" | ForEach-Object { $_.ProcessId }); foreach ($id in $ids) { $p = Get-Process -Id $id -ErrorAction SilentlyContinue; if ($p) { "$id $($p.PriorityClass) $($p.ProcessorAffinity.ToInt64())" } }`)
  return text.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
}

test('S6, the real case: a process made through WMI in a fence runs at its priority on its cores (fenced=1), and a child it starts later inherits both', windows, async t => {
  const dir = await mkdtemp(join(tmpdir(), 's6-wmi-'))
  let pid = null
  t.after(async () => {
    await killTree(pid)
    await removeDir(dir)
  })
  // One core, the highest of the fence this test runs in (never the person's), or of the PC.
  const all = (1n << BigInt(Math.min(64, cpus().length))) - 1n
  const outer = /^0x[0-9a-f]+$/i.test(process.env.HEAVY_RUN_MASK ?? '') ? BigInt(process.env.HEAVY_RUN_MASK) & all : all
  const mask = 1n << BigInt(outer.toString(2).length - 1)
  const script = join(dir, 'parent.mjs')
  // The child is started seconds after the start, as a keeper starts its board: nothing sets it, it inherits from its parent.
  await writeFile(script, "import { spawn } from 'node:child_process'\nsetTimeout(() => spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore', windowsHide: true }), 5000)\nsetTimeout(() => {}, 60000)\n")
  const made = parseCreated(await powershell(wmiCreateScript(`"${process.execPath}" "${script}"`, dir, { mask, priority: 'BelowNormal' })))
  assert.equal(made?.ret, 0, JSON.stringify(made))
  pid = made.pid
  assert.equal(made.fenced, true, 'the cores read back as the fence\'s')
  let seen = []
  for (const until = Date.now() + 40_000; Date.now() < until; await new Promise(done => setTimeout(done, 500))) {
    seen = await stateOf(pid)
    if (seen.length >= 2) break
  }
  assert.equal(seen.length, 2, `the process and its later child; saw: ${seen.join(' | ')}`)
  for (const line of seen) assert.match(line, new RegExp(`^\\d+ BelowNormal ${mask}$`), seen.join(' | '))
})

const freePort = () => new Promise(done => {
  const server = createServer().listen(0, '127.0.0.1', () => {
    const { port } = server.address()
    server.close(() => done(port))
  })
})

function post(port, path, body, token) {
  return new Promise((done, fail) => {
    const req = request({ host: '127.0.0.1', port, method: 'POST', path, headers: { Origin: `http://127.0.0.1:${port}`, 'Content-Type': 'application/json', 'X-Board-Token': token } }, res => {
      let text = ''
      res.on('data', chunk => { text += chunk })
      res.on('end', () => done({ status: res.statusCode, text }))
    })
    req.on('error', fail)
    req.end(JSON.stringify(body))
  })
}

/** Starts the board in `board` with `cpu` as WORKER_BOARD_CPU; answers its process once it listens. */
function startBoard(board, port, cpu, token, home) {
  const child = spawn(process.execPath, [join(board, 'server.mjs'), '--port', String(port)], {
    cwd: board, windowsHide: true, env: { ...process.env, WORKER_BOARD_CPU: cpu, WORKER_BOARD_CHILD: '1', WORKER_BOARD_TOKEN: token, WORKER_BOARD_HOME: home },
  })
  return new Promise((done, fail) => {
    let out = ''
    const late = setTimeout(() => fail(new Error(`The board did not start: ${out}`)), 120_000)
    const read = chunk => {
      out += chunk
      if (!/Worker board: http:\/\/127\.0\.0\.1:\d+\//.test(out)) return
      clearTimeout(late)
      done(child)
    }
    child.stdout.on('data', read)
    child.stderr.on('data', read)
    child.once('exit', code => {
      clearTimeout(late)
      fail(new Error(`The board ended (${code}): ${out}`))
    })
  })
}

async function stop(child) {
  if (child.exitCode !== null || child.signalCode !== null) return
  const gone = new Promise(done => child.once('exit', done))
  await killTree(child.pid) // while the board lives: what it started (its limiter's PowerShell) goes too, and is gone before the folder is removed
  child.kill('SIGKILL') // where there is no taskkill
  await gone
}

test('S6, the real case: a test board with WORKER_BOARD_CPU=off runs no CPU limiter (its /api/cpu says so); with on it runs one', { timeout: 300_000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 's6-quiet-'))
  const started = []
  t.after(async () => {
    await Promise.all(started.map(stop))
    await removeDir(dir)
  })
  const [board, project, empty] = ['board', 'kiwi', 'kiwi-app'].map(name => join(dir, name))
  for (const part of COPIED) await cp(join(ROOT, part), join(board, part), { recursive: true })
  for (const one of [join(project, '.claude'), empty, join(board, 'data')]) await mkdir(one, { recursive: true })
  const port = await freePort()
  await writeFile(join(board, 'config.json'), JSON.stringify({
    name: 'kiwi', project, port, gamePort: 7300, gameRepo: '', appSessions: empty, transcripts: empty, usageHistory: join(empty, 'none.json'),
  }))
  // Full, never Low: a Low CPU job of the copy (the "on" board) would throttle every codex, vite and headless Edge on this PC.
  await writeFile(join(board, 'data', 'cpu.json'), JSON.stringify({ level: 'full', at: Date.now() }))
  const token = 'e'.repeat(64)
  const answers = {}
  for (const cpu of ['off', 'on']) {
    const child = await startBoard(board, port, cpu, token, join(dir, 'pc'))
    started.push(child)
    answers[cpu] = await post(port, '/api/cpu', {}, token)
    await stop(child)
  }
  assert.equal(answers.off.status, 409, answers.off.text)
  assert.match(answers.off.text, /sets no CPU.*WORKER_BOARD_CPU=off/)
  assert.notEqual(answers.on.status, 409, answers.on.text)
})
