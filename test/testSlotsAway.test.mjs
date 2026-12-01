// Away part 3: Away's own number of test runs at once (`testSlotsAway`). The board writes the number that counts into its mode file; the
// queue tool did not change. Every test has the real switch (cpuLimiter), the real writer (modeWriter) and the queue's own rule (slotsOf)
// on files of its own, with a clock of its own. Made-up samples only; nothing is kept awake and no process is changed.

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

import { checkSetting, panelSettings, settingChanged, TEST_SLOTS_KEYS, testSlotsAwayOf, testSlotsNow, testSlotsWhy } from '../src/boardSettings.mjs'
import { configProblem, DEFAULTS, parseConfig, PC_KEYS, settingFileFor } from '../src/config.mjs'
import { cpuLimiter } from '../src/cpu.mjs'
import { modeWriter } from '../src/cpuTopology.mjs'
import { MODE_STALE_MS, mayStart, orderEntry, slotsOf } from '../tools/one-at-a-time.mjs'
import { openPage, reply } from './pageHarness.mjs'
import { ask, asSent, build, MIN, NOW } from './partnerState.mjs'

const HELPER = fileURLToPath(new URL('../tools/one-at-a-time.mjs', import.meta.url))
const source = file => readFile(new URL(`../${file}`, import.meta.url), 'utf8')
const HOUR = 3_600_000
const START = Date.UTC(2026, 11, 1, 12)
const MASKS = { person: 0xFn, work: 0xFF0n, low: 0xC00n, threads: { work: 8, low: 2 } }

/** A PC with its queue's files in a folder of its own. `boot` starts the board that writes the mode file, wired as in server.mjs. */
async function pc({ now = START, settings = {} } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'slots-away-'))
  const clock = { now }
  const lock = join(dir, 'heavy.lock')
  const file = `${lock}.mode.json`
  const config = parseConfig(JSON.stringify(settings), {})
  const alive = new Set()
  let pids = 100
  const boot = async ({ saves = undefined, pid = ++pids } = {}) => {
    alive.add(pid)
    const writer = modeWriter({ file, owner: { pid, port: 4310, project: 'D:\\boards\\x' }, now: () => clock.now, slots: ({ away, at }) => testSlotsNow(config, away, at).slots })
    const cpu = cpuLimiter({
      file: join(dir, 'cpu.json'), platform: 'win32', cores: 24, sessions: async () => [], now: () => clock.now, awayHere: true, ...(saves ? { save: saves } : {}),
      processes: { list: async () => [], set: async changes => changes.map(one => one.pid) },
      onLevel: state => { void writer.level(state) },
    })
    await writer.masks(MASKS)
    const board = {
      cpu, writer,
      /** A CPU pass, then its beat, as the server does. */
      pass: async () => { await cpu.apply(); await writer.beat() },
      /** A click, and what it wrote. */
      away: async call => { const out = await cpu.away(call, 'the board page'); await writer.beat(); return out },
      level: async level => { const out = await cpu.set(level, 'the board page'); await writer.beat(); return out },
      set: async (key, value) => { config[key] = value; await writer.beat() },
      die: () => alive.delete(pid),
    }
    await board.pass()
    return board
  }
  return {
    dir, clock, config, file, lock, boot,
    /** How many runs the queue lets go at once now, by its own rule. */
    counts: () => slotsOf({ HEAVY_RUN_LOCK: lock }, { alive: pid => alive.has(pid), now: () => clock.now }),
    done: () => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }),
  }
}

