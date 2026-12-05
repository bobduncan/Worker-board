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

import { checkSetting, panelSettings, settingChanged, settingNow, TEST_SLOTS_KEYS, testSlotsAwayOf, testSlotsNow, testSlotsWhy } from '../src/boardSettings.mjs'
import { configProblem, DEFAULTS, parseConfig, PC_KEYS, settingFileFor } from '../src/config.mjs'
import { ANSWER_WAIT_MS, cpuLimiter, saveLevel } from '../src/cpu.mjs'
import { modeWriter } from '../src/cpuTopology.mjs'
import { MODE_STALE_MS, mayStart, orderEntry, slotsOf } from '../tools/one-at-a-time.mjs'
import { writeAtomic } from '../src/write.mjs'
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
  /** How many runs the queue lets go at once now, by its own rule. */
  const counts = () => slotsOf({ HEAVY_RUN_LOCK: lock }, { alive: pid => alive.has(pid), now: () => clock.now })
  // `write` writes the mode file; `answerWaitMs` as in cpuLimiter; `lists` counts the process lists. The fence is on, as on a PC with a core map.
  const boot = async ({ saves = undefined, pid = ++pids, write = undefined, answerWaitMs = undefined, isWaited = true } = {}) => {
    alive.add(pid)
    const lists = { count: 0 }
    const writer = modeWriter({ file, ...(write ? { write } : {}), owner: { pid, port: 4310, project: 'D:\\boards\\x' }, now: () => clock.now, slots: ({ away, at }) => testSlotsNow(config, away, at).slots })
    const cpu = cpuLimiter({
      file: join(dir, 'cpu.json'), platform: 'win32', cores: 24, sessions: async () => [], now: () => clock.now, awayHere: true, ...(saves ? { save: saves } : {}), ...(answerWaitMs ? { answerWaitMs } : {}), fence: () => '4080',
      processes: { list: async () => { lists.count += 1; return [] }, set: async changes => changes.map(one => one.pid) },
      onLevel: state => writer.level(state),
      testSlots: counts, testSlotsWhy: (number, switched) => testSlotsWhy(config, writer.written(), number, switched),
    })
    const masked = writer.masks(MASKS)
    if (isWaited) await masked
    const board = {
      cpu, writer, lists,
      /** A CPU pass, then its beat, as the server does. */
      pass: async () => { await cpu.apply(); await writer.beat() },
      /** A click, and what it wrote. */
      away: async call => { const out = await cpu.away(call, 'the board page'); await writer.beat(); return out },
      level: async level => { const out = await cpu.set(level, 'the board page'); await writer.beat(); return out },
      set: async (key, value) => { config[key] = value; await writer.beat() },
      die: () => alive.delete(pid),
    }
    if (isWaited) await board.pass()
    return board
  }
  return {
    dir, clock, config, file, lock, boot, counts,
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
  for (const fine of [2, null]) assert.equal(configProblem(`{"testSlotsAway":${fine}}`), null, `${fine}: the board starts`)
  assert.equal(testSlotsAwayOf(parseConfig('{"testSlotsAway":null}', {})), null)
  assert.match(configProblem('{"testSlots":null}'), /testSlots.*a whole number/, 'null means nothing there')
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

/** Every click on the page, and what its answer must say of the number and why. `own`: Away's number, or null. */
const CLICKS = (normal, own) => {
  const away = until => [own ?? normal, { by: own === null ? 'normal' : 'away', until }]
  return [
    ['Away on', board => board.cpu.away({ on: true, until: START + HOUR }, 'x'), away(START + HOUR)],
    ['Away off', board => board.cpu.away({ on: false }, 'x'), [normal, null]],
    ['Away on, no end', board => board.cpu.away({ on: true }, 'x'), away(null)],
    ['Full during Away', board => board.cpu.set('full', 'x'), away(null)],
    ['Low during Away', board => board.cpu.set('low', 'x'), [1, { by: 'low', until: null }]],
    ['Away from Low', board => board.cpu.away({ on: true }, 'x'), away(null)],
    ['Low again', board => board.cpu.set('low', 'x'), [1, { by: 'low', until: null }]],
    ['Full', board => board.cpu.set('full', 'x'), [normal, null]],
  ]
}

test('a click\'s answer has the number that counts now and why: Away on and off, Low and Full, its own number higher, lower or not set', async () => {
  for (const [normal, own] of [[1, 3], [3, 1], [2, 2], [2, null]]) {
    const world = await pc({ settings: { testSlots: normal, ...(own === null ? {} : { testSlotsAway: own }) } })
    try {
      // A long wait: a right answer comes as soon as its write has ended, also on a busy PC.
      const board = await world.boot({ answerWaitMs: 60_000 })
      for (const [name, click, [number, why]] of CLICKS(normal, own)) {
        const before = board.lists.count
        const answer = await click(board)
        const what = `${name}, normal ${normal}, its own ${own}`
        assert.deepEqual([answer.ok, answer.result.testSlots, answer.result.testSlotsWhy], [true, number, why], what)
        assert.equal(world.counts(), number, `${what}: the queue`)
        if (name === 'Away on' || name === 'Away off') assert.equal(board.lists.count, before, `${what}: no process list was due`)
      }
    } finally { await world.done() }
  }
})

test('a write of the mode file that fails or hangs never fails a click or holds it up for long: the answer has the number the queue reads, and no why until a write works', { timeout: 30000 }, async () => {
  assert.equal(ANSWER_WAIT_MS, 2000)
  for (const [how, refuse] of [['fails', async () => { throw new Error('EBUSY') }], ['hangs', () => new Promise(() => {})]]) {
    for (const [name, first, click] of [
      ['Away on', null, board => board.cpu.away({ on: true }, 'x')],
      ['Away off', board => board.cpu.away({ on: true }, 'x'), board => board.cpu.away({ on: false }, 'x')],
      ['Low', board => board.cpu.away({ on: true }, 'x'), board => board.cpu.set('low', 'x')],
    ]) {
      const world = await pc({ settings: { testSlots: 1, testSlotsAway: 3 } })
      try {
        let write = writeAtomic
        const board = await world.boot({ write: (...args) => write(...args), answerWaitMs: 100 })
        if (first !== null) await first(board)
        // Its answer waits 100 ms at most here: the first click's write must have ended before the next one is refused.
        await board.writer.beat()
        const queue = world.counts()
        assert.equal(queue, first === null ? 1 : 3)
        write = refuse
        const answer = await click(board)
        const what = `${name}, the write ${how}`
        assert.deepEqual([answer.ok, answer.result.testSlots, answer.result.testSlotsWhy], [true, queue, null], what)
        // A CPU pass never waits for the write, and the page's next read says no more than the answer.
        await board.cpu.apply()
        assert.deepEqual([board.cpu.view().testSlots, board.cpu.view().testSlotsWhy], [queue, null], `${what}: the next read`)
        if (how === 'fails') {
          write = writeAtomic
          await board.writer.beat()
          const now = board.cpu.view()
          assert.deepEqual([now.testSlots, now.testSlotsWhy?.by ?? null], { 'Away on': [3, 'away'], 'Away off': [1, null], Low: [1, 'low'] }[name], `${what}: after a write that works`)
        }
      } finally { await world.done() }
    }
  }
})

test('a save of cpu.json that never ends: Away off, Low and Away on reach the queue at once, with no pass and no beat', { timeout: 30000 }, async () => {
  for (const [name, isAway, click, number] of [
    ['Away off', true, board => board.cpu.away({ on: false }, 'x'), 1],
    ['Low', true, board => board.cpu.set('low', 'x'), 1],
    ['Away on', false, board => board.cpu.away({ on: true }, 'x'), 3],
  ]) {
    const world = await pc({ settings: { testSlots: 1, testSlotsAway: 3 } })
    try {
      let isHung = false
      const board = await world.boot({ saves: async (...kept) => (isHung ? new Promise(() => {}) : saveLevel(...kept)) })
      if (isAway) await board.away({ on: true })
      assert.equal(world.counts(), isAway ? 3 : 1)
      const lists = board.lists.count
      isHung = true
      void click(board)
      for (const end = Date.now() + 5000; world.counts() !== number && Date.now() < end; await new Promise(resolve => setTimeout(resolve, 10)));
      assert.deepEqual([world.counts(), board.lists.count], [number, lists], name)
      const mode = JSON.parse(await readFile(world.file, 'utf8'))
      assert.deepEqual([mode.level, 'away' in mode], [name === 'Low' ? 'low' : 'full', name === 'Away on'], `${name}: the mode file`)
    } finally { await world.done() }
  }
})

test('the first pass at a board\'s start waits for no write of the mode file (F24)', { timeout: 15000 }, async () => {
  const world = await pc({ settings: { testSlotsAway: 3 } })
  try {
    const board = await world.boot({ write: () => new Promise(() => {}), isWaited: false, answerWaitMs: 60_000 })
    await board.cpu.apply()
    assert.equal(board.lists.count, 1, 'the whole pass ran')
  } finally { await world.done() }
})

test('a changed setting is in the settings first and then in the mode file, for the two settings its number comes from', async () => {
  const world = await pc({ settings: { testSlots: 1 } })
  try {
    const board = await world.boot()
    await board.away({ on: true })
    for (const [key, value, number] of [['testSlotsAway', 3, 3], ['testSlotsAway', null, 1], ['testSlots', 2, 2], ['testSlotsAway', 1, 1]]) {
      await settingNow(world.config, key, value, () => board.writer.beat())
      assert.equal(world.counts(), number, `${key} ${value}`)
    }
    let writes = 0
    await settingNow(world.config, 'maxWorkers', 4, async () => { writes += 1 })
    assert.deepEqual([world.config.maxWorkers, writes], [4, 0], 'no other setting writes it')
  } finally { await world.done() }
})

test('why a number counts: Away\'s own with its end, or the normal one while Away is on; nothing else, and nothing the queue does not read', () => {
  const config = { testSlots: 2, testSlotsAway: 3 }
  const mode = (more = {}) => ({ level: 'full', beat: START, slots: { full: 3 }, away: { since: 1, who: 'x', until: START + HOUR }, ...more })
  // The switch as it is now is the one in the file, unless a case says otherwise.
  const why = (settings, file, counts, now = file) => testSlotsWhy(settings, file, counts, now)
  assert.deepEqual(why(config, mode(), 3), { by: 'away', until: START + HOUR })
  assert.deepEqual(why(config, mode({ away: { until: null } }), 3), { by: 'away', until: null })
  assert.deepEqual(why({ testSlots: 2 }, mode({ slots: { full: 2 } }), 2), { by: 'normal', until: START + HOUR })
  assert.deepEqual(why(config, mode({ level: 'low', away: undefined }), 1), { by: 'low', until: null })
  assert.deepEqual(why({ testSlots: 3, testSlotsAway: 3 }, mode(), 3), { by: 'away', until: START + HOUR }, 'the same number: Away\'s own')
  // The end passed at that write, Away off, Low, no file, a setting or a file the queue does not read (yet).
  assert.equal(why(config, mode({ beat: START + HOUR, slots: { full: 2 } }), 2), null)
  assert.equal(why(config, mode({ away: undefined, slots: { full: 2 } }), 2), null)
  assert.equal(why(config, mode({ level: 'low', away: undefined }), 3), null, 'never up to 3 for Low')
  for (const none of [null, undefined]) assert.equal(why(config, none, 1, { level: 'full', away: null }), null)
  assert.equal(why(config, mode(), 1), null, 'the queue says one (an old file)')
  assert.equal(why(config, mode({ slots: { full: 2 } }), 3), null, 'the file does not have the setting yet')
  assert.equal(why(config, mode(), null), null)
  // The file has another switch than the one that is on now: its write is late, or failed.
  for (const now of [{ level: 'full', away: null }, { level: 'low', away: null }, { level: 'full', away: { since: 2, until: START + HOUR } }, { level: 'full', away: { since: 1, until: null } }, { level: null, away: null }, undefined]) {
    assert.equal(why(config, mode(), 3, now ?? null), null, JSON.stringify(now))
  }
  assert.equal(why(config, mode({ level: 'low', away: undefined }), 1, { level: 'full', away: null }), null)
  assert.equal(why({ testSlots: 2 }, mode({ away: undefined, slots: { full: 2 } }), 2, { level: 'full', away: { since: null, until: null } }), null, 'on now, off in the file')
  assert.equal(why(config, mode({ away: { since: null, until: null } }), 3, { level: 'full', away: null }), null, 'off now, on without times in the file')
})

test('the server: the writer asks for the number at each write, both settings are written at once and refused elsewhere, and the page gets why', async () => {
  const server = await source('server.mjs')
  assert.match(server, /slots: \(\{ away, at \}\) => testSlotsNow\(config, away, at\)\.slots,/)
  assert.match(server, /testSlotsWhy: \(counts, now\) => testSlotsWhy\(config, heavyMode\?\.written\(\), counts, now\),/)
  assert.deepEqual([...TEST_SLOTS_KEYS], ['testSlots', 'testSlotsAway'])
  assert.match(server, /if \(TEST_SLOTS_KEYS\.includes\(checked\.key\) && heavyMode === null\) return/)
  assert.match(server, /else await settingNow\(config, checked\.key, checked\.value, \(\) => heavyMode\.beat\(\)\)/)
  // Away part 6: the summary's keeper hears the end too, in the background (void: nothing waits for it), before the writer's answer.
  assert.match(server, /const written = heavyMode\?\.level\(state\)\s+awayKeepers\?\.sync\(state\.away, null\)\s+(?:\/\/[^\n]*\n\s+)?void awayBack\?\.hear\(state\.ended\)\s+return written/)
  const asked = []
  const cpu = cpuLimiter({ file: 'none', platform: 'linux', testSlots: () => 3, testSlotsWhy: counts => { asked.push(counts); return { by: 'away', until: null } } })
  assert.deepEqual([cpu.view().testSlots, cpu.view().testSlotsWhy, asked], [3, { by: 'away', until: null }, [3, 3]], 'one look for both')
})

const tomorrow19 = () => { const day = new Date(); return new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1, 19).getTime() }
const at19 = () => { const day = new Date(); return new Date(day.getFullYear(), day.getMonth(), day.getDate(), 19).getTime() }

