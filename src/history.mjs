// Own data: what changed per chat over time. A line is written when a chat's state, task or step changes:
//   { at, chat, state, task, step, steps, leftMs, estimateAt, startedAt, source, by } (source: 'step' or null since change 7)
// B1646 (2026-11-30): during the person's pause a line also keeps `paused: true` while the chat's one status (chatStatus.mjs `statusOf`, the
// row's and the card's) is Paused; `state` stays what it was ("working" for a background command). When only that mark changes, the line
// added is the chat's line before with its new `at`, the mark set or taken off, and `markOnly: true`: it says nothing else is new, so no
// reader of the task, its start, its estimates, the states or the gaps answers differently; a new reader of these lines decides whether it
// skips them (`isMarkOnly`; DESIGN.md, "Pause truth", item 1, lists every reader). The first look after a pause takes the mark off.
// B1651 (2026-12-01): the two counts of worked time read the mark on purpose (`isWorkedLine`): a marked line is no worked time.
// Outside a pause no line has a mark. It fails when a bar in a pause shows working where the row said Paused, or a mark stands after the resume.
// and a gap line, { at, gap: true }, marks the moment from which the board was not running, so the time it was
// off is drawn as unknown and not as the state it last saw. Pause truth item 5 (2026-11-05): a ran line, { at, ran: true },
// marks the first look after a gap that wrote no chat line (a board with no chats): the gap ends there, not "now".
// P5 (2026-11-09, src/stillTrue.mjs): a came-down line, { at, kind: 'came down', id, why }, records that an item the board showed (an ask, a note,
// a wake line) came down by itself and why. It is about no chat and no gap: every reader below leaves it out (`isCameDown`).

import { STATUSES } from './statusNames.mjs'

/** P5: whether a line is a came-down line (an item that came down by itself), which no reader of the chats' states or the gaps counts. */
export const isCameDown = line => line?.kind === 'came down'

/** B1646: whether a line was added only because the Paused mark changed: nothing happened to the chat, its state or its task. */
export const isMarkOnly = line => line?.markOnly === true

/**
 * B1651 (2026-12-01): whether the time from a line to the next one is worked time: its state is "working" and it has no Paused mark
 * (B1646's `paused: true`, the head of this file). In the person's pause a chat with only a command in the background keeps the state
 * "working", and its mark says its status was Paused: B793's agreed point counts that time for nothing. A turn, a helper or background
 * work of an unknown kind in the pause has the status Working and no mark, so it counts. It goes by the mark alone: no rule of its own
 * for pauses, helpers or commands. The one test both counts below use (`taskFacts`, `notWorkedBetween`). It fails when a step's time
 * left runs down in a pause while only a command runs.
 */
export const isWorkedLine = line => line?.gap !== true && line?.state === 'working' && line?.paused !== true

/** The lines of history.jsonl. Lines that do not parse are skipped. */
export function parseHistory(text) {
  const lines = []
  for (const raw of text.split('\n')) {
    if (raw.trim() === '') continue
    let line
    try {
      line = JSON.parse(raw)
    } catch {
      continue
    }
    if (line === null || typeof line !== 'object' || !Number.isFinite(line.at)) continue
    if (line.gap === true || line.ran === true || isCameDown(line) || typeof line.chat === 'string') lines.push(line)
  }
  return lines
}

/** The last recorded line of each chat. A gap forgets them all: after it, every chat is recorded afresh. */
export function lastByChat(lines) {
  const last = new Map()
  for (const line of lines) {
    if (line.gap === true) last.clear()
    else if (typeof line.chat === 'string') last.set(line.chat, line)
  }
  return last
}

/**
 * The lines to add for the chats as they are now. `chats` holds `{ name, state, task, held }`. Signals change 7 (B914,
 * 2026-11-02): `source` says where the row's task comes from: 'step' when the store holds a step for the chat (`held`),
 * null otherwise; 'plan' and 'unrecorded' (the card's text, a working chat without one) are no longer written, as the card
 * no longer sets the row's task. Lines written before still read (state.mjs `taskOf` reads `before.source`).
 * B1646: `isPersonPause` while the person pauses all chats: each chat's `status` is then kept as the mark (the head of this file).
 */
export function changes(last, chats, now, { isPersonPause = false } = {}) {
  const lines = []
  for (const { name, state, status = null, task, held = null } of chats) {
    const isPaused = isPersonPause && status === STATUSES.PAUSED
    const line = {
      at: now,
      chat: name,
      state,
      task: task?.text ?? null,
      step: task?.step ?? null,
      steps: task?.steps ?? null,
      leftMs: task?.leftMs ?? null,
      estimateAt: task?.estimateAt ?? null,
      startedAt: task?.startedAt ?? null,
      source: held === null ? null : 'step',
      by: task?.by ?? null,
      ...(isPaused ? { paused: true } : {}),
    }
    const before = last.get(name)
    const isSame = before !== undefined
      && before.state === line.state
      && before.task === line.task
      && (before.step ?? null) === line.step
      // A first estimate is worth a line; a renewed one is read from the chat's plan line each time.
      && ((before.leftMs ?? null) === null) === (line.leftMs === null)
    if (!isSame) lines.push(line)
    else if ((before.paused === true) !== isPaused) {
      const { paused, ...kept } = before
      lines.push({ ...kept, at: now, ...(isPaused ? { paused: true } : {}), markOnly: true })
    }
  }
  return lines
}

