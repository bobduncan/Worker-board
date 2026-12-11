// B1767 (chat 1's condition, point 3): a caller of the board's state read (folders.mjs `cached`, server.mjs `readState`) waits for at most
// one whole read begun after it arrived, also when a write lands during that read: the read's answer goes to every caller that waited for
// it, kept or not. A read under way that a write made stale before the caller came is waited out first, then one read begun after it. On
// 2026-12-05 Main's pause-state waited 18.1 s for such a stale read's end and one build under the post-wake load; "rebuilds 2" in its trace
// counted the builds others began during its action too (B1631's measure, kept; the trace's `stateBuilds` counts those before its context).

import assert from 'node:assert/strict'
import test from 'node:test'

import { cached } from '../src/folders.mjs'

/** A read whose every call waits until `finish()`: `begun` counts the reads begun. */
function reads() {
  let begun = 0
  const pending = []
  const read = () => new Promise(resolve => {
    begun += 1
    const id = begun
    pending.push(() => resolve(`read ${id}`))
  })
  const finish = async () => {
    pending.shift()()
    for (let i = 0; i < 20; i += 1) await Promise.resolve()
  }
  return { read, finish, begun: () => begun }
}

test('a write during the caller\'s own read never makes it wait for a second one', async () => {
  const { read, finish, begun } = reads()
  const state = cached(read, 2000, () => 0)
  state.reset()
  let got = null
  void state().then(answer => { got = answer })
  assert.equal(begun(), 1)
  state.reset() // a write during its read
  await finish()
  assert.equal(got, 'read 1', 'the read it waited for answers it')
  assert.equal(begun(), 1, 'no second read for it')
})

test('a stale read under way when the caller came is waited out, then one read begun after it, also with a write during that one', async () => {
  const { read, finish, begun } = reads()
  let clock = 0
  const state = cached(read, 2000, () => clock)
  void state() // read 1 begins
  state.reset() // a write: read 1 is stale
  clock = 10
  let got = null
  void state().then(answer => { got = answer })
  await finish() // read 1 ends; the caller's read 2 begins
  assert.equal(begun(), 2)
  state.reset() // a write during read 2
  await finish()
  assert.equal(got, 'read 2')
  assert.equal(begun(), 2, 'one read begun after it came')
})