test('the setting: not set unless someone sets it, 1 to 3, this PC\'s own as the keepers\' folder is, and null takes it away again', () => {
  assert.equal(DEFAULTS.testSlotsAway, null)
  assert.equal(testSlotsAwayOf(parseConfig('{}', {})), null)
  assert.equal(testSlotsAwayOf(parseConfig('{"testSlotsAway":3}', {})), 3)
  for (const wrong of [0, 4, 2.5, '"2"']) {
    assert.equal(testSlotsAwayOf(parseConfig(`{"testSlotsAway":${wrong}}`, {})), null, String(wrong))
    assert.match(configProblem(`{"testSlotsAway":${wrong}}`), /testSlotsAway.*a whole number from 1 to 3/)
  }
  assert.equal(configProblem('{"testSlotsAway":2}'), null)
  for (const key of ['testSlotsAway', 'keepAwakeDir']) {
    assert.ok(PC_KEYS.includes(key), key)
    assert.equal(settingFileFor({ settingsFile: 'D:/x/board-settings.json' }, 'D:/b/config.json', key), 'D:/b/config.json')
  }
  for (const value of [1, 2, 3, null]) assert.deepEqual(checkSetting({ key: 'testSlotsAway', value }), { ok: true, key: 'testSlotsAway', value })
  for (const value of [0, 4, 1.5, '2', undefined]) assert.deepEqual(checkSetting({ key: 'testSlotsAway', value }), { ok: false, status: 400, why: 'testSlotsAway takes a whole number from 1 to 3.' })
  assert.equal(checkSetting({ key: 'testSlots', value: null }).ok, false, 'the normal number is always one')
  const set = settingChanged('{\n  "name": "Garden",\n  "testSlots": 2\n}\n', 'testSlotsAway', 3).text
  assert.deepEqual(JSON.parse(set), { name: 'Garden', testSlots: 2, testSlotsAway: 3 })
  assert.deepEqual(JSON.parse(settingChanged(set, 'testSlotsAway', null).text), { name: 'Garden', testSlots: 2 }, 'gone from the file, the rest kept')
  assert.equal(configProblem(settingChanged(set, 'testSlotsAway', null).text), null)
  assert.deepEqual(panelSettings(parseConfig('{"testSlots":2}', {}), { slotsHere: true }).testSlotsAway, null)
  assert.equal(panelSettings(parseConfig('{"testSlotsAway":3}', {}), { slotsHere: true }).testSlotsAway, 3)
  assert.equal(Object.hasOwn(panelSettings(parseConfig('{"testSlotsAway":3}', {})), 'testSlotsAway'), false, 'another board shows none')
})

test('not set: Away changes no number, at any time', async () => {
  const world = await pc({ settings: { testSlots: 2 } })
  try {
    const board = await world.boot()
    assert.equal(world.counts(), 2)
    await board.away({ on: true, until: START + HOUR })
    assert.equal(world.counts(), 2)
    world.clock.now = START + HOUR
    await board.pass()
    assert.equal(world.counts(), 2)
    await board.away({ on: true })
    await board.set('testSlots', 3)
    assert.equal(world.counts(), 3)
    await board.away({ on: false })
    assert.equal(world.counts(), 3)
  } finally { await world.done() }
})

test('Away on and off: its own number counts from the click on, higher or lower than the normal one, and a changed setting counts at once', async () => {
  const world = await pc({ settings: { testSlots: 2, testSlotsAway: 3 } })
  try {
    const board = await world.boot()
    assert.equal(world.counts(), 2)
    // Without a beat after the click: the switch itself writes the file.
    await board.cpu.away({ on: true }, 'x')
    await board.writer.beat.call(null)
    assert.equal(world.counts(), 3)
    for (const [key, value, counts] of [['testSlotsAway', 1, 1], ['testSlotsAway', 3, 3], ['testSlots', 1, 3], ['testSlotsAway', null, 1], ['testSlots', 2, 2], ['testSlotsAway', 3, 3]]) {
      await board.set(key, value)
      assert.equal(world.counts(), counts, `${key} ${value}`)
    }
    await board.away({ on: false })
    assert.equal(world.counts(), 2)
    await board.set('testSlotsAway', 1)
    assert.equal(world.counts(), 2, 'with Away off its number does nothing')
  } finally { await world.done() }
})

test('the switch alone writes the number: no beat is needed after Away goes on or off', async () => {
  const world = await pc({ settings: { testSlotsAway: 3 } })
  try {
    const board = await world.boot()
    const levels = []
    const written = board.writer.level
    board.writer.level = state => { const done = written(state); levels.push(done); return done }
    await board.cpu.away({ on: true }, 'x')
    await Promise.all(levels)
    assert.equal(world.counts(), 3)
    await board.cpu.away({ on: false }, 'x')
    await Promise.all(levels)
    assert.deepEqual([world.counts(), levels.length], [1, 2])
  } finally { await world.done() }
})

