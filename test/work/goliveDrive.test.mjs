// Part B's last check, 7: the driver (goliveDrive.mjs) on fixed seeds: the real runner on made-up git repositories, random orders of
// events, looks 30 s apart on its own clock, no real waiting. Each seed is one test, so a red one names its seed and its problems.
// The long proof (300 seeds and longer orders) runs through the queue with tools/golive-drive.mjs; this file keeps it to about 20 s.
import '../../src/gitEnv.mjs' // first (F125)
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after, before, describe } from 'node:test'

import { driveSeed, makeTemplate } from './goliveDrive.mjs'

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
