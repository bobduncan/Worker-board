// Away, part 3 (the person, 2026-11-30: more than one test run at once, also while they are there): the number of test slots comes
// from the board's settings `testSlots` (Full) and `testSlotsAway` alone. The board gives both to the queue in its mode file, shows
// the number in use, and changes them from its ⚙ panel. Made-up samples only.

import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import vm from 'node:vm'

import { checkSetting, panelSettings, settingChanged, TEST_SLOTS_ELSEWHERE, testSlotsOf } from '../src/boardSettings.mjs'
import { configProblem, DEFAULTS, parseConfig, PC_KEYS, settingFileFor, TEST_SLOTS_RANGE } from '../src/config.mjs'
import { modeWriter } from '../src/cpuTopology.mjs'
import { slotsOf } from '../tools/one-at-a-time.mjs'
import { openPage, reply } from './pageHarness.mjs'
import { ask, asSent, build, MIN, NOW } from './partnerState.mjs'

const source = file => readFile(new URL(`../${file}`, import.meta.url), 'utf8')

test('the settings: one in Full and three while Away unless set, 1 to 3 each, and this PC\'s own (config.json)', () => {
  assert.deepEqual([DEFAULTS.testSlots, DEFAULTS.testSlotsAway, [...TEST_SLOTS_RANGE]], [1, 3, [1, 3]])
  assert.deepEqual(testSlotsOf(parseConfig('{}', {})), { testSlots: 1, testSlotsAway: 3 })
  assert.deepEqual(testSlotsOf(parseConfig('{"testSlots":2,"testSlotsAway":1}', {})), { testSlots: 2, testSlotsAway: 1 })
  for (const wrong of [0, 4, 2.5, '"2"', 'null']) {
    const text = `{"testSlots":${wrong},"testSlotsAway":${wrong}}`
    assert.deepEqual(testSlotsOf(parseConfig(text, {})), { testSlots: 1, testSlotsAway: 3 }, text)
    if (wrong !== 'null') assert.match(configProblem(text), /testSlots.*a whole number from 1 to 3/, text)
  }
  assert.equal(configProblem('{"testSlots":2,"testSlotsAway":3}'), null)
  // The Away switch's keeper folder is a path on this PC too.
  assert.ok(PC_KEYS.includes('keepAwakeDir'))
  for (const key of ['testSlots', 'testSlotsAway']) {
    assert.ok(PC_KEYS.includes(key))
    assert.equal(settingFileFor({ settingsFile: 'D:/x/board-settings.json' }, 'D:/b/config.json', key), 'D:/b/config.json')
    for (const value of [1, 2, 3]) assert.deepEqual(checkSetting({ key, value }), { ok: true, key, value })
    for (const value of [0, 4, 1.5, '2', null]) assert.deepEqual(checkSetting({ key, value }), { ok: false, status: 400, why: `${key} takes a whole number from 1 to 3.` })
    assert.equal(parseConfig(settingChanged('{\n  "name": "Garden"\n}\n', key, 2).text, {})[key], 2)
  }
})

