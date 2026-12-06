// S6 (PC plan; chat 1's review, 2026-12-06): one table of a heavy run's priority words (src/fencePriority.mjs). The queue gives the word
// (tools/one-at-a-time.mjs FENCE_PRIORITY, as HEAVY_RUN_PRIORITY); the WMI keeper start (src/keeperStart.mjs) and the test runner
// (tools/test.mjs) read it from the table. A word the queue gives that the table lacks would silently unfence both.
import '../src/gitEnv.mjs' // first (F125)
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import os from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { FENCE_PRIORITIES, fencePriority } from '../src/fencePriority.mjs'
import { FENCE_PRIORITY } from '../tools/one-at-a-time.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

test('S6: every priority word the queue gives a fence is in the one table', () => {
  const words = Object.values(FENCE_PRIORITY)
  assert.ok(words.length >= 2, 'Full and Low')
  for (const word of words) assert.notEqual(fencePriority(word), null, `${word} (one-at-a-time FENCE_PRIORITY) is missing in src/fencePriority.mjs`)
})

test('S6: the table\'s values are Windows\' priority classes and node\'s numbers of the same word; any other word is none', () => {
  // IDLE_PRIORITY_CLASS 0x40, BELOW_NORMAL_PRIORITY_CLASS 0x4000 (Win32_ProcessStartup.PriorityClass).
  assert.deepEqual(FENCE_PRIORITIES, {
    BelowNormal: { win32Class: 0x4000, nice: os.constants.priority.PRIORITY_BELOW_NORMAL },
    Idle: { win32Class: 0x40, nice: os.constants.priority.PRIORITY_LOW },
  })
  for (const word of ['Normal', 'idle', '', 'constructor', 'toString', '__proto__', undefined, null, 4]) assert.equal(fencePriority(word), null, String(word))
})

test('S6: the keeper start and the test runner read the words from the table alone', () => {
  for (const file of [join('src', 'keeperStart.mjs'), join('tools', 'test.mjs')]) {
    const code = readFileSync(join(ROOT, file), 'utf8')
    assert.match(code, /import \{ fencePriority \} from '(?:\.\/|\.\.\/src\/)fencePriority\.mjs'/, file)
    assert.doesNotMatch(code, /\b16384\b|PriorityClass = \[uint32\]64\b|PRIORITY_LOW\s*\}\)/, `${file} keeps no table of its own`)
  }
})
