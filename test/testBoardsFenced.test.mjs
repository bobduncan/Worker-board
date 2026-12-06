// S6 of the PC plan (chat 1, 2026-12-06): the boards the tests start stay in the heavy run's fence, and quiet.
// - A keeper started through WMI (src/keeperStart.mjs, F10) is a child of WmiPrvSE, not of the test: it ran at Normal on all cores, outside
//   the run's fence. Under a heavy run (HEAVY_RUN_MASK and HEAVY_RUN_PRIORITY of tools/one-at-a-time.mjs) the same PowerShell call now makes
//   it at the fence's priority and puts it, and any child it has by then, on the fence's cores; a later child inherits both. Outside a heavy
//   run the call is as before, byte for byte (the person's boards, land.ps1's restarts, watch-boards).
// - A test board runs no CPU limiter (WORKER_BOARD_CPU=off, given by tools/test.mjs): no PowerShell listing every few seconds per board.
//   The limiter's own board tests set it back on.
import '../src/gitEnv.mjs' // first (F125)
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { cp, mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { createServer, request } from 'node:http'
import { cpus, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { keeperFence, parseCreated, powershell, startKeeper, wmiCreateScript } from '../src/keeperStart.mjs'
import { removeDir } from './tempDir.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const COPIED = ['server.mjs', 'run-game.mjs', 'start-board.mjs', 'package.json', 'src', 'public', 'roles', 'examples', 'fixtures', 'mods']
const windows = { skip: process.platform !== 'win32' ? 'Windows only' : false, timeout: 180_000 }
const LINE = '"C:\\node.exe" "C:\\b\\server.mjs" --log'
// The WMI start as it was before S6, written out: outside a heavy run it stays exactly this.
const BEFORE = '$class = Get-CimClass -ClassName Win32_ProcessStartup; $startup = New-CimInstance -CimClass $class -ClientOnly -Property @{ ShowWindow = [uint16]0 }; '
  + `$made = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = '${LINE}'; CurrentDirectory = 'C:\\b'; ProcessStartupInformation = $startup }; `
  + 'Write-Output "ret=$($made.ReturnValue) pid=$($made.ProcessId)"'

test('S6: the fence of the heavy run a keeper is started in: its mask and its priority, both or none', () => {
  assert.deepEqual(keeperFence({ HEAVY_RUN_MASK: '0xFFFFF0', HEAVY_RUN_PRIORITY: 'BelowNormal' }), { mask: 0xFFFFF0n, priority: 'BelowNormal' })
  assert.deepEqual(keeperFence({ HEAVY_RUN_MASK: '0xf00000', HEAVY_RUN_PRIORITY: 'Idle' }), { mask: 0xF00000n, priority: 'Idle' })
  for (const env of [{}, undefined, { HEAVY_RUN_MASK: '0xFFFFF0' }, { HEAVY_RUN_PRIORITY: 'BelowNormal' }, { HEAVY_RUN_MASK: '0x0', HEAVY_RUN_PRIORITY: 'BelowNormal' },
    { HEAVY_RUN_MASK: 'FFFFF0', HEAVY_RUN_PRIORITY: 'BelowNormal' }, { HEAVY_RUN_MASK: '0xFFFFF0', HEAVY_RUN_PRIORITY: 'Normal' }]) {
    assert.equal(keeperFence(env), null, JSON.stringify(env))
  }
})

test('S6: the WMI start in a fence is made at its priority, then put on its cores with any child it has; outside one, as before', async () => {
  assert.equal(wmiCreateScript(LINE, 'C:\\b'), BEFORE)
  assert.equal(wmiCreateScript(LINE, 'C:\\b', null), BEFORE)
  const fenced = wmiCreateScript(LINE, 'C:\\b', { mask: 0xFFFFF0n, priority: 'BelowNormal' })
  assert.match(fenced, /-Property @\{ ShowWindow = \[uint16\]0; PriorityClass = \[uint32\]16384 \};/)
  assert.match(wmiCreateScript(LINE, 'C:\\b', { mask: 0xF00000n, priority: 'Idle' }), /PriorityClass = \[uint32\]64 \};/)
  assert.match(fenced, /\$mask = \[IntPtr\]\[long\]16777200;/)
  const [made, set, children] = ['Invoke-CimMethod', 'ProcessorAffinity = $mask', 'ParentProcessId=']
  assert.ok(fenced.indexOf(made) < fenced.indexOf(set) && fenced.indexOf(set) < fenced.indexOf(children), 'made, then its cores set, then its children looked for (a later child inherits)')
  assert.ok(fenced.endsWith('Write-Output "ret=$($made.ReturnValue) pid=$($made.ProcessId)"'), 'the answer startKeeper reads, unchanged')
  // startKeeper takes the fence from its environment.
  const scripts = []
  const run = async script => { scripts.push(script); return 'ret=0 pid=42' }
  for (const env of [{ HEAVY_RUN_MASK: '0xFFFFF0', HEAVY_RUN_PRIORITY: 'BelowNormal' }, {}]) {
    assert.deepEqual(await startKeeper({ dir: 'C:\\b', node: 'C:\\node.exe', env, platform: 'win32', run, log: () => {} }), { pid: 42, how: 'wmi', why: null })
  }
  assert.deepEqual(scripts, [fenced, BEFORE])
})

/** `pid` and its node children (not the console host Windows gives a process made without one) as `<pid> <priority class> <affinity>`. */
async function stateOf(pid) {
  const text = await powershell(`$ids = @(${pid}) + @(Get-CimInstance Win32_Process -Filter "ParentProcessId=${pid} AND Name='node.exe'" | ForEach-Object { $_.ProcessId }); foreach ($id in $ids) { $p = Get-Process -Id $id -ErrorAction SilentlyContinue; if ($p) { "$id $($p.PriorityClass) $($p.ProcessorAffinity.ToInt64())" } }`)
  return text.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
}

test('S6, the real case: a process made through WMI in a fence runs at its priority on its cores, and so does the child it starts at once', windows, async t => {
  const dir = await mkdtemp(join(tmpdir(), 's6-wmi-'))
  let pid = null
  t.after(async () => {
    if (pid !== null) spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
    await removeDir(dir)
  })
  // One core, the highest of the fence this test runs in (never the person's), or of the PC.
  const all = (1n << BigInt(Math.min(64, cpus().length))) - 1n
  const outer = /^0x[0-9a-f]+$/i.test(process.env.HEAVY_RUN_MASK ?? '') ? BigInt(process.env.HEAVY_RUN_MASK) & all : all
  const mask = 1n << BigInt(outer.toString(2).length - 1)
  const script = join(dir, 'parent.mjs')
  // The child is started at the parent's first moment: the closest a keeper's board comes to the start.
  await writeFile(script, "import { spawn } from 'node:child_process'\nspawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore', windowsHide: true })\nsetTimeout(() => {}, 60000)\n")
  const made = parseCreated(await powershell(wmiCreateScript(`"${process.execPath}" "${script}"`, dir, { mask, priority: 'BelowNormal' })))
  assert.equal(made?.ret, 0, JSON.stringify(made))
  pid = made.pid
  let seen = []
  for (const until = Date.now() + 30_000; Date.now() < until; await new Promise(done => setTimeout(done, 500))) {
    seen = await stateOf(pid)
    if (seen.length >= 2) break
  }
  assert.equal(seen.length, 2, `the process and its child; saw: ${seen.join(' | ')}`)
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
  child.kill('SIGKILL')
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
