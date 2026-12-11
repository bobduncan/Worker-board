// B465: the loop of the board's own list of the ways work got stuck (the repair rules, rules/repair.mjs). The person,
// 2026-10-21 (I50): "i want a structural fix for preventing this it gets stuck, of the out of sync button verifies this
// as well". The board runs the list every few minutes (index.mjs `start`) and makes the safe fixes itself; "Out of
// sync?" runs it at once. What it cannot fix goes to the main chat as one note, never twice for the same thing.
//
// The supervisor (spec 2026-10-24): moved here from src/work/sync.mjs without changing what it finds or does: the
// runner and its one run at a time (`syncRunner`), the fixes (`applySync`), and one loop per project (`loopOwner`,
// `readLoopLock`, `mayRunLoop`, `loopGate`; B482, B487, B488, B489). Since B488 that lock gates every loop of the board,
// not the list alone: server.mjs builds its gate from `loopOwner` and `loopGate` (re-exported by index.mjs) and gives
// it to the supervisor as its port `owns`. The runner reads the view, runs the rules over it, and acts only through the
// ports it is given.
//
// B1603/B1638: the run's parts are timed as blocks of the job 'sync' in the board's marks (src/rebuildMarks.mjs), so a stall names
// the part that held the loop: here the view, each rule, the memory and the fixes (`syncRunner`, `applySync`); the store's read,
// the JSON of sync.json and supervisor.json (syncRead, syncWrite, memoryRead, memoryWrite) and the children's thread for git and the
// process listing are wired in one place, syncPorts.mjs, which server.mjs calls.

import { UNMARKED } from '../rebuildMarks.mjs'
import { BUSY } from '../write.mjs'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { heavyRoot } from '../heavyRoot.mjs'
import { browserMemory, watchBrowsers } from './browsers.mjs'
import { CHECKS, REPAIR_RULES } from './rules/repair.mjs'
import { buildView } from './view.mjs'
import { seenKeysOf } from '../testQueue.mjs'

const MIN = 60_000

/** How often the board runs the list by itself. */
export const SYNC_EVERY_MS = 3 * MIN

const pad = n => String(n).padStart(2, '0')
const clockOf = ms => `${pad(new Date(ms).getHours())}:${pad(new Date(ms).getMinutes())}`

/** B482: how long the loop's lock (`mayRunLoop`) holds without a run of its owner. */
export const LOOP_LOCK_MS = 2 * SYNC_EVERY_MS + MIN

/**
 * B482: one loop per project. `lock` is what the project's lock file holds (`{ pid, port, at }`, or null): this board
 * process (`me`) may run the list when there is none, it is its own, or its owner has not run for LOOP_LOCK_MS (gone).
 */
export function mayRunLoop(lock, me, now) {
  if (lock === null || typeof lock !== 'object' || !Number.isFinite(lock.at)) return true
  return lock.pid === me || now - lock.at > LOOP_LOCK_MS
}

/**
 * B487: what the project's lock file holds, read through `read` (a function giving its text). None, or one cut off
 * mid-write (not JSON), is null: taken over like a dead one. Any other failure is thrown, for the loop record.
 */
export async function readLoopLock(read) {
  let text
  try {
    text = await read()
  } catch (error) {
    if (error?.code === 'ENOENT') return null
    throw error
  }
  try {
    return JSON.parse(text)
  } catch (error) {
    if (error instanceof SyntaxError) return null
    throw error
  }
}

/**
 * The findings carried out, in their order. `ports`: `unblock(id, on, why)` and `unpin(id)` (the work API as
 * the board: `{ ok, why }`), `recheck(id, why)` (B598: the board's check run again: `{ ok, why }`), `apply(body)` (T9.1.1: the work API as the
 * board, for `qa-task` and the drop of a QA task whose step left review: `{ ok, result, why }`), `wake({ chat, id, text, key })` (the line sent once per key: the message, or null when it
 * went before; it throws when the word could not be written, B1705), `person({ of, text })` (T9.4: a note to the person about `of`, a board note of the supervisor's: `{ ok, why }`), `clean(leftover)` (worktree clean-up: `{ ok, why }`). `noted` the keys the main chat was told of before (a failed wake's or hand's
 * note has a key of its own, B1705).
 * Answers `{ rows, note, keys, fine }`: a row per finding (`{ check, status, text }`, status Fixed, Woke, Sent, For
 * Main, Cleaned or Left), the lines of the one note to the main chat (what it was not told before), their keys, and
 * how many checks found nothing (a check that only lists, Left, counts as one that found nothing).
 * B1638: its own synchronous work is timed as a part of sync's (`mark`, rebuildMarks.mjs `span`): `own.off` ends the stretch before
 * each await of a port and `own.on` begins the next after it, so a port's work and the wait for it are never counted as its own.
 */
/**
 * B1693 (chat 1's review): old-hold's failed words of a key closed as dropped before its note to Main, one by one, each by the outbox's
 * own close in its own turn (only a word still waiting, or failed with no copy: store.mjs `close`). False as soon as one is not closed
 * (sent again as a copy meanwhile, taken): no note this run, the rule decides anew at its next look. The server's port `closeWords`.
 */
export async function closeWordsIn(outbox, ids, why, now) {
  for (const id of ids) if (!(await outbox.close(id, 'dropped', why, now))) return false
  return true
}

/** A wake through its port: `{ message, why }`, the message or null (sent before), and why it failed when it threw (B1705: also a word that could not be written). */
const wakeBy =(ports, one) => Promise.resolve().then(() => ports.wake(one))
  .then(message => ({ message: message ?? null, why: null }), error => ({ message: null, why: error instanceof Error ? error.message : String(error) }))

export async function applySync(findings, ports, noted = new Set(), { mark = UNMARKED } = {}) {
  const own = mark.span('apply')
  try {
    return await carryOut(findings, ports, noted, own)
  } finally {
    own.off()
  }
}

