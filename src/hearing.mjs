// B736 (X73, X87, X89 on 2026-10-27: from 21:12 to 21:21 the board heard no chat while every chat worked, so every lane
// read unknown, then off, and working-not-running opened for chats that were fine; work calls were answered minutes
// late): when the board itself heard no chat at all, and which work calls it answered after the Workers mod had given up.
// A stretch in which no chat was heard is the board's, never a chat's: the lanes keep what they were (state.mjs) and the
// age rules do not count it (rules/watch.mjs `deafMs`). B1617: a deaf stretch is wall time and may hold a PC sleep or a board
// stop (the gaps): a count takes the off time off once, and as deaf time only what is not off (`deafNotOffMs`). PURE.

const DAY = 24 * 60 * 60_000

/** How long the lanes keep their last report while the board hears no chat: past it they are read as before, and the rule board-deaf says so. */
export const DEAF_KEEP_MS = 10 * 60_000

/** The Workers mod's own time limit for a work call (its WORK_CALL_MS): an answer later than this came after the chat gave up. */
export const LATE_CALL_MS = 10_000

/** The time a Workers mod sent a work call, from its request id (`<session>-<ms>-<count>`), or null. */
export function sentAtOf(request) {
  const found = /-(\d{12,14})-\d+$/.exec(typeof request === 'string' ? request : '')
  return found === null ? null : Number(found[1])
}

/**
 * The board's log of hearing: `heard(at)` at every report a chat's mod brings (a take, a report), `answered(request, at)`
 * after every work call (B1767: `{ held }`, a call held in its chat, is no late call; B1891: it goes to `heldCalls` instead), and `view(now)`:
 * `{ deaf: [{ from, to }], open: { from } | null, lateCalls: [{ at, ms }], heldCalls: [{ at, ms, held }] }`.
 * A stretch is deaf when no chat was heard for longer than `quietMs` (the chats report every 5 seconds): from the board's
 * start to the first report, or between two reports; `open` while it lasts. Kept for a day, in memory only.
 */
export function hearingLog({ startedAt, quietMs, keepMs = DAY, lateMs = LATE_CALL_MS }) {
  let last = null
  const deaf = []
  const late = []
  const kept = []
  const forget = now => {
    while (deaf.length > 0 && now - deaf[0].to > keepMs) deaf.shift()
    while (late.length > 0 && now - late[0].at > keepMs) late.shift()
    while (kept.length > 0 && now - kept[0].at > keepMs) kept.shift()
  }
  return {
    heard(at) {
      if (!Number.isFinite(at)) return
      const from = last ?? startedAt
      if (Number.isFinite(from) && at - from > quietMs) deaf.push({ from, to: at })
      last = Math.max(last ?? -Infinity, at)
      forget(at)
    },
    answered(request, at, { held = null, chat = null } = {}) {
      const sent = sentAtOf(request)
      if (sent === null || !Number.isFinite(at) || at - sent <= lateMs) return
      // B1767 (X93 after Resume all): a call held in its chat's own process (callTrace.mjs heldInChat: 'first' or 'chat') is no late
      // answer of the board's, so board-slow never counts it. B1891: it is kept apart (`heldCalls`), with its chat and its send, so
      // board-slow knows the popup ask that chat filed for it is that held call's, not the board's (chat 1's review: tied to its own call).
      const list = held === 'first' || held === 'chat' ? kept : late
      list.push({ at, ms: at - sent, ...(list === kept ? { held, sent, chat: typeof chat === 'string' ? chat : null } : {}) })
      if (list.length > 200) list.shift()
    },
    view(now) {
      forget(now)
      const from = last ?? startedAt
      const open = Number.isFinite(from) && now - from > quietMs ? { from } : null
      return { deaf: deaf.map(one => ({ ...one })), open, lateCalls: late.map(one => ({ ...one })), heldCalls: kept.map(one => ({ ...one })) }
    },
  }
}

/** B1891: how far back the call trace seeds the held calls at the board's start (board-slow looks back as far). */
export const HELD_SEED_MS = 10 * 60_000

/**
 * B1891 (chat 1's review): the held calls live in memory only, so a board started anew within 10 minutes of a popup ask for a held call
 * would count that popup as its own slow call. At its start the board feeds the hearing log (`log.answered`) the held calls of the call
 * trace's last HELD_SEED_MS (`text`, data/call-trace.jsonl: each line `{ request, sent, total, held, chat }`); every other line is left.
 * Returns how many held lines it fed (the log keeps only the late ones). PURE but for the log.
 */
export function seedHeldCalls(log, text, now) {
  if (log === null || typeof log?.answered !== 'function' || typeof text !== 'string') return 0
  let fed = 0
  for (const raw of text.split('\n')) {
    if (!raw.includes('"held":"')) continue
    let line = null
    try { line = JSON.parse(raw) } catch { continue }
    if (line?.held !== 'first' && line?.held !== 'chat') continue
    const at = Number.isFinite(line.sent) && Number.isFinite(line.total) ? line.sent + line.total : null
    if (at === null || now - at > HELD_SEED_MS || at > now) continue
    log.answered(line.request, at, { held: line.held, chat: typeof line.chat === 'string' ? line.chat : null })
    fed += 1
  }
  return fed
}

/**
 * The stretches the board heard no chat although chats ran (`view` of `hearingLog`, `ranSince(at)`: whether a chat's
 * conversation was written after `at`), as `[{ from, to }]` with the open one up to `now`. A stretch the Claude app
 * started in (`appStartedAt`) was the chats' own stop, not the board's; an open one in which no conversation was
 * written is every chat closed, which is no fault of the board either. The spans are WALL time: a PC sleep or a board stop
 * inside one stays in it, and whoever counts them leaves it out (`deafNotOffMs`, watch.mjs `boardOffMs`; B1617).
 */
export function deafSpans(hearing, { now, appStartedAt = null, ranSince = () => true }) {
  if (hearing === null || typeof hearing !== 'object') return []
  const isAppStart = span => Number.isFinite(appStartedAt) && appStartedAt > span.from && appStartedAt <= span.to
  const spans = (Array.isArray(hearing.deaf) ? hearing.deaf : []).filter(one => Number.isFinite(one?.from) && Number.isFinite(one?.to) && !isAppStart(one))
  const open = Number.isFinite(hearing.open?.from) ? { from: hearing.open.from, to: now } : null
  return open !== null && !isAppStart(open) && ranSince(open.from) ? [...spans, open] : spans
}

/**
 * B1617 (X258: the PC slept 8 h 55 min inside a deaf stretch; taken off both as off time and as deaf time, such a sleep made
 * a chat quiet since before the night read too young for hours): the deaf time between `from` and `now` that is not off
 * time, the part of the deaf spans (`[{ from, to }]`) that no gap (`[{ from, to }]`, history.mjs `gapsOf`) covers. A count
 * that takes off the gaps too takes each minute off once (watch.mjs `deafMs`, waitLine.mjs `heardOf`). The gaps do not
 * overlap each other, nor do the spans.
 */
export function deafNotOffMs(spans, gaps, from, now) {
  if (!Number.isFinite(from)) return 0
  const isSpan = one => Number.isFinite(one?.from) && Number.isFinite(one?.to)
  const offs = (gaps ?? []).filter(isSpan)
  return (spans ?? []).filter(isSpan).reduce((sum, span) => {
    const start = Math.max(span.from, from)
    const end = Math.min(span.to, now)
    if (end <= start) return sum
    const off = offs.reduce((all, gap) => all + Math.max(0, Math.min(gap.to, end) - Math.max(gap.from, start)), 0)
    return sum + (end - start) - off
  }, 0)
}
