// B406: the board's writes. A file is written beside and put in place (flushed first, tried again while Windows holds
// it), so a cut-off write leaves the old file whole; an appended record starts on a line of its own; and a kept file
// torn by a restart or a power cut is set aside at the start instead of stopping the board. Made-up samples only.

import assert from 'node:assert/strict'
import { appendFile, open, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'

import { RENAME_TRIES, absentAs, again, appendLines, readKept, sweepBeside, writeAtomic, writeUnflushed } from '../src/write.mjs'
import { tempDir } from './tempDir.mjs'

const real = { open, writeFile, rename, rm, readFile, appendFile }
const busy = code => Object.assign(new Error(code), { code })

test('writeAtomic writes the whole file and leaves nothing beside it', async t => {
  const dir = await tempDir(t)
  const file = join(dir, 'llama-times.json')
  await writeAtomic(file, '{"alpacas":1}\n')
  await writeAtomic(file, '{"alpacas":2}\n')
  assert.equal(await readFile(file, 'utf8'), '{"alpacas":2}\n')
  assert.deepEqual(await readdir(dir), ['llama-times.json'])
})

test('a write cut off mid-way leaves the old file whole, and nothing beside it', async t => {
  const dir = await tempDir(t)
  const file = join(dir, 'wombats.json')
  await writeFile(file, '{"old":true}')
  // Cut off while the new text is written.
  const cut = { ...real, open: async (path, flags) => { const handle = await open(path, flags); return { ...handle, close: () => handle.close(), sync: () => handle.sync(), writeFile: async data => { await handle.writeFile(String(data).slice(0, 3)); throw busy('EIO') } } } }
  await assert.rejects(writeAtomic(file, '{"new":true}', cut), { code: 'EIO' })
  assert.equal(await readFile(file, 'utf8'), '{"old":true}')
  // Cut off before the new file is put in place.
  const noMove = { ...real, rename: async () => { throw busy('EIO') } }
  await assert.rejects(writeAtomic(file, '{"new":true}', noMove), { code: 'EIO' })
  assert.equal(await readFile(file, 'utf8'), '{"old":true}')
  assert.deepEqual(await readdir(dir), ['wombats.json'])
})

test('a write Windows refuses once with EBUSY goes through on the next try', async t => {
  const dir = await tempDir(t)
  const file = join(dir, 'quokkas.json')
  let refused = 0
  const once = { ...real, rename: async (from, to) => { if (refused++ === 0) throw busy('EBUSY'); return rename(from, to) } }
  await writeAtomic(file, '{"ok":1}', once)
  assert.equal(refused, 2)
  assert.equal(await readFile(file, 'utf8'), '{"ok":1}')
})

test('2026-11-13: a rename Windows refuses seven times with EPERM (the PC just woke) still goes through on the eighth try; the ninth refusal is the error', async t => {
  assert.equal(RENAME_TRIES, 8)
  const dir = await tempDir(t)
  const file = join(dir, 'lock.json')
  let refused = 0
  const seven = { ...real, rename: async (from, to) => { if (refused++ < 7) throw busy('EPERM'); return rename(from, to) } }
  await writeUnflushed(file, '{"pid":1}', seven)
  assert.equal(await readFile(file, 'utf8'), '{"pid":1}')
  // The mutant (five tries): the eight refusals below would pass; eight tries give up on the eighth refusal, and nothing is left beside.
  let count = 0
  const eight = { ...real, rename: async () => { count += 1; throw busy('EPERM') } }
  await assert.rejects(writeUnflushed(join(dir, 'other.json'), 'x', eight), { code: 'EPERM' })
  assert.equal(count, 8)
  assert.deepEqual((await readdir(dir)).filter(name => name.endsWith('.tmp')), [])
})

test('2026-11-13: sweepBeside removes the files a cut-off write left beside the file, older than a minute; a fresh one, the file itself and other names stay', async t => {
  const dir = await tempDir(t)
  const file = join(dir, 'sync-loop.json')
  await writeFile(file, '{}')
  for (const name of ['sync-loop.json.24572.b61e6846.tmp', 'sync-loop.json.29336.2fbb1185.tmp', 'sync-loop.json.fresh.00000000.tmp', 'sync-loop.jsonx.1.00000000.tmp', 'other.json.1.00000000.tmp']) await writeFile(join(dir, name), 'x')
  const now = Date.now() + 2 * 60_000
  const removed = await sweepBeside(file, undefined, { now })
  assert.deepEqual(removed.sort(), ['sync-loop.json.24572.b61e6846.tmp', 'sync-loop.json.29336.2fbb1185.tmp'])
  assert.deepEqual((await readdir(dir)).sort(), ['other.json.1.00000000.tmp', 'sync-loop.json', 'sync-loop.json.fresh.00000000.tmp', 'sync-loop.jsonx.1.00000000.tmp'])
  assert.deepEqual(await sweepBeside(file, undefined, { now: Date.now() }), [], 'a young file beside is a write under way')
  assert.deepEqual(await sweepBeside(join(dir, 'no-such-folder', 'x.json')), [], 'a folder that is not there answers none')
})

test('again tries five times on EPERM, EBUSY and EACCES, and never on anything else', async () => {
  for (const code of ['EPERM', 'EBUSY', 'EACCES']) {
    let tries = 0
    await assert.rejects(again(async () => { tries += 1; throw busy(code) }, { waitMs: 1 }), { code })
    assert.equal(tries, 5)
  }
  let tries = 0
  await assert.rejects(again(async () => { tries += 1; throw busy('ENOENT') }, { waitMs: 1 }), { code: 'ENOENT' })
  assert.equal(tries, 1)
  assert.equal(await again(async () => 'done'), 'done')
})

test('appendLines ends a torn last line first, so the next record stands on a line of its own', async t => {
  const dir = await tempDir(t)
  const file = join(dir, 'outbox.jsonl')
  // Not there yet, then whole lines, then a line torn by a power cut.
  await appendLines(file, '{"id":"a"}\n')
  await appendLines(file, '{"id":"b"}')
  assert.equal(await readFile(file, 'utf8'), '{"id":"a"}\n{"id":"b"}\n')
  await appendFile(file, '{"id":"c","sta')
  await appendLines(file, '{"id":"d"}\n')
  const lines = (await readFile(file, 'utf8')).split('\n')
  assert.deepEqual(lines, ['{"id":"a"}', '{"id":"b"}', '{"id":"c","sta', '{"id":"d"}', ''])
  // An empty file takes the record as it is; nothing to write writes nothing.
  const empty = join(dir, 'history.jsonl')
  await writeFile(empty, '')
  await appendLines(empty, '{"at":1}\n')
  await appendLines(empty, '')
  assert.equal(await readFile(empty, 'utf8'), '{"at":1}\n')
})

test('readKept: a file not there is null; a torn one is set aside as .broken-<time> and the board starts without it', async t => {
  const dir = await tempDir(t)
  const now = new Date(2026, 9, 19, 23, 5, 9).getTime()
  assert.deepEqual(await readKept(join(dir, 'none.json'), now), { value: null, setAside: null, unread: null })
  // A file a Windows editor saved with a byte-order mark is read as it is.
  await writeFile(join(dir, 'rounds.json'), '\uFEFF{"morning":"2026-10-19"}')
  assert.deepEqual(await readKept(join(dir, 'rounds.json'), now), { value: { morning: '2026-10-19' }, setAside: null, unread: null })
  for (const torn of ['{"scans":{"s1":{"wor', '']) {
    const file = join(dir, 'task-times.json')
    await writeFile(file, torn)
    const read = await readKept(file, now)
    assert.deepEqual(read, { value: null, setAside: `${file}.broken-20261019-230509`, unread: null })
    assert.equal(await readFile(read.setAside, 'utf8'), torn)
    await assert.rejects(readFile(file), { code: 'ENOENT' })
    await rm(read.setAside)
  }
})

test('readKept: a file there that cannot be read, or not kept aside, is named as unread, never taken for "not there"', async t => {
  const dir = await tempDir(t)
  const now = new Date(2026, 9, 19, 23, 5, 9).getTime()
  const file = join(dir, 'finished.json')
  await writeFile(file, '{"B7":1')
  const held = { ...real, readFile: async () => { throw busy('EBUSY') } }
  assert.deepEqual(await readKept(file, now, held), { value: null, setAside: null, unread: 'not readable: EBUSY' })
  const stuck = { ...real, rename: async () => { throw busy('EPERM') } }
  assert.deepEqual(await readKept(file, now, stuck), { value: null, setAside: null, unread: 'torn, and not kept aside: EPERM' })
  assert.equal(await readFile(file, 'utf8'), '{"B7":1')
})

test('B1677: readKept parses with the parse it is given, once, on the text without its byte-order mark; a parse that throws sets the file aside', async t => {
  const dir = await tempDir(t)
  const now = new Date(2026, 11, 1, 9, 0, 0).getTime()
  const file = join(dir, 'sync.json')
  await writeFile(file, '\uFEFF{"noted":["a"]}')
  const given = []
  const answer = { parsed: 'by the given parse' }
  assert.deepEqual(await readKept(file, now, undefined, { parse: text => { given.push(text); return answer } }), { value: answer, setAside: null, unread: null })
  assert.deepEqual(given, ['{"noted":["a"]}'])
  // The board's kept() times its parse this way (sync's part syncRead): a parse that throws is a torn file, as with JSON.parse.
  const read = await readKept(file, now, undefined, { parse: () => { throw new SyntaxError('torn') } })
  assert.deepEqual(read, { value: null, setAside: `${file}.broken-20261201-090000`, unread: null })
  assert.equal(await readFile(read.setAside, 'utf8'), '\uFEFF{"noted":["a"]}')
  await rm(read.setAside)
})

test('writeAtomic flushes the new file to disk before it puts it in place', async t => {
  const dir = await tempDir(t)
  const steps = []
  const watched = {
    ...real,
    open: async (path, flags) => {
      const handle = await open(path, flags)
      return { writeFile: data => { steps.push('write'); return handle.writeFile(data) }, sync: () => { steps.push('sync'); return handle.sync() }, close: () => { steps.push('close'); return handle.close() } }
    },
    rename: (from, to) => { steps.push('rename'); return rename(from, to) },
  }
  await writeAtomic(join(dir, 'emus.json'), '{}', watched)
  assert.deepEqual(steps, ['write', 'sync', 'close', 'rename'])
  // B934 (X93): a bookkeeping file the board writes often is put in place the same way, without the flush that took
  // up to 6 s on a busy disk; the file is whole all the same.
  steps.length = 0
  await writeUnflushed(join(dir, 'emus.json'), '{"emus":2}', watched)
  assert.deepEqual(steps, ['write', 'close', 'rename'])
  assert.equal(await readFile(join(dir, 'emus.json'), 'utf8'), '{"emus":2}')
  assert.deepEqual((await readdir(dir)).filter(name => name.endsWith('.tmp')), [])
})

test('B467: absentAs gives its value for a file or folder that is not there, and lets every other error go on', async () => {
  assert.deepEqual(await Promise.reject(busy('ENOENT')).catch(absentAs([])), [])
  assert.equal(await Promise.reject(busy('ENOENT')).catch(absentAs(null)), null)
  await assert.rejects(Promise.reject(busy('EBUSY')).catch(absentAs([])), /EBUSY/)
  await assert.rejects(Promise.reject(new SyntaxError('Unexpected end of JSON input')).catch(absentAs('')), SyntaxError)
})