/** `applySync`'s work; `own` its own synchronous time. */
async function carryOut(findings, ports, noted, own) {
  const rows = []
  const note = []
  const keys = []
  // B1705: a finding's key is used up only once its word or its note is on file. A note about a word that could not be sent goes under a
  // key of its own (`<key> unsent`, `<key> hand unsent`), so the finding's later note still reaches the main chat, once.
  const tell = (one, line, key = one.key) => {
    if (noted.has(key) || keys.includes(key)) return
    keys.push(key)
    note.push(line)
  }
  const row = (one, status, text) => rows.push({ check: one.check, status, text })
  for (const one of findings) {
    const fix = one.fix
    if (fix.do === 'unblock' || fix.do === 'unpin') {
      // Redesign Part 2: the board unpins a task pinned to a chat gone from the list (it waited for that chat only).
      const done = own.on(await own.off(Promise.resolve()
        .then(() => (fix.do === 'unblock' ? ports.unblock(fix.id, fix.on, one.text) : ports.unpin(fix.id)))
        .catch(error => ({ ok: false, why: error instanceof Error ? error.message : String(error) }))))
      if (done?.ok === true) row(one, 'Fixed', `${one.text}: ${fix.do === 'unblock' ? 'unblocked' : 'unpinned'}`)
      else {
        const text = `${one.text}: not fixed (${done?.why ?? 'no answer'})`
        row(one, 'For Main', text)
        // The review: a file changed while it was written is tried again at the next run; nothing for the main chat.
        if (!/changed in the meantime/.test(done?.why ?? '')) tell(one, text)
      }
    } else if (fix.do === 'recheck') {
      // B598: the board's check of a step run again (its base branch equals the remote's now); tried again next run.
      const done = own.on(await own.off(Promise.resolve().then(() => ports.recheck(fix.id, fix.why, fix.again === true ? { again: true } : {}))
        .catch(error => ({ ok: false, why: error instanceof Error ? error.message : String(error) }))))
      if (done?.ok === true) row(one, 'Fixed', `${one.text}: checked again`)
      else row(one, 'For Main', `${one.text}: not checked again (${done?.why ?? 'no answer'})`)
    } else if (fix.do === 'give-back') {
      // Signals change 3: the step of a holder gone from the list goes back on the list, its checkpoint kept (owner-gone);
      // a file that changed while it was written is tried again next run.
      const done = own.on(await own.off(Promise.resolve().then(() => ports.apply({ action: 'advance', id: fix.id, to: 'refined', giveBack: { chat: fix.chat, why: fix.why, gone: true } }))
        .catch(error => ({ ok: false, why: error instanceof Error ? error.message : String(error) }))))
      if (done?.ok === true) row(one, 'Fixed', `${one.text}: given back, its checkpoint kept`)
      else {
        const text = `${one.text}: not given back (${done?.why ?? 'no answer'})`
        row(one, 'For Main', text)
        if (!/changed in the meantime/.test(done?.why ?? '')) tell(one, text)
      }
    } else if (fix.do === 'qa' || fix.do === 'qa-drop' || fix.do === 'qa-end') {
      // T9.1.1: the board makes the Quality Assurance task of a step that waits for its check, drops the one of a step that left
      // review or is not due (as the board: the work API lets it drop its own task), or ends the one whose check was filed but whose
      // close failed (`qa-end`); a file that changed while it was written is tried again next run.
      const body = fix.do === 'qa' ? { action: 'qa-task', id: fix.id } : fix.do === 'qa-end' ? { action: 'qa-end', id: fix.id } : { action: 'drop', id: fix.id, why: fix.why }
      const done = own.on(await own.off(Promise.resolve().then(() => ports.apply(body))
        .catch(error => ({ ok: false, why: error instanceof Error ? error.message : String(error) }))))
      if (done?.ok === true) row(one, 'Fixed', fix.do === 'qa' ? `${fix.id}: its QA task ${done.result?.id ?? ''} made` : fix.do === 'qa-end' ? `${fix.id}: its QA task ended (its check was filed)` : `${fix.id}: its QA task dropped (${fix.why})`)
      else {
        const text = `${one.text}: not fixed (${done?.why ?? 'no answer'})`
        row(one, 'For Main', text)
        if (!/changed in the meantime/.test(done?.why ?? '')) tell(one, text)
      }
    } else if (fix.do === 'wake') {
      // The review: a wake that throws is one finding not carried out, not the end of the run.
      const sent = own.on(await own.off(wakeBy(ports, { chat: fix.chat, id: fix.id, text: fix.text, key: one.key })))
      if (sent.message !== null) row(one, 'Woke', one.text)
      else {
        const text = `${one.text}: ${sent.why === null ? 'woken before, still stuck' : `not woken (${sent.why}); the board tries again at its next look`}`
        row(one, 'For Main', text)
        // B1693 (chat 1's review): a `quiet` wake (old-hold's) is given only while no word with its key exists, so one that did not go
        // is a write that failed: no note of its own, the rule sends the word at the next look.
        if (fix.quiet !== true) tell(one, text, sent.why === null ? one.key : `${one.key} unsent`)
      }
    } else if (fix.do === 'person') {
      // T9.4: what the board asked again in vain goes to the person as one note (the rule looks in the store for it, so it is not filed twice).
      const done = own.on(await own.off(Promise.resolve().then(() => ports.person({ of: fix.id, text: fix.text }))
        .catch(error => ({ ok: false, why: error instanceof Error ? error.message : String(error) }))))
      if (done?.ok === true) row(one, 'Sent', `${one.text}: to you as a note`)
      else {
        const text = `${one.text}: the note to you was not filed (${done?.why ?? 'no answer'})`
        row(one, 'For Main', text)
        tell(one, text)
      }
    } else if (fix.do === 'woken') {
      row(one, 'Woke', `${one.text} (woken at ${clockOf(fix.at)})`)
    } else if (fix.do === 'send') {
      // B1693 (chat 1's review): a note that stands for words that did not arrive closes the failed ones first (the outbox sends a failed
      // word again once its chat is replaced); one that could not be closed leaves the note to the rule's next look.
      const closed = (fix.close ?? []).length === 0 ? true : own.on(await own.off(Promise.resolve().then(() => ports.closeWords(fix.close, `${one.key}: told to Main as a note`))
        .then(done => done === true, () => false)))
      if (closed) {
        row(one, 'Sent', `${one.text}: to Main as a note`)
        tell(one, fix.text)
      } else row(one, 'Left', `${one.text}: its word could not be closed, told at a later look`)
    } else if (fix.do === 'clean') {
      // Worktree clean-up: removed by the board; one that could not be is listed, and no chat is told.
      const done = own.on(await own.off(Promise.resolve().then(() => ports.clean(fix.leftover))
        .catch(error => ({ ok: false, why: error instanceof Error ? error.message : String(error) }))))
      // B751: a folder with files and no git is moved aside, and the row says where.
      if (done?.ok === true) row(one, 'Cleaned', typeof done.movedTo === 'string' ? `${one.text}: moved to ${String(done.movedTo).replace(/\\/g, '/')}` : one.text)
      else row(one, 'Left', `${one.text}: not removed (${done?.why ?? 'no answer'})`)
    } else if (fix.do === 'close') {
      // Leaked headless browsers (2026-11-13): closed by the board, its temp profile removed; one that could not be is listed, no chat told.
      const done = own.on(await own.off(Promise.resolve().then(() => ports.closeBrowser(fix.browser))
        .catch(error => ({ ok: false, why: error instanceof Error ? error.message : String(error) }))))
      // Chat 1's guard 4: one close per browser, tried once whatever its outcome (a failed kill is not tried every run); the runner
      // remembers it (`closedBrowser`), the rule lists it from then on. A close skipped before anything was tried (a landing runs, the
      // browser is in use) counts as none.
      if (done?.skipped !== true && typeof ports.closedBrowser === 'function') ports.closedBrowser(fix.browser, done?.ok === true)
      if (done?.ok === true) row(one, 'Cleaned', `${one.text}: closed, its profile ${done.profile ?? 'not looked at'}`)
      else row(one, 'Left', `${one.text}: not closed (${done?.why ?? 'no answer'})`)
    } else if (fix.do === 'list') {
      row(one, 'Left', one.text)
    } else if (fix.do === 'hand') {
      const sent = own.on(await own.off(wakeBy(ports, { chat: fix.chat, id: fix.id, text: fix.text, key: `${one.key} hand` })))
      const text = `${one.text}: ${sent.why === null ? `its work went to ${fix.chat}` : `${fix.chat} could not be told (${sent.why})`}`
      row(one, 'For Main', text)
      // B1705: a hand goes again at each look after its word did: a later failure is no news once it was told as done (the finding's own key).
      const isTold = noted.has(one.key) || keys.includes(one.key)
      tell(one, `${text}; start it`, sent.why === null || isTold ? one.key : `${one.key} hand unsent`)
    } else {
      row(one, 'For Main', one.text)
      tell(one, fix.text ?? one.text)
    }
  }
  return { rows, note, keys, fine: CHECKS.length - new Set(findings.filter(one => one.fix.do !== 'list').map(one => one.check)).size }
}

