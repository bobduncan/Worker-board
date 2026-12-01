// Test-slots (the person, 2026-11-30: "2-3 tests at once if you meassure that it wont lag and that its not the case in low mode"): the
// number comes from the board's setting `testSlots` alone. The board gives it to the queue in its mode file, shows the number in use,
// and changes it from its ⚙ panel. Made-up samples only.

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

test('the setting: one unless set, 1 to 3, and this PC\'s own (config.json)', () => {
  assert.deepEqual([DEFAULTS.testSlots, [...TEST_SLOTS_RANGE]], [1, [1, 3]])
  assert.equal(testSlotsOf(parseConfig('{}', {})), 1)
  assert.equal(testSlotsOf(parseConfig('{"testSlots":3}', {})), 3)
  for (const wrong of [0, 4, 2.5, '"2"', 'null']) {
    const text = `{"testSlots":${wrong}}`
    assert.equal(testSlotsOf(parseConfig(text, {})), 1, text)
    if (wrong !== 'null') assert.match(configProblem(text), /testSlots.*a whole number from 1 to 3/, text)
  }
  assert.equal(configProblem('{"testSlots":2}'), null)
  assert.equal(testSlotsOf({ testSlots: 9 }), 1)
  assert.ok(PC_KEYS.includes('testSlots'))
  assert.equal(settingFileFor({ settingsFile: 'D:/x/board-settings.json' }, 'D:/b/config.json', 'testSlots'), 'D:/b/config.json')
  for (const value of [1, 2, 3]) assert.deepEqual(checkSetting({ key: 'testSlots', value }), { ok: true, key: 'testSlots', value })
  for (const value of [0, 4, 1.5, '2', null]) assert.deepEqual(checkSetting({ key: 'testSlots', value }), { ok: false, status: 400, why: 'testSlots takes a whole number from 1 to 3.' })
  assert.equal(parseConfig(settingChanged('{\n  "name": "Garden"\n}\n', 'testSlots', 2).text, {}).testSlots, 2)
})

