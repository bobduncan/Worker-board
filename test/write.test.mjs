// B406: the board's writes. A file is written beside and put in place (flushed first, tried again while Windows holds
// it), so a cut-off write leaves the old file whole; an appended record starts on a line of its own; and a kept file
// torn by a restart or a power cut is set aside at the start instead of stopping the board. Made-up samples only.

import assert from 'node:assert/strict'
import { appendFile, open, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'

import { BUSY, RENAME_QUICK, RENAME_TRIES, RENAME_WAIT_MS, SHORT, TICK_MOST_MS, absentAs, again, appendLines, moveInPlace, readKept, renamePause, TORN, sweepBeside, writeAtomic, writeUnflushed } from '../src/write.mjs'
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

test('2026-11-13, B1707: a rename Windows refuses seventeen times with EPERM (ten quick tries, then the seven waits of the PC that just woke) still goes through; the eighteenth refusal is the error', async t => {
  assert.deepEqual([RENAME_QUICK, RENAME_TRIES, RENAME_WAIT_MS], [10, 8, 60])
  const dir = await tempDir(t)
  const file = join(dir, 'lock.json')
  let refused = 0
  const seventeen = { ...real, rename: async (from, to) => { if (refused++ < 17) throw busy('EPERM'); return rename(from, to) } }
  await writeUnflushed(file, '{"pid":1}', seventeen)
  assert.equal(await readFile(file, 'utf8'), '{"pid":1}')
  // The mutants (the quick tries replace the waits, or none): eighteen refusals give up on the eighteenth, and nothing is left beside.
  let count = 0
  const always = { ...real, rename: async () => { count += 1; throw busy('EPERM') } }
  await assert.rejects(writeUnflushed(join(dir, 'other.json'), 'x', always), { code: 'EPERM' })
  assert.equal(count, 18)
  assert.deepEqual((await readdir(dir)).filter(name => name.endsWith('.tmp')), [])
})

test('B1707: moveInPlace pauses after each refused try 1 to 17 in turn, then gives up; a rename refused once takes one quick pause', async () => {
  const pauses = []
  let renames = 0
  const refuse = { rename: async () => { renames += 1; throw busy('EBUSY') } }
  await assert.rejects(moveInPlace('a.tmp', 'a', refuse, async at => { pauses.push(at) }), { code: 'EBUSY' })
  assert.deepEqual([renames, pauses], [18, Array.from({ length: 17 }, (_, at) => at + 1)])
  pauses.length = 0
  let once = 0
  await moveInPlace('a.tmp', 'a', { rename: async () => { if (once++ === 0) throw busy('EPERM') } }, async at => { pauses.push(at) })
  assert.deepEqual(pauses, [1])
  pauses.length = 0
  await assert.rejects(moveInPlace('a.tmp', 'a', { rename: async () => { throw busy('ENOENT') } }, async at => { pauses.push(at) }), { code: 'ENOENT' })
  assert.deepEqual(pauses, [], 'another error is not tried again')
})

/**
 * A made-up clock for renamePause: each turn moves it on by `step` ms, but only after a real turn of the loop (chat 1's review: a
 * pause that spins without awaiting its turn never sees the clock move). A spin fails by an assertion: at most 1,000 looks at it.
 */
function madeUp({ random, step = 1 }) {
  const seen = { timers: [], turns: 0, at: 0, looks: 0 }
  return {
    seen,
    options: {
      random: () => random,
      timer: async ms => { seen.timers.push(ms); seen.at += ms },
      now: () => {
        seen.looks += 1
        assert.ok(seen.looks <= 1000, 'the pause spins: its clock moves only after a real turn of the loop')
        return seen.at
      },
      turn: async () => { await new Promise(done => setImmediate(done)); seen.turns += 1; seen.at += step },
    },
  }
}

test('B1707: renamePause: ten timers of 1 ms, then the seven waits as before (60 ms times the wait); after each timer a random part of up to 16 ms without one', async () => {
  assert.equal(TICK_MOST_MS, 16)
  const timers = []
  for (let at = 1; at <= 17; at += 1) {
    const { seen, options } = madeUp({ random: 0.5 })
    await renamePause(at, options)
    timers.push(...seen.timers)
    assert.equal(seen.turns, 8, `try ${at}: half of 16 ms, a turn of 1 ms at a time, before the next try`)
  }
  assert.deepEqual(timers, [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 60, 120, 180, 240, 300, 360, 420])
  // Two values of random give two lengths; none gives no random part at all.
  const lengths = []
  for (const random of [0.25, 1, 0]) {
    const { seen, options } = madeUp({ random })
    await renamePause(1, options)
    lengths.push(seen.turns)
  }
  assert.deepEqual(lengths, [4, 16, 0])
})

test('B1707: renamePause blocks nothing: other work of the process runs while its random part passes, and the real pause takes its timer and up to 16 ms more', async () => {
  let other = 0
  let running = true
  const others = (async () => { while (running) { other += 1; await new Promise(done => setImmediate(done)) } })()
  // Chat 1's review: only the turns inside the random part count, from the moment random() is called (right after the timer).
  let atRandom = null
  const from = performance.now()
  await renamePause(1, { random: () => { atRandom = other; return 1 } })
  const took = performance.now() - from
  const during = other - atRandom
  running = false
  await others
  assert.ok(took >= TICK_MOST_MS, `the random part passed in full (${took} ms)`)
  assert.ok(during >= 3, `other work ran during the random part (${during} turns)`)
})

test('B1707: again without a pause waits as before (its reads, deletes and appends): 40, 80, 120 and 160 ms', async () => {
  const from = performance.now()
  await assert.rejects(again(async () => { throw busy('EPERM') }), { code: 'EPERM' })
  assert.ok(performance.now() - from >= 390, 'the four waits of 40 ms times the try')
})

test('B1707 (held.mjs): an ordinary read handle refuses the rename over its file; once it is closed after the third refusal, the write ends', { skip: process.platform !== 'win32' && 'Windows refuses a rename over an open file; others do not' }, async t => {
  const dir = await tempDir(t)
  const file = join(dir, 'reports.json')
  await writeFile(file, 'old')
  const reader = await open(file, 'r')
  let refused = 0
  const held = { ...real, rename: (from, to) => rename(from, to).catch(async error => { refused += 1; if (refused === 3) await reader.close(); throw error }) }
  await writeUnflushed(file, 'new', held)
  assert.ok(refused >= 3, `refused ${refused} times: the reader's three, and any a scanner adds`)
  assert.equal(await readFile(file, 'utf8'), 'new')
  assert.deepEqual(await readdir(dir), ['reports.json'])
})

test('B1707: a shortage of open files (EMFILE, ENFILE) is tried again, each new file beside under a new name; the failed one is removed', async t => {
  const dir = await tempDir(t)
  const file = join(dir, 'reports.json')
  await writeFile(file, 'old')
  for (const code of ['EMFILE', 'ENFILE']) {
    const names = []
    // As on Windows: the open fails after it made its file.
    const short = { ...real, open: async (path, flags) => { names.push(path); if (names.length <= 2) { await writeFile(path, ''); throw busy(code) } return open(path, flags) } }
    await writeAtomic(file, `new ${code}`, short)
    assert.equal(new Set(names).size, 3, `${code}: a new name for each try`)
    assert.equal(await readFile(file, 'utf8'), `new ${code}`)
    assert.deepEqual(await readdir(dir), ['reports.json'], `${code}: nothing left beside`)
  }
  // One that never ends: the write gives up with it after five tries, the file as it was.
  let tries = 0
  const never = { ...real, open: async path => { tries += 1; await writeFile(path, ''); throw busy('EMFILE') } }
  await assert.rejects(writeAtomic(file, 'lost', never), { code: 'EMFILE' })
  assert.equal(tries, 5)
  assert.equal(await readFile(file, 'utf8'), 'new ENFILE')
  assert.deepEqual(await readdir(dir), ['reports.json'])
})

test('B1707: SHORT is a list of its own, never in BUSY (the loop claim reads BUSY as another process\'s claim)', () => {
  assert.deepEqual(BUSY, ['EPERM', 'EBUSY', 'EACCES'])
  assert.deepEqual(SHORT, ['EMFILE', 'ENFILE'])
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

test('again tries five times on EPERM, EBUSY and EACCES (B1707: and on EMFILE and ENFILE), and never on anything else', async () => {
  for (const code of ['EPERM', 'EBUSY', 'EACCES', 'EMFILE', 'ENFILE']) {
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
  assert.deepEqual(await readKept(join(dir, 'none.json'), now), { value: null, setAside: null, unread: null, missing: true }, 'B1708: missing is true only for a file that is not there')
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

test('B1864: readKept with keepAside false (a read that writes nothing) leaves a torn file where it is, as code TORN, so it stays owed', async t => {
  const dir = await tempDir(t)
  const now = new Date(2026, 9, 19, 23, 5, 9).getTime()
  const file = join(dir, 'rounds.json')
  await writeFile(file, '{"morning":"2026')
  assert.deepEqual(await readKept(file, now, undefined, { keepAside: false }), { value: null, setAside: null, unread: 'torn, not read yet', code: TORN })
  assert.equal(await readFile(file, 'utf8'), '{"morning":"2026', 'the file stays as it was')
  assert.deepEqual(await readdir(dir), ['rounds.json'], 'nothing beside it')
  // A whole one is read as ever.
  await writeFile(file, '{"morning":"2026-10-19"}')
  assert.deepEqual(await readKept(file, now, undefined, { keepAside: false }), { value: { morning: '2026-10-19' }, setAside: null, unread: null })
})

test('readKept: a file there that cannot be read, or not kept aside, is named as unread, never taken for "not there"', async t => {
  const dir = await tempDir(t)
  const now = new Date(2026, 9, 19, 23, 5, 9).getTime()
  const file = join(dir, 'finished.json')
  await writeFile(file, '{"B7":1')
  const held = { ...real, readFile: async () => { throw busy('EBUSY') } }
  // B1721: with the error's code, so a caller whose next write would replace the file owes its read (never a torn file's).
  assert.deepEqual(await readKept(file, now, held), { value: null, setAside: null, unread: 'not readable: EBUSY', code: 'EBUSY' })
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