/** How long the answer of a run that was asked, or that found something, stands on the page. */
export const SYNC_SHOWN_MS = 60 * MIN
/** The keys the main chat was told of, kept at most this many (the newest). */
const NOTED_KEPT = 500
/** The supervisor's own memory keeps its repairs and the times each rule tripped this long. */
const DAY = 24 * 60 * MIN
const DAY_MS = DAY
/** The times a rule tripped, kept at most this many (the newest). */
const TRIPS_KEPT = 500
/** A repair rule's row that says the board did something: a fix, a wake, a note to the main chat, a clean-up. */
const REPAIRED = ['Fixed', 'Woke', 'Sent', 'Cleaned']

/**
 * The supervisor (Review Focus 1): the rules run one by one over the view; a rule that throws (bad data, a missing file)
 * is one finding of its own, `rule <id> failed: <why>`, and the others still run. Answers `{ findings, failed, states }`:
 * what the rules found, the failures, and per rule what it found (`{ rule, found, failed, skipped }`). Signals change 6
 * (Addendum 2): a rule whose `skips(view)` names a reason (the person pauses, a limit is full) does not look in this run:
 * its state says `skipped` (the reason), so its silence is never read as "not seen" by an incident's gone clock.
 */
export function runRules(rules, view, ctx) {
  const run = { findings: [], failed: [], states: [] }
  for (const rule of rules) runRule(rule, view, ctx, run)
  return run
}

/** One rule of `runRules` over the view: its state, findings and failure added to `run`. */
function runRule(rule, view, ctx, run) {
  const skipped = typeof rule.skips === 'function' ? rule.skips(view) ?? null : null
  if (skipped !== null) {
    run.states.push({ rule, found: [], failed: null, skipped })
    return
  }
  try {
    const found = rule.check(view, ctx)
    run.findings.push(...found)
    run.states.push({ rule, found, failed: null, skipped: null })
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error)
    const one = {
      rule: rule.id, key: `rule-failed ${rule.id}`, subject: rule.id, text: `rule ${rule.id} failed: ${why}`,
      evidence: String(error?.stack ?? why).split('\n').slice(0, 2).map(line => line.trim()).join(' '), failed: true,
    }
    run.failed.push(one)
    run.states.push({ rule, found: [], failed: one, skipped: null })
  }
}

/** B1603: the loop's turn between two rules: whatever waits (a call, a timer) runs before the next rule. */
export const nextTurn = () => new Promise(done => setImmediate(done))

/**
 * B1603 (X93): `runRules` as the sync run makes it, one rule per turn of the loop: `pause()` before each rule (`nextTurn`), so the
 * longest hold of the loop is one rule, never the whole list (the rules took ~240 ms in one block on the live store, stretched to
 * seconds on a full PC), and each rule timed by `mark.sync('<kind> rule <id>', fn)` as a block of sync's (src/rebuildMarks.mjs `job`).
 * The same rules over the same frozen view in the same order: the same `{ findings, failed, states }` as `runRules`.
 */
export async function runRulesApart(rules, view, ctx, { pause = nextTurn, mark = null } = {}) {
  const run = { findings: [], failed: [], states: [] }
  for (const rule of rules) {
    await pause()
    if (mark === null) runRule(rule, view, ctx, run)
    else mark.sync(`${rule.kind ?? 'a'} rule ${rule.id}`, () => runRule(rule, view, ctx, run))
  }
  return run
}

/** The supervisor's own memory as its file keeps it: `{ seen, repairs, trips, runs, browsers }`, anything else left out. */
export function memoryOf(value) {
  const seen = value?.seen !== null && typeof value?.seen === 'object' ? Object.entries(value.seen).filter(([, at]) => Number.isFinite(at)) : []
  const repairs = Array.isArray(value?.repairs) ? value.repairs.filter(one => Number.isFinite(one?.at) && typeof one?.rule === 'string') : []
  const trips = value?.trips !== null && typeof value?.trips === 'object'
    ? Object.entries(value.trips).filter(([, times]) => Array.isArray(times)).map(([id, times]) => [id, times.filter(Number.isFinite)]) : []
  const runs = value?.runs !== null && typeof value?.runs === 'object'
    ? Object.entries(value.runs).filter(([, spans]) => Array.isArray(spans)).map(([id, spans]) => [id, spans.filter(isSpan)]) : []
  // Chat 1's verifier of F8 (7): every close of a leaked browser that was tried, by its key `pid:created` (`{ at, ok }`), so a board
  // restarted does not try the same browser again (a failed close too); pruned to the browsers still listed.
  const browsers = value?.browsers !== null && typeof value?.browsers === 'object'
    ? Object.entries(value.browsers).filter(([, tried]) => Number.isFinite(tried?.at) && typeof tried?.ok === 'boolean').map(([key, tried]) => [key, { at: tried.at, ok: tried.ok }]) : []
  // B1302 (X211): when each folder was last seen in the PC's test queue (folder key → ms), so a step whose run waited there counts its quiet time from the
  // pass that saw it last, across a board restart; the memory keeps TEST_QUEUE_KEPT_MS of it.
  const queueSeen = value?.queueSeen !== null && typeof value?.queueSeen === 'object' ? Object.entries(value.queueSeen).filter(([, at]) => Number.isFinite(at)) : []
  return { seen: new Map(seen), repairs, trips: new Map(trips), runs: new Map(runs), browsers: new Map(browsers), queueSeen: new Map(queueSeen) }
}
/** B1302: how long the memory keeps the time a folder was last seen in the test queue. */
const TEST_QUEUE_KEPT_MS = 3 * DAY_MS
const memoryText = memory => JSON.stringify({ seen: Object.fromEntries(memory.seen), repairs: memory.repairs, trips: Object.fromEntries(memory.trips), runs: Object.fromEntries(memory.runs), browsers: Object.fromEntries(memory.browsers ?? []), queueSeen: Object.fromEntries(memory.queueSeen ?? []) })