test('its end: the number is the normal one at the first beat at or after it, also when the switch itself has not ended Away yet', async () => {
  const world = await pc({ settings: { testSlots: 2, testSlotsAway: 3 } })
  try {
    const board = await world.boot()
    await board.away({ on: true, until: START + HOUR })
    world.clock.now = START + HOUR - 1
    await board.writer.beat()
    assert.equal(world.counts(), 3, 'a moment before')
    world.clock.now = START + HOUR
    // Only the beat: no CPU pass has ended Away.
    await board.writer.beat()
    assert.equal(world.counts(), 2, 'at its end')
    assert.notEqual(board.cpu.view().away, null, 'the switch has not looked yet')
    await board.pass()
    assert.deepEqual([world.counts(), board.cpu.view().away], [2, null])
    // A new Away after it counts again.
    await board.away({ on: true, until: START + 3 * HOUR })
    assert.equal(world.counts(), 3)
  } finally { await world.done() }
})

test('its end while three runs go: nothing new starts until fewer go than the normal number lets', async () => {
  const world = await pc({ settings: { testSlots: 1, testSlotsAway: 3 } })
  try {
    const board = await world.boot()
    await board.away({ on: true, until: START + HOUR })
    const name = `${String(START).padStart(15, '0')}-00000001.json`
    const order = [orderEntry(name, { label: 'next', order: 2, lanes: 2 })]
    const holder = { label: 'x', lanes: 2 }
    const may = holders => mayStart(order, name, false, { slots: world.counts(), own: Infinity, holders: Array(holders).fill(holder) })
    assert.deepEqual([0, 1, 2, 3].map(may), [true, true, true, false], 'Away: three at once')
    world.clock.now = START + HOUR
    await board.pass()
    assert.deepEqual([0, 1, 2, 3].map(may), [true, false, false, false], 'after its end: the next waits until none of the three is left')
  } finally { await world.done() }
})

test('real runs: two go while Away is on; when its end passes both finish, and the next waits until both have', { timeout: 90000 }, async () => {
  // Its own clock runs with the real one and then jumps an hour (its beats are then an hour ahead, so never old for the runs).
  let jump = 0
  const dir = await mkdtemp(join(tmpdir(), 'slots-away-runs-'))
  const running = new Set()
  try {
    const lock = join(dir, 'heavy.lock')
    const config = parseConfig('{"testSlotsAway":2}', {})
    const now = () => Date.now() + jump
    const writer = modeWriter({ file: `${lock}.mode.json`, owner: { pid: process.pid, port: 4310, project: 'D:\\boards\\x' }, now, slots: ({ away, at }) => testSlotsNow(config, away, at).slots })
    await writer.masks(MASKS)
    await writer.level({ level: 'full', since: 1, who: 'x', away: { since: 1, who: 'x', until: now() + HOUR, weekStopAt: null } })
    const env = { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('HEAVY_RUN_'))), HEAVY_RUN_LOCK: lock, HEAVY_RUN_POLL_MS: '50', HEAVY_RUN_SAY_MS: '100' }
    const start = async name => {
      const cwd = join(dir, name)
      await mkdir(cwd)
      const flag = join(dir, `${name}.go`)
      const code = 'const { existsSync } = require("fs"); const [go, all] = process.argv.slice(1); const end = Date.now() + 60000; (function look() { if (!existsSync(go) && !existsSync(all) && Date.now() < end) setTimeout(look, 20) })()'
      const child = spawn(process.execPath, [HELPER, name, '--', 'node', '-e', code, flag, join(dir, 'all.go')], { cwd, env, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true })
      running.add(child)
      const run = { err: '', ended: false, go: () => writeFile(flag, '') }
      child.stderr.on('data', data => { run.err += data })
      run.done = new Promise(resolve => child.on('close', code => { running.delete(child); run.ended = true; resolve(code) }))
      return run
    }
    const until = async (check, what) => {
      for (const end = Date.now() + 20000; !check(); await new Promise(resolve => setTimeout(resolve, 20))) if (Date.now() > end) assert.fail(`timed out waiting for ${what}`)
    }
    const runs = run => / runs now /.test(run.err)
    const waits = run => run.err.split('waiting for').length - 1
    const staysWaiting = async (run, what) => {
      const before = waits(run)
      await until(() => runs(run) || waits(run) >= before + 4, `${what}: more looks`)
      assert.equal(runs(run), false, what)
    }
    const one = await start('one')
    await until(() => runs(one), 'the first run')
    const two = await start('two')
    await until(() => runs(two), 'the second run beside it')
    const three = await start('three')
    await staysWaiting(three, 'the third waits for a place')
    jump = HOUR
    await writer.beat()
    assert.equal(writer.written().slots.full, 1)
    await staysWaiting(three, 'after the end')
    assert.deepEqual([one.ended, two.ended], [false, false], 'both go on')
    await one.go()
    assert.equal(await one.done, 0)
    await staysWaiting(three, 'one is left, and the normal number is one')
    assert.equal(two.ended, false)
    await two.go()
    assert.equal(await two.done, 0)
    await until(() => runs(three), 'the third run, alone')
    await three.go()
    assert.equal(await three.done, 0)
  } finally {
    // Also after a failure: every command ends by this file (or after a minute), and the test waits for it.
    await writeFile(join(dir, 'all.go'), '')
    for (const end = Date.now() + 15000; running.size > 0 && Date.now() < end; await new Promise(resolve => setTimeout(resolve, 50)));
    const left = running.size
    for (const child of running) child.kill()
    await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }).catch(() => {})
    assert.equal(left, 0, 'every run ended by itself')
  }
})

