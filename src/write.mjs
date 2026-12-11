// B406: how the board writes its files. A file is written beside, flushed to disk and put in place by a rename, so a
// write cut off by a restart or a power cut leaves the old file whole; Windows may hold a file for a moment (a virus
// scanner, the search indexer, or any program that reads it: Windows refuses a rename over a file somebody has open, also
// for an ordinary read), so a rename, a delete or an append is tried again on EPERM, EBUSY and EACCES. B1707: so is a
// shortage of open files (EMFILE, ENFILE): each try of a new file takes a new name, as a failed open has made its file
// already; a long shortage gives up after about 0.45 s, with nothing emptied, torn or left beside. So a kept file is never
// replaced by a plain writeFile: that empties the file first, and a shortage then leaves it empty. An
// appended record starts on a line of its own, also after a line torn by a power cut. A kept file that does not parse
// is set aside at the board's start instead of stopping it.

import { randomBytes } from 'node:crypto'
import { appendFile, open, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

import { timed, waitPart } from './callTrace.mjs'

const files = { open, writeFile, rename, rm, readFile, appendFile, readdir, stat }

/** The codes with which Windows refuses a file it holds for a moment. */
export const BUSY = ['EPERM', 'EBUSY', 'EACCES']
/**
 * B1707: too many open files, in this process (EMFILE) or on the PC (ENFILE). Tried again as BUSY is, but a list of its own,
 * never in BUSY: the loop claim (supervisor/claimFile.mjs, loop.mjs takeClaim) reads BUSY as another process's claim, and
 * would answer a shortage with "not mine" and no error.
 */
export const SHORT = ['EMFILE', 'ENFILE']

/**
 * `work()`, tried again while Windows holds the file or no file can be opened (B1707): five tries in all, waiting
 * `waitMs` times the try in between, or `pause(at)` after try `at` when given (moveInPlace's: `renamePause`). Any other
 * error (a file that is not there) is no reason to try again. These waits end on the clock's tick (below); only the
 * rename's come off it.
 */
export async function again(work, { tries = 5, waitMs = 40, pause = at => new Promise(done => setTimeout(done, waitMs * at)) } = {}) {
  for (let at = 1; ; at += 1) {
    try {
      return await work()
    } catch (error) {
      if (at >= tries || !(BUSY.includes(error?.code) || SHORT.includes(error?.code))) throw error
      await pause(at)
    }
  }
}

/**
 * B467: for a read's catch, `read().catch(absentAs(value))`: a file or folder that is not there gives `value`; any
 * other error (held by Windows, not readable) goes on, so it is never taken for "nothing there".
 */
export const absentAs = value => error => {
  if (error?.code === 'ENOENT') return value
  throw error
}

/** A new name beside `file`, for the text that will take its place. */
export const besideOf = file => `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`

/**
 * Writes `data` to `beside`, a file that must not be there yet, and flushes it to disk (`flush` false: not, B934).
 * Without `fs.open` (a test's files in memory) it is written plainly.
 */
export async function writeNew(beside, data, fs = files, { flush = true } = {}) {
  // B1718: each file call timed for the work call under way (callTrace.mjs): the write, the flush and the close apart.
  if (typeof fs.open !== 'function') return timed(() => fs.writeFile(beside, data, { flag: 'wx' }), { wait: 'write', op: 'write', file: beside })
  const handle = await timed(() => fs.open(beside, 'wx'), { wait: 'write', op: 'open', file: beside })
  try {
    await timed(() => handle.writeFile(data), { wait: 'write', op: 'write', file: beside })
    if (flush) await timed(() => handle.sync(), { wait: 'flush', op: 'flush', file: beside })
  } finally {
    await timed(() => handle.close(), { wait: 'write', op: 'close', file: beside })
  }
}

/**
 * B1707: the new text in a file of its own beside `file`, written as `writeNew` does: its name. Tried again as `again` does;
 * each try takes a new name and the failed one is removed, as an open that fails for a shortage of open files (EMFILE) has
 * made its file already, and the same name would then give EEXIST.
 */
export const writeBeside = (file, data, fs = files, options = {}) => again(async () => {
  const beside = besideOf(file)
  try {
    await writeNew(beside, data, fs, options)
    return beside
  } catch (error) {
    await removeFile(beside, fs, { force: true }).catch(() => {})
    throw error
  }
})

/**
 * The rename's tries: 2026-11-13 20:59, right after the PC woke, the loop lock's rename got EPERM beyond five tries (an indexer or a
 * virus scanner held the file for a second or more): seven waits of 60 ms times the wait (about 1.7 s in all), the last of the tries.
 * B1707 (F126, 2026-12-01): Windows refuses a rename over a file while any program has it open, also for an ordinary read, and all
 * timers on the PC end on one clock tick (about every 15.6 ms; 64 to 71% of one program's timers ended within 1 ms of another's). So
 * a try right after a timer meets the readers that woke with it: with one program that read every 20 ms, 3 of 85 writes failed for
 * good. Now ten quick tries come first (a timer of 1 ms before each), then the seven waits as before, and after each timer a random
 * 0 to 16 ms pass without one, a turn of the loop at a time (setImmediate), so the try comes off the tick: no write failed then with
 * 2 to 16 readers every 20 ms. It blocks nothing else in the process, costs at most 16 ms of one core per refused try, and never
 * gives up earlier than before. What stays: a reader that never pauses (3 of 54 writes failed with one), and a read that stands
 * still for over about 2 s.
 */
export const RENAME_TRIES = 8
export const RENAME_WAIT_MS = 60
/** B1707: the quick tries, before the seven waits. A reader holds the file a few ms at a time, so one of them falls between two reads. */
export const RENAME_QUICK = 10
/** B1707: Windows ends all timers on one clock tick, about every 15.6 ms: the longest random part after a timer. */
export const TICK_MOST_MS = 16
/**
 * B1707: the wait after the rename's try `at`: a timer (1 ms for the quick tries, then 60 ms times the wait as before), then a
 * random 0 to TICK_MOST_MS without a timer, a turn of the loop at a time, so the next try is off the clock's tick.
 */
export async function renamePause(at, { random = Math.random, timer = ms => new Promise(done => setTimeout(done, ms)), now = () => performance.now(), turn = () => new Promise(done => setImmediate(done)) } = {}) {
  await timer(at <= RENAME_QUICK ? 1 : (at - RENAME_QUICK) * RENAME_WAIT_MS)
  for (const end = now() + random() * TICK_MOST_MS; now() < end;) await turn()
}
/**
 * Puts `beside` in the place of `file`: a rename, tried again while Windows holds either (B1707: quick tries first, off the tick).
 * B1718: timed as the wait `rename` with every try and pause, each try a file call of its own.
 */
export const moveInPlace = (beside, file, fs = files, pause = renamePause) => waitPart('rename', () => again(() => timed(() => fs.rename(beside, file), { op: 'rename', file }), { tries: RENAME_QUICK + RENAME_TRIES, pause: at => pause(at) }))

/** A file beside `file` as `besideOf` names them (`<file>.<pid>.<8 hex>.tmp`). */
const BESIDE = /\.\d{1,10}\.[0-9a-f]{8}\.tmp$/
/**
 * Sweeps the files left beside `file` by writes that were cut off (a rename that failed for good, a board killed mid-write): those
 * older than `olderThanMs` (a write under way is young). Answers the names removed; a folder that cannot be read answers none.
 */
export async function sweepBeside(file, fs = files, { olderThanMs = 60_000, now = Date.now() } = {}) {
  const dir = dirname(file)
  const name = basename(file)
  let names
  try {
    names = await fs.readdir(dir)
  } catch {
    return []
  }
  const removed = []
  for (const one of names) {
    if (!one.startsWith(`${name}.`) || !BESIDE.test(one.slice(name.length))) continue
    try {
      const age = now - (await fs.stat(join(dir, one))).mtimeMs
      if (age < olderThanMs) continue
      await removeFile(join(dir, one), fs, { force: true })
      removed.push(one)
    } catch {
      // held, or gone meanwhile: left for the next start
    }
  }
  return removed
}

/** Takes a file away, tried again while Windows holds it. */
export const removeFile = (file, fs = files, options = undefined) => timed(() => again(() => fs.rm(file, options)), { wait: 'write' })

/**
 * `data` as the whole of `file`, or the file as it was: written beside, flushed, put in place. Throws when it could
 * not be written, and leaves nothing beside it. `flush` false: see `writeUnflushed`.
 */
export async function writeAtomic(file, data, fs = files, { flush = true } = {}) {
  const beside = await writeBeside(file, data, fs, { flush })
  try {
    await moveInPlace(beside, file, fs)
  } catch (error) {
    await removeFile(beside, fs, { force: true }).catch(() => {})
    throw error
  }
}

/**
 * B934 (X93: on 2026-11-02 the board's flushes of its own bookkeeping files took up to 6 s each while the workers handed
 * over, and held node's file threads, so every work call waited behind them): a file the board keeps for itself and
 * writes often (the loop lock's heartbeat, the chats' reports, the work calls' answers, ...) is written beside and put in
 * place WITHOUT the flush. A board cut off mid-write still leaves it whole (the rename); a power cut may lose its last
 * seconds, which the board makes again. The work store, the goal map and what the person writes keep the flush.
 */
export const writeUnflushed = (file, data, fs = files) => writeAtomic(file, data, fs, { flush: false })

/** Whether `file` ends a line: not there, empty, or its last byte a line end. */
async function endsLine(file, fs) {
  if (typeof fs.open !== 'function') {
    const text = await fs.readFile(file, 'utf8').catch(absentAs(''))
    return text === '' || text.endsWith('\n')
  }
  let handle
  try {
    handle = await again(() => fs.open(file, 'r'))
  } catch (error) {
    if (error?.code === 'ENOENT') return true
    throw error
  }
  try {
    const { size } = await handle.stat()
    if (size === 0) return true
    const last = Buffer.alloc(1)
    await handle.read(last, 0, 1, size - 1)
    return last[0] === 0x0a
  } finally {
    await handle.close()
  }
}

/**
 * Appends `text` (one or more lines) to `file`, ending its last line first when a restart or a power cut tore it, so
 * the next record is never swallowed by the torn one. Nothing to append writes nothing.
 */
export async function appendLines(file, text, fs = files) {
  if (text === '') return
  const lines = text.endsWith('\n') ? text : `${text}\n`
  // B1718: timed as the wait `write`; the look at its last byte one read, the append one write.
  await waitPart('write', async () => {
    const start = await timed(() => endsLine(file, fs), { op: 'read', file }) ? '' : '\n'
    await again(() => timed(() => fs.appendFile(file, `${start}${lines}`), { op: 'write', file }))
  })
}

const pad = value => String(value).padStart(2, '0')
/** This machine's time as a file name takes it: `20261019-230509`. */
export const stampOf = ms => {
  const at = new Date(ms)
  return `${at.getFullYear()}${pad(at.getMonth() + 1)}${pad(at.getDate())}-${pad(at.getHours())}${pad(at.getMinutes())}${pad(at.getSeconds())}`
}

/** B1864: the code of a torn file that a read which writes nothing left where it was (`readKept` with `keepAside` false). */
export const TORN = 'torn'

/**
 * A JSON file the board keeps and reads at its start: `{ value, setAside, unread }`. Not there: value null, nothing
 * else. One that does not parse (torn by a restart or a power cut) is kept aside as `<file>.broken-<time>` and the
 * board starts without it: `setAside` names that file. One that is there but could not be read, or not kept aside, is
 * `unread` (why, in a few words): the board starts without it too, and its next write replaces it. `parse(text)` parses the text
 * (B1638: timed, for a file the Supervisor's sync reads). B1708: `missing` is true only for a file that is not there (ENOENT).
 * B1721: one that could not be read also gives `code`, its error's (EBUSY, EMFILE, ...). Its value null is no empty file: a caller
 * whose next write would replace the file reads it again first (server.mjs, the start's files), and writes nothing over it until then.
 * B1864: `keepAside` false (the owed read of a board process that does not run the loops, which writes nothing): a torn file is not
 * moved aside but is `code` TORN, so it stays owed and the process that runs the loops keeps it aside as before.
 */
export async function readKept(file, now, fs = files, { parse = JSON.parse, keepAside = true } = {}) {
  let text
  try {
    text = await again(() => fs.readFile(file, 'utf8'))
  } catch (error) {
    if (error?.code === 'ENOENT') return { value: null, setAside: null, unread: null, missing: true }
    return { value: null, setAside: null, unread: `not readable: ${error?.code ?? error?.message}`, code: typeof error?.code === 'string' ? error.code : 'not readable' }
  }
  try {
    return { value: parse(text.replace(/^\uFEFF/, '')), setAside: null, unread: null }
  } catch {
    if (!keepAside) return { value: null, setAside: null, unread: 'torn, not read yet', code: TORN }
    const aside = `${file}.broken-${stampOf(now)}`
    try {
      await moveInPlace(file, aside, fs)
      return { value: null, setAside: aside, unread: null }
    } catch (error) {
      return { value: null, setAside: null, unread: `torn, and not kept aside: ${error?.code ?? error?.message}` }
    }
  }
}