test('the CPU line says which number counts and why', async () => {
  const script = await source('public/board.js')
  const page = {}
  vm.runInNewContext(`${script.slice(script.indexOf('// cpu:start'), script.indexOf('// cpu:end'))}\nthis.cpuView = cpuView`, page)
  const line = more => page.cpuView({ available: true, level: 'full', count: 4, fault: null, cores: 24, lowCores: 2, testSlots: 3, away: { since: 1, who: 'x', until: at19() }, ...more }).count
  assert.equal(line({ testSlotsWhy: { by: 'away', until: at19() } }), 'Away: full power, the PC stays awake until 19:00 · up to 3 test runs at once (Away)')
  assert.match(line({ testSlots: 1, testSlotsWhy: { by: 'away', until: null } }), / · one test run at a time \(Away\)$/)
  assert.match(line({ testSlots: 2, testSlotsWhy: { by: 'normal', until: at19() } }), / · up to 2 test runs at once \(the normal number\)$/)
  const other = new Date(at19())
  other.setDate(other.getDate() + 1)
  assert.match(line({ away: { since: 1, who: 'x', until: other.getTime() }, testSlotsWhy: { by: 'away', until: other.getTime() } }), /until [A-Z][a-z]{2} \d+ [A-Z][a-z]{2} 19:00 · up to 3 test runs at once \(Away\)$/, 'the end once, with its day')
  assert.match(line({ level: 'low', away: null, testSlots: 1, testSlotsWhy: { by: 'low', until: null } }), / · one test run at a time$/, 'the line says Low already')
  assert.equal(line({ away: null, testSlots: 2, testSlotsWhy: null }), 'full power · up to 2 test runs at once', 'Away has ended')
})