test('from the settings to the queue: the board\'s own writer gives both numbers in the mode file, a change reaches slotsOf at the next write, and Low is one', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'test-slots-'))
  try {
    const lock = join(dir, 'heavy.lock')
    const config = parseConfig('{}', {})
    const writer = modeWriter({
      file: `${lock}.mode.json`, owner: { pid: process.pid, port: 4310, project: 'D:\\boards\\x' },
      slots: () => ({ full: testSlotsOf(config).testSlots, away: testSlotsOf(config).testSlotsAway }),
    })
    const now = env => slotsOf({ HEAVY_RUN_LOCK: lock, ...env })
    const away = { since: 1, who: 'x', until: null, weekStopAt: null }
    await writer.masks({ person: 0xFn, work: 0xFF0n, low: 0xC00n, threads: { work: 8, low: 2 } })
    await writer.level({ level: 'full', since: 1, who: 'x' })
    assert.equal(now(), 1, 'Full: as before part 3')
    assert.equal(now({ HEAVY_RUN_SLOTS: '3' }), 1, 'no env changes the number')
    config.testSlots = 2
    await writer.beat()
    assert.equal(now(), 2, 'raised, at the next write')
    await writer.level({ level: 'full', since: 1, who: 'x', away })
    assert.equal(now(), 3, 'Away has its own')
    config.testSlotsAway = 1
    await writer.beat()
    assert.equal(now(), 1)
    config.testSlotsAway = 3
    await writer.level({ level: 'full', since: 1, who: 'x', away: { ...away, until: Date.now() - 1 } })
    assert.equal(now(), 2, 'an Away whose time passed: the number of Full')
    await writer.level({ level: 'low', since: 1, who: 'x', away })
    assert.equal(now(), 1, 'Low is one, whatever the numbers')
    await writer.level({ level: 'full', since: 1, who: 'x' })
    config.testSlots = 1
    await writer.beat()
    assert.equal(now(), 1, 'back to one, at the next write')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('the server: the writer reads the settings at each write, a change is written at once, the board that does not write the file refuses it, and the queue\'s own rule gives the shown number', async () => {
  const server = await source('server.mjs')
  assert.match(server, /slots: \(\) => \{ const \{ testSlots: full, testSlotsAway: away \} = testSlotsOf\(config\); return \{ full, away \} \}/)
  assert.match(server, /if \(TEST_SLOT_KEYS\.includes\(checked\.key\)\) await heavyMode\.beat\(\)/)
  assert.match(server, /if \(TEST_SLOT_KEYS\.includes\(checked\.key\) && heavyMode === null\) return \{ ok: false, status: 409, why: TEST_SLOTS_ELSEWHERE \}/)
  assert.match(server, /slotsHere: heavyMode !== null/)
  assert.match(server, /queueSlots = \(\) => slotsOf\(\)/)
  assert.match(TEST_SLOTS_ELSEWHERE, /first board/)
  assert.equal(Object.hasOwn(panelSettings(parseConfig('{}', {})), 'testSlots'), false, 'another board shows none')
  assert.deepEqual(Object.entries(panelSettings(parseConfig('{"testSlots":2}', {}), { slotsHere: true })).filter(([key]) => key.startsWith('testSlots')), [['testSlots', 2], ['testSlotsAway', 3]])
  // One place: the queue tool has no number for Away or Full of its own.
  assert.doesNotMatch(await source('tools/one-at-a-time.mjs'), /AWAY_SLOTS/)
})

test('the CPU line says how many test runs go at once now, in Full, Low and Away; nothing without the number', async () => {
  const script = await source('public/board.js')
  const page = {}
  vm.runInNewContext(`${script.slice(script.indexOf('// cpu:start'), script.indexOf('// cpu:end'))}\nthis.cpuView = cpuView`, page)
  const cpu = { available: true, level: 'full', count: 4, fault: null, cores: 24, lowCores: 2, away: null }
  assert.match(page.cpuView({ ...cpu, testSlots: 1 }).count, /^full power · one test run at a time/)
  assert.match(page.cpuView({ ...cpu, testSlots: 2 }).count, /^full power · up to 2 test runs at once/)
  assert.match(page.cpuView({ ...cpu, level: 'low', testSlots: 1 }).count, /lowest priority.* · one test run at a time/)
  assert.match(page.cpuView({ ...cpu, testSlots: 3, away: { since: 1, who: 'x', until: null } }).count, /^Away: .* · up to 3 test runs at once$/)
  for (const testSlots of [null, undefined]) assert.doesNotMatch(page.cpuView({ ...cpu, testSlots }).count, /test run/)
})

const panelState = (more = {}) => ({ ...asSent(build([ask('Q2', 'person', NOW - 40 * MIN)])), boardSettings: { approveRebuilds: false, maxWorkers: 5, canSet: true, whyNot: null, ...more } })
const step = (key, by) => `[data-setting="${key}"][data-step="${by}"]`

test('the ⚙ panel: each number with its own − and +, off at 1 and 3; one click back to 1; hidden on a board that does not set them', async () => {
  let slots = { testSlots: 2, testSlotsAway: 3 }
  const page = await openPage({ state: () => panelState(slots), answers: request => { slots = { ...slots, [request.body.key]: request.body.value }; return reply(panelState(slots).boardSettings) } })
  try {
    assert.deepEqual([page.find('#test-slots').hidden, page.find('#test-slots-away').hidden], [false, false])
    assert.match(page.text('#test-slots'), /More than 1 hasn't been measured on this PC yet: tests may fail more often./)
    assert.deepEqual([page.text('#test-slots-value'), page.text('#test-slots-away-value'), page.text('#max-workers-value')], ['2', '3', '5'])
    assert.deepEqual([page.find(step('testSlotsAway', 1)).disabled, page.find(step('testSlotsAway', -1)).disabled], [true, false])
    await page.click(step('testSlots', -1))
    assert.deepEqual(page.sent('/api/settings').map(one => one.body), [{ key: 'testSlots', value: 1 }])
    assert.equal(page.text('#test-slots-value'), '1')
    assert.equal(page.find(step('testSlots', -1)).disabled, true)
    await page.click(step('testSlotsAway', -1))
    assert.deepEqual(page.sent('/api/settings').at(-1).body, { key: 'testSlotsAway', value: 2 })
  } finally { await page.close() }
  const other = await openPage({ state: panelState() })
  try {
    assert.deepEqual([other.find('#test-slots').hidden, other.find('#test-slots-away').hidden, other.find('#max-workers').hidden], [true, true, false])
  } finally { await other.close() }
})
