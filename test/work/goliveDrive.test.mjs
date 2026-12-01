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

/** The seeds: fixed, so a red run is the same run again. Each seed is its own folder, so they run at once. */
export const SEEDS = [3, 16, 32, 44]
let root = null
let template = null
before(async () => {
  root = await mkdtemp(join(tmpdir(), 'golive-drive-'))
  template = await makeTemplate(root)
})
after(async () => { if (root !== null) await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {}) })

describe('the driver, at once', { concurrency: true }, () => {
  for (const seed of SEEDS) {
    test(`seed ${seed}: only approved heads start, nothing is lost, every approved item lands, the builder's folder is never touched`, { timeout: 180_000 }, async () => {
      const { problems, counts, log, looks } = await driveSeed(seed, { template, root, events: 10, quietLooks: 60 })
      assert.deepEqual(problems, [], `seed ${seed} (${looks} looks, ${JSON.stringify(counts)}):\n${log.slice(-60).join('\n')}`)
      assert.ok(counts.started >= 1, `seed ${seed}: at least one start in ${looks} looks: ${JSON.stringify(counts)}`)
    })
  }
})
