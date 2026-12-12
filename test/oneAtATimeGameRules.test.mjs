// B1920: the rules the game's copy of the queue had that the board's lacked, now in the one file (the game holds a byte copy of it).
import '../src/gitEnv.mjs' // first (F125)
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after } from 'node:test'
import { fileURLToPath } from 'node:url'
import { FENCE_ENV, switchOn } from '../tools/one-at-a-time.mjs'

const HELPER = fileURLToPath(new URL('../tools/one-at-a-time.mjs', import.meta.url))
const scratch = mkdtempSync(join(tmpdir(), 'heavy-game-rules-'))
after(() => rmSync(scratch, { recursive: true, force: true }))

const RAISE = "require('node:os').setPriority(0, 0); const r = require('node:child_process').spawnSync(process.execPath, JSON.parse(process.argv[1]), { stdio: 'inherit' }); process.exit(r.status ?? 1)"
let counter = 0
/** Runs `node -e <script>` under the helper with a lock of its own and `extra` in its environment; the command's stdout and the exit code. */
function runWith(script, extra = {}, { raised = false } = {}) {
  const folder = join(scratch, `lock-${++counter}`)
  mkdirSync(folder)
  const { HEAVY_RUN_HELD: _h, HEAVY_RUN_FIRST: _f, HEAVY_RUN_PRIORITY: _p, HEAVY_RUN_MASK: _m, HEAVY_RUN_CORES: _c, HEAVY_RUN_MAX_MS: _x, ...plain } = process.env
  const args = [HELPER, 'b1920-env', '--', process.execPath, '-e', script]
  // raised: the helper itself starts at normal priority, whatever this test runs at (a gate runs it below normal, which would hide the difference)
  const got = spawnSync(process.execPath, raised ? ['-e', RAISE, JSON.stringify(args)] : args, {
    env: { ...plain, HEAVY_RUN_LOCK: join(folder, 'heavy.lock'), HEAVY_RUN_POLL_MS: '50', HEAVY_RUN_SLOTS: '1', ...extra },
    encoding: 'utf8', timeout: 60_000, windowsHide: true,
  })
  return { code: got.status, out: got.stdout ?? '', err: got.stderr ?? '' }
}

const SAYS = "process.stdout.write(JSON.stringify([process.env.HEAVY_RUN_MASK, process.env.HEAVY_RUN_CORES, process.env.HEAVY_RUN_PRIORITY]))"
const FENCE = { HEAVY_RUN_MASK: '0xF0', HEAVY_RUN_CORES: '4', HEAVY_RUN_PRIORITY: 'Idle' }

test('B1920 (S5 fix of 2026-11-27): the words that name a fence are these three', () => {
  assert.deepEqual([...FENCE_ENV], ['HEAVY_RUN_MASK', 'HEAVY_RUN_CORES', 'HEAVY_RUN_PRIORITY'])
})

test('B1920: off (the board): a run of its own passes on the fence words it was given, as before', () => {
  const got = runWith(SAYS, FENCE)
  assert.equal(got.code, 0, got.err)
  assert.ok(got.out.includes('["0xF0","4","Idle"]'), `the command saw ${got.out}`)
})

test('B1920 (HEAVY_RUN_STRIP_FENCE=1, the game): a run of its own never passes on a fence it did not set (no mode file: unfenced)', () => {
  const got = runWith(SAYS, { ...FENCE, HEAVY_RUN_STRIP_FENCE: '1' })
  assert.equal(got.code, 0, got.err)
  assert.ok(got.out.includes('[null,null,null]'), `the command saw ${got.out}`)
})

test('B1920: a run under another (HEAVY_RUN_HELD) keeps the fence it was born with, also with the switch on', () => {
  const got = runWith(SAYS, { ...FENCE, HEAVY_RUN_HELD: '1', HEAVY_RUN_STRIP_FENCE: '1' })
  assert.equal(got.code, 0, got.err)
  assert.ok(got.out.includes('["0xF0","4","Idle"]'), `the command saw ${got.out}`)
})

