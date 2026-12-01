// B1655: a test's wait that reads a board's data file reads "not there yet" as not yet, and every other error at once
// (test/readForWait.mjs). The real case: B1631's direct run of clearAfterStepBoard failed at once with ENOENT on
// data/task-times.json, which its board had not written yet.

import assert from 'node:assert/strict'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'

import { writeUnflushed } from '../src/write.mjs'
import { readJsonForWait, readTextForWait, writtenAtForWait } from './readForWait.mjs'
import { tempDir } from './tempDir.mjs'

/** The shape of the board tests' wait (clearAfterStepBoard, reportsKeptLive), with a short limit. */
async function until(check, what, ms = 3000) {
  for (const end = Date.now() + ms; Date.now() < end;) {
    const found = await check()
    if (found) return found
    await new Promise(done => setTimeout(done, 20))
  }
  throw new Error(`Not within ${ms / 1000} s: ${what}`)
}

// The later writes go as the board's do (writeUnflushed: beside, then a rename): a plain writeFile empties the file first, and a
// read in between meets broken JSON, which the helper rightly fails on (chat 1's finding in B1655's five runs).
const later = (ms, write) => new Promise(done => setTimeout(done, ms)).then(write)

test('B1655: a file written only after the wait began: the old read fails at once with ENOENT, the new one waits and passes', async t => {
  const dir = await tempDir(t, 'wait-read-')
  const old = join(dir, 'old.json')
  const started = Date.now()
  await assert.rejects(until(async () => JSON.parse(await readFile(old, 'utf8')).done === true, 'the old read'), { code: 'ENOENT' })
  assert.ok(Date.now() - started < 1000, 'the old read fails at once, not at the wait\'s end')

  const file = join(dir, 'task-times.json')
  const written = later(300, () => writeUnflushed(file, JSON.stringify({ scans: { one: { offset: 12 } } })))
  assert.equal(await until(async () => (await readJsonForWait(file))?.scans?.one?.offset === 12, 'the file'), true)
  await written
})

test('B1655: the wait also waits for a field that comes in a later write', async t => {
  const dir = await tempDir(t, 'wait-read-')
  const file = join(dir, 'chat-logs.json')
  await writeFile(file, JSON.stringify({ jobs: [{ id: 1 }], left: ['old'] }))
  const written = later(300, () => writeUnflushed(file, JSON.stringify({ jobs: [], left: [] })))
  assert.equal(await until(async () => (await readJsonForWait(file))?.jobs.length === 0, 'an empty journal'), true)
  await written
})

test('B1655: broken JSON fails the wait at once with its own error, never read as not yet', async t => {
  const dir = await tempDir(t, 'wait-read-')
  const file = join(dir, 'reports.json')
  await writeFile(file, '{"reports":{"Lead":')
  const started = Date.now()
  await assert.rejects(until(async () => (await readJsonForWait(file))?.reports !== undefined, 'the reports'), SyntaxError)
  assert.ok(Date.now() - started < 1000)
})

test('B1655: a folder in the file\'s place fails the wait at once with its own error', async t => {
  const dir = await tempDir(t, 'wait-read-')
  const file = join(dir, 'task-times.json')
  await mkdir(file)
  const started = Date.now()
  await assert.rejects(until(async () => (await readJsonForWait(file)) !== undefined, 'the file'), error => error.code !== undefined && error.code !== 'ENOENT')
  await assert.rejects(until(async () => (await readTextForWait(file)) !== '', 'the log'), error => error.code !== undefined && error.code !== 'ENOENT')
  assert.ok(Date.now() - started < 1000)
})

test('B1655 (chat 1): a read Windows holds for a moment (EBUSY) is tried again; one held for longer fails with its code', async t => {
  const dir = await tempDir(t, 'wait-read-')
  const file = join(dir, 'reports.json')
  await writeFile(file, JSON.stringify({ reports: { Digger: { state: 'idle' } } }))
  const busy = code => Object.assign(new Error(`${code}: held`), { code })
  let calls = 0
  const heldOnce = (...args) => (++calls === 1 ? Promise.reject(busy('EBUSY')) : readFile(...args))
  assert.equal(await until(async () => (await readJsonForWait(file, heldOnce))?.reports?.Digger?.state === 'idle', 'the report'), true)
  assert.equal(calls, 2, 'one retry, then the text')
  calls = 0
  assert.equal(await readTextForWait(file, heldOnce), JSON.stringify({ reports: { Digger: { state: 'idle' } } }))
  const heldLong = () => Promise.reject(busy('EPERM'))
  await assert.rejects(until(async () => (await readJsonForWait(file, heldLong)) !== undefined, 'the report'), { code: 'EPERM' })
})

test('B1674: when a file was written: not there yet is -Infinity, a held one is looked at again, one held for longer fails', async t => {
  const dir = await tempDir(t, 'wait-read-')
  const file = join(dir, 'sent.jsonl')
  assert.equal(await writtenAtForWait(file), -Infinity)
  await writeFile(file, '{}\n')
  const { mtimeMs } = await stat(file)
  assert.equal(await writtenAtForWait(file), mtimeMs)
  const held = () => Promise.reject(Object.assign(new Error('EPERM: held'), { code: 'EPERM' }))
  let calls = 0
  assert.equal(await writtenAtForWait(file, one => (++calls === 1 ? held() : stat(one))), mtimeMs)
  assert.equal(calls, 2, 'one retry, then the time')
  await assert.rejects(writtenAtForWait(file, held), { code: 'EPERM' })
})

test('B1655: a file that never comes ends with the wait\'s words', async t => {
  const dir = await tempDir(t, 'wait-read-')
  await assert.rejects(until(async () => (await readJsonForWait(join(dir, 'never.json'))) !== undefined, 'the old session read to its end', 500), /^Error: Not within 0\.5 s: the old session read to its end$/)
  await assert.rejects(until(async () => (await readTextForWait(join(dir, 'never.jsonl'))) !== '', 'the trace line', 500), /Not within 0\.5 s: the trace line/)
})
