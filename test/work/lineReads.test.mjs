// P3 (chat 1's core review of the combo, 2026-11-30, findings 5 and 7): the go-live runner's reads of the pause file and a step's own
// file between its looks. One EBUSY (Windows holding pause.json while Pause all replaces it) starts no landing (an unreadable pause
// file counts as paused), is shown as a failing loop, and is gone from the page after the next good read; a missing file is none.
import assert from 'node:assert/strict'
import test from 'node:test'

import { lineReads } from '../../src/goliveRunner.mjs'
import { loopRecord, wordsOf } from '../../src/loops.mjs'

const busy = code => Object.assign(new Error(`${code}: resource busy`), { code })
const absent = () => Object.assign(new Error('ENOENT: no such file'), { code: 'ENOENT' })
const PAUSED = JSON.stringify({ state: 'pausing', since: 1, by: 'the person' })

test('the pause file: a read that fails for good counts as paused and fails its loop; the next good read clears it; no file is no pause', async () => {
  let answers = [busy('EBUSY'), busy('EBUSY'), busy('EBUSY'), busy('EBUSY'), busy('EBUSY'), busy('EBUSY')]
  const loops = loopRecord({ now: () => 1 })
  const fs = { readFile: async () => { const next = answers.shift(); if (next instanceof Error) throw next; return next } }
  const reads = lineReads({ pauseFile: 'C:/made-up/pause.json', readItem: async () => null, loops, fs })
  assert.equal(await reads.paused(), true, 'an unreadable pause file holds the line')
  assert.deepEqual(loops.failing().map(one => [one.name, one.failures]), [['golive-pause', 1]])
  assert.equal(wordsOf('golive-pause'), 'reading the pause file for the go-live line')
  answers = ['']
  assert.equal(await reads.paused(), false, 'an empty file: no pause')
  assert.deepEqual(loops.failing(), [], 'a good read clears the loop')
  answers = [PAUSED]
  assert.equal(await reads.paused(), true)
  answers = [absent()]
  assert.equal(await reads.paused(), false, 'no pause file: no pause, and no failure')
  assert.deepEqual(loops.failing(), [])
})

test('a busy pause file is tried again before it counts as failed, as the store\'s own writes are', async () => {
  const answers = [busy('EBUSY'), busy('EPERM'), PAUSED]
  const loops = loopRecord({ now: () => 1 })
  const fs = { readFile: async () => { const next = answers.shift(); if (next instanceof Error) throw next; return next } }
  const reads = lineReads({ pauseFile: 'C:/made-up/pause.json', readItem: async () => null, loops, fs })
  assert.equal(await reads.paused(), true)
  assert.deepEqual([answers.length, loops.failing()], [0, []], 'the third try read the file')
})

test('a step\'s own file: its state, none for a missing step, null and a failing loop for a read that fails, cleared by the next good read', async () => {
  const loops = loopRecord({ now: () => 1 })
  const files = new Map([['B7', { item: { head: new Map([['State', 'in line']]) } }]])
  let fail = null
  const readItem = async id => { if (fail !== null) throw fail; const file = files.get(id); if (file === undefined) throw absent(); return file }
  const reads = lineReads({ pauseFile: 'C:/made-up/pause.json', readItem, loops })
  assert.equal(await reads.stepState('B7'), 'in line')
  assert.equal(await reads.stepState('B8'), null)
  assert.deepEqual(loops.failing(), [])
  fail = busy('EACCES')
  assert.equal(await reads.stepState('B7'), null)
  assert.deepEqual(loops.failing().map(one => one.name), ['golive-step'])
  fail = null
  assert.equal(await reads.stepState('B7'), 'in line')
  assert.deepEqual(loops.failing(), [])
  assert.equal(wordsOf('golive-step'), 'reading a go-live step\'s own file')
  // The runner's own loops have their words on the page too (finding 7).
  assert.deepEqual([wordsOf('golive-line'), wordsOf('golive-line-read')], ['the go-live line\'s look', 'reading the go-live line for the page'])
})

test('the line itself, read for the page: a busy file is tried again, a failure shows until the next good read, no file is an empty line', async () => {
  const loops = loopRecord({ now: () => 1 })
  let answers = [busy('EBUSY'), busy('EBUSY'), busy('EBUSY'), busy('EBUSY'), busy('EBUSY'), busy('EBUSY')]
  const fs = { readFile: async () => { const next = answers.shift(); if (next instanceof Error) throw next; return next } }
  const reads = lineReads({ lineFile: 'C:/made-up/golive-line.json', loops, fs })
  assert.equal(await reads.line(), null, 'a read that fails for good: no line this look')
  assert.deepEqual(loops.failing().map(one => one.name), ['golive-line-read'])
  assert.equal(wordsOf('golive-line-read'), 'reading the go-live line for the page')
  answers = [JSON.stringify({ items: [{ step: 'B7', branch: 'b7', head: 'a'.repeat(40), state: 'waiting' }] })]
  assert.deepEqual((await reads.line()).items.map(one => one.step), ['B7'])
  assert.deepEqual(loops.failing(), [], 'a good read clears it')
  answers = [absent()]
  assert.deepEqual((await reads.line()).items, [], 'no file: an empty line, no failure')
  assert.deepEqual(loops.failing(), [])
})
