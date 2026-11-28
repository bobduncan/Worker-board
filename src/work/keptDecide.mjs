// B1598 (X93, B1496's way): the facts of a worker's hand-over decision taken from the KEPT state (the board's last whole read,
// server.mjs `readState.last()`) instead of a whole rebuild per decision. The call trace of 2026-11-28 17:23 showed 8 turn ends answered
// one after another after 5.7 to 20.7 s, nearly all of it in the decision, which reset the state and waited for 2 to 9 whole rebuilds
// each (one decision at a time per store). What a decision reads that a write since the kept read changes is read anew here:
//   - the store (its items: the ready list, the steps held, the reports) and the outbox (the envelopes) are read anew by the hand-over
//     itself (handoverBoard.mjs `handOver`); this makes the ready list from those items (readyNow.mjs, with the inputs the state kept:
//     `state.readyInputs`) and the clear the worker owes (handover.mjs `owedOf`, with its envelopes);
//   - the chats' reports come from the board's own record of them (`reports`, kept in memory, written the moment a mod reports), for
//     the deciding worker and its peers alike;
//   - the deciding worker's mod is the version it said with this very call, and a worker whose turn just ended runs (a fact it told).
// The rest (the chats, their roles and sessions, the prefix, the limits, the gaps, the board's start) comes from the kept state; it is
// read anew only where `keptDecideWhy` says so. PURE.

import { KEPT_STATE_MS, keptStateWhy } from '../keptState.mjs'
import { PAUSED } from '../limits.mjs'
import { envelopesOf, owedOf } from './handover.mjs'
import { readyNow } from './readyNow.mjs'

/** B310's coordination: what a paused worker may still do without working again (limits.mjs `isCoordination`'s rule). */
const isCoordination = name => name === 'SendMessage' || /^mcp__(workers|folder-branches)__/.test(name) || /^mcp__ccd_turn__/.test(name) || name === 'mcp__ccd_session_mgmt__get_usage'

/**
 * Whether the chat's own transcript (`entries`, transcript.mjs `parseTail`) ends with its note that it paused for the limit (CLAUDE.md
 * part 4), as the state's build reads one (limits.mjs `PAUSED` on the note's first line, `pauseNote` and `storePause`): a message
 * (SendMessage) or a work note (the work tool's `note`) whose first line pauses, with no work of its own after it (a tool that does not
 * only coordinate) and no later word that says something else. The rule's words in a page the chat read are no note. PURE.
 */
export function pausedInTail(entries) {
  let paused = false
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (entry?.type !== 'assistant' || entry.isSidechain || !Array.isArray(entry.blocks)) continue
    for (const block of entry.blocks) {
      if (block?.type !== 'tool_use') continue
      const name = String(block.name ?? '')
      const words = name === 'SendMessage' ? block.input?.message : /__work$/.test(name) && block.input?.action === 'note' ? block.input?.text : null
      if (typeof words === 'string') paused = PAUSED.test(words.trim().split('\n')[0])
      else if (!isCoordination(name)) paused = false
    }
  }
  return paused
}

/**
 * Why the kept state may serve a hand-over decision, or why the state is read anew first: 'kept', or keptStateWhy's 'none', 'old' and
 * 'unknown' (no kept state, older than `maxMs`, the chat has no role in it: just added), 'unknown' too when the call comes from another
 * session than the kept lane's (`session`: the chat was cleared into a new session since, so its report, its compaction and when its
 * conversation began are the new session's), 'pass' (only a turn end is decided from the kept state: a pass reads the lane's running,
 * asleep and stopped facts, which a turn end tells itself), 'pause note' (`paused`: the chat's own transcript ends with its note
 * that it paused for the limit, `pausedInTail`: that pause is read from the transcript and the store's notes by the whole read), or 'no ready
 * inputs' (a kept state without the ready list's inputs: no store when it was read). A write since the kept read does not count: the
 * store and the outbox are read anew for the decision.
 */
