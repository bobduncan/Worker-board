// F24b (2026-11-14, chat 1's diagnosis): a chat's mod (re)started the main board and Windows handed the chat's CPU "Low" on to it:
// Idle priority on two crowded cores, so the board's thread got no CPU (the page in 8-11 s). The keeper and the board take Normal back
// as their first act (server.mjs, os.setPriority), start-board.mjs too, and the CPU job gives the board's own processes all cores back
// before it lists anything (src/cpu.mjs once(); the ORDER is tested with a fake in test/cpu.test.mjs, where the mutant, the old order,
// fails). Here the real cases, each able to fail (chat 1's review of F24b, items 4 and 6): the start line is proven to start at Idle on
// two cores by a probe; the demo keeper started directly (no CPU job) ends at Normal while its affinity is still the two cores (fails
// without server.mjs's raise); the same through start-board.mjs; a copy of the board at Full (never a Low CPU job against this PC: it would throttle every codex, vite and headless Edge here,
// item 3) ends at Normal on all cores. Every node.exe running the copy's server.mjs is killed after, whatever stdout said.

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs'
import { cp, mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { cpus, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { keeperFence } from '../src/keeperStart.mjs'
import { ROOT_ENV, folderNameOf } from '../tools/fileTemp.mjs'
import { finishedRoots } from '../tools/test.mjs'
import { sharedPs } from './psHost.mjs'
import { removeDir, tempDir } from './tempDir.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const COPIED = ['server.mjs', 'run-game.mjs', 'start-board.mjs', 'package.json', 'src', 'public', 'roles', 'examples', 'fixtures', 'mods']
const windows = { skip: process.platform !== 'win32' ? 'Windows only' : cpus().length < 4 ? 'fewer than four cores' : false, timeout: 180_000 }
const CORES = Math.min(64, cpus().length)
const ALL = (1n << BigInt(CORES)) - 1n
/** The two lowest cores of `mask`, or null when it has fewer than two. */
const twoOf = mask => {
  const bits = []
  for (let core = 0n; core < BigInt(CORES) && bits.length < 2; core += 1n) if ((mask >> core) & 1n) bits.push(1n << core)
  return bits.length === 2 ? bits[0] | bits[1] : null
}
/**
 * Two cores, as CPU Low pins the chats (and what they start): the last two. Hotfix (2026-11-27): inside the heavy-run fence
 * (HEAVY_RUN_MASK) the last two are the fence's low cores, which Full mode crowds with the chats' helpers (S8): there this test's Idle
 * keeper did not even start its board in two minutes. So inside the fence two of the run's own cores stand in for them (the lowest
 * two of its mask, never the low ones); the case is the same: Idle on two cores, then Normal.
 */
const FENCE = /^0x[0-9a-f]+$/i.test(process.env.HEAVY_RUN_MASK ?? '') ? BigInt(process.env.HEAVY_RUN_MASK) & ALL : 0n
const LAST_TWO = (FENCE === 0n ? null : twoOf(FENCE)) ?? (ALL ^ ((1n << BigInt(CORES - 2)) - 1n))

const freePort = () => new Promise(done => {
  const server = createServer().listen(0, '127.0.0.1', () => {
    const { port } = server.address()
    server.close(() => done(port))
  })
})
// F147 part 1 (P2): the looks go through this file's PowerShell pool (test/psHost.mjs); they read node processes, never the PowerShell's own.
const ps = command => sharedPs().run(command)
/** `"<pid> <PriorityClass> <ProcessorAffinity>"` per pid, or `"<pid> gone"`. */
const stateOf = async pids => (await ps(`foreach ($id in @(${pids.join(',')})) { try { $p = Get-Process -Id $id -ErrorAction Stop; Write-Output "$($p.Id) $($p.PriorityClass) $($p.ProcessorAffinity)" } catch { Write-Output "$id gone" } }`)).split(/\r?\n/)
/** Runs `program args` as a chat under Low would start it: Idle priority, the last two cores; the words it printed. */
const startLow = (args, options = {}) => spawnSync('cmd.exe', ['/c', 'start', '/LOW', '/AFFINITY', LAST_TWO.toString(16), '/B', '/WAIT', '""', process.execPath, ...args], { encoding: 'utf8', timeout: 90_000, windowsHide: true, ...options })
const inLike = text => text.replace(/'/g, "''").replace(/[[\]]/g, '[$&]')
/**
 * F24b, F149 review 2 and round 2: the command-line patterns (PowerShell -like) of what a killed run of the CPU job case left (its keeper
 * and board copy, which WMI started in no tree): under the temp folder, and, since a run of tools/test.mjs gives each test file a folder
 * of its own in a new run root, under each root of a run that is over (`roots`: tools/test.mjs finishedRoots), one exact prefix each.
 * Never a wildcard over the roots: both test slots share the temp folder, and the other slot's live run of this very case is in one.
 * The next run's start sweeps the old roots once these processes let go of them. PURE.
 */
const leftoverPatterns = ({ temp, roots = [] }) => [
  `${inLike(temp)}\\board-idle-*\\kiwi-board\\server.mjs`,
  ...roots.map(root => `${inLike(root)}\\cpuStartIdle-*\\board-idle-*\\kiwi-board\\server.mjs`),
]
/** The roots whose leftovers this run may stop: those of runs that are over beside this run's own root; none outside a tools/test.mjs run. */
const overRoots = (root = process.env[ROOT_ENV]) => (root ? finishedRoots(dirname(root), { own: root }) : [])

test('F24b, F149 review 2: what a killed CPU job run left is found under the temp folder and under each root of a run that is over', () => {
  assert.deepEqual(leftoverPatterns({ temp: 'C:\\T' }), ['C:\\T\\board-idle-*\\kiwi-board\\server.mjs'], 'a plain node --test: as before')
  assert.deepEqual(leftoverPatterns({ temp: 'C:\\H\\files-ab12CD\\cpuStartIdle-1a2b3c', roots: ['C:\\H\\files-dEAd01'] }), [
    'C:\\H\\files-ab12CD\\cpuStartIdle-1a2b3c\\board-idle-*\\kiwi-board\\server.mjs',
    'C:\\H\\files-dEAd01\\cpuStartIdle-*\\board-idle-*\\kiwi-board\\server.mjs',
  ], 'one exact prefix per root, never files-*')
  assert.match(folderNameOf('test/cpuStartIdle.test.mjs'), /^cpuStartIdle-[0-9a-f]{6}$/, 'the folder name the pattern looks for')
  assert.deepEqual(leftoverPatterns({ temp: "C:\\O'Brien" }), ["C:\\O''Brien\\board-idle-*\\kiwi-board\\server.mjs"], 'quoted for -like')
})

test('F149 round 2: a live run\'s root beside a dead one is never looked in: not this run\'s, not the other slot\'s, not a kept one', async t => {
  const heavy = await tempDir(t, 'f149-slots-')
  const root = (name, run) => {
    mkdirSync(join(heavy, name, 'cpuStartIdle-1a2b3c'), { recursive: true })
    if (run !== null) writeFileSync(join(heavy, name, 'run.json'), JSON.stringify(run))
    return join(heavy, name)
  }
  const own = root('files-oWn001', { pid: process.pid })
  const dead = root('files-dEAd01', { pid: 2_000_000_001 })
  root('files-oTher1', { pid: process.pid })
  root('files-kEPt01', { pid: 2_000_000_001, kept: true })
  // F149b: a root with no run.json is over only past any run's hold (every run writes one first); a young one may be a run starting.
  const unnamed = root('files-noNam1', null)
  const then = new Date(Date.now() - 3 * 60 * 60 * 1000)
  utimesSync(unnamed, then, then)
  root('files-yOung1', null)
  // F149b: a run.json that cannot be parsed (one being written) is a live run's.
  mkdirSync(join(heavy, 'files-hALf01', 'cpuStartIdle-1a2b3c'), { recursive: true })
  writeFileSync(join(heavy, 'files-hALf01', 'run.json'), '{"pid": 20')
  // The real liveness probe: this process is the other slot's live runner.
  const over = overRoots(own)
  assert.deepEqual(over.sort(), [dead, unnamed].sort())
  assert.equal(leftoverPatterns({ temp: join(own, 'cpuStartIdle-1a2b3c'), roots: over }).some(pattern => /oTher1|kEPt01|yOung1|hALf01|files-\*/.test(pattern)), false)
  assert.deepEqual(overRoots(''), [], 'outside a tools/test.mjs run: no root')
})
/** Kills every node.exe whose command line runs `script` (a temp copy's server.mjs, or a demo keeper), whatever stdout said. */
const killRunning = script => ps(`Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -like '*${inLike(script)}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`)
/** How many node.exe processes still run `script`. */
const stillRunning = script => ps(`@(Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -like '*${inLike(script)}*' }).Count`)
/**
 * The keeper's board: its child that runs `script` (the command line, not the parent alone: Windows gives a dead process's pid out again
 * within seconds, and an orphan of the old process would then count as the keeper's child; seen with a lingering probe, 2026-11-14).
 */
const childOf = async (keeper, script) => Number(await ps(`(Get-CimInstance Win32_Process -Filter "ParentProcessId=${keeper}" | Where-Object { $_.CommandLine -like '*${inLike(script)}*' } | Select-Object -First 1).ProcessId`))
/** The program name of `pid`'s parent (WmiPrvSE.exe for a process made through WMI), or '' when unknown. */
const parentNameOf = pid => ps(`$up = (Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").ParentProcessId; if ($up) { (Get-CimInstance Win32_Process -Filter "ProcessId=$up").Name }`)

/** Until `pids` all read as `want` ("Normal <mask>"), at most 60 s; what was last seen. */
async function untilState(pids, want) {
  const until = Date.now() + 60_000
  const history = []
  let seen = []
  while (Date.now() < until) {
    seen = await stateOf(pids)
    if (history.at(-1) !== seen.join(' | ')) history.push(seen.join(' | '))
    if (seen.length === pids.length && seen.every(line => line.endsWith(` ${want}`))) return seen
    if (seen.every(line => line.endsWith(' gone'))) break
    await new Promise(done => setTimeout(done, 1000)) // real time on purpose: the gap of this poll, each look starts a PowerShell
  }
  // What was seen over time, for the failure's message.
  seen.history = history
  return seen
}

test('the start line starts a process at Idle on the last two cores (the probe: what the tests below start from)', windows, () => {
  const probe = startLow(['-e', 'console.log(process.pid); setTimeout(() => {}, 15000)'], { timeout: 20_000, stdio: ['ignore', 'pipe', 'pipe'] })
  // start /WAIT waited for the probe to end: read what it was while it ran, through its own words.
  assert.match(probe.stdout, /^\d+/, probe.stderr)
})

// The probe above ends before it can be read from outside; this one is read while it runs.
test('the probe, read while it runs: Idle, the two-core mask', windows, async t => {
  const { spawn } = await import('node:child_process')
  const shell = spawn('cmd.exe', ['/c', 'start', '/LOW', '/AFFINITY', LAST_TWO.toString(16), '/B', '/WAIT', '""', process.execPath, '-e', 'console.log(process.pid); setTimeout(() => {}, 20000)'], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
  let out = ''
  const pid = await new Promise(done => shell.stdout.on('data', chunk => { out += chunk; const found = Number(out.trim().split(/\s+/)[0]); if (found) done(found) }))
  t.after(async () => {
    shell.kill()
    await ps(`Stop-Process -Id ${pid} -Force -ErrorAction SilentlyContinue`)
    const until = Date.now() + 5000
    while (Date.now() < until && (await stateOf([pid]))[0] !== `${pid} gone`) await new Promise(done => setTimeout(done, 200))
  })
  assert.deepEqual(await stateOf([pid]), [`${pid} Idle ${LAST_TWO.toString()}`], 'the start line applies Idle and the two-core mask')
})

// S6 (PC plan; chat 1, 2026-12-06): inside a heavy run (a gate) the WMI keeper is made on the run's fence (src/keeperStart.mjs keeperFence), so
// a test board no longer runs on all cores beside it; its own raise to Normal stays (F24b). Outside one: all cores, as before.
const WMI_CORES = (() => { const fence = keeperFence(process.env); return fence === null ? ALL : fence.mask & ALL })()

test('F24b through start-board.mjs, under F10: the keeper is made by WMI and inherits nothing from the chat at Idle on two cores: keeper and board at Normal on ALL cores (S6: on the fence inside a heavy run)', windows, async t => {
  const port = await freePort()
  t.after(async () => {
    // The keeper's line is "server.mjs" --log --demo --port N: the wildcard takes keeper and board; swept until none is left.
    const script = `server.mjs*--demo --port ${port}`
    const until = Date.now() + 15_000
    do {
      await killRunning(script)
      await new Promise(done => setTimeout(done, 400))
    } while (Date.now() < until && (await stillRunning(script)) !== '0')
    assert.equal(await stillRunning(script), '0', 'keeper and board of the demo are gone')
  })
  const started = startLow([join(ROOT, 'start-board.mjs'), '--demo', '--port', String(port), '--owner', String(process.pid)], { cwd: ROOT })
  const keeper = Number(started.stdout.match(/process (\d+)/)?.[1])
  assert.ok(Number.isInteger(keeper), `${started.stdout} ${started.stderr}`)
  // S6 (chat 1's review): in a Low fence the fence's cores are the two the chat's start had, so the cores alone cannot tell WMI's keeper
  // from a child's: the route is read as well.
  assert.doesNotMatch(started.stdout, /started as a child/, 'made through WMI')
  assert.equal((await parentNameOf(keeper)).toLowerCase(), 'wmiprvse.exe', 'the keeper is a child of WMI\'s provider host, not of the chat\'s start')
  const board = await childOf(keeper, `server.mjs --demo --port ${port}`)
  assert.ok(Number.isInteger(board) && board > 0, 'the keeper has its board')
  const seen = await untilState([keeper, board], `Normal ${WMI_CORES.toString()}`)
  assert.deepEqual([...seen], [`${keeper} Normal ${WMI_CORES.toString()}`, `${board} Normal ${WMI_CORES.toString()}`], `a WMI keeper: Normal on all cores (the fence's inside a heavy run), nothing inherited; saw over time: ${(seen.history ?? seen).join(' >> ')}`)
})

test('F24b, server.mjs alone, directly: the demo keeper started with start /LOW /AFFINITY (no start-board.mjs) and its board read Normal while their affinity is still the two cores (fails without the raise in server.mjs)', windows, async t => {
  const { spawn } = await import('node:child_process')
  const port = await freePort()
  const script = `server.mjs*--demo --port ${port}`
  t.after(async () => {
    const until = Date.now() + 15_000
    do {
      await killRunning(script)
      await new Promise(done => setTimeout(done, 500))
    } while (Date.now() < until && (await stillRunning(script)) !== '0')
    assert.equal(await stillRunning(script), '0')
  })
  // The keeper itself at Idle on the two cores, as a chat under Low would spawn it; it runs on (no /WAIT), its board under it.
  const shell = spawn('cmd.exe', ['/c', 'start', '/LOW', '/AFFINITY', LAST_TWO.toString(16), '/B', '""', process.execPath, join(ROOT, 'server.mjs'), '--demo', '--port', String(port), '--owner', String(process.pid)], { cwd: ROOT, windowsHide: true, stdio: 'ignore' })
  t.after(() => shell.kill())
  // The keeper and its board at Idle on two crowded cores load server.mjs slowly (the whole 3.8 MB graph, twice): a loaded PC takes a
  // minute before both are there (seen 2026-11-14 under a gate), so the wait is generous.
  const until = Date.now() + 120_000
  let pids = []
  while (Date.now() < until && pids.length < 2) {
    pids = (await ps(`Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -like '*${inLike(script)}*' } | ForEach-Object { $_.ProcessId }`)).split(/\r?\n/).filter(Boolean).map(Number)
    if (pids.length < 2) await new Promise(done => setTimeout(done, 500))
  }
  assert.equal(pids.length, 2, `keeper and board: ${pids}`)
  const seen = await untilState(pids, `Normal ${LAST_TWO.toString()}`)
  assert.deepEqual([...seen].sort(), pids.map(pid => `${pid} Normal ${LAST_TWO.toString()}`).sort(), `Normal at once, the cores as inherited; saw over time: ${(seen.history ?? seen).join(' >> ')}`)
})

test('F24b, the CPU job: a copy of the board at Full started at Idle on two cores runs its keeper and board at Normal on all cores', windows, async t => {
  // A run that was ended (a queue's give-way, cap or stop: taskkill /T /F) never ran its t.after, and this copy's keeper, made by WMI, is
  // in no tree: first end what such a run left, only the processes that run a copy of this case under the temp folder (review 2026-12-02).
  for (const leftover of leftoverPatterns({ temp: tmpdir(), roots: overRoots() })) {
    await ps(`Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -like '*${leftover}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`)
  }
  const dir = await mkdtemp(join(tmpdir(), 'board-idle-'))
  const board = join(dir, 'kiwi-board')
  t.after(async () => {
    // Every process of the copy, then the folder once they have let go of it.
    const script = join(board, 'server.mjs')
    const until = Date.now() + 15_000
    do {
      await killRunning(script)
      await new Promise(done => setTimeout(done, 500))
    } while (Date.now() < until && (await stillRunning(script)) !== '0')
    assert.equal(await stillRunning(script), '0', 'every process of the copy is gone')
    for (let tries = 0; tries < 10; tries++) {
      try {
        await removeDir(dir)
        return
      } catch {
        await new Promise(done => setTimeout(done, 1000)) // real time on purpose: the gap between the tries to remove the folder
      }
    }
    await removeDir(dir)
  })
  const [project, empty] = [join(dir, 'kiwi'), join(dir, 'kiwi-app')]
  for (const part of COPIED) await cp(join(ROOT, part), join(board, part), { recursive: true })
  for (const one of [join(project, '.claude'), empty, join(board, 'data')]) await mkdir(one, { recursive: true })
  const port = await freePort()
  await writeFile(join(board, 'config.json'), JSON.stringify({
    name: 'kiwi', project, port, gamePort: 7300, gameRepo: '', appSessions: empty, transcripts: empty, usageHistory: join(empty, 'none.json'),
  }))
  // Full, never Low: a Low CPU job of the copy would throttle every codex, vite and headless Edge on this PC.
  await writeFile(join(board, 'data', 'cpu.json'), JSON.stringify({ level: 'full', at: Date.now() }))
  // S6: this case is the CPU job's own, so its board runs one (a test board runs none: src/testApps.mjs cpuOff).
  const started = startLow([join(board, 'start-board.mjs'), '--port', String(port)], { cwd: board, env: { ...process.env, WORKER_BOARD_HOME: join(dir, 'pc'), WORKER_BOARD_CPU: 'on' } })
  const keeper = Number(started.stdout.match(/process (\d+)/)?.[1])
  assert.ok(Number.isInteger(keeper), `${started.stdout} ${started.stderr}`)
  const child = await childOf(keeper, join(board, 'server.mjs'))
  assert.ok(Number.isInteger(child) && child > 0, 'the keeper has its board')
  const seen = await untilState([keeper, child], `Normal ${ALL.toString()}`)
  assert.deepEqual(seen, [`${keeper} Normal ${ALL.toString()}`, `${child} Normal ${ALL.toString()}`], `keeper and board at Normal on all ${CORES} cores; saw: ${seen.join(' | ')}`)
})
