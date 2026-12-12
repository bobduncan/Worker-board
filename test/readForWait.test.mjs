// B1655: a test's wait that reads a board's data file reads "not there yet" as not yet, and every other error at once
// (test/readForWait.mjs). The real case: B1631's direct run of clearAfterStepBoard failed at once with ENOENT on
// data/task-times.json, which its board had not written yet.
// B1707 (F126, 2026-12-01): in B1674's go-live the wait for a later write failed once on its 3 s limit ("Not within 3 s: an
// empty journal"), while its write was still trying its rename: beside a go-live check a single open or rename stood still
// for up to 1.9 s here, and a write refused by a reader tries again for up to about 2 s. So the waiting cases go by what
// happened (waitForWrite), never by the clock: the write starts after the second look and takes as long as it needs, the
// first look that starts after its end must see it, and a write that fails ends the wait with its own error. Only the run's
// own limit per test stays. "At once" counts the looks (the first one fails), never a time.

import assert from 'node:assert/strict'
import { appendFile, mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'

import { writeUnflushed } from '../src/write.mjs'
import { readJsonForWait, readTextForWait, writtenAtForWait } from './readForWait.mjs'
import { tempDir } from './tempDir.mjs'

const real = { open, writeFile, rename, rm, readFile, appendFile, readdir, stat }
const busy = code => Object.assign(new Error(`${code}: held`), { code })

/** The shape of the board tests' wait (clearAfterStepBoard, reportsKeptLive), with a short limit: only for a file that never comes. */
async function until(check, what, ms = 3000) {
  for (const end = Date.now() + ms; Date.now() < end;) {
    const found = await check()
    if (found) return found
    await new Promise(done => setTimeout(done, 20))
  }
  throw new Error(`Not within ${ms / 1000} s: ${what}`)
}

/**
 * B1707: looks (`check(look)`) until one answers yes. `write` starts after the second look, as the board's later writes do
 * (writeUnflushed: beside, then a rename), and may take as long as it needs; the first look that starts after its end must see
 * it. A write that fails ends the wait with its own error. Answers the looks.
 */
async function waitForWrite(check, write, pause = () => new Promise(done => setTimeout(done, 20))) {
  let ended = null
  let written = null
  for (let looks = 1; ; looks += 1) {
    const isOver = ended !== null
    if (await check(looks)) {
      assert.ok(looks > 2, `look ${looks} saw the write before it began`)
      await written
      return looks
    }
    if (isOver) throw ended.error ?? new Error(`the write ended, and look ${looks}, which began after it, did not see it`)
    if (looks === 2) written = write().then(() => { ended = {} }, error => { ended = { error } })
    await pause()
  }
}

/** Counts the looks of `check`: `[look, counted]`. */
const counted = check => {
  const seen = { looks: 0 }
  return [async (...args) => { seen.looks += 1; return check(...args) }, seen]
}
const isEmpty = file => async () => (await readJsonForWait(file))?.jobs.length === 0
async function oldJournal(t) {
  const file = join(await tempDir(t, 'wait-read-'), 'chat-logs.json')
  await writeFile(file, JSON.stringify({ jobs: [{ id: 1 }], left: ['old'] }))
  return file
}
const emptyJournal = JSON.stringify({ jobs: [], left: [] })

test('B1655: a file written only after the wait began: the old read fails at its first look with ENOENT, the new one waits and passes', async t => {
  const dir = await tempDir(t, 'wait-read-')
  const old = join(dir, 'old.json')
  const [look, seen] = counted(async () => JSON.parse(await readFile(old, 'utf8')).done === true)
  await assert.rejects(until(look, 'the old read'), { code: 'ENOENT' })
  assert.equal(seen.looks, 1, 'the old read fails at its first look, not at the wait\'s end')

  const file = join(dir, 'task-times.json')
  await waitForWrite(async () => (await readJsonForWait(file))?.scans?.one?.offset === 12, () => writeUnflushed(file, JSON.stringify({ scans: { one: { offset: 12 } } })))
})

test('B1655: the wait also waits for a field that comes in a later write', async t => {
  const file = await oldJournal(t)
  await waitForWrite(isEmpty(file), () => writeUnflushed(file, emptyJournal))
})

test('B1707: a later write whose rename takes 4 s is waited for too: no limit by the clock', async t => {
  const file = await oldJournal(t)
  const slow = { ...real, rename: async (...args) => { await new Promise(done => setTimeout(done, 4000)); return rename(...args) } } // real time on purpose: the rename itself takes this long, which is the case under test
  assert.ok(await waitForWrite(isEmpty(file), () => writeUnflushed(file, emptyJournal, slow)) > 3)
})

test('B1707: a clock that runs on by an hour at each look changes nothing', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 })
  const file = await oldJournal(t)
  const look = isEmpty(file)
  await waitForWrite(() => { t.mock.timers.setTime(Date.now() + 3_600_000); return look() }, () => writeUnflushed(file, emptyJournal))
})

