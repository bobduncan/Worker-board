// startBoard's leftovers (2026-12-10): a TEMP of its own for every process a test file starts, in one folder of the file, removed
// when the file ends. A powershell.exe ended while it starts (a board's or start-board.mjs's listing, when a case ends its board,
// job or script) leaves its execution-policy probe pair (__PSScriptPolicyTest_<random>.ps1 and .psm1) in its TEMP: the gate counted
// it as the file's leftover. Each start's sub-folder is named after it, so a kept run (KEEP_TEST_TEMP=1) says which start left it.
// Its own module: test/boardStarts.mjs follows a start helper's env through an imported call, not through one of the file's own.
// Import it at the top of a test file only: the folder and its file-level clean-up are made on import, outside any test.

import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after } from 'node:test'

const CHILDREN = mkdtempSync(join(tmpdir(), 'children-'))
after(() => (process.env.KEEP_TEST_TEMP === '1' ? undefined : rmSync(CHILDREN, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })))
const NOT_NAME = /[^A-Za-z0-9.-]+/g
let started = 0

/** A new sub-folder for one start's TEMP, TMP and TMPDIR, numbered and named after the start (`label`). */
export function childTemp(label) {
  const dir = join(CHILDREN, `${String(++started).padStart(3, '0')}-${String(label).replace(NOT_NAME, '-').slice(0, 40)}`)
  mkdirSync(dir, { recursive: true })
  return dir
}
