// F167 (chat 1, 2026-12-12): the limit loop's two env seams for test copies of the board. limits.mjs SETTLE_MS (a minute) and
// hands.mjs USAGE_AGAIN_MS (2 minutes) take WORKER_BOARD_LIMIT_SETTLE_MS and WORKER_BOARD_USAGE_AGAIN_MS only when the value is a
// finite number of ms over 0; unset, 0, negative, text, empty and Infinity keep the default. Each set of values is read once at
// load, in a fresh node process, and compared as TEXT (String of each), never through JSON: JSON writes Infinity and NaN as null and
// would hide a seam that took them. hands.mjs USAGE_SETTLE_MS is exactly SETTLE_MS (one rule, one place).

import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { dirname, join } from 'node:path'
import { describe, it as test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const LIMITS = pathToFileURL(join(ROOT, 'src', 'limits.mjs')).href
const HANDS = pathToFileURL(join(ROOT, 'src', 'hands.mjs')).href
const READ = `const l = await import(${JSON.stringify(LIMITS)}); const h = await import(${JSON.stringify(HANDS)});
process.stdout.write([String(l.SETTLE_MS), String(h.USAGE_AGAIN_MS), String(h.USAGE_SETTLE_MS), String(h.USAGE_SETTLE_MS === l.SETTLE_MS)].join(' '))`

/** The three values and whether USAGE_SETTLE_MS is SETTLE_MS, as text, in a fresh process with `settle` and `again` as the env (null: unset). */
const valuesWith = (settle, again) => new Promise((done, fail) => {
  const env = { ...process.env }
  delete env.WORKER_BOARD_LIMIT_SETTLE_MS
  delete env.WORKER_BOARD_USAGE_AGAIN_MS
  if (settle !== null) env.WORKER_BOARD_LIMIT_SETTLE_MS = settle
  if (again !== null) env.WORKER_BOARD_USAGE_AGAIN_MS = again
  execFile(process.execPath, ['--input-type=module', '-e', READ], { env, windowsHide: true }, (error, stdout, stderr) => (error ? fail(new Error(`${error.message}\n${stderr}`)) : done(stdout.trim())))
})

const DEFAULTS = '60000 120000 60000 true'

describe('F167: the limit loop seams keep the live board on its defaults', { concurrency: true }, () => {
  test('unset: SETTLE_MS 60000, USAGE_AGAIN_MS 120000, USAGE_SETTLE_MS 60000 and the same constant', async () => {
    assert.equal(await valuesWith(null, null), DEFAULTS)
  })

  for (const unfit of ['0', '-5', 'abc', 'Infinity', '-Infinity', '', 'NaN']) {
    test(`${JSON.stringify(unfit)} in both env names leaves every default`, async () => {
      assert.equal(await valuesWith(unfit, unfit), DEFAULTS)
    })
  }

  test('a finite time over 0 is taken: SETTLE_MS (and USAGE_SETTLE_MS with it) and USAGE_AGAIN_MS each from its own name', async () => {
    assert.equal(await valuesWith('6000', '15000'), '6000 15000 6000 true')
    assert.equal(await valuesWith('6000', null), '6000 120000 6000 true')
    assert.equal(await valuesWith(null, '15000'), '60000 15000 60000 true')
  })
})
