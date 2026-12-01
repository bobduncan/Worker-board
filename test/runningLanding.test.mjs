// B1662 (chat 1's F108, 2026-11-30): which branch a go-live runs for now when its lock cannot be used. land.ps1's guard stage writes
// the guard tests' output to "<gate log>.guards.log"; that name fits the gate logs' pattern and no landings line names it, so a finished
// go-live counted as running for 90 minutes (live, 2026-11-30 20:58: "b1629-owed-check-stays.log.guards"), and as the newest file it
// could hide a real go-live. Made-up data folders; the live case's names and times.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after } from 'node:test'

import { GUARD_LOG_SUFFIX, RUNNING_LOG_MS, STALE_LOCK_MS, isGuardLog, runningLanding } from '../src/landing.mjs'

const scratch = mkdtempSync(join(tmpdir(), 'running-landing-'))
after(() => rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))
const MIN = 60_000
const at = (h, m) => new Date(2026, 10, 30, h, m).getTime()
const LIVE = '20261130-204012-b1629-owed-check-stays.log'
let counter = 0

/** A data folder with `files` in landings/ (name → modified time), `landed` the gate logs a landings line names, `lock` the lock's text (or 'dir': unreadable). */
function folder({ files = {}, landed = [], lock = null }) {
  const dir = join(scratch, `data-${++counter}`)
  mkdirSync(join(dir, 'landings'), { recursive: true })
  for (const [name, when] of Object.entries(files)) {
    const file = join(dir, 'landings', name)
    writeFileSync(file, 'output\n')
    utimesSync(file, new Date(when), new Date(when))
  }
  if (landed.length > 0) writeFileSync(join(dir, 'landings.jsonl'), landed.map(name => JSON.stringify({ at: new Date(at(20, 55)).toISOString(), by: 'Worker 1', branch: 'x', result: 'landed', gateLog: `C:\\board\\data\\landings\\${name}` })).join('\n') + '\n')
  if (lock === 'dir') mkdirSync(join(dir, 'landing.lock'))
  else if (lock !== null) writeFileSync(join(dir, 'landing.lock'), lock)
  return dir
}
/** The lock shapes that cannot be used: none, torn, stale, unreadable (a folder in its place). */
const LOCKS = {
  none: null,
  torn: '{"by":"Worker 1","bra',
  stale: JSON.stringify({ by: 'Worker 1', branch: 'stale-branch', at: new Date(at(20, 58) - STALE_LOCK_MS - MIN).toISOString(), pid: 1 }),
  unreadable: 'dir',
}

test('the guard log\'s name: the one land.ps1 writes beside a gate log, and nothing else', () => {
  assert.equal(GUARD_LOG_SUFFIX, '.guards.log')
  assert.equal(isGuardLog(`${LIVE}${GUARD_LOG_SUFFIX}`), true)
  assert.equal(isGuardLog(LIVE), false)
  assert.equal(isGuardLog('20261130-204012-fix.log.log'), false, 'a branch "fix.log": its gate log')
  assert.equal(isGuardLog('20261130-204012-guards.log'), false, 'a branch "guards"')
  assert.equal(isGuardLog(`${LIVE}.daily`), false)
})

test('the live case of 2026-11-30 20:58: no lock, B1629\'s go-live ended at 20:55 with its landings line: none runs (was "b1629-owed-check-stays.log.guards")', () => {
  const dir = folder({ files: { [LIVE]: at(20, 55), [`${LIVE}.guards.log`]: at(20, 41) }, landed: [LIVE] })
  assert.equal(runningLanding({ dir, now: at(20, 58) }), null)
  // Its guard log written last (the newest file) is no go-live either.
  const newer = folder({ files: { [LIVE]: at(20, 50), [`${LIVE}.guards.log`]: at(20, 55) }, landed: [LIVE] })
  assert.equal(runningLanding({ dir: newer, now: at(20, 58) }), null)
})

for (const [kind, lock] of Object.entries(LOCKS)) {
  test(`lock ${kind}: a finished go-live with or without its guard log, and with its .daily file, is none; a real gate log is found beside a newer guard log, its own or another's`, () => {
    const now = at(20, 58)
    // Finished: with its guard log, without it, with one-check's ".daily" file.
    assert.equal(runningLanding({ dir: folder({ files: { [LIVE]: at(20, 55), [`${LIVE}.guards.log`]: at(20, 56) }, landed: [LIVE], lock }), now }), null)
    assert.equal(runningLanding({ dir: folder({ files: { [LIVE]: at(20, 55) }, landed: [LIVE], lock }), now }), null)
    assert.equal(runningLanding({ dir: folder({ files: { [LIVE]: at(20, 55), [`${LIVE}.daily`]: at(20, 57) }, landed: [LIVE], lock }), now }), null)
    // Running, its own guard log the newer (the gate has written nothing since the guard stage).
    const running = '20261130-205000-b1700-real.log'
    assert.equal(runningLanding({ dir: folder({ files: { [running]: at(20, 51), [`${running}.guards.log`]: at(20, 52) }, lock }), now }), 'b1700-real')
    // Running, another (finished) go-live's guard log the newer one.
    assert.equal(runningLanding({ dir: folder({ files: { [running]: at(20, 51), [LIVE]: at(20, 52), [`${LIVE}.guards.log`]: at(20, 57) }, landed: [LIVE], lock }), now }), 'b1700-real')
    // Two gate logs without a line: the newest wins, a guard log never.
    const older = '20261130-201000-b1690-older.log'
    assert.equal(runningLanding({ dir: folder({ files: { [older]: at(20, 40), [running]: at(20, 51), [`${older}.guards.log`]: at(20, 57) }, lock }), now }), 'b1700-real')
    // A branch with a dot, and "fix.log" (gate log "<stamp>-fix.log.log"), each beside a newer guard log.
    const dotted = '20261130-205000-v1.2-hotfix.log'
    assert.equal(runningLanding({ dir: folder({ files: { [dotted]: at(20, 51), [`${dotted}.guards.log`]: at(20, 52) }, lock }), now }), 'v1.2-hotfix')
    const fixLog = '20261130-205000-fix.log.log'
    assert.equal(runningLanding({ dir: folder({ files: { [fixLog]: at(20, 51), [`${fixLog}.guards.log`]: at(20, 52) }, lock }), now }), 'fix.log')
    // A guard log alone, its gate log cut long ago (older than 90 minutes): no go-live.
    const cut = '20261130-180000-b1600-cut.log'
    assert.equal(runningLanding({ dir: folder({ files: { [cut]: now - RUNNING_LOG_MS - MIN, [`${cut}.guards.log`]: at(20, 57) }, lock }), now }), null)
    // As today: a gate log older than 90 minutes is none; a branch with a slash is found as its log names it.
    assert.equal(runningLanding({ dir: folder({ files: { [running]: now - RUNNING_LOG_MS - MIN }, lock }), now }), null)
    assert.equal(runningLanding({ dir: folder({ files: { '20261130-205000-qa-b866-x.log': at(20, 51) }, lock }), now }), 'qa-b866-x')
  })
}

test('a usable lock\'s branch comes first, beside any log', () => {
  const lock = JSON.stringify({ by: 'Worker 1', branch: 'locked-branch', at: new Date(at(20, 57)).toISOString(), pid: 1 })
  const dir = folder({ files: { '20261130-205000-b1700-real.log': at(20, 51), [`${LIVE}.guards.log`]: at(20, 57) }, lock })
  assert.equal(runningLanding({ dir, now: at(20, 58) }), 'locked-branch')
})
