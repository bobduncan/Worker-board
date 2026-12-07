// One check (2026-11-30): a go-live records how fast the PC was right before its main run and how long that took, with a warning when it
// was slow (src/pcSpeed.mjs; src/landing.mjs checkOf reads it back for the landing line). Nothing of it refuses a go-live.
// test/goliveFiles.test.mjs runs the real --gate; test/landScript.test.mjs reads the landing line of a real land.ps1.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { checkOf } from '../src/landing.mjs'
import { NORMAL_MIN, SLOW_TIMES, STARTS, levelOf, mainRunLine, startsLine, timeStarts } from '../src/pcSpeed.mjs'

/** A clock and a start that takes each of `took` milliseconds in turn (a string: that failed, "throws" by a throw). */
function made(took) {
  let at = 1000
  let n = 0
  return {
    count: took.length,
    clock: () => at,
    start: () => {
      const one = took[n]
      n += 1
      at += typeof one === 'number' ? one : 5000
      if (one === 'throws') throw new Error('no such program')
      return typeof one === 'number'
    },
  }
}

// Mutants: the mean for the median, the lowest for the highest, failed starts timed too, a throw that ends it, one start fewer.
test('twelve small program starts are timed: the median and the highest of those that worked; a start that fails or throws is counted and not timed', () => {
  assert.equal(STARTS, 12)
  // F93's own numbers, of cmd starts on the slow PC.
  assert.deepEqual(timeStarts(made([274, 20, 27, 18, 379, 28])), { of: 6, failed: 0, medianMs: 28, highestMs: 379 })
  assert.deepEqual(timeStarts(made([30, 10, 20])), { of: 3, failed: 0, medianMs: 20, highestMs: 30 }, 'an odd number')
  assert.deepEqual(timeStarts(made([10, 'failed', 20.4, 'throws'])), { of: 4, failed: 2, medianMs: 15, highestMs: 20 })
  assert.deepEqual(timeStarts(made(['failed', 'throws'])), { of: 2, failed: 2, medianMs: null, highestMs: null })
  let started = 0
  timeStarts({ start: () => { started += 1; return true } })
  assert.equal(started, 12)
  assert.deepEqual(timeStarts(made(Array(12).fill(20))), { of: 12, failed: 0, medianMs: 20, highestMs: 20 }, 'none failed')
  // For real, on this PC. A busy PC may fail a start, and this measure never refuses a go-live, so one that works is enough (each has 5
  // seconds). None at all means that the program is wrong. Mutant: the real start never works.
  const real = timeStarts()
  assert.ok(real.of === 12 && Number.isInteger(real.failed) && real.failed >= 0 && real.failed < 12, JSON.stringify(real))
  assert.ok(real.medianMs >= 0 && real.highestMs >= real.medianMs, JSON.stringify(real))
})

// Mutants: 1.5 times or more is slow, another normal time, the level from elsewhere, the first main run line, the last pc speed line, a
// field left out where the line is missing.
test('the log says the starts, the CPU level and the main run\'s time, slow only over 1.5 times the normal 6 minutes; the landing line gets them back, and null where a line is missing', () => {
  assert.deepEqual([{ HEAVY_RUN_PRIORITY: 'BelowNormal' }, { HEAVY_RUN_PRIORITY: 'Idle' }, {}].map(levelOf), ['full', 'low', null])
  assert.deepEqual([NORMAL_MIN, SLOW_TIMES], [6, 1.5])
  const MIN = 60_000
  assert.deepEqual([5.72 * MIN, 9 * MIN, 9 * MIN + 1].map(mainRunLine), ['main run: 5.7 min awake', 'main run: 9.0 min awake', 'main run: 9.0 min awake, slow: over 9 min (1.5 times the normal 6)'])
  const starts = { of: 12, failed: 1, medianMs: 22, highestMs: 274 }
  assert.equal(startsLine(starts, 'full'), 'pc speed: 12 program starts, median 22 ms, highest 274 ms, 1 failed; CPU level full')
  const log = (...lines) => lines.join('\r\n')
  // A test may quote such lines between the two real ones.
  const whole = log('gate: npm test -- --gate', startsLine(starts, 'low'), startsLine({ ...starts, medianMs: 1 }, 'full'), mainRunLine(MIN), 'ℹ fail 0', mainRunLine(10 * MIN), '')
  assert.deepEqual(checkOf(whole), { starts, level: 'low', mainMin: 10, slow: true, limit: null })
  assert.deepEqual(checkOf(`\u001b[2m${startsLine(starts, null)}\u001b[0m\n${mainRunLine(5 * MIN)}\n`), { starts, level: null, mainMin: 5, slow: false, limit: null })
  const none = { of: 12, failed: 12, medianMs: null, highestMs: null }
  assert.equal(startsLine(none, 'full'), 'pc speed: 12 program starts, none worked, 12 failed; CPU level full')
  assert.deepEqual(checkOf(startsLine(none, 'full')), { starts: none, level: 'full', mainMin: null, slow: null, limit: null }, 'a run that was stopped has no time')
  assert.deepEqual(checkOf('  main run: 5.0 min awake\nthe pc speed: 12 program starts\n'), { starts: null, level: null, mainMin: null, slow: null, limit: null }, 'an older log, or no such line')
})

test('tools/landing.mjs check-of reads them from a gate log, also one that is not there; land.ps1 asks it right after the main run and before any rerun, and never refuses on it', () => {
  const dir = mkdtempSync(join(os.tmpdir(), 'pc-speed-'))
  try {
    const file = join(dir, 'gate.log')
    writeFileSync(file, `${startsLine({ of: 12, failed: 0, medianMs: 20, highestMs: 31 }, 'full')}\r\n${mainRunLine(360_000)}\r\n`)
    const ask = path => spawnSync(process.execPath, [fileURLToPath(new URL('../tools/landing.mjs', import.meta.url)), 'check-of', '--file', path], { encoding: 'utf8', windowsHide: true })
    assert.deepEqual(JSON.parse(ask(file).stdout), { starts: { of: 12, failed: 0, medianMs: 20, highestMs: 31 }, level: 'full', mainMin: 6, slow: false, limit: null })
    const missing = ask(join(dir, 'none.log'))
    assert.deepEqual([missing.status, JSON.parse(missing.stdout)], [0, { starts: null, level: null, mainMin: null, slow: null, limit: null }])
    const land = readFileSync(new URL('../tools/land.ps1', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
    const part = land.slice(land.indexOf("$code = Invoke-GateCommand $gateBoardCommand"), land.indexOf("Invoke-Landing @('gate-check', '--kind', 'board', '--file', $script:gateLog"))
    assert.match(part, /\$measured = Invoke-Landing @\('check-of', '--file', \$script:gateLog\)\n/)
    assert.doesNotMatch(part, /Refuse/)
    assert.match(land, /\n {6}check = \$script:check\n {4}\}\n/, 'in the landing line')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
