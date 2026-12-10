// Clear after each step (2026-10-23): a worker's conversation is kept on disk when the Workers mod clears it after a
// reported step. The person: "disk space is not a concern. token usage is". So the board writes the log, never the
// model: an exact copy of the transcript (`.jsonl`) and a readable text beside it (`.txt`), each message with its
// time and speaker, all text, every tool call with its full input and every tool result in full, in
// `<project>\.claude\chat-logs\<chat>\<YYYY-MM-DD HHmm> <step>.txt`.
//
// Transcripts grow to hundreds of MB: they are copied by the system and read line by line, never whole. The old
// transcript stays on disk after a /clear, so the copy may finish after the clear; a small journal
// (`data/chat-logs.json`) names each log not finished yet, and the board finishes it after a restart. Once copied,
// nothing here needs Claude Code to keep the old transcript.
//
// The lazy clear (Workers mod 0.31.0, 2026-11-03): one log per (session, step). A clear that did not run is tried again
// at the next hand-over, which saved the log anew each time (B936 and B936-2 on 2026-11-02); now a second save of the same
// pair answers the first log's path, and copies the grown transcript again into those same files. The journal keeps an
// index of the finished logs for that (`done`).

import { createReadStream, createWriteStream } from 'node:fs'
import { copyFile, mkdir, readFile, rename, rm, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { pipeline } from 'node:stream/promises'

import { again, writeUnflushed } from './write.mjs'

/** Where the logs go, in the project's folder. */
export const LOGS_FOLDER = '.claude/chat-logs'
const SESSION_ID = /^[A-Za-z0-9_-]{1,120}$/
const STEP_ID = /^[A-Z]\d{1,6}$/
/** A log not finished after this many tries is given up (its transcript gone, a disk that refuses). */
const MOST_TRIES = 3
/** The journal names at most this many logs: more is a fault elsewhere, never a reason to grow without end. */
const MOST_JOBS = 200

const two = value => String(value).padStart(2, '0')

/** A chat's name as a folder name: only letters, digits and `@+ .-` stay (the board's file viewer opens those). */
export const logFolderName = chat => String(chat ?? '').replace(/[^\w@+ .-]+/g, '-').replace(/^[. -]+|[. -]+$/g, '').slice(0, 80) || 'chat'

/** A log's name without its ending: the local date and time to the minute, and the step: `2026-10-23 1405 B482`. */
export function logBase(ms, step) {
  const at = new Date(ms)
  const stamp = `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}${two(at.getMinutes())}`
  return `${stamp} ${typeof step === 'string' && STEP_ID.test(step) ? step : 'no step'}`
}

/** A time as the log writes it, in the PC's own time: `2026-10-23 14:05:12`. */
export function logTime(ms) {
  if (!Number.isFinite(ms)) return 'time not known'
  const at = new Date(ms)
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}:${two(at.getMinutes())}:${two(at.getSeconds())}`
}

const blocksOf = content => (typeof content === 'string' ? [{ type: 'text', text: content }]
  : Array.isArray(content) ? content.filter(block => block !== null && typeof block === 'object') : [])

/** A picture in a message, named instead of its data: the raw copy beside the log holds the data. */
function pictureText(block) {
  const data = typeof block.source?.data === 'string' ? block.source.data.length : 0
  return `[a picture${typeof block.source?.media_type === 'string' ? `, ${block.source.media_type}` : ''}${data > 0 ? `, ${Math.round((data * 3) / 4 / 1024)} KB` : ''}: in the .jsonl beside this log]`
}

/** What a tool answered, in full: its text, a picture named. */
function resultText(content) {
  if (typeof content === 'string') return content
  return blocksOf(content).map(block => (block.type === 'text' && typeof block.text === 'string' ? block.text
    : block.type === 'image' ? pictureText(block) : JSON.stringify(block, null, 2))).join('\n')
}

/** The words of a message from another chat, and who it names as its sender. */
function crossSession(text) {
  const found = text.match(/<cross-session-message\b([^>]*)>([\s\S]*?)(?:<\/cross-session-message>|$)/)
  if (found === null) return null
  return { from: found[1].match(/\bname="([^"]*)"/)?.[1] ?? found[1].match(/\bfrom="([^"]*)"/)?.[1] ?? null, body: found[2].trim() }
}

/** A slash command's line, as the person would have typed it: `/compact <its words>`. */
function commandLine(text) {
  const name = text.match(/<command-name>([^<]*)<\/command-name>/)?.[1]?.trim()
  if (name === undefined) return null
  const args = text.match(/<command-args>([\s\S]*?)<\/command-args>/)?.[1]?.trim() ?? ''
  return `${name.startsWith('/') ? name : `/${name}`}${args === '' ? '' : ` ${args}`}`
}

/** Who wrote a message that is no tool result and no answer of the chat, and its words. */
function userSpeaker(entry, text) {
  const origin = entry.origin !== null && typeof entry.origin === 'object' ? entry.origin : null
  if (entry.isCompactSummary === true) return { who: 'Summary of the conversation before (compaction)', text }
  const peer = crossSession(text)
  if (peer !== null || origin?.kind === 'peer') {
    const name = (typeof origin?.name === 'string' ? origin.name : null) ?? peer?.from ?? 'another chat'
    return { who: `Message from ${name}`, text: typeof origin?.body === 'string' ? origin.body : peer?.body ?? text }
  }
  if (origin?.kind === 'task-notification' || text.trimStart().startsWith('<task-notification>')) return { who: 'Background notice', text }
  if (text.trimStart().startsWith('<agent-message')) return { who: 'A subagent\'s report', text }
  const command = commandLine(text)
  if (command !== null) return { who: 'Slash command', text: command }
  const output = text.match(/^\s*<local-command-(?:stdout|stderr)>([\s\S]*?)<\/local-command-(?:stdout|stderr)>\s*$/)?.[1]
  if (output !== undefined) return { who: 'Command output', text: output.trim() }
  if (/^\s*<local-command-caveat>/.test(text)) return null
  if (origin?.kind === 'plugin' && origin.asUser === true) {
    return { who: /\((?:typed|answered) on the worker board\b/.test(text) ? 'The person, on the worker board' : 'The worker board', text }
  }
  if (entry.isMeta === true) return { who: 'App note', text }
  if (origin === null || origin.kind === 'human') return { who: 'The person', text }
  if (origin.kind === 'plugin') return { who: typeof origin.name === 'string' ? `Mod ${origin.name}` : 'A mod', text }
  return { who: `${String(origin.kind)}`, text }
}

/** One message as the log writes it: its time, its speaker, then its words. */
const said = (at, who, text) => `[${logTime(at)}] ${who}:\n${String(text).replace(/\s+$/, '')}\n\n`

/**
 * One line of a transcript as the log writes it ('' for a line of the app's own bookkeeping). `ctx`: `chat`, the
 * name the chat's answers go under, and `tools`, the names of the tool calls so far by their id (filled here).
 */
export function entryText(line, ctx) {
  let entry
  try {
    entry = JSON.parse(line)
  } catch {
    return `[a line of the transcript that could not be read: ${line.length} characters; the last line may have been cut off while it was written]\n\n`
  }
  if (entry === null || typeof entry !== 'object') return ''
  const at = Date.parse(entry.timestamp)
  const side = entry.isSidechain === true ? '(subagent) ' : ''
  if (entry.type === 'system') {
    if (entry.subtype === 'compact_boundary') return `[${logTime(at)}] --- the conversation was compacted here (${entry.compactMetadata?.trigger ?? 'how not known'}) ---\n\n`
    return typeof entry.content === 'string' && entry.content.trim() !== '' && entry.subtype !== 'stop_hook_summary' ? said(at, 'App', entry.content) : ''
  }
  if (entry.type === 'summary' && typeof entry.summary === 'string') return said(at, 'Summary', entry.summary)
  if (entry.type === 'attachment') {
    const held = entry.attachment
    if (held?.type === 'queued_command' && typeof held.prompt === 'string') {
      const speaker = userSpeaker({ origin: held.origin ?? null, isMeta: false }, held.prompt)
      return speaker === null ? '' : said(at, `${side}${speaker.who} (arrived during the turn)`, speaker.text)
    }
    if (held?.type === 'hook_additional_context' && Array.isArray(held.content)) {
      const words = held.content.filter(one => typeof one === 'string' && one.trim() !== '').join('\n\n')
      return words === '' ? '' : said(at, `${side}Context from a hook`, words)
    }
    return ''
  }
  if (entry.type !== 'user' && entry.type !== 'assistant') return ''
  const blocks = blocksOf(entry.message?.content)
  const parts = []
  if (entry.type === 'assistant') {
    for (const block of blocks) {
      if (block.type === 'text' && typeof block.text === 'string' && block.text.trim() !== '') parts.push(said(at, `${side}${ctx.chat}`, block.text))
      else if (block.type === 'thinking' && typeof block.thinking === 'string' && block.thinking.trim() !== '') parts.push(said(at, `${side}${ctx.chat} (thinking)`, block.thinking))
      else if (block.type === 'tool_use' || block.type === 'server_tool_use') {
        const name = typeof block.name === 'string' ? block.name : 'a tool'
        if (typeof block.id === 'string') ctx.tools.set(block.id, name)
        parts.push(said(at, `${side}${ctx.chat} calls ${name}`, JSON.stringify(block.input ?? {}, null, 2)))
      } else if (block.type !== 'text' && block.type !== 'thinking' && block.type !== 'redacted_thinking') {
        parts.push(said(at, `${side}${ctx.chat} (${String(block.type)})`, JSON.stringify(block, null, 2)))
      }
    }
    return parts.join('')
  }
  for (const block of blocks) {
    if (block.type === 'tool_result') {
      const name = ctx.tools.get(block.tool_use_id) ?? 'a tool'
      parts.push(said(at, `${side}Result of ${name}${block.is_error === true ? ' (an error)' : ''}`, resultText(block.content)))
    } else if (block.type === 'text' && typeof block.text === 'string' && block.text.trim() !== '') {
      const speaker = userSpeaker(entry, block.text)
      if (speaker !== null) parts.push(said(at, `${side}${speaker.who}`, speaker.text))
    } else if (block.type === 'image') parts.push(said(at, `${side}${userSpeaker(entry, '')?.who ?? 'The person'}`, pictureText(block)))
  }
  return parts.join('')
}

/**
 * Writes the text log of a transcript, read line by line: to `<txt>.part`, put in place once whole. `about`:
 * `chat`, `session`, `step`, `at` (when the clear was asked).
 */
export async function writeTextLog(jsonl, txt, about) {
  const part = `${txt}.part`
  const ctx = { chat: about.chat, tools: new Map() }
  const head = `The conversation of ${about.chat} (session ${about.session}), saved ${logTime(about.at)} when it was cleared after ${typeof about.step === 'string' && STEP_ID.test(about.step) ? `its reported step ${about.step}` : 'a step'}.\n`
    + 'Every message with its time and speaker, every tool call with its input and every tool result in full. '
    + `The exact transcript is beside it: ${txt.replace(/\.txt$/, '.jsonl').split(/[\\/]/).at(-1)}.\n\n`
  const lines = createInterface({ input: createReadStream(jsonl, { encoding: 'utf8' }), crlfDelay: Infinity })
  await pipeline(async function* () {
    yield head
    for await (const line of lines) {
      if (line.trim() === '') continue
      const text = entryText(line, ctx)
      if (text !== '') yield text
    }
  }, createWriteStream(part, { encoding: 'utf8' }))
  await rename(part, txt)
}

const exists = path => stat(path).then(() => true, () => false)

/** A session a cleared chat left, still to be read to its end: its id, the chat, when it was cleared. */
const isLeft = one => one !== null && typeof one === 'object' && typeof one.session === 'string' && SESSION_ID.test(one.session)
  && typeof one.chat === 'string' && one.chat !== '' && Number.isFinite(one.at)

/**
 * Review of clear after each step: the sessions cleared chats left, for the task times and the spending, which read a
 * lane's session only: the ones the keeper names (each save-log) and the ones the state follows (`movedFrom`), once each
 * by session, never a lane's own session. `[{ session, name }]`.
 */
export function leftSubjects(kept, movedFrom, lanes = []) {
  const own = new Set(lanes)
  const seen = new Map()
  for (const one of [...(kept ?? []).map(left => ({ session: left.session, name: left.chat })), ...(movedFrom ?? [])]) {
    if (typeof one?.session !== 'string' || !SESSION_ID.test(one.session) || typeof one.name !== 'string' || own.has(one.session) || seen.has(one.session)) continue
    seen.set(one.session, { session: one.session, name: one.name })
  }
  return [...seen.values()]
}

/** Review of clear after each step: a left session's transcript is read to its end by both readers, or is gone. */
export const isReadOut = ({ size, taskOffset, spendingOffset }) => size === null || (taskOffset >= size && spendingOffset >= size)

/**
 * The lazy clear (Workers mod 0.31.0, the brief's D8): one log per (session, step). The journal's index of the logs finished
 * for a step (`done`): `{ session, step, chat, source, jsonl, txt, log, at, size }`, `size` the bytes copied (null: not
 * known). Only one with every field it needs is kept; at most MOST_DONE, the newest.
 */
const isDone = one => one !== null && typeof one === 'object' && typeof one.session === 'string' && SESSION_ID.test(one.session)
  && typeof one.step === 'string' && STEP_ID.test(one.step) && ['chat', 'source', 'jsonl', 'txt', 'log'].every(key => typeof one[key] === 'string' && one[key] !== '')
  && Number.isFinite(one.at) && (one.size === null || Number.isFinite(one.size))
const MOST_DONE = 200

/** A job of the journal as it was read: only one with every field it needs is kept. */
const isJob = job => job !== null && typeof job === 'object' && ['copy', 'text'].includes(job.state)
  && ['id', 'chat', 'session', 'source', 'jsonl', 'txt', 'log'].every(key => typeof job[key] === 'string' && job[key] !== '') && Number.isFinite(job.at)

/**
 * The board's keeper of the chat logs. `file` is the journal, `project` the project's folder, `transcripts` the
 * folder of the app's transcripts. `save({ chat, session, step })` puts a log in the journal and starts it (the copy
 * runs on after the answer); `resume()` starts every log the journal names (at the board's start, B529: only in the
 * board process that runs the loops); `reload()` forgets what was read, so the next call reads the journal again; `idle()` waits
 * until the logs started are written; `failed` hears a log given up; `track(words, fn)` runs each log's writing (B934).
 */
export function chatLogKeeper({ file, project, transcripts, clock = Date.now, failed = () => {}, track = (words, fn) => fn() }) {
  let jobs = null
  /** The sessions cleared chats left, still to be read to their ends (`leftSubjects`). */
  let left = []
  /** D8: the logs finished for a (session, step), newest last (`isDone`). */
  let done = []
  let queue = Promise.resolve()
  let journal = Promise.resolve()
  // Read once: two callers at the board's start share the one reading, so neither puts the other's job out.
  let loading = null

  const load = () => {
    loading ??= (async () => {
      // B1721: a journal that is there but can't be read (held, too many open files: tried again first) is no empty one: the load
      // fails and the next call reads it again, so no save replaces it with only its own log and an unfinished log is never forgotten.
      let text = null
      try {
        text = await again(() => readFile(file, 'utf8'))
      } catch (error) {
        if (error?.code !== 'ENOENT') {
          loading = null
          throw Object.assign(new Error(`the journal of the chat logs could not be read (chat-logs.json, ${error?.code ?? error?.message})`), { code: error?.code })
        }
      }
      try {
        const raw = JSON.parse(text ?? '')
        jobs = (Array.isArray(raw?.jobs) ? raw.jobs : []).filter(isJob)
        left = (Array.isArray(raw?.left) ? raw.left : []).filter(isLeft)
        done = (Array.isArray(raw?.done) ? raw.done : []).filter(isDone).slice(-MOST_DONE)
      } catch {
        // No journal yet, or a torn one: nothing is unfinished that it can name.
        jobs ??= []
      }
      return jobs
    })()
    return loading
  }
  /** The journal as it is now, written one write after the other. */
  const keep = () => {
    const text = `${JSON.stringify({ jobs: jobs ?? [], left, done }, null, 2)}\n`
    const write = journal.catch(() => {}).then(async () => {
      await mkdir(dirname(file), { recursive: true })
      // B934: the journal, written at every save-log and step of a log: no flush (a power cut may lose its last entry).
      await writeUnflushed(file, text)
    })
    journal = write.catch(() => {})
    return write
  }

  async function work(job) {
    try {
      if (job.state === 'copy') {
        await mkdir(dirname(job.jsonl), { recursive: true })
        // The system copies the file: the board never holds it.
        await copyFile(job.source, `${job.jsonl}.part`)
        await rename(`${job.jsonl}.part`, job.jsonl)
        job.state = 'text'
        await keep()
      }
      // From here on only the copy is read: the app may delete the old transcript.
      await writeTextLog(job.jsonl, job.txt, job)
      jobs = (jobs ?? []).filter(one => one !== job)
      // D8: the finished log of its (session, step), for a second save of the same pair.
      if (job.step !== null && STEP_ID.test(job.step ?? '')) {
        const size = await stat(job.jsonl).then(found => found.size, () => null)
        const kept = { session: job.session, step: job.step, chat: job.chat, source: job.source, jsonl: job.jsonl, txt: job.txt, log: job.log, at: job.at, size }
        done = [...done.filter(one => !(one.session === job.session && one.step === job.step)), kept].slice(-MOST_DONE)
        // A second save came while it was written: copied again into the same files once the transcript has grown since.
        if (job.again === true) await copyAgain(kept)
      }
      await keep()
    } catch (error) {
      job.tries = (job.tries ?? 0) + 1
      job.why = String(error?.code ?? error?.message ?? error).slice(0, 200)
      // A transcript that is gone before it was copied cannot be copied later.
      const isGone = job.state === 'copy' && !(await exists(job.source))
      if (isGone || job.tries >= MOST_TRIES) {
        jobs = (jobs ?? []).filter(one => one !== job)
        // D8 (the Task 3 review): a log of a step given up after its copy keeps its paths: the next save of that pair copies
        // again into them (its size not known), never a -2 file beside it.
        if (job.state === 'text' && typeof job.step === 'string' && STEP_ID.test(job.step)) {
          done = [...done.filter(one => !(one.session === job.session && one.step === job.step)), { session: job.session, step: job.step, chat: job.chat, source: job.source, jsonl: job.jsonl, txt: job.txt, log: job.log, at: job.at, size: null }].slice(-MOST_DONE)
        }
        failed(job, error)
      }
      await keep().catch(() => {})
      await rm(`${job.jsonl}.part`, { force: true }).catch(() => {})
      await rm(`${job.txt}.part`, { force: true }).catch(() => {})
    }
  }
  // B934: each log's writing is a job of the board, for its stall log (stalls.mjs).
  const tracked = job => track(`chat log of ${job.chat} (${job.state})`, () => work(job))
  const run = job => {
    queue = queue.then(() => tracked(job), () => tracked(job))
    return queue
  }

  /**
   * D8: the finished log of a (session, step) copied again into its own files (never a `-2` file) when its transcript has
   * grown since it was copied: a new job of the journal with the same paths. The job, or null (not grown, gone, too many).
   */
  async function copyAgain(finished) {
    const size = await stat(finished.source).then(found => found.size, () => null)
    if (size === null || (Number.isFinite(finished.size) && size <= finished.size) || (jobs ?? []).length >= MOST_JOBS) return null
    if ((jobs ?? []).some(one => one.session === finished.session && one.step === finished.step)) return null
    const at = clock()
    const job = { id: `${finished.session}-${at}`, chat: finished.chat, session: finished.session, step: finished.step, at, state: 'copy', source: finished.source, jsonl: finished.jsonl, txt: finished.txt, log: finished.log }
    jobs = [...(jobs ?? []), job]
    void run(job)
    return job
  }

  /** The answer of a save: the log's path in the project and its full paths. */
  const savedAs = job => ({ ok: true, result: { text: `Saving the conversation to ${job.txt}.`, log: job.log, file: job.txt, jsonl: job.jsonl } })

  /** A free name for a new log of `chat`: `<base>`, else `<base>-2`, ... */
  async function freeName(folder, base) {
    const known = new Set((jobs ?? []).map(one => one.txt))
    for (let n = 1; n < 100; n += 1) {
      const name = n === 1 ? base : `${base}-${n}`
      const txt = join(folder, `${name}.txt`)
      if (!known.has(txt) && !(await exists(txt)) && !(await exists(join(folder, `${name}.jsonl`)))) return name
    }
    return `${base}-${clock()}`
  }

  /**
   * One log to keep: `{ ok, result: { text, log, file, jsonl } }`, `log` the path in the project as the board's file
   * viewer opens it, `file` and `jsonl` the full paths; or `{ ok: false, status, why }`. The answer comes once the
   * journal names it: the copy goes on after it.
   */
  /** D8 (the Task 3 review): one save at a time, so two of the same pair in one tick never both pass the check. */
  let saving = Promise.resolve()
  function save(asked) {
    const once = saving.then(() => saveOnce(asked), () => saveOnce(asked))
    saving = once.catch(() => {})
    return once
  }

  async function saveOnce({ chat, session, step }) {
    if (typeof chat !== 'string' || chat.trim() === '') return { ok: false, status: 400, why: 'Name the chat.' }
    if (typeof session !== 'string' || !SESSION_ID.test(session)) return { ok: false, status: 400, why: 'Name the session.' }
    if (typeof project !== 'string' || project === '' || typeof transcripts !== 'string' || transcripts === '') return { ok: false, status: 503, why: 'This board keeps no chat logs: it knows no project or transcripts folder.' }
    const source = join(transcripts, `${session}.jsonl`)
    if (!(await exists(source))) return { ok: false, status: 404, why: `No transcript of this session (${session}): nothing to keep.` }
    await load()
    // The lazy clear (D8): one log per (session, step). A second save of the same pair answers the first log's path and
    // writes no new file: one still being written is copied again once it is done (when the transcript grew meanwhile),
    // one finished is copied again into its own files now when the transcript grew since. No step named: no such check.
    const stepId = typeof step === 'string' && STEP_ID.test(step) ? step : null
    if (stepId !== null) {
      const open = jobs.find(one => one.session === session && one.step === stepId)
      const finished = open === undefined ? done.findLast(one => one.session === session && one.step === stepId) : undefined
      if (open !== undefined || finished !== undefined) {
        if (open !== undefined) open.again = true
        else await copyAgain(finished)
        if (!left.some(one => one.session === session)) left.push({ session, chat: chat.trim(), at: clock() })
        await keep().catch(() => {})
        return savedAs(open ?? finished)
      }
    }
    if (jobs.length >= MOST_JOBS) return { ok: false, status: 503, why: 'Too many chat logs wait to be written: none is taken now.' }
    const at = clock()
    const folderName = logFolderName(chat)
    const folder = join(project, ...LOGS_FOLDER.split('/'), folderName)
    const name = await freeName(folder, logBase(at, step))
    const job = {
      id: `${session}-${at}`, chat: chat.trim(), session, step: typeof step === 'string' && STEP_ID.test(step) ? step : null, at, state: 'copy', source,
      jsonl: join(folder, `${name}.jsonl`), txt: join(folder, `${name}.txt`), log: `${LOGS_FOLDER}/${folderName}/${name}.txt`,
    }
    jobs.push(job)
    // The session is read on to its end for the task times and the spending: its last lines come after this.
    if (!left.some(one => one.session === session)) left.push({ session, chat: job.chat, at })
    try {
      await keep()
    } catch (error) {
      jobs = jobs.filter(one => one !== job)
      return { ok: false, status: 500, why: `The journal of the chat logs could not be written (${String(error?.code ?? error?.message ?? error).slice(0, 80)}).` }
    }
    void run(job)
    return savedAs(job)
  }

  /** Starts every log the journal names: the board was stopped before they were written. */
  async function resume() {
    await load()
    for (const job of [...jobs]) void run(job)
    return queue
  }

  /**
   * B529: reads the journal again at the next call, for a board process that gains the loops: the one that ran them
   * wrote it last (logs it finished, logs it began), so what this one read before is old. Only between runs: a log
   * still being written keeps its place.
   */
  async function reload() {
    await queue.catch(() => {})
    await journal
    loading = null
    jobs = null
    left = []
    done = []
  }

  /** The sessions cleared chats left, still to be read to their ends. */
  async function leftSessions() {
    await load()
    return left.map(one => ({ ...one }))
  }

  /** A left session read to its end: it is no longer named. */
  async function readOut(session) {
    await load()
    if (!left.some(one => one.session === session)) return
    left = left.filter(one => one.session !== session)
    await keep()
  }

  // B1721: `load`, the start's read of the journal (server.mjs): until it works the loops wait.
  return { save, resume, reload, load, leftSessions, readOut, idle: async () => { await queue; await journal }, pending: async () => {
    await load()
    return jobs.map(job => ({ ...job }))
  } }
}
