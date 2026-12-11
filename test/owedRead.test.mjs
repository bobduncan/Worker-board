// B1864: the owed read of a board process without the loops (src/owedRead.mjs): only owed files, only while another holds the loops,
// and a result applied only while both still hold after its read (chat 1's review: a gain may land meanwhile). Made-up files only.
import assert from 'node:assert/strict'
import test from 'node:test'

import { readOwed } from '../src/owedRead.mjs'

/** A board's owed list and what was applied, with a gate that another process holds until `gained()`. */
function board(owed) {
  const files = new Map(owed.map(file => [file, 'EBUSY']))
  const applied = []
  const owes = []
  let other = true
  return {
    files, applied, owes,
    gained: () => { other = false },
    ports: { isOwed: file => files.has(file), mayApply: () => other, owe: (file, code) => { owes.push([file, code]); if (code === null) files.delete(file); else files.set(file, code) } },
    reads: (results) => Object.entries(results).map(([file, result]) => ({ file, read: typeof result === 'function' ? result : async () => result, apply: value => applied.push([file, value]) })),
  }
}

test('B1864: only owed files are read, a value ends the owe and is applied, a code (or a throw) stays owed with it', async () => {
  const b = board(['rounds.json', 'wakes.json', 'clicks.jsonl'])
  const read = []
  const done = await readOwed({ ...b.ports, reads: b.reads({
    'rounds.json': async () => { read.push('rounds'); return { value: { morning: 1 } } },
    'ideas.json': async () => { read.push('ideas'); return { value: 'not owed' } },
    'wakes.json': async () => { read.push('wakes'); return { code: 'torn' } },
    'clicks.jsonl': async () => { read.push('clicks'); throw Object.assign(new Error('held'), { code: 'EBUSY' }) },
  }) })
  assert.deepEqual(read, ['rounds', 'wakes', 'clicks'], 'a file not owed is not read')
  assert.deepEqual(done, ['rounds.json'])
  assert.deepEqual(b.applied, [['rounds.json', { morning: 1 }]])
  assert.deepEqual([...b.files], [['wakes.json', 'torn'], ['clicks.jsonl', 'EBUSY']])
})

test('B1864: nothing is read while no other process holds the loops (this board holds them, or its gate is checking)', async () => {
  const b = board(['rounds.json'])
  b.gained()
  let reads = 0
  await readOwed({ ...b.ports, reads: b.reads({ 'rounds.json': async () => { reads += 1; return { value: 1 } } }) })
  assert.equal(reads, 0)
  assert.deepEqual(b.owes, [])
})

test('B1864: a gain that lands while a read waits: its result is dropped, a late error owes nothing and a late value replaces nothing', async () => {
  for (const late of [{ code: 'EBUSY' }, { value: 'old' }]) {
    // The gain took the loops and read the file itself (no longer owed), or took them and still owes it: either way the read is dropped.
    for (const gainRead of [true, false]) {
      const b = board(['wakes.json', 'rounds.json'])
      const reads = b.reads({
        'wakes.json': async () => {
          b.gained()
          if (gainRead) b.files.delete('wakes.json')
          return late
        },
        'rounds.json': async () => ({ value: 'next' }),
      })
      const done = await readOwed({ ...b.ports, reads })
      const what = `${JSON.stringify(late)}, the gain ${gainRead ? 'read it' : 'still owes it'}`
      assert.deepEqual(b.owes, [], what)
      assert.deepEqual(b.applied, [], what)
      assert.deepEqual(done, [], what)
      assert.equal(b.files.has('wakes.json'), !gainRead, what)
    }
  }
  // Another process still holds the loops but this file was read meanwhile (the look before): dropped too.
  const b = board(['wakes.json'])
  await readOwed({ ...b.ports, reads: b.reads({ 'wakes.json': async () => { b.files.delete('wakes.json'); return { code: 'EBUSY' } } }) })
  assert.deepEqual([b.owes, [...b.files]], [[], []], 'a late error never owes a file read meanwhile')
})
