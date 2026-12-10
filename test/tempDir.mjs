// B406: a temporary folder for one test, taken away after it with retries: on Windows a virus scanner or the
// search indexer may hold a file for a moment, and a clean-up without retries then fails a test that passed.

// F142 (2026-12-07): helpers that made a folder per test and never removed it left 74k folders in Temp; testDir() is the one for a
// helper without the test's `t`, and test/tempLeaks.test.mjs keeps new ones out. KEEP_TEST_TEMP=1 keeps every folder for reading.

import { rmSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after } from 'node:test'

/** True when the person asked to keep the tests' folders (KEEP_TEST_TEMP=1), to read what a failed test left. */
const keepTemp = () => process.env.KEEP_TEST_TEMP === '1'

/** The clean-up of a test's folder: tries again while Windows holds a file in it. */
export const removeDir = dir => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })

/** A new folder under the system's temporary folder, removed (with retries) when the test `t` ends. */
export async function tempDir(t, prefix = 'board-test-') {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  t.after(() => keepTemp() ? undefined : removeDir(dir))
  return dir
}

/**
 * F142: a new folder for a helper that has no test's `t` (a store helper such as `fresh()`). node:test's after(), called while a
 * test runs, belongs to that test and runs when it ends, also when it fails; called outside a test, it belongs to the file. A
 * folder Windows still holds after the retries is left behind, never a failed test.
 * Never call it in before/beforeEach: the folder belongs to that hook and goes as soon as the hook ends. There, call tempDir(t)
 * inside the test, or make one folder at the top of the file and remove it in a file-level after (test/tempLeaks.test.mjs pins it).
 */
export async function testDir(prefix) {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  made.add(dir)
  backstop()
  after(() => keepTemp() ? undefined : removeDir(dir).then(() => { made.delete(dir) }, () => {}))
  return dir
}

/**
 * B1833 (F142 review): the folders testDir made that no after() has removed yet. A folder made where no test owns the chain (a helper
 * run outside a test, a hook that never ran) was never removed and nothing said so: the process's exit removes what is left, unless
 * KEEP_TEST_TEMP=1. A process-level exit hook, not a top-level after(): actionsTable imports this file inside a test.
 */
const made = new Set()
let hooked = false
function backstop() {
  if (hooked) return
  hooked = true
  process.once('exit', () => {
    if (keepTemp()) return
    for (const dir of made) {
      try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) } catch { /* held by a scanner: left, as after() leaves it */ }
    }
  })
}