test('Low during Away is one and ends Away: Full after it has the normal number; Away from Low has its own', async () => {
  const world = await pc({ settings: { testSlots: 2, testSlotsAway: 3 } })
  try {
    const board = await world.boot()
    await board.away({ on: true, until: START + HOUR })
    assert.equal(world.counts(), 3)
    await board.level('low')
    assert.deepEqual([world.counts(), board.cpu.view().away], [1, null])
    for (const key of TEST_SLOTS_KEYS) {
      await board.set(key, 3)
      assert.equal(world.counts(), 1, `${key} in Low`)
    }
    await board.set('testSlots', 2)
    await board.level('full')
    assert.equal(world.counts(), 2, 'Full brings no Away back')
    await board.level('low')
    await board.away({ on: true })
    assert.deepEqual([world.counts(), board.cpu.view().level], [3, 'full'])
  } finally { await world.done() }
})

test('the board is down: one, whatever Away said; after a restart before the end its own number, after the end the normal one', async () => {
  const world = await pc({ settings: { testSlots: 2, testSlotsAway: 3 } })
  try {
    const first = await world.boot()
    await first.away({ on: true, until: START + HOUR })
    assert.equal(world.counts(), 3)
    first.die()
    assert.equal(world.counts(), 1, 'down')
    world.clock.now = START + HOUR / 2
    const second = await world.boot()
    assert.equal(world.counts(), 3, 'up again before the end: Away goes on')
    second.die()
    world.clock.now = START + 2 * HOUR
    assert.equal(world.counts(), 1, 'down while the end passes')
    const third = await world.boot()
    assert.deepEqual([world.counts(), third.cpu.view().away], [2, null], 'up again after the end')
    assert.equal(JSON.parse(await readFile(join(world.dir, 'cpu.json'), 'utf8')).away, undefined)
  } finally { await world.done() }
})

test('an old, broken or missing mode file is one, also with Away on', async () => {
  const world = await pc({ settings: { testSlots: 2, testSlotsAway: 3 } })
  try {
    const board = await world.boot()
    await board.away({ on: true })
    assert.equal(world.counts(), 3)
    world.clock.now += MODE_STALE_MS
    assert.equal(world.counts(), 3, 'just not old')
    world.clock.now += 1
    assert.equal(world.counts(), 1, 'old')
    await board.writer.beat()
    assert.equal(world.counts(), 3)
    const good = await readFile(world.file, 'utf8')
    for (const text of ['', '{', '[]', JSON.stringify({ ...JSON.parse(good), slots: 3 }), JSON.stringify({ ...JSON.parse(good), slots: { full: '3' } }), JSON.stringify({ ...JSON.parse(good), masks: null })]) {
      await writeFile(world.file, text)
      assert.equal(world.counts(), 1, text.slice(0, 40))
    }
    await rm(world.file)
    assert.equal(world.counts(), 1, 'missing')
    await board.writer.beat()
    assert.equal(world.counts(), 3, 'the next beat makes it again')
  } finally { await world.done() }
})

