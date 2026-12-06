// Part B's last check, 7: the driver (goliveDrive.mjs) on fixed seeds: the real runner on made-up git repositories, random orders of
// events, looks 30 s apart on its own clock, no real waiting. Each seed is one test, so a red one names its seed and its problems.
// The long proof (300 seeds and longer orders) runs through the queue with tools/golive-drive.mjs; this file keeps it to about 20 s.
import '../../src/gitEnv.mjs' // first (F125)
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after, before, describe } from 'node:test'

import { readFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { driveSeed, makeTemplate, readOrNull, stateProblem } from './goliveDrive.mjs'

/**
 * The seeds: fixed, so a red run is the same run again. Each seed is its own folder, so they run at once. The 'settled' ones end every
 * landing with its line, so a fix pushed while a head lands and a stall (faults 3 and 4 of the last check) are never masked by a lost landing.
 */
// Chosen by what they find on 7e4d78a4 (the head of chat 1's last check) at these 10 events: seed 41 (full) finds faults 1 and 2 (a landing
// never settled; no head to land.ps1, the local branch moved under the builder's folder), seed 58 (settled) fault 3 (a fix pushed while the
// head landed, lost). Faults 4 and 5 have their own tests, red there; the long runs (tools/golive-drive.mjs) find 4 too (seeds 34 settled,
// 58 full with fault 1 corrected) and 5 (seeds 3 and 41 at 12 events).
export const SEEDS = [[41, 'all'], [58, 'settled']]
let root = null
let template = null
before(async () => {
  root = await mkdtemp(join(tmpdir(), 'golive-drive-'))
  template = await makeTemplate(root)
})
after(async () => { if (root !== null) await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {}) })

describe('the driver, at once', { concurrency: true }, () => {
  for (const [seed, profile] of SEEDS) {
    test(`seed ${seed} (${profile}): only approved heads start, nothing is lost, every approved item lands, the builder's folder is never touched`, { timeout: 180_000 }, async () => {
      const { problems, counts, log, looks } = await driveSeed(seed, { template, root, events: 10, quietLooks: 60, profile })
      // (Whether every approved item started is one of the driver's own checks: a seed that records no covering go starts nothing, rightly.)
      assert.deepEqual(problems, [], `seed ${seed} (${looks} looks, ${JSON.stringify(counts)}):\n${log.slice(-60).join('\n')}`)
    })
  }
})

// The driver's own reads (chat 1, 2026-12-06, after seed 8): a failed or timed-out git read is no answer, never a value.
test('the driver: a failed git read is tried again, and after its tries answers null, never the empty text it got', async () => {
  const answers = [{ code: 1, out: '' }, { code: 1, out: '' }, { code: 0, out: 'refs/heads/b1 abc' }]
  let calls = 0
  assert.equal(await readOrNull(async () => answers[calls++]), 'refs/heads/b1 abc')
  assert.equal(calls, 3)
  calls = 0
  assert.equal(await readOrNull(async () => { calls += 1; return { code: 1, out: '' } }), null)
  assert.equal(calls, 3, 'three tries, then no answer')
  assert.equal(await readOrNull(async () => ({ code: 0, out: '' })), '', 'an empty read that worked is a value')
})

test("the driver: a read with no answer is flagged as unreadable, never as a move; the same state is no problem; a real change is the caller's kind", () => {
  const moved = (was, now) => ({ kind: 'fault2-local-branch-moved', why: `${was} -> ${now}` })
  const before = stateProblem("the board's local branches", null, 'refs/heads/b1 abc', moved)
  assert.equal(before?.kind, 'driver-unreadable')
  assert.match(before.why, /before the look/)
  assert.equal(stateProblem("the board's local branches", 'refs/heads/b1 abc', null, moved)?.kind, 'driver-unreadable')
  assert.equal(stateProblem("the board's local branches", 'refs/heads/b1 abc', 'refs/heads/b1 abc', moved), null)
  assert.equal(stateProblem("the board's local branches", '', 'refs/heads/b1 abc', moved)?.kind, 'fault2-local-branch-moved')
})

test('the driver: both look checks read through readOrNull and compare through stateProblem', async () => {
  const source = await readFile(join(dirname(fileURLToPath(import.meta.url)), 'goliveDrive.mjs'), 'utf8')
  assert.match(source, /const folderState = async \(\) => \{ const out = await readOrNull\(/)
  assert.match(source, /const boardRefs = \(\) => readOrNull\(/)
  assert.match(source, /stateProblem\("the builder's folder", folderBefore, await folderState\(\)/)
  assert.match(source, /stateProblem\("the board's local branches", refsBefore, await boardRefs\(\)/)
  assert.doesNotMatch(source, /if \((folderNow|refsNow) !== /)
})
