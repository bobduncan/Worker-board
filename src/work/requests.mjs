// B412: a work call recorded once, also when its answer is slow or cut off. The Workers mod sends each call of the work
// tool with a request id of its own; the board keeps the answer under the chat's session and that id, in memory and in a small
// file, and gives the same answer to a repeat of the id, also after a restart. A repeat that comes while the first is
// still being worked on waits for that one: the call is made once. B934: the answer does not wait for the file. An answer that says the store could not be reached
// (a status of 500 or more) or asks to come back later (408, 423, 429) is not kept: a repeat tries again.

import { open, readFile, rename, rm, writeFile, mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'

import { again, writeUnflushed } from '../write.mjs'
import { outsideCall } from '../callTrace.mjs'

/** How many answers are kept, and for how long: long enough for a repeat after a restart. */
export const MOST_KEPT = 300
export const KEEP_MS = 24 * 60 * 60 * 1000

/** A request id as the mod makes it: letters, digits, `-`, `_`, `.` and `:`, 8 to 100 of them. */
export const isRequestId = value => typeof value === 'string' && /^[\w.:-]{8,100}$/.test(value)

const FILES = { readFile, writeFile, rename, rm, mkdir, open }
/** Refusals that ask to come back later: not the call's answer. */
const LATER = new Set([408, 423, 429])

/**
 * The keeper of the answers by request: `answer(chat, request, run)` gives the kept answer of that chat's request, or
 * runs `run()` once and keeps what it answers. Without a request id (an older mod) it only runs. `file` null keeps them
 * in memory only.
 */
export function requestKeeper({ file = null, clock = Date.now, fs = FILES, most = MOST_KEPT, keepMs = KEEP_MS } = {}) {
  const kept = new Map()
  const running = new Map()
  let loaded = null
  let saving = Promise.resolve()

  /**
   * B1721: a file that is there but can't be read (held by another program, too many open files: tried again first, write.mjs `again`)
   * is no empty one: the load fails, nothing is kept or saved over the file, and the next call reads it again. Only a file that is not
   * there, or a torn one, holds no answers.
   */
  const load = () => {
    loaded ??= (async () => {
      if (file === null) return
      let text = null
      try {
        text = await again(() => fs.readFile(file, 'utf8'))
      } catch (error) {
        if (error?.code !== 'ENOENT') {
          loaded = null
          throw Object.assign(new Error(`the answers of the work calls could not be read (work-requests.json, ${error?.code ?? error?.message}): a call already answered could run twice, so none runs until they are`), { code: error?.code })
        }
      }
      try {
        const raw = JSON.parse(text ?? '')
        for (const one of Array.isArray(raw?.answers) ? raw.answers : []) {
          if (typeof one?.key === 'string' && Number.isFinite(one.at) && one.answer !== undefined && !kept.has(one.key)) kept.set(one.key, { at: one.at, answer: one.answer })
        }
      } catch {
        // no file yet, or a torn one: nothing is kept, and the calls are made as they come
      }
      prune(clock())
    })()
    return loaded
  }

  const prune = now => {
    for (const [key, one] of kept) if (now - one.at > keepMs) kept.delete(key)
    while (kept.size > most) kept.delete(kept.keys().next().value)
  }

  const save = () => {
    if (file === null) return saving
    const answers = [...kept].map(([key, one]) => ({ key, ...one }))
    saving = saving.then(async () => {
      try {
        await fs.mkdir(dirname(file), { recursive: true })
        // B406: flushed beside and put in place, tried again while Windows holds the file.
        await writeUnflushed(file, JSON.stringify({ answers }), fs)
      } catch {
        // kept in memory all the same; a restart forgets it
      }
    })
    return saving
  }

  /** The kept answer of that request, or the one still being made; undefined when there is none. */
  async function known(chat, request) {
    if (!isRequestId(request)) return undefined
    await load()
    const key = `${chat}\n${request}`
    return kept.get(key)?.answer ?? running.get(key)
  }

  async function answer(chat, request, run) {
    if (!isRequestId(request)) return run()
    const key = `${chat}\n${request}`
    const before = await known(chat, request)
    if (before !== undefined) return before
    // Looked at again after the wait: a repeat that came at the same moment may have started it meanwhile.
    if (running.has(key)) return running.get(key)
    if (kept.has(key)) return kept.get(key).answer
    const first = (async () => {
      const done = await run()
      if (done?.ok === true || (Number.isFinite(done?.status) && done.status < 500 && !LATER.has(done.status))) {
        kept.set(key, { at: clock(), answer: done })
        prune(clock())
        // B934 (X93): the answer goes out at once: it is kept in memory, and the file follows (a repeat meanwhile gets it
        // from memory; only a restart in that moment forgets it).
        // B1718 (chat 1's short check, R5): its file calls are no work call's own.
        outsideCall(() => void save())
      }
      return done
    })()
    running.set(key, first)
    try {
      return await first
    } finally {
      running.delete(key)
    }
  }

  // B1721: `load`, the start's read (server.mjs): until it works the board takes no work call.
  return {
    answer, known, saved: () => saving, load,
    /** B1721: reads the file again (a gain: the board that ran the loops wrote it last); what this one keeps in memory stays. */
    reload: () => {
      loaded = null
      return load()
    },
  }
}