test('another board\'s switch changes nothing: it has no keepers, so no Away, and it writes no mode file', async () => {
  const world = await pc({ settings: { testSlots: 2, testSlotsAway: 3 } })
  try {
    const board = await world.boot()
    await board.away({ on: true })
    const before = await readFile(world.file, 'utf8')
    const other = cpuLimiter({
      file: join(world.dir, 'other-cpu.json'), platform: 'win32', cores: 24, sessions: async () => [], now: () => world.clock.now, awayHere: false,
      processes: { list: async () => [], set: async () => [] },
    })
    assert.equal((await other.away({ on: true }, 'x')).status, 409)
    assert.equal((await other.set('low', 'x')).ok, true)
    assert.equal((await other.away({ on: false }, 'x')).ok, true)
    assert.deepEqual([world.counts(), await readFile(world.file, 'utf8')], [3, before])
  } finally { await world.done() }
})

test('a switch that could not be saved counts all the same, as the page shows it', async () => {
  const world = await pc({ settings: { testSlotsAway: 3 } })
  try {
    let refuses = false
    const board = await world.boot({ saves: async () => { if (refuses) throw new Error('EBUSY') } })
    refuses = true
    assert.equal((await board.away({ on: true })).status, 500)
    assert.deepEqual([world.counts(), board.cpu.view().unsaved], [3, true])
    assert.equal((await board.away({ on: false })).status, 500)
    assert.equal(world.counts(), 1)
  } finally { await world.done() }
})

test('why a number counts: Away\'s own with its end, or the normal one while Away is on; nothing else, and nothing the queue does not read', () => {
  const config = { testSlots: 2, testSlotsAway: 3 }
  const mode = (more = {}) => ({ level: 'full', beat: START, slots: { full: 3 }, away: { since: 1, who: 'x', until: START + HOUR }, ...more })
  assert.deepEqual(testSlotsWhy(config, mode(), 3), { by: 'away', until: START + HOUR })
  assert.deepEqual(testSlotsWhy(config, mode({ away: { until: null } }), 3), { by: 'away', until: null })
  assert.deepEqual(testSlotsWhy({ testSlots: 2 }, mode({ slots: { full: 2 } }), 2), { by: 'normal', until: START + HOUR })
  assert.deepEqual(testSlotsWhy({ testSlots: 3, testSlotsAway: 3 }, mode(), 3), { by: 'away', until: START + HOUR }, 'the same number: Away\'s own')
  // The end passed at that write, Away off, Low, no file, a setting or a file the queue does not read (yet).
  assert.equal(testSlotsWhy(config, mode({ beat: START + HOUR, slots: { full: 2 } }), 2), null)
  assert.equal(testSlotsWhy(config, mode({ away: undefined, slots: { full: 2 } }), 2), null)
  assert.equal(testSlotsWhy(config, mode({ level: 'low' }), 1), null)
  for (const none of [null, undefined]) assert.equal(testSlotsWhy(config, none, 1), null)
  assert.equal(testSlotsWhy(config, mode(), 1), null, 'the queue says one (an old file)')
  assert.equal(testSlotsWhy(config, mode({ slots: { full: 2 } }), 3), null, 'the file does not have the setting yet')
  assert.equal(testSlotsWhy(config, mode(), null), null)
})

test('the server: the writer asks for the number at each write, both settings are written at once and refused elsewhere, and the page gets why', async () => {
  const server = await source('server.mjs')
  assert.match(server, /slots: \(\{ away, at \}\) => testSlotsNow\(config, away, at\)\.slots,/)
  assert.match(server, /testSlotsWhy: counts => testSlotsWhy\(config, heavyMode\?\.written\(\), counts\),/)
  assert.deepEqual([...TEST_SLOTS_KEYS], ['testSlots', 'testSlotsAway'])
  assert.match(server, /if \(TEST_SLOTS_KEYS\.includes\(checked\.key\) && heavyMode === null\) return/)
  assert.match(server, /if \(TEST_SLOTS_KEYS\.includes\(checked\.key\)\) await heavyMode\.beat\(\)/)
  const asked = []
  const cpu = cpuLimiter({ file: 'none', platform: 'linux', testSlots: () => 3, testSlotsWhy: counts => { asked.push(counts); return { by: 'away', until: null } } })
  assert.deepEqual([cpu.view().testSlots, cpu.view().testSlotsWhy, asked], [3, { by: 'away', until: null }, [3, 3]], 'one look for both')
})

const at19 = () => { const day = new Date(); return new Date(day.getFullYear(), day.getMonth(), day.getDate(), 19).getTime() }