test('B1707: a later write that fails for good ends the wait with its own error', async t => {
  const file = await oldJournal(t)
  // A wait that goes on after the write ended fails by an assertion, never by hanging (chat 1: a mutant must get an answer).
  let looks = 0
  let endedAt = null
  const look = isEmpty(file)
  const check = async () => {
    looks += 1
    assert.ok(endedAt === null || looks <= endedAt + 2, 'the wait went on looking after the write failed')
    return look()
  }
  const write = () => writeUnflushed(file, emptyJournal, { ...real, rename: () => Promise.reject(busy('EPERM')) }).finally(() => { endedAt = looks })
  await assert.rejects(waitForWrite(check, write), { code: 'EPERM' })
  assert.equal(await readFile(file, 'utf8'), JSON.stringify({ jobs: [{ id: 1 }], left: ['old'] }))
})

test('B1707: a read that never sees the write fails at the first look that began after the write ended', async t => {
  const file = await oldJournal(t)
  let looks = 0
  let endedAt = null
  const never = async () => {
    looks += 1
    assert.ok(endedAt === null || looks <= endedAt + 2, 'the wait went on looking after the write ended')
    return false
  }
  const write = () => writeUnflushed(file, emptyJournal).then(() => { endedAt = looks })
  await assert.rejects(waitForWrite(never, write), error => error.message === `the write ended, and look ${endedAt + 1}, which began after it, did not see it`)
})

test('B1707: a look that sees the write before it began fails the wait', async () => {
  await assert.rejects(waitForWrite(async () => true, () => assert.fail('no write')), /look 1 saw the write before it began/)
})

test('B1655: broken JSON fails the wait at its first look with its own error, never read as not yet', async t => {
  const dir = await tempDir(t, 'wait-read-')
  const file = join(dir, 'reports.json')
  await writeFile(file, '{"reports":{"Lead":')
  const [look, seen] = counted(async () => (await readJsonForWait(file))?.reports !== undefined)
  await assert.rejects(until(look, 'the reports'), SyntaxError)
  assert.equal(seen.looks, 1)
})

test('B1655: a folder in the file\'s place fails the wait at its first look with its own error', async t => {
  const dir = await tempDir(t, 'wait-read-')
  const file = join(dir, 'task-times.json')
  await mkdir(file)
  const [json, jsonSeen] = counted(async () => (await readJsonForWait(file)) !== undefined)
  await assert.rejects(until(json, 'the file'), error => error.code !== undefined && error.code !== 'ENOENT')
  const [text, textSeen] = counted(async () => (await readTextForWait(file)) !== '')
  await assert.rejects(until(text, 'the log'), error => error.code !== undefined && error.code !== 'ENOENT')
  assert.deepEqual([jsonSeen.looks, textSeen.looks], [1, 1])
})

test('B1655 (chat 1): a read Windows holds for a moment (EBUSY) is tried again; one held for longer fails with its code', async t => {
  const dir = await tempDir(t, 'wait-read-')
  const file = join(dir, 'reports.json')
  await writeFile(file, JSON.stringify({ reports: { Digger: { state: 'idle' } } }))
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
  const held = () => Promise.reject(busy('EPERM'))
  let calls = 0
  assert.equal(await writtenAtForWait(file, one => (++calls === 1 ? held() : stat(one))), mtimeMs)
  assert.equal(calls, 2, 'one retry, then the time')
  await assert.rejects(writtenAtForWait(file, held), { code: 'EPERM' })
})

test('B1655: a file that never comes ends with the wait\'s words (the one case with a limit: it tests the limit itself)', async t => {
  const dir = await tempDir(t, 'wait-read-')
  await assert.rejects(until(async () => (await readJsonForWait(join(dir, 'never.json'))) !== undefined, 'the old session read to its end', 500), /^Error: Not within 0\.5 s: the old session read to its end$/)
  await assert.rejects(until(async () => (await readTextForWait(join(dir, 'never.jsonl'))) !== '', 'the trace line', 500), /Not within 0\.5 s: the trace line/)
})