/** Signals change 6: how a rule stood in one run, for the gone clock: it looked (`complete`), it did not (`skipped`), or it threw. */
const RUN_STATES = ['complete', 'skipped', 'failed']
const isSpan = one => Number.isFinite(one?.from) && Number.isFinite(one?.to) && one.to >= one.from && RUN_STATES.includes(one.status)
/** The spans kept per rule: the last RUNS_KEPT_MS of them, at most RUNS_KEPT (an incident older than that counts from the oldest). */
const RUNS_KEPT_MS = 3 * DAY_MS
const RUNS_KEPT = 200

/**
 * Signals change 6 (Addendum 2): a rule's runs as the supervisor keeps them, run-length spans `{ from, to, status }`, oldest
 * first: this run (`now`, `status`) lengthens the newest span when it stood the same, else starts one; spans older than
 * RUNS_KEPT_MS go. PURE.
 */
export function withRun(spans, now, status) {
  const kept = (spans ?? []).filter(one => now - one.to < RUNS_KEPT_MS)
  const last = kept.at(-1)
  const next = last !== undefined && last.status === status && now >= last.to ? [...kept.slice(0, -1), { ...last, to: now }] : [...kept, { from: now, to: now, status }]
  return next.slice(-RUNS_KEPT)
}

/**
 * The board's runner of the list: one run at a time, in turn (a click while a run goes waits for it, then runs). `ports`:
 * `state()` the board's state (state.mjs), `items()` the store's items, `outbox()` the board's messages, `refused()` the
 * names a chat was refused under lately, `apply(body)` the work API as the board, `wake({ chat, id, text, key })` a
 * line sent once per key (the message, or null; it throws when the word could not be written, B1705), `noted` `{ load(), save(keys) }` the keys the main chat was told of (B1708: `load` answers null for a file that is not there or can't be read;
 * once this runner has run, null makes the file owed and memory counts; `saved(name, error or null)` is told how each save of `sync` or `supervisor`
 * went, for the page's rows; the runner's own `lost()` is called when another board process holds the loop (never after a failed or busy
 * check): it forgets what it owes, noted, seen and the memory, and the next run reads the files),
 * `now()`; B598: `bases()` (check.mjs `basesNow`) and `recheck(id, why)` (the board's check run again); worktree clean-up: `leftovers({ items, now })` what worktrees.mjs `findLeftovers` finds, and `clean(one)`
 * its `cleanLeftover` (both left out: no such check); leaked browsers: `processes()` the PC's processes with their threads (cpu.mjs) and `closeBrowser(one)` browsers.mjs `closeLeaked` (both left out: no such check). `run({ asked, subject })` answers `{ at, asked, subject, rows, fine,
 * newAt, findings }` (`subject` the chat "Check now" in its menu named, or null; `newAt` when a repair finding last came
 * that the run before did not have, or null);
 * B1603: `marks` (src/rebuildMarks.mjs `job('sync')`) times the run's synchronous parts as blocks of sync's, and `pause()` is the turn
 * of the loop before each rule (`nextTurn`); both optional. B1638: the timed parts are here the view, each rule, the findings'
 * carrying out, the compare of what was seen, and the memory's read, texts and copy; in syncPorts.mjs the store's read and the JSON
 * of the two files. `run({ begun })`: `begun()` is called when the run begins (not while it waits for one before it).
 * `shown(now)` is what the page shows: the newest run that was asked or found something (more than what it only lists,
 * Left), for an hour, else null. `rules` are the repair rules it runs over the view and carries out, in their order.
 *
 * The supervisor: `watch` are the watch rules, run after the repairs over the same view (with the day's repairs, this
 * run's among them); what they find, and every rule that failed, is the run's `findings` (report only). Their own watch,
 * the day's repairs and the times each rule tripped are the supervisor's memory: `memory` `{ load(), save(value) }`
 * (kept in memory alone without it), read at every run as sync.json is. `mods()` the Workers mod installed and per chat
 * (`{ installed, chats }`), `settings` the thresholds (config.json's `supervisor`). `status()` is `{ at, rules }`: when
 * it last ran, and each rule with how it stood then (`fine`, `tripped`, `failed`; null before the first run) and how
 * often it tripped in the last day.
 */