test('the CPU line says which number counts and why', async () => {
  const script = await source('public/board.js')
  const page = {}
  vm.runInNewContext(`${script.slice(script.indexOf('// cpu:start'), script.indexOf('// cpu:end'))}\nthis.cpuView = cpuView`, page)
  const line = more => page.cpuView({ available: true, level: 'full', count: 4, fault: null, cores: 24, lowCores: 2, testSlots: 3, away: { since: 1, who: 'x', until: at19() }, ...more }).count
  assert.equal(line({ testSlotsWhy: { by: 'away', until: at19() } }), 'Away: full power, the PC stays awake until 19:00 · up to 3 test runs at once (Away, until 19:00)')
  assert.match(line({ testSlots: 1, testSlotsWhy: { by: 'away', until: null } }), / · one test run at a time \(Away\)$/)
  assert.match(line({ testSlots: 2, testSlotsWhy: { by: 'normal', until: at19() } }), / · up to 2 test runs at once \(the normal number\)$/)
  const other = new Date(at19())
  other.setDate(other.getDate() + 1)
  assert.match(line({ testSlotsWhy: { by: 'away', until: other.getTime() } }), /\(Away, until [A-Z][a-z]{2} \d+ [A-Z][a-z]{2} 19:00\)$/)
  assert.equal(line({ away: null, testSlots: 2, testSlotsWhy: null }), 'full power · up to 2 test runs at once', 'Away has ended')
})

const panelState = (more = {}, cpu = {}) => ({
  ...asSent(build([ask('Q2', 'person', NOW - 40 * MIN)])),
  cpu: { available: true, level: 'full', count: 0, fault: null, cores: 24, lowCores: 2, away: null, testSlots: 2, testSlotsWhy: null, ...cpu },
  boardSettings: { approveRebuilds: false, maxWorkers: 5, testSlots: 2, testSlotsAway: null, canSet: true, whyNot: null, ...more },
})
const step = by => `[data-setting="testSlotsAway"][data-step="${by}"]`
const SAME = '[data-setting="testSlotsAway"][data-value="null"]'

test('the ⚙ panel: Away\'s own number with − and +, "Same as normal", and which number counts now', async () => {
  let testSlotsAway = null
  const page = await openPage({ state: () => panelState({ testSlotsAway }), answers: request => { testSlotsAway = request.body.value; return reply(panelState({ testSlotsAway }).boardSettings) } })
  try {
    const same = () => [page.text('#test-slots-away-value'), page.find(SAME).getAttribute('aria-pressed'), page.find('#test-slots-away-value').classList.contains('is-same')]
    assert.equal(page.find('#test-slots-away').hidden, false)
    assert.deepEqual(same(), ['2', 'true', true], 'not set: the normal number')
    assert.equal(page.text('#test-slots-now'), 'Now: up to 2 test runs at once.')
    await page.click(step(1))
    assert.deepEqual(same(), ['3', 'false', false])
    assert.equal(page.find(step(1)).disabled, true)
    await page.click(SAME)
    assert.deepEqual(same(), ['2', 'true', true])
    await page.click(step(-1))
    assert.deepEqual([...same(), page.find(step(-1)).disabled], ['1', 'false', false, true])
    assert.deepEqual(page.sent('/api/settings').map(one => one.body), [3, null, 1].map(value => ({ key: 'testSlotsAway', value })))
  } finally { await page.close() }
  for (const [cpu, words] of [
    [{ testSlots: 3, away: { until: at19() }, testSlotsWhy: { by: 'away', until: at19() } }, 'Now: up to 3 test runs at once (Away, until 19:00).'],
    [{ testSlots: 2, away: { until: null }, testSlotsWhy: { by: 'normal', until: null } }, 'Now: up to 2 test runs at once (the normal number).'],
    [{ testSlots: 1, level: 'low' }, 'Now: one test run at a time (Low).'],
    [{ testSlots: null }, ''],
  ]) {
    const one = await openPage({ state: panelState({ testSlotsAway: 3 }, cpu) })
    try { assert.equal(one.text('#test-slots-now'), words) } finally { await one.close() }
  }
  for (const gone of [{ testSlots: undefined, testSlotsAway: undefined }, { testSlotsAway: undefined }]) {
    const other = await openPage({ state: panelState(gone) })
    try { assert.equal(other.find('#test-slots-away').hidden, true, 'a board that does not set it') } finally { await other.close() }
  }
  assert.equal(existsSync(HELPER), true)
})
