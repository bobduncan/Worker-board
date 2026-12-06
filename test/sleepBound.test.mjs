// The sleep pool's list (src/sleepPool.mjs SLEEP_LIST, written by tools/sleepBound.mjs measure), in the guard set: every listed file is
// there, every entry is whole and was measured at or under MOST_THREADS, and the list holds at most MOST_LISTED files. A list that fails
// this would put no file in the sleep pool (sleepPlan reads the same check), so a go-live would be slower without saying why: the guard says.
import '../src/gitEnv.mjs' // first (F125)
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { MOST_LISTED, SLEEP_LIST, sleepListOf } from '../src/sleepPool.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

test('the sleep pool\'s list: whole entries, each measured sleep-bound, at most 40 files, every one there', () => {
  const list = sleepListOf(readFileSync(join(ROOT, SLEEP_LIST), 'utf8'))
  assert.equal(list.why, undefined, list.why)
  assert.ok(list.entries.length <= MOST_LISTED)
  for (const one of list.entries) assert.ok(existsSync(join(ROOT, one.file)), `${one.file} is listed in ${SLEEP_LIST} but is gone`)
})
