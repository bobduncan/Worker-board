// B1920: the rules the game's copy of the queue had that the board's lacked, now in the one file (the game holds a byte copy of it).
import '../src/gitEnv.mjs' // first (F125)
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after } from 'node:test'
import { fileURLToPath } from 'node:url'
import { FENCE_ENV } from '../tools/one-at-a-time.mjs'

const HELPER = fileURLToPath(new URL('../tools/one-at-a-time.mjs', import.meta.url))
const scratch = mkdtempSync(join(tmpdir(), 'heavy-game-rules-'))
after(() => rmSync(scratch, { recursive: true, force: true }))

let counter = 0
/** Runs `node -e <script>` under the helper with a lock of its own and `extra` in its environment; the command's stdout and the exit code. */
function runWith(script, extra = {}) {
  const folder = join(scratch, `lock-${++counter}`)
  mkdirSync(folder)
  const { HEAVY_RUN_HELD: _h, HEAVY_RUN_FIRST: _f, HEAVY_RUN_PRIORITY: _p, HEAVY_RUN_MASK: _m, HEAVY_RUN_CORES: _c, HEAVY_RUN_MAX_MS: _x, ...plain } = process.env
  const got = spawnSync(process.execPath, [HELPER, 'b1920-env', '--', process.execPath, '-e', script], {
    env: { ...plain, HEAVY_RUN_LOCK: join(folder, 'heavy.lock'), HEAVY_RUN_POLL_MS: '50', HEAVY_RUN_SLOTS: '1', ...extra },
    encoding: 'utf8', timeout: 60_000, windowsHide: true,
  })
  return { code: got.status, out: got.stdout ?? '', err: got.stderr ?? '' }
}

const SAYS = "process.stdout.write(JSON.stringify([process.env.HEAVY_RUN_MASK, process.env.HEAVY_RUN_CORES, process.env.HEAVY_RUN_PRIORITY]))"
const FENCE = { HEAVY_RUN_MASK: '0xF0', HEAVY_RUN_CORES: '4', HEAVY_RUN_PRIORITY: 'Idle' }

test('B1920 (S5 fix of 2026-11-27): the words that name a fence are these three', () => {
  assert.deepEqual([...FENCE_ENV], ['HEAVY_RUN_MASK', 'HEAVY_RUN_CORES', 'HEAVY_RUN_PRIORITY'])
})

test('B1920: a run of its own never passes on a fence it did not set (no mode file: unfenced)', () => {
  const got = runWith(SAYS, FENCE)
  assert.equal(got.code, 0, got.err)
  assert.ok(got.out.includes('[null,null,null]'), `the command saw ${got.out}`)
})

test('B1920: a run under another (HEAVY_RUN_HELD) keeps the fence it was born with', () => {
  const got = runWith(SAYS, { ...FENCE, HEAVY_RUN_HELD: '1' })
  assert.equal(got.code, 0, got.err)
  assert.ok(got.out.includes('["0xF0","4","Idle"]'), `the command saw ${got.out}`)
})
