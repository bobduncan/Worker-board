// First-check-pass (2026-12-06): the rules the result checks failed on stand in the role texts, each in one place. A look under its
// target asks the person before any merge or report (B1664/B1765), with "veto" defined there; at the target it merges, so there is
// no band above it (chat 1's review, 1). A changed point waits for Main's note (B1653, B1786, B1718). A fix ticks its target line, and
// the partner keeps it when it refines a fix. Mutants: each sentence removed or put back to its older form.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const plain = file => readFileSync(join(ROOT, 'roles', file), 'utf8').replace(/\s+/g, ' ')

test('worker.md: the look rule (veto defined, ask under the target, merge at it), the moved point\'s note, and the fix\'s target line', () => {
  const worker = plain('worker.md')
  assert.match(worker, /A look step: a veto \(a judge's answer that the step's own points call a fail\) is a fail, whatever the middle score; a middle score under the target goes to the person as a look ask \("keep it at N, or try again\?"\) before any merge or report, and nothing merges under the target without that answer\. At the target it merges\./)
  assert.doesNotMatch(worker, /within the judges' spread/, 'no band above the target')
  assert.match(worker, /Only when it cannot pass in this step \(a look under its target: the look rule below\), report again/)
  assert.match(worker, /with `Changes point:` \/ `Now:` lines \(B1682\) and report only after it is filed; the check follows the note, not your words\./)
  assert.match(worker, /a fix: every fail text, every `Makes pass` line and its `Target N:` line\)/)
  assert.match(worker, /its check ticks every fail text, every Makes pass line and its `Target N:` line/)
  // One place: "veto" is defined once.
  assert.equal(worker.split('a veto (a judge').length, 2)
})

test('partner.md: a fix the partner refines keeps the board\'s target line', () => {
  assert.match(plain('partner.md'), /with the what that starts with "Tried before:"\); a fix you refine keeps the board's `Target N:` line in its what\./)
})