/** Signals change 5 (2026-11-02): how a board was started, as the gap line and `board.lastStop` say it (`keptStart`); F10: `watcher`. */
export const START_HOWS = ['hand', 'keeper', 'watcher']

/** The board watches once a minute. Longer than this without a look means it was off or the PC slept. */
export const GAP_MS = 3 * 60_000

/**
 * The gap line to add when the board starts after having been off, or null. Signals change 1 (2026-10-31): the line says
 * `why` the board was off: the stop record's (`stop`: { at, why }, written when the board ended) when its `at` lies inside
 * the gap, else `unknown` (the PC slept, the board was killed, or the power went). Readers of gap lines ignore `why`.
 * No gap after a gap, unless the board ran again in between: a last line that is a gap line older than `aliveAt` means the
 * board was alive after it (a board whose chats write no lines), so its next outage is a new gap, from `aliveAt`.
 * Signals change 5 (2026-11-02): `start` says how the board that writes the line was started, `hand` or `keeper`
 * (`keptStart` in src/boardSelf.mjs); `why` stays why it was off. Left out when not given (the tick's gap line).
 */
export function startGap(lines, aliveAt, now, stop = null, start = null) {
  const last = lines.findLast(line => !isCameDown(line))
  if (last === undefined) return null
  if (last.gap === true && !(Number.isFinite(aliveAt) && aliveAt > last.at)) return null
  const at = Math.max(last.at, Number.isFinite(aliveAt) ? aliveAt : last.at)
  if (now - at <= GAP_MS) return null
  const isInside = stop !== null && Number.isFinite(stop.at) && stop.at >= at && stop.at <= now && typeof stop.why === 'string'
  return { at, gap: true, why: isInside ? stop.why : 'unknown', ...(START_HOWS.includes(start) ? { start } : {}) }
}

/**
 * B710 (X80): the stretches the board did not run, from the history's gap lines over all of it: a gap line marks the moment
 * from which the board was off, and the next line is when it ran again (`to` is `now` for a gap still open). `[{ from, to }]`.
 */
export function gapsOf(allLines, now, aliveAt = null) {
  // P5: a came-down line is written by the running board but ends no gap (the next chat line or gap does).
  const lines = allLines.filter(line => !isCameDown(line))
  const gaps = []
  // B714 (X80 again): a read right after a wake runs before the tick writes the gap line, so the gap still open is read
  // from alive.json's age by `startGap`'s own rule: the board was off from then until now.
  const open = Number.isFinite(aliveAt) ? startGap(lines, aliveAt, now) : null
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].gap !== true || !Number.isFinite(lines[i].at)) continue
    // A last gap line stands open until now, but not past a newer open gap (the board ran in between): never counted twice.
    const to = Math.min(lines[i + 1]?.at ?? (open === null ? now : open.at), now)
    if (to > lines[i].at) gaps.push({ from: lines[i].at, to })
  }
  if (open !== null) gaps.push({ from: open.at, to: now })
  return gaps
}

/**
 * One lane per name: the spans of state between `from` and `to`. Time without a line stays empty. B1646: a span whose line has the Paused
 * mark has it too (`paused: true`), and two spans that differ in it are never joined.
 */
export function today(lines, { from, to, names }) {
  const lanes = new Map(names.map(name => [name, { spans: [], open: null }]))
  const close = (lane, at) => {
    const span = lane.open
    lane.open = null
    if (span === null) return
    const cut = { from: Math.max(span.from, from), to: Math.min(at, to), state: span.state, task: span.task, ...(span.paused === true ? { paused: true } : {}) }
    if (cut.to <= cut.from) return
    const previous = lane.spans.at(-1)
    if (previous !== undefined && previous.to === cut.from && previous.state === cut.state && previous.task === cut.task && previous.paused === cut.paused) previous.to = cut.to
    else lane.spans.push(cut)
  }
  for (const line of lines) {
    if (line.at >= to) break
    if (isCameDown(line)) continue
    if (line.gap === true) {
      for (const lane of lanes.values()) close(lane, line.at)
      continue
    }
    const lane = lanes.get(line.chat)
    if (lane === undefined) continue
    close(lane, line.at)
    lane.open = { from: line.at, state: line.state, task: line.task ?? null, paused: line.paused }
  }
  return names.map(name => {
    const lane = lanes.get(name)
    close(lane, to)
    return { chat: name, spans: lane.spans }
  })
}