const panelState = (more = {}, cpu = {}) => ({
  ...asSent(build([ask('Q2', 'person', NOW - 40 * MIN)])),
  cpu: { available: true, level: 'full', count: 0, fault: null, cores: 24, lowCores: 2, away: null, testSlots: 2, testSlotsWhy: null, ...cpu },
  boardSettings: { approveRebuilds: false, maxWorkers: 5, testSlots: 2, testSlotsAway: null, canSet: true, whyNot: null, ...more },
})
const step = by => `[data-setting="testSlotsAway"][data-step="${by}"]`
const SAME = '[data-setting="testSlotsAway"][data-value="null"]'

test('a click on Away: the CPU line and the panel both show the answer at once', async () => {
  const cpuOf = on => ({ available: true, awayAvailable: true, level: 'full', count: 0, fault: null, cores: 24, lowCores: 2, away: on ? { since: 1, who: 'x', until: at19() } : null, testSlots: on ? 3 : 2, testSlotsWhy: on ? { by: 'away', until: at19() } : null })
  let on = true
  const page = await openPage({ state: panelState({ testSlotsAway: 3 }, cpuOf(true)), answers: request => { if (request.url === '/api/cpu') on = request.body.away; return reply(cpuOf(on)) } })
  try {
    assert.deepEqual([page.text('#test-slots-now'), / · up to 3 test runs at once \(Away\)$/.test(page.text('#cpu-count'))], ['Now: up to 3 test runs at once (Away, until 19:00).', true])
    await page.click('[data-cpu="away"]')
    assert.deepEqual(page.sent('/api/cpu').map(one => one.body), [{ away: false }])
    assert.deepEqual([page.text('#test-slots-now'), page.text('#cpu-count')], ['Now: up to 2 test runs at once.', 'full power · up to 2 test runs at once'])
  } finally { await page.close() }
})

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
    const sent = page.sent('/api/settings').length
    await page.click(SAME)
    assert.equal(page.sent('/api/settings').length, sent, 'it is so already: nothing is sent')
    await page.click(step(-1))
    assert.deepEqual([...same(), page.find(step(-1)).disabled], ['1', 'false', false, true])
    assert.deepEqual(page.sent('/api/settings').map(one => one.body), [3, null, 1].map(value => ({ key: 'testSlotsAway', value })))
  } finally { await page.close() }
  for (const [cpu, words] of [
    [{ testSlots: 3, away: { until: at19() }, testSlotsWhy: { by: 'away', until: at19() } }, 'Now: up to 3 test runs at once (Away, until 19:00).'],
    [{ testSlots: 2, away: { until: null }, testSlotsWhy: { by: 'normal', until: null } }, 'Now: up to 2 test runs at once (the normal number).'],
    [{ testSlots: 1, level: 'low', testSlotsWhy: { by: 'low', until: null } }, 'Now: one test run at a time (Low).'],
    [{ testSlots: 3, level: 'low' }, 'Now: up to 3 test runs at once.'],
    [{ testSlots: 3, away: { until: tomorrow19() }, testSlotsWhy: { by: 'away', until: tomorrow19() } }, /^Now: up to 3 test runs at once \(Away, until [A-Z][a-z]{2} \d+ [A-Z][a-z]{2} 19:00\)\.$/],
    [{ testSlots: null }, ''],
  ]) {
    const one = await openPage({ state: panelState({ testSlotsAway: 3 }, cpu) })
    try { assert[words instanceof RegExp ? 'match' : 'equal'](one.text('#test-slots-now'), words) } finally { await one.close() }
  }
  for (const gone of [{ testSlots: undefined, testSlotsAway: undefined }, { testSlotsAway: undefined }]) {
    const other = await openPage({ state: panelState(gone) })
    try { assert.equal(other.find('#test-slots-away').hidden, true, 'a board that does not set it') } finally { await other.close() }
  }
  assert.equal(existsSync(HELPER), true)
})