export function syncRunner(ports, rules = REPAIR_RULES, watch = []) {
  let turn = Promise.resolve()
  let shownRun = null
  let noted = null
  // The review: since when each thing that counts only once it lasts has been seen (the rules' `ctx.seen`).
  let seen = new Map()
  let memory = memoryOf(null)
  // The files whose last save failed (`sync`, `supervisor`): until one works, what is in memory counts, and each run saves again.
  // The same for a file that can't be read (null) once this process has run (`hasRun`).
  const owed = new Set()
  let hasRun = false
  /** A save of one of the two files: it never ends the run. `ports.saved(name, error or null)` shows how it went. */
  const keep = async (name, save) => {
    const error = await Promise.resolve().then(save).then(() => null, why => (why instanceof Error ? why : new Error(String(why))))
    if (error === null) owed.delete(name)
    else owed.add(name)
    ports.saved?.(name, error)
  }
  // The keys of the repair findings of the last run, and when one came that the run before did not have.
  let repairKeys = new Set()
  let newAt = null
  // Leaked headless browsers: the CPU samples per browser and the ones closed, between runs (browsers.mjs `watchBrowsers`).
  const browsers = browserMemory()
  let status = { at: null, rules: [...rules, ...watch].map(rule => ({ id: rule.id, kind: rule.kind, says: rule.says, state: null, why: null, trips: 0 })) }
  // B1603: the run's synchronous parts timed as blocks of sync's (src/rebuildMarks.mjs `job('sync')`), and its turn between rules.
  const mark = ports.marks ?? UNMARKED
  const pause = ports.pause ?? nextTurn
  async function once(asked, subject) {
    const now = ports.now()
    const state = await ports.state()
    // B482: what was noted and seen is kept with the project (sync.json) and read at every run, so a restart, or a
    // board that takes the loop over from another, neither tells the main chat again nor starts a wait anew
    // (B1708: except while a save is owed or the read fails, then memory counts: DESIGN.md, "The main chat is told once")
    const kept = await ports.noted.load()
    // B1708 (chat 1's review, 4): once this process has run, a file that answers null (set aside, deleted, busy) is owed: it is written
    // again at this run, also with nothing new, so a restart soon after never starts from a missing file.
    if (hasRun && kept === null) owed.add('sync')
    const known = Array.isArray(kept) ? kept : kept?.noted ?? []
    const isOwn = hasRun && (owed.has('sync') || kept === null)
    noted = new Set(isOwn ? [...known, ...noted] : known)
    if (!isOwn && !Array.isArray(kept) && kept?.seen !== null && typeof kept?.seen === 'object') {
      seen = new Map(Object.entries(kept.seen).filter(([, at]) => Number.isFinite(at)))
    }
    // The supervisor's own memory, read at every run as sync.json is.
    if (typeof ports.memory?.load === 'function') {
      const read = await ports.memory.load({ mark })
      if (hasRun && read === null) owed.add('supervisor')
      if (!hasRun || !(owed.has('supervisor') || read === null)) memory = mark.sync('memoryRead', () => memoryOf(read))
    }
    hasRun = true
    // Chat 1's verifier of F8 (7): the closes tried before this process (the memory's) stand in the runner's map, so none is tried again.
    for (const [key, tried] of memory.browsers) if (!browsers.closed.has(key)) browsers.closed.set(key, tried)
    const memoryBefore = mark.sync('memoryBefore', () => memoryText(memory))
    const observed = []
    const items = await ports.items({ mark })
    const assets = typeof ports.assets === 'function' ? await ports.assets() : null
    // B1302 (X211): the PC's test queue now, and the last time each folder was seen in it (kept in the memory, so a restart keeps it).
    const queue = await lookTestQueue(ports)
    memory.queueSeen = queueSeenAfter(memory.queueSeen, queue, now)
    // The git and PowerShell looks first (seconds, in the children's thread), then what the rules judge against: chat 1's review, the
    // outbox read just before the rules, so a word the reconciler sent during the looks is seen as sent and never sent twice.
    const looks = { leftovers: await lookLeftovers(ports, items, now), browsers: await lookBrowsers(ports, browsers, now), bases: await lookBases(ports), branches: await lookBranches(ports) }
    const mods = typeof ports.mods === 'function' ? await ports.mods() : null
    const live = lookLive(ports)
    const refused = ports.refused()
    // Review lens 2: a copy of each word, as the outbox stands now: with a turn of the loop between rules, the outbox's own records
    // (changed in place by say, take and update) would let two rules of one run judge the same word in two states.
    const outbox = ports.outbox().map(one => (one !== null && typeof one === 'object' ? { ...one } : one))
    const view = mark.sync('view', () => buildView({
      state, items, assets, testQueue: { runs: queue, seen: memory.queueSeen }, outbox, keep: ports.keep, refused, ...looks, live,
      repairs: memory.repairs, mods, settings: ports.settings ?? {}, now,
    }))
    // B1693 (chat 1's review): the keys the main chat was told of, read only, for old-hold's one decision per key.
    const repairs = await runRulesApart(rules, view, { seen, observed, noted: new Set(noted) }, { pause, mark })
    const findings = repairs.findings
    const seenWas = seen
    seen = new Map(observed.map(key => [key, seen.get(key) ?? now]))
    let changed = mark.sync('seen', () => JSON.stringify([...seen]) !== JSON.stringify([...seenWas]))
    const done = await applySync(findings, {
      unblock: (id, on, why) => ports.apply({ action: 'unblock', id, on, why }),
      unpin: id => ports.apply({ action: 'pin', id, for: '' }),
      // B598: through its own port when given (the server runs the check after it), else the work API as the board
      recheck: (id, why, more = {}) => (typeof ports.recheck === 'function' ? ports.recheck(id, why, more) : ports.apply({ action: 'recheck-base', id, why, ...more })),
      // T9.4: the person's note, one of the board's (Via supervisor), as the incident lines are
      person: ({ of, text }) => ports.apply({ action: 'note', to: 'you', text, of, via: 'supervisor' }),
      apply: ports.apply,
      wake: ports.wake,
      clean: ports.clean,
      closeBrowser: ports.closeBrowser,
      // B1693: old-hold's failed words, closed before its note to Main (server.mjs: the outbox's close as dropped).
      closeWords: ports.closeWords,
      closedBrowser: (one, ok) => browsers.closed.set(one.key, { at: now, ok }),
    }, noted, { mark })
    // The keys the main chat was told of in this run's note (for the repairs of the day, below).
    const told = new Set()
    if (done.note.length > 0) {
      const sent = await ports.apply({ action: 'note', to: 'main', text: [`The board's sync check at ${clockOf(now)}: what it could not fix itself`, ...done.note.map(line => `- ${line}`)] })
      // Not filed: told at the next run. Filed: never again for these keys.
      if (sent?.ok === true) {
        for (const key of done.keys) {
          noted.add(key)
          told.add(key)
        }
        noted = new Set([...noted].slice(-NOTED_KEPT))
        changed = true
      }
    }
    if (changed || owed.has('sync')) await keep('sync', () => ports.noted.save({ noted: [...noted], seen: Object.fromEntries(seen) }))
    // The supervisor: what the repairs did (one row per finding, in their order), for the watch rule repair-repeats. A
    // note to the main chat ("Sent") counts only in the run it went: a finding that stands is told once (`noted`), and
    // its row says Sent at every run all the same. B546: a repair the app's restart caused carries `cause: 'restart'`.
    const didRepair = (one, row) => REPAIRED.includes(row?.status) && one.fix?.do !== 'woken' && (row.status !== 'Sent' || told.has(one.key) || one.fix?.do === 'person')
    const repaired = findings.flatMap((one, index) => (didRepair(one, done.rows[index])
      ? [{ at: now, rule: one.rule ?? one.check, subject: one.subject ?? null, key: one.key, ...(typeof one.cause === 'string' ? { cause: one.cause } : {}) }] : []))
    // When a repair finding came that the run before did not have: the page opens its section for that, not for every
    // run in which the same finding stands (a row's words may change with the minutes, its key does not).
    const keysNow = new Set(findings.filter(one => one.fix?.do !== 'list').map(one => one.key))
    if ([...keysNow].some(key => !repairKeys.has(key))) newAt = now
    repairKeys = keysNow
    memory.repairs = [...memory.repairs, ...repaired].filter(one => now - one.at < DAY)
    let watched = { findings: [], failed: [], states: [] }
    if (watch.length > 0) {
      const looked = []
      watched = await runRulesApart(watch, Object.freeze({ ...view, repairs: Object.freeze([...memory.repairs]) }), { seen: memory.seen, observed: looked, noted: new Set(noted) }, { pause, mark })
      memory.seen = new Map(looked.map(key => [key, memory.seen.get(key) ?? now]))
    }
    // Each rule as it stood in this run, and how often it tripped in the last day.
    const isTripped = ({ rule, found }) => (rule.kind === 'repair' ? found.some(one => one.fix?.do !== 'list') : found.length > 0)
    const states = [...repairs.states, ...watched.states]
    // Signals change 6: each rule's run (looked, skipped or failed) for the gone clock of its incidents (gone.mjs).
    for (const one of states) memory.runs.set(one.rule.id, withRun(memory.runs.get(one.rule.id), now, one.failed !== null ? 'failed' : one.skipped ? 'skipped' : 'complete'))
    for (const one of states) {
      const times = (memory.trips.get(one.rule.id) ?? []).filter(at => now - at < DAY)
      if (one.failed === null && isTripped(one)) times.push(now)
      if (times.length > 0) memory.trips.set(one.rule.id, times.slice(-TRIPS_KEPT))
      else memory.trips.delete(one.rule.id)
    }
    status = {
      at: now,
      rules: states.map(one => ({
        id: one.rule.id, kind: one.rule.kind, says: one.rule.says,
        state: one.failed !== null ? 'failed' : isTripped(one) ? 'tripped' : 'fine',
        why: one.failed?.text ?? (one.skipped ? `did not look: ${one.skipped}` : null), trips: (memory.trips.get(one.rule.id) ?? []).length,
      })),
    }
    // Chat 1's verifier of F8 (7): the closes tried, as the look pruned them to the browsers still listed.
    memory.browsers = new Map(browsers.closed)
    const memoryNow = mark.sync('memory', () => memoryText(memory))
    if (typeof ports.memory?.save === 'function' && (memoryNow !== memoryBefore || owed.has('supervisor'))) {
      const copy = mark.sync('memoryCopy', () => JSON.parse(memoryNow))
      await keep('supervisor', () => ports.memory.save(copy))
    }
    // Signals change 6: the rules' runs and the board's off time go with the answer, for the incidents' gone clock (index.mjs).
    const answer = {
      at: now, asked, subject, rows: done.rows, fine: done.fine, newAt, findings: [...repairs.failed, ...watched.failed, ...watched.findings],
      runs: Object.fromEntries(memory.runs), gaps: view.gaps ?? [], skipped: states.filter(one => one.skipped).map(one => one.rule.id),
    }
    // The review: a later run that finds nothing clears what the board found by itself; the button's answer stays.
    if (asked || answer.rows.some(row => row.status !== 'Left')) shownRun = answer
    else if (shownRun !== null && !shownRun.asked) shownRun = null
    return answer
  }
  return {
    run: ({ asked = false, subject = null, begun = null } = {}) => {
      const run = turn.then(() => {
        begun?.()
        return once(asked, subject)
      })
      turn = run.catch(error => ports.failed?.(error))
      return run
    },
    /** B1708 (chat 1's review, 5): this process lost the project's loop: what it owes and keeps is no longer its own, the next owned run reads the files. */
    lost: () => {
      turn = turn.then(() => { owed.clear(); hasRun = false; noted = null; seen = new Map(); memory = memoryOf(null) })
    },
    shown: now => (shownRun !== null && now - shownRun.at < SYNC_SHOWN_MS ? shownRun : null),
    status: () => status,
  }
}