/**
 * What the history knows about a chat's current task: when the board first saw it, the start it recorded then,
 * the first estimate, and how long the chat worked on it and waited for the person since. Time the board was off
 * counts as neither. Null when the task was never recorded. B1651: worked time is `isWorkedLine`'s: a "working" line with the
 * Paused mark (a command alone in the person's pause) is not worked, and its time counts as neither worked nor waited.
 */
export function taskFacts(lines, chat, taskText, now) {
  // The current run: the chat's lines back from the end for as long as they name this task.
  const mine = lines.filter(line => line.gap === true || line.chat === chat)
  let first = mine.length
  for (let i = mine.length - 1; i >= 0; i -= 1) {
    if (mine[i].gap === true) continue
    if (mine[i].task !== taskText) break
    first = i
  }
  const run = mine.slice(first)
  if (!run.some(line => line.gap !== true)) return null

  let waitedMs = 0
  let workedMs = 0
  let startedAt = null
  let firstEstimate = null
  for (let i = 0; i < run.length; i += 1) {
    const line = run[i]
    if (line.gap === true) continue
    // The start the board worked out when it first saw the task stands: later looks see less of the past.
    if (startedAt === null && Number.isFinite(line.startedAt)) startedAt = line.startedAt
    if (firstEstimate === null && Number.isFinite(line.leftMs)) {
      // Dated by when the chat gave it, which can be well before the board recorded it.
      firstEstimate = { at: Number.isFinite(line.estimateAt) ? line.estimateAt : line.at, leftMs: line.leftMs }
    }
    // A span ends at the next line, which may be the gap where the board stopped watching.
    const lasted = Math.max(0, (run[i + 1]?.at ?? now) - line.at)
    if (line.state === 'waiting') waitedMs += lasted
    if (isWorkedLine(line)) workedMs += lasted
  }
  return { firstSeenAt: run.find(line => line.gap !== true).at, startedAt, firstEstimate, waitedMs, workedMs }
}

/**
 * B793: how much of the time from `from` to `now` a chat did not work on its task: a pause, a limit's stop, an asleep or
 * closed chat, the wait for the person, and the board being off (a gap line, or the gap still open, `aliveAt`). B1651: a pause
 * counts so also while only a command runs in it: the chat's state stays "working" then, and its Paused mark makes the line
 * not worked (`isWorkedLine`). The mark comes and goes at the board's look (once a minute), so up to a minute at each end of a
 * pause may still count as worked, as every change of state does. The time
 * left of a task counts working time only (as B727 made the health lines), so each of these is added to the moment it
 * runs out. Time before the chat's first line counts as worked, as for `taskFacts`; a chat with no line counts all as worked.
 * Returns the count as a function of `from`, so the chat's lines are read once for several starts.
 */
export function notWorkedCounter(lines, chat, now, aliveAt = null) {
  // eta verifier 9: one implementation: `notWorkedBetween` counted up to now.
  const between = notWorkedBetween(lines, chat, now, aliveAt)
  return from => between(from, now)
}

/**
 * eta-remaining (2026-11-11): the time `chat` did not work between two moments, as `notWorkedCounter` counts it up to `to` (its
 * lines filtered once, for the many calls that find when the worked time reached an estimate). `now` and `aliveAt` as there.
 */
export function notWorkedBetween(lines, chat, now, aliveAt = null) {
  const open = Number.isFinite(aliveAt) ? startGap(lines, aliveAt, now) : null
  const mine = lines.filter(line => line.gap === true || line.chat === chat)
  if (open !== null) mine.push(open)
  const firstAt = mine.find(line => line.gap !== true)?.at
  if (firstAt === undefined) return () => 0
  return (from, to) => {
    if (!Number.isFinite(from) || !Number.isFinite(to)) return 0
    const start = Math.max(from, firstAt)
    if (start >= to) return 0
    let worked = 0
    for (let i = 0; i < mine.length; i += 1) {
      if (!isWorkedLine(mine[i]) || mine[i].at >= to) continue
      const end = Math.min(mine[i + 1]?.at ?? to, to)
      worked += Math.max(0, end - Math.max(mine[i].at, start))
    }
    return Math.max(0, to - start - worked)
  }
}

/** B793: `notWorkedCounter` for one start. */
export const notWorkedSince = (lines, chat, from, now, aliveAt = null) => notWorkedCounter(lines, chat, now, aliveAt)(from)

/** The full hour at or before a time, on the local clock. */
export function hourStart(time) {
  const start = new Date(time)
  start.setMinutes(0, 0, 0)
  return start.getTime()
}

/** The full hour at or after a time, on the local clock. */
export function hourEnd(time) {
  const start = hourStart(time)
  return start === time ? time : start + 60 * 60_000
}