export function keptDecideWhy({ last, now, chat, roleOf = () => null, maxMs = KEPT_STATE_MS, event = null, session = null, paused = false }) {
  if (event?.kind !== 'turn-ended') return 'pass'
  const why = keptStateWhy({ last, now, chat, action: 'turn-ended', dirty: false, roleOf, maxMs })
  if (why !== 'kept') return why
  if (last.readyInputs === null || last.readyInputs === undefined || typeof last.readyInputs !== 'object' || (last.readyList ?? null) === null) return 'no ready inputs'
  const lane = (last.chats ?? []).find(one => one.name === chat && !one.isLeftover) ?? null
  if (typeof session === 'string' && session !== '' && typeof lane?.session === 'string' && lane.session !== session) return 'unknown'
  if (paused === true) return 'pause note'
  return 'kept'
}

/**
 * A lane's report as the board holds it now: its record in `reports` (`{ state, since, at, background, session, ... }` by the chat's
 * name) when that is newer than the kept lane's and of the lane's session, else the kept one.
 */
export function reportNow(lane, reports) {
  const kept = lane?.report ?? null
  const entry = reports instanceof Map ? reports.get(lane?.name) ?? null : null
  if (entry === null || typeof entry !== 'object' || !Number.isFinite(entry.at)) return kept
  // As the state's build reads it (state.mjs `reportedOf`): only a report of the lane's own session counts.
  if (typeof lane.session !== 'string' || entry.session !== lane.session) return kept
  if (kept !== null && Number.isFinite(kept.at) && kept.at >= entry.at) return kept
  // Made from the entry alone, as state.mjs makes the lane's report (the core review: a kept `heardAt` or work spell must not outlive it).
  const report = { state: entry.state, since: entry.since, background: entry.background, at: entry.at, mod: entry.mod ?? null }
  if (Number.isFinite(entry.run)) report.run = entry.run
  if (entry.word !== undefined) report.word = entry.word
  for (const key of ['turn', 'busyAt', 'workFrom', 'longEndAt', 'restAt', 'heardAt']) if (Number.isFinite(entry[key])) report[key] = entry[key]
  return report
}

/**
 * The state and the lane one decision goes by, from the kept `state` and the deciding worker's kept `lane`: `items` and `sent` the
 * store's items and the outbox as the hand-over just read them, `event` the decision's event (`{ kind: 'turn-ended', since }`), `mod`
 * the version the worker's mod said with this call (or null), `reports` the board's record of the chats' reports, `routing` the
 * settings' routing. `{ state, lane }`: the state with the ready list made anew and the chats' reports as held now; the lane with its
 * report, its mod, its owed clear and, at its turn's end, running.
 */
export function keptFacts({ state, lane, items, sent, event = null, mod = null, reports = null, now, routing = undefined }) {
  const prefix = state.chatPrefix ?? ''
  // The core review (lens 2, 1): a chat whose hand-over the outbox shows on its way (an envelope waiting or taken, no outcome yet:
  // a restart, its words back, a task) or settled since the kept read is no free peer: the kept state may still read it free, and
  // `match` would keep a step for a peer that cannot take it. Left out, the deciding worker may take the step (never twice: the store).
  const since = Number.isFinite(state.readAt) ? state.readAt : -Infinity
  const isBusyHand = name => envelopesOf(sent, name, prefix).some(one => (['waiting', 'taken'].includes(one.state) && (one.outcome ?? null) === null) || (Number.isFinite(one.settledAt) && one.settledAt >= since) || one.at >= since)
  const chats = (state.chats ?? []).map(one => {
    const report = reportNow(one, reports)
    const fresh = report === (one.report ?? null) ? one : { ...one, report }
    return one.name !== lane.name && !one.isLeftover && isBusyHand(one.name) ? { ...fresh, handover: { ...(fresh.handover ?? {}), state: 'handing' } } : fresh
  })
  const kept = chats.find(one => one.name === lane.name && !one.isLeftover) ?? lane
  const version = typeof mod === 'string' ? mod : kept.mod ?? null
  const own = {
    ...kept,
    mod: version,
    clearOwed: owedOf({ lane: kept, items, sent, prefix, afterStep: state.afterStep ?? null, conversationAt: kept.conversationAt ?? null, mod: version }),
    ...(event?.kind === 'turn-ended' ? { isRunning: true } : {}),
  }
  const ready = readyNow(items, state.readyInputs, { now, prefix, routing })
  return { state: { ...state, chats: chats.map(one => (one === kept ? own : one)), readyList: ready }, lane: own }
}