const PRIORITY = 'process.stdout.write("PRIO " + require("node:os").getPriority(0))'
const prioOf = (run) => Number((run.out.match(/PRIO (-?\d+)/) ?? [])[1])
test('B1920 (HEAVY_RUN_LOW_START=1, the game, B1520): an unfenced run starts its command at below normal at the lowest; without the switch at the priority it was started with', { skip: process.platform === 'win32' ? false : 'Windows only' }, () => {
  // started from a helper at normal priority (0): below normal is 10, and nothing else may move it
  const run = (extra) => prioOf(runWith(PRIORITY, extra, { raised: true }))
  assert.equal(run({ HEAVY_RUN_LOW_START: '1' }), 10, 'on: below normal')
  assert.equal(run({ HEAVY_RUN_LOW_START: '1', HEAVY_RUN_HELD: '1' }), 10, 'a run under another starts below normal too (the game\'s B1520)')
  assert.equal(run({}), 0, 'off: the board keeps its own priority')
})

test('B1920: the queue file is self-contained (only node: imports), because the game holds a byte copy of it', () => {
  const text = readFileSync(HELPER, 'utf8')
  const froms = [...text.matchAll(/^\s*(?:import|export)\b[^\n]*?\bfrom\s+['"]([^'"]+)['"]/gm)].map(one => one[1])
  const dynamic = [...text.matchAll(/\bimport\(\s*['"]([^'"]+)['"]/g)].map(one => one[1])
  const requires = [...text.matchAll(/\brequire\(\s*['"]([^'"]+)['"]/g)].map(one => one[1])
  assert.ok(froms.length > 3, 'the imports were found')
  for (const spec of [...froms, ...dynamic, ...requires]) assert.ok(spec.startsWith('node:'), `${spec}: only node: modules, the game's copy could not resolve anything else`)
})

test('B1920: a switch is the environment\'s word where it has one, else the switches file beside the queue file (none: off); the board has no such file', () => {
  const file = join(scratch, 'switches.json')
  writeFileSync(file, JSON.stringify({ HEAVY_RUN_LOW_START: '1' }))
  assert.equal(switchOn('HEAVY_RUN_LOW_START', {}, file), true, 'on by the file')
  assert.equal(switchOn('HEAVY_RUN_STRIP_FENCE', {}, file), false, 'a switch the file does not name is off')
  assert.equal(switchOn('HEAVY_RUN_LOW_START', { HEAVY_RUN_LOW_START: '0' }, file), false, 'the environment says off over the file')
  assert.equal(switchOn('HEAVY_RUN_STRIP_FENCE', { HEAVY_RUN_STRIP_FENCE: '1' }, file), true, 'the environment says on')
  assert.equal(switchOn('HEAVY_RUN_LOW_START', {}, join(scratch, 'none.json')), false, 'no file: off')
  writeFileSync(file, 'not json')
  assert.equal(switchOn('HEAVY_RUN_LOW_START', {}, file), false, 'a file that cannot be read: off')
})

test('B1920: the board\'s tools folder never holds a switches file (the gate copies only the .mjs files, so a file there would act in the checkout and not in the gate)', () => {
  assert.equal(existsSync(new URL('../tools/one-at-a-time.switches.json', import.meta.url)), false, 'the board keeps both rules off')
})

test('B1920: a switches file that is there but cannot be read turns both switches off and says so once; no file says nothing', () => {
  const said = []
  const file = join(scratch, 'broken-switches.json')
  writeFileSync(file, '{ not json')
  for (const name of ['HEAVY_RUN_LOW_START', 'HEAVY_RUN_STRIP_FENCE', 'HEAVY_RUN_LOW_START']) assert.equal(switchOn(name, {}, file, line => said.push(line)), false)
  assert.equal(said.length, 1, `said once: ${said.join(' | ')}`)
  assert.ok(said[0].includes(file) && said[0].includes('off'), said[0])
  assert.equal(switchOn('HEAVY_RUN_LOW_START', {}, join(scratch, 'missing-switches.json'), line => said.push(line)), false)
  assert.equal(said.length, 1, 'a missing file (the board) is normal and silent')
})