test('from the setting to the queue: the board\'s own writer gives the number in the mode file, a change counts at the next write, and Low is one', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'test-slots-'))
  try {
    const lock = join(dir, 'heavy.lock')
    const config = parseConfig('{}', {})
    const writer = modeWriter({ file: `${lock}.mode.json`, owner: { pid: process.pid, port: 4310, project: 'D:\\boards\\x' }, slots: () => testSlotsOf(config) })
    const now = () => slotsOf({ HEAVY_RUN_LOCK: lock })
    await writer.masks({ person: 0xFn, work: 0xFF0n, low: 0xC00n, threads: { work: 8, low: 2 } })
    await writer.level({ level: 'full', since: 1, who: 'x' })
    assert.deepEqual([now(), writer.written().slots], [1, { full: 1 }], 'as before')
    for (const number of [2, 3, 1, 2]) {
      config.testSlots = number
      await writer.beat()
      assert.equal(now(), number)
    }
    await writer.level({ level: 'low', since: 1, who: 'x' })
    assert.equal(now(), 1, 'Low is one, whatever the setting')
    await writer.level({ level: 'full', since: 1, who: 'x' })
    assert.equal(now(), 2)
    // Away beside it: the file carries both, and Away alone changes no number (its own number comes after 2 is measured).
    const away = { since: 5, who: 'x', until: null, weekStopAt: null }
    await writer.level({ level: 'full', since: 1, who: 'x', away })
    assert.deepEqual([writer.written().away, writer.written().slots, now()], [away, { full: 2 }, 2])
    writer.stop()
    assert.equal(now(), 1, 'a board that stopped takes its file away')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('the server: the writer reads the setting at each write, a change is written at once, a board that does not write the file refuses it, and the queue\'s own rule gives the shown number', async () => {
  const server = await source('server.mjs')
  assert.match(server, /slots: \(\) => testSlotsOf\(config\),/)
  assert.match(server, /if \(checked\.key === 'testSlots'\) await heavyMode\.beat\(\)/)
  assert.match(server, /if \(checked\.key === 'testSlots' && heavyMode === null\) return \{ ok: false, status: 409, why: TEST_SLOTS_ELSEWHERE \}/)
  assert.match(server, /slotsHere: heavyMode !== null/)
  assert.match(server, /queueSlots = \(\) => slotsOf\(\)/)
  assert.match(TEST_SLOTS_ELSEWHERE, /first board/)
  assert.equal(Object.hasOwn(panelSettings(parseConfig('{}', {})), 'testSlots'), false, 'another board shows none')
  assert.equal(panelSettings(parseConfig('{"testSlots":2}', {}), { slotsHere: true }).testSlots, 2)
})

test('the CPU line says how many test runs go at once now, in Full and in Low; nothing without the number', async () => {
  const script = await source('public/board.js')
  const page = {}
  vm.runInNewContext(`${script.slice(script.indexOf('// cpu:start'), script.indexOf('// cpu:end'))}\nthis.cpuView = cpuView`, page)
  const cpu = { available: true, level: 'full', count: 4, fault: null, cores: 24, lowCores: 2 }
  assert.match(page.cpuView({ ...cpu, testSlots: 1 }).count, /^full power · one test run at a time$/)
  assert.match(page.cpuView({ ...cpu, testSlots: 2 }).count, /^full power · up to 2 test runs at once$/)
  assert.match(page.cpuView({ ...cpu, level: 'low', testSlots: 1 }).count, /lowest priority.* · one test run at a time$/)
  assert.equal(page.cpuView({ ...cpu, testSlots: 2 }, 'low').count, '', 'nothing while a switch is on its way')
  // With Away on its own line says it too.
  assert.match(page.cpuView({ ...cpu, testSlots: 2, away: { since: 1, who: 'x', until: null } }).count, /^Away: full power, the PC stays awake until you switch Away off · up to 2 test runs at once$/)
  for (const testSlots of [null, undefined]) assert.doesNotMatch(page.cpuView({ ...cpu, testSlots }).count, /test run/)
})

const panelState = (more = {}) => ({ ...asSent(build([ask('Q2', 'person', NOW - 40 * MIN)])), boardSettings: { approveRebuilds: false, maxWorkers: 5, canSet: true, whyNot: null, ...more } })
const step = (key, by) => `[data-setting="${key}"][data-step="${by}"]`

test('the ⚙ panel: the number with − and +, off at 1 and 3, one click back to 1, and the line that more than one is not measured; hidden on a board that does not set it', async () => {
  let testSlots = 2
  const page = await openPage({ state: () => panelState({ testSlots }), answers: request => { testSlots = request.body.value; return reply(panelState({ testSlots }).boardSettings) } })
  try {
    assert.equal(page.find('#test-slots').hidden, false)
    assert.deepEqual([page.text('#test-slots-value'), page.text('#max-workers-value')], ['2', '5'])
    assert.match(page.text('#test-slots'), /Low is always 1\..*More than 1 hasn't been measured on this PC yet: tests may fail more often\./)
    assert.deepEqual([page.find(step('testSlots', -1)).disabled, page.find(step('testSlots', 1)).disabled], [false, false])
    await page.click(step('testSlots', -1))
    assert.deepEqual(page.sent('/api/settings').map(one => one.body), [{ key: 'testSlots', value: 1 }])
    assert.deepEqual([page.text('#test-slots-value'), page.find(step('testSlots', -1)).disabled], ['1', true])
    await page.click(step('testSlots', 1))
    await page.click(step('testSlots', 1))
    assert.deepEqual([page.text('#test-slots-value'), page.find(step('testSlots', 1)).disabled], ['3', true])
  } finally { await page.close() }
  const other = await openPage({ state: panelState() })
  try {
    assert.deepEqual([other.find('#test-slots').hidden, other.find('#max-workers').hidden], [true, false])
  } finally { await other.close() }
})