/**
 * Worktree clean-up: the leftover worktrees through the runner's port `leftovers`, for the rule `worktrees`: `{ found }`,
 * or `{ error }` when the look failed (one row, Left, not the end of the run); undefined without the port (no such check).
 */
async function lookLeftovers(ports, items, now) {
  if (typeof ports.leftovers !== 'function') return undefined
  try {
    return { found: await ports.leftovers({ items, now }) }
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * Leaked headless browsers (2026-11-13): the PC's processes through the runner's port `processes` (cpu.mjs's listing, with
 * each one's threads and CPU time), read for the rule `browsers` (browsers.mjs `watchBrowsers`, with the runner's memory of
 * samples and closes): `{ found }`, or `{ error }` when the
 * listing failed (one row, Left, not the end of the run); undefined without the port (not Windows: no such check).
 */
// S12: the temp folders a leaked browser's profile may stand in (browsers.mjs watchBrowsers): read once, at the first look.
let browserTemps = null
const tempsOfBoard = () => (browserTemps ??= [...new Set([tmpdir(), heavyRoot(fileURLToPath(new URL('.', import.meta.url)))])])

async function lookBrowsers(ports, memory, now) {
  if (typeof ports.processes !== 'function') return undefined
  try {
    const list = await ports.processes()
    // The samples are stamped with the listing's moment, not the run's start (chat 1's review, 13).
    return { found: watchBrowsers(list, memory, { now: typeof ports.now === 'function' ? ports.now() : now, temps: ports.temps ?? tempsOfBoard() }) }
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * B598: the base branches of the repositories the board knows against their remotes' (check.mjs `basesNow`), through
 * the runner's port `bases()`, for the rule base-equal; none without the port, or when the look fails (the rule waits).
 */
async function lookBases(ports) {
  if (typeof ports.bases !== 'function') return []
  try {
    const found = await ports.bases()
    return Array.isArray(found) ? found : []
  } catch {
    return []
  }
}

/**
 * P2 (T2.11): what stands in each repository now (check.mjs `faultsNow`), through the runner's port `branches()`, for the rule
 * faults-gone; none without the port, or when the look fails (the rule waits).
 */
async function lookBranches(ports) {
  if (typeof ports.branches !== 'function') return []
  try {
    const found = await ports.branches()
    return Array.isArray(found) ? found : []
  } catch {
    return []
  }
}

/**
 * P2: the board's own facts for the rule faults-gone, through the ports `landing()` (a landing runs now), `startedAt()` (when
 * this board started) and `checking()` (the steps whose check runs now). A port that is missing or fails says nothing: the rule
 * reads a missing start as no grace, and a landing it cannot read as one that runs (Principle 3).
 */
function lookLive(ports) {
  const ask = (port, fallback) => {
    if (typeof ports[port] !== 'function') return fallback
    try {
      return ports[port]()
    } catch {
      return fallback
    }
  }
  return { landing: typeof ports.landing === 'function' ? ask('landing', true) : false, startedAt: ask('startedAt', null), checking: ask('checking', []) }
}

/** F55: how long the claim file may stand (the step between taking it and writing the lock) before it counts as abandoned. */
export const CLAIM_STALE_MS = 30_000
/** F55, review 3: an own lock this fresh is written again without a claim (the heartbeat); an older own one (a PC asleep) claims like a new one. */
export const FRESH_OWN_MS = LOOP_LOCK_MS / 2

/**
 * B489: the loop's own check, as the server runs it before every list: `read` and `write` (the lock file's text, in and
 * out), `alive(pid)`. Gives true when this process (`pid`) holds the lock after it, with the lock written then.
 * F55 (2026-11-23; B488's read-back after a settle let two processes own the loops for a moment on a busy PC: the other's
 * write landed after the read-back, and the loser only learnt at its next check): a claim that is new (no lock, a dead
 * owner's, one left to lapse) is won through `claim`, the claim file beside the lock: `create(text)` makes it exclusively
 * (the file system's `wx`: EEXIST when it is there), `read()` gives its text, `remove()` takes it away (nothing there is fine).
 * One process at a time holds the claim; under it the lock is read again (the other claimant may have written it meanwhile)
 * and then written, and the claim is removed, whatever happened. A claim left behind (a process gone between claim and write)
 * is abandoned once its process is dead, or after CLAIM_STALE_MS (a process that hangs there, or a pid Windows gave again),
 * and is taken away; that round answers no, and the claim is made afresh at the gate's next ask (two processes that both took
 * an abandoned claim away do not both claim now). Chat 1's review: holding the claim is checked, never assumed: `takeClaim`
 * keeps the exact text it created, and the claim is this process's only while it reads that text (another may have taken it
 * away as abandoned and claimed): checked before the lock is written and after it, and only an own claim is removed. The
 * removal changes no answer (a removal that fails leaves a claim that is abandoned at the next claim). The holder's heartbeat
 * (its own FRESH lock written again, FRESH_OWN_MS) takes no claim; an own lock older than that goes through the claim.
 */
export function loopOwner({ read, write, claim, alive, pid, port, now }) {
  if (claim === undefined || claim === null) throw new Error('loopOwner needs the claim ports (create, read, remove)')
  // a lock whose process is gone (a board killed without its exit) is taken over at once
  const seen = held => (held !== null && Number.isInteger(held.pid) && held.pid !== pid && !alive(held.pid) ? null : held)
  const stamp = () => JSON.stringify({ pid, port, at: now() })
  /** Review 2: the claim is this process's only while it reads the text this process put there. */
  const stillMine = async mine => (await claim.read().catch(() => null)) === mine
  return async () => {
    const lock = seen(await readLoopLock(read))
    if (!mayRunLoop(lock, pid, now())) return false
    // Review 3: only a fresh own lock is a heartbeat; an own lock left to age (a PC asleep) claims like a new one, so a takeover under way is seen.
    if (lock?.pid === pid && Number.isFinite(lock.at) && now() - lock.at <= FRESH_OWN_MS) {
      await write(stamp())
      return true
    }
    const mine = await takeClaim()
    // B1708 (chat 1's review, R1): true = this process may run, false = another process holds the loop (its live lock or claim), null =
    // no answer (the claim was busy for the moment, or abandoned and taken away): no loss for anyone, the gate only skips this round.
    if (mine === null) return null
    if (mine === OTHERS) return false
    try {
      const again = seen(await readLoopLock(read))
      if (!mayRunLoop(again, pid, now())) return false
      if (!await stillMine(mine)) return false
      await write(stamp())
      // Another took the claim away meanwhile (as abandoned) and holds it: its lock follows this one; this process yields now.
      return await stillMine(mine)
    } finally {
      // Review 4: the removal changes no answer: only an own claim goes, and one that cannot go is abandoned at the next claim.
      try {
        if (await stillMine(mine)) await claim.remove()
      } catch {
        // left behind: taken away as abandoned by the next claimant
      }
    }
  }
  /** The text of the claim made; OTHERS: another process's live claim stands; null: a claim busy for the moment, or an abandoned one (its own pid's too) taken away. */
  async function takeClaim() {
    const mine = stamp()
    try {
      await claim.create(mine)
      return mine
    } catch (error) {
      // Review b: a claim Windows holds for the moment (its removal under way: EPERM, not EEXIST) is the other's this round, no failure.
      if (BUSY.includes(error?.code)) return null
      if (error?.code !== 'EEXIST') throw error
    }
    // Another claim stands: a live one of this moment is theirs (the gate asks again in a second); one left behind is taken away.
    // A claim Windows holds for the moment (its removal under way: EPERM, not ENOENT) is theirs too, this round.
    let other
    try {
      other = await readLoopLock(claim.read)
    } catch (error) {
      if (BUSY.includes(error?.code)) return null
      throw error
    }
    const abandoned = other === null || !Number.isInteger(other.pid) || !Number.isFinite(other.at) || other.pid === pid
      || !alive(other.pid) || now() - other.at > CLAIM_STALE_MS
    if (abandoned) {
      await claim.remove()
      return null
    }
    return OTHERS
  }
}
const OTHERS = Symbol('another process holds the claim')

/**
 * B1721 round 2 (chat 1's review, 1): whether a gain reads a kept file (the wake record, the ideas) again: only when the file was owed
 * (never read: the memory has nothing of it), or when the gain follows another process's hold (its file is newer: round 3, chat 1's
 * check, it is read first and its own unsaved change goes on top only where that is simple). A gain after one failed lock check is
 * this process's own: its memory is the newest, and a read of the file would put back an older record. PURE.
 */
export const replacesOnGain = ({ isOwed, afterOther }) => isOwed === true || afterOther === true

/**
 * B1721: the stretch in which a start file was owed, for Main's one line once every file is read. `note(owed)` adds what is owed now
 * (`[{ file, code, since }]`): the stretch starts at the first failure and keeps every file that failed in it, with its last code (a
 * file may come free and be held again meanwhile). `end(tell)` hands the stretch, `{ since, files: [{ file, code }] }`, to `tell` and
 * ends it only once `tell` worked (round 2, chat 1's review, 4: a line that could not be made is tried at the next gain); without a
 * stretch it tells nothing. `open()`: whether one runs.
 */
export function owedStretch() {
  let span = null
  return {
    note(owed) {
      for (const one of owed) {
        span ??= { since: one.since, files: new Map() }
        span.since = Math.min(span.since, one.since)
        span.files.set(one.file, one.code)
      }
    },
    since: () => span?.since ?? null,
    open: () => span !== null,
    async end(tell) {
      if (span === null) return false
      await tell({ since: span.since, files: [...span.files].map(([file, code]) => ({ file, code })) })
      span = null
      return true
    },
  }
}

/**
 * B488: the lock for every loop of the board, not the list alone. `owner` is `loopOwner`'s check; the gate answers from
 * it at most once in `holdMs` (the loops ask at every run, the answer of a second ago stands), and a check that fails is
 * a no, told to `onFailed`. When this process gains the lock after it was refused it (another board process held it,
 * then ended), `onGained` runs first: its memory of the files the other board wrote is read again, and the chats are
 * told where it delivers; when `onGained` fails (B1717: a file that could not be read), the gate answers no and tries it again at the
 * next check. `onSucceeded` runs after every check that answered (yes or no): the loop record's "loop-lock" is healthy
 * again after a failure (2026-11-13: a rename that failed once at 20:59 showed as failing for over an hour, nothing cleared it).
 * Gives a function answering true while this process may run the loops.
 * B1721: `isOwed()`, true while the board's start could not read a file it needs (src/store.mjs `unread`): the start counts as a
 * failed gain, so `onGained` runs at the first yes too (`was` is null then) and the gate answers no until it works; the lock is held
 * meanwhile, as after a failed gain. B1721 round 2 (chat 1's review, 1): `onGained({ afterOther })`: true while the gain follows another
 * process's hold (its no, until a gain after it worked): only then are the files that one wrote newer than this process's memory.
 */
export function loopGate({ owner, now, holdMs = 1000, onGained, onFailed, onSucceeded, isOwed = () => false }) {
  let last = null
  let asking = null
  let was = null
  // B1708 (chat 1's review, R1): whether the last no was another process's (the check answered, and said no), not a failed or busy check.
  let other = false
  /** B1721 round 2: another process held the loops since this process's last good gain. */
  let afterOther = false
  /** B1864 (chat 1's delta review): how many rechecks were asked; one asked while a check ran (in its gain) keeps its yes from being held. */
  let rechecks = 0
  const gate = () => {
    if (last !== null && now() - last.at < holdMs) return Promise.resolve(last.owns)
    asking ??= (async () => {
      const seen = rechecks
      let owns = false
      other = false
      try {
        const answer = await owner()
        owns = answer === true
        other = answer === false
        if (other) afterOther = true
        onSucceeded?.()
      } catch (error) {
        onFailed?.(error)
      }
      if (owns && (was === false || isOwed())) {
        try {
          await onGained?.({ afterOther })
          afterOther = false
        } catch (error) {
          onFailed?.(error)
          // B1717: the gain's reload is owed: until it works this process runs no loop and takes nothing (it answers no, and `was`
          // stays false), and each check tries it again. The lock's heartbeat (`owner`) goes on meanwhile, so the lock stays its.
          owns = false
        }
      }
      was = owns
      // B1864: a recheck asked meanwhile (a file owed during the gain) is no held yes: the next call checks again.
      last = owns && rechecks !== seen ? null : { at: now(), owns }
      return owns
    })().finally(() => { asking = null })
    return asking
  }
  /** True while the last no was another board process's holding the loop; false after a failed or busy check, or a yes. */
  gate.heldByOther = () => other
  /** B1864 (chat 1's review): the held answer ends: the next call checks again (server.mjs `owe`: a file owed now ends a yes at once). */
  gate.recheck = () => {
    rechecks += 1
    last = null
  }
  return gate
}

/** B1862: the words of a no of this board's own (the owed read just paid and the gate's next check not yet run, a gain that failed, a lock check that failed). */
export const LOOP_NOT_YET = 'This board does not run its loops yet: try again in a moment.'

/**
 * B1862 (chat 1's review: one rule, one place): why this board refuses what only the process that runs the loops may do, once the
 * gate said no. Only a no that is another process's (`heldByOther`, loopGate's) names that one, with the words of the place that
 * asks (`site`: `write` the page's and the chats' writes, `wake` the wake-again, `chat-logs` the chat logs' save, `start` the start's
 * console line, `check` the Check now's sweep) and its port; any other no is this board's own, never "another board process" with this
 * board's own address (as after B1721's owed read, for about a second). The status codes stay the places' own.
 * B1864 (one order, one place): another process that holds the loops first, then this board's own owed read (`owed`, src/store.mjs
 * `unreadWhy` of the files it could not read yet, or null), then LOOP_NOT_YET. A second board process whose start could not read a
 * file names the holder's page, never only "not read yet": the holder runs the loops meanwhile, and this one reads it on its look.
 */
export function loopNoWhy({ heldByOther, owed = null, site = 'write', port = null, host = '127.0.0.1' }) {
  if (heldByOther !== true) {
    if (typeof owed !== 'string' || owed === '') return LOOP_NOT_YET
    return site === 'start' ? `The worker board: ${owed}. It shows the page, and sends and writes nothing until it has read them.` : `${owed}: try again in a moment.`
  }
  if (site === 'wake') return 'Another board process of this project wakes the chats: use its page.'
  if (site === 'start') return 'Another board process of this project runs the loops (.claude/sync-loop.json): this one shows the page and reads.'
  if (site === 'check') return 'another board process of this project runs its checks: use its page'
  if (site === 'chat-logs') return `Another board process of this project keeps the chat logs${port === null ? '' : ` (port ${port})`}: try again in a moment.`
  return `Another board process of this project runs the loops: do this on its page${port === null ? '' : `, http://${host}:${port}/`}.`
}

/**
 * B1302 (X211): the PC's test queue through the runner's port `testQueue()` (src/testQueue.mjs `readTestQueue`): the runs that wait or run,
 * `[{ cwd, label, state, since, ahead }]`; none without the port, or when the look fails (a rule then sees no queue, as before).
 */
export async function lookTestQueue(ports) {
  if (typeof ports.testQueue !== 'function') return []
  try {
    const found = await ports.testQueue()
    return Array.isArray(found) ? found : []
  } catch {
    return []
  }
}

/** B1302: the memory of when each folder (B1593: and each label) was last seen in the test queue, this pass's runs added (their keys → `now`), the old ones past TEST_QUEUE_KEPT_MS gone. PURE. */
export function queueSeenAfter(before, runs, now) {
  const next = new Map([...(before ?? new Map())].filter(([, at]) => now - at < TEST_QUEUE_KEPT_MS))
  // B1593 (X268): per label too, so a run started from the project folder is still remembered as its step's.
  for (const run of runs) for (const key of seenKeysOf(run)) next.set(key, now)
  return next
}
