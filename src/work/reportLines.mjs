// B1642: which History lines report a step, for the ten readers listed in DESIGN.md ("What counts as a report"). A step's History ("- <date time> <who>: <words>") holds
// the board's own words (a move, "reported again", "check failed: ...") beside free words of a chat: a checkpoint's next action, a
// step of its plan, a wait, a hold, the why of a move. Ten readers each looked for "→ review" anywhere in the line, so a worker whose
// report the board's check had handed back could hide that by writing a checkpoint such as "land it, then → review": the step read as
// reported anew, its check as still running ("Checking"), no "back to you" line went out, its row lost the step, and the worker could
// be told to stop its own tests. It had not happened: all 1,391 such lines on 2026-12-01 were real. B1629 wrote the strict rule for
// the owed result check; it stands here once, and the ten readers listed in DESIGN.md ask it, as resultCheck.mjs does. A pattern of
// its own in one of them is the old fault. B1714: twelve more readers (entries 1 to 10, 25 and 26 of logs/b1642-other-patterns.md,
// handOut.mjs FINISHED_MOVE among them) ask `moveOf`, `writerOf`, `saysOf`, `roundOf`, `isRoundWritten` or `boardCheckOf` below (DESIGN.md, "Free
// words in the other readers of a step's History"); B1715: entries 11 to 24 and 28 to 30 (takes, waits, hand-outs, finished times,
// refines and hand-backs) ask them too, with `ownWordsOf` and `isTakeLine` below. B1728: entries 32 to 37 (asks and incidents) ask
// `routedToOf`, `cameBackAt`, `wordsOf` and `saysOf` (DESIGN.md, "Free words in the readers of asks and incidents").
//
// What failing would look like: a step the board handed back shows "Checking" with no "back to you" line, or a step in review whose
// History has a checkpoint with "→ review" or "server: check failed" after its newest report line. A real report that no longer
// counts shows as the opposite: no clear owed after a report, a step left out of "Last task", a check never called stuck.
//
// B1715's failing would look like: a checkpoint or another free text changes a row's "since", a step's finished time, its order in the
// list or who may check it; or the opposite, a real take, wait, end or hand-back is no longer seen (DESIGN.md, "Free words in the readers
// of takes, waits, hand-outs, ends and refines").
//
// It imports nothing, so a reader in any folder takes it without a loop. PURE.

const HISTORY_TIME = /^-\s+\d{4}-\d{2}-\d{2} \d{2}:\d{2}(?::\d{2})?\s+/

/**
 * The words of a History line ("- <date time> <who>: <words>"): what follows the first ": " after the time. The
 * second review (B356): only there, so free words further on ("no longer waits for: result check passed") never count.
 * A chat whose name holds ": " ("Maps: 2") has it without the colon in every line since B1682 (`writerName`), so its lines are read
 * as any other's. Only a line written before that is not read (DESIGN.md says what that cost; the store had none on 2026-12-01).
 * Never skip to a later ": " for one: free words would count again.
 */
export const wordsOf = line => String(line).replace(HISTORY_TIME, '').match(/^.*?:\s(.*)$/)?.[1] ?? ''
/** B1666: the minute of a History line ("YYYY-MM-DD HH:MM"), by the same time `wordsOf` takes off; null for none. */
export const minuteOf = line => String(line).match(HISTORY_TIME)?.[0].replace(/^-\s+/, '').trim() ?? null

/**
 * B1682 (a side chat titled "Maps: refined is ready (2" ended a change of the main chat's: what `wordsOf` reads began inside its name):
 * a chat's name as a History line has it (store.mjs `appendHistory`): its colons with white space after them as one space, so
 * `wordsOf` and each reader that looks for ": " finds the words only after the name. U+0085 too, which the store writes as a space.
 * A colon with nothing after it stays in a listed chat's name, and readers that look for ":" (held.mjs, handover.mjs, among others:
 * DESIGN.md, "A name is never the board's words") stop at that one too; since B1645 the Workers mod lets no chat join under a colon. A side chat's name has no colon at all (`sideName`). A reader that compares a
 * line's writer with a chat's name compares it with this.
 */
export const writerName = name => String(name).replace(/:+[\s\u0085]+/g, ' ')

/**
 * B1682 (the last review: a side chat titled "Worker: 3" passed the bridge, its line said "Worker 3", and with "→ taken" in its words
 * Worker 3 counted as a builder): a side chat's name, any chat's own choice, as the board uses and writes it. Every colon, line end
 * and run of white space is one space, so no reader of History stops inside it. It is compared in this form (`isSideNameOf`).
 */
export const sideName = name => (typeof name === 'string' ? name.replace(/[:\s\u0085]+/g, ' ').trim() : '')

/**
 * Whether a side chat's name is the listed chat's (`listed`) as they would be written: both as `sideName` has them, without the
 * list's `prefix` and in any case. The bridge (`sideWordsOf`) and the work API (`act`) each refuse such a name by themselves.
 */
export function isSideNameOf(name, listed, prefix = '') {
  const first = sideName(prefix).toLowerCase()
  const plain = one => {
    const words = sideName(one).toLowerCase()
    return (words.startsWith(first) ? words.slice(first.length) : words).trim()
  }
  return plain(name) === plain(listed)
}

/**
 * B1629 (chat 1's review): the words of a move as api.mjs `move` writes them, to one of `states`, or one of the board's own words
 * `also` (a report again by default): a state's name (letters, up to four words) at the start, the arrow, the new state, then the end
 * or " (" (its why; what the why says never counts). `notFrom`: never a move from that state. A chat's own words never count: a
 * checkpoint ("checkpoint <commit> · ... → review") or a step of its plan ("step 2/4, ...") has more than a state's name before its
 * arrow. B1642: the board's own words also end there, so free words that start with them are none.
 */
const STATE_WORDS = '[\\p{L}-]+(?: [\\p{L}-]+){0,3}'
/** B1714: a move's words (`moveOf`): two state names with the arrow, then the end or " (" and its why. */
const MOVE_WORDS = new RegExp(`^(${STATE_WORDS}) → (${STATE_WORDS})(?:$| \\((.*)$)`, 'u')

/**
 * B1714 (entries 1 to 10, 25 and 26 of logs/b1642-other-patterns.md): who wrote a History line, as `wordsOf` reads it: what stands between
 * its time and the first ": " ("server", "person", a chat's name as `writerName` writes it); null for a line that has none. A reader that
 * counts only the board's own line checks this is "server" too, beside the words: one condition, never the proof (B1727: several of the
 * board's own lines repeat a chat's words; `boardMoveOf`).
 */
export const writerOf = line => String(line).replace(HISTORY_TIME, '').match(/^(.*?):\s/)?.[1].trim() ?? null

/**
 * B1714: a move as api.mjs `move` writes it, by any writer: its words (`wordsOf`) are a state's name (letters, one to four words), the
 * arrow, the new state, then the end or " (" and its why. `{ from, to, why }` (`why` without its closing bracket, null for none), or null.
 * One pattern with B1642's report readers (`handIn` below). A chat's own words are never one: a checkpoint ("checkpoint <commit> · ...
 * → review"), a step of its plan, a hold ("held: ..."), "Touches corrected: a → b" or a check line that quotes an arrow has more than a
 * state's name before its arrow, and the new state's name must end the words or stand before " (". What the why says never counts,
 * unless a reader reads it on purpose, whole or by its own first words (watch.mjs `handledSince`'s take-back). A move only the board
 * writes is read with `boardMoveOf` (the whole line, writer "server", the states its own move leaves from and goes to).
 */
export function moveOf(line) {
  const hit = MOVE_WORDS.exec(wordsOf(line))
  return hit === null ? null : { from: hit[1], to: hit[2], why: hit[3] === undefined ? null : hit[3].replace(/\)$/, '') }
}

/**
 * B1642, B1714: a hand-in's reader: a move (`moveOf`) to one of `states`, never from `notFrom`, or one of the board's own words `also`
 * (a report again by default), each to the end or " (".
 */
const handIn = (states, { notFrom = null, also = ['reported again'] } = {}) => {
  const own = new RegExp(`^(?:${also.join('|') || '(?!)'})(?:$| \\()`, 'u')
  return line => {
    const move = moveOf(line)
    return move !== null ? states.includes(move.to) && move.from !== notFrom : own.test(wordsOf(line))
  }
}

const REPORT = handIn(['review'])
const HANDED_IN = handIn(['review', 'in line'], { notFrom: 'in line' })
const MOVE_TO_REVIEW = handIn(['review'], { also: [] })
const REPORT_OR_ASKED = handIn(['review'], { also: ['reported again', 'check asked again'] })

/** A report's line: a move to review (the go-live line's landing too, "in line → review"), or "reported again". */
export const isReport = line => REPORT(line)

/**
 * B1629, P3: a line with which a step was handed in by its worker: its move to review, its move into the go-live line (its step ends
 * for it there, with all that a report needs), or "reported again". The line's landing ("in line → review") is the board's, never one.
 */
export const isHandedIn = line => HANDED_IN(line)

/** B148: a move to review alone, never "reported again". */
export const isMoveToReview = line => MOVE_TO_REVIEW(line)

/** B404, P2: a report, or the person's "Check again" ("check asked again"): each has the board check the step anew. */
export const isReportOrAsked = line => REPORT_OR_ASKED(line)

/**
 * B1714 (chat 1's early core review, small 1): THE round words of a refine, read here once: the line's words (`wordsOf`) are "refined,
 * round <n>" or "refined is ready", then the end or " (" and its why ("refined is ready (from the how of G60)"), by any writer; never a
 * hold or a checkpoint that ends so. `{ round, ready, why }` (`round` the number or null, `ready` for "refined is ready", `why` without its
 * closing bracket or null), or null. Read by `isRoundWritten` (no why), goalGuard.mjs `firstRefinedAt` (any) and checkNotes.mjs
 * `agreedTimes` (ready, any why), effort.mjs `refinedAtOf` (any) and refineGate.mjs (B1715: its round written, `isRoundWritten`, and a
 * round with its number, its copies WRITTEN and ROUND gone).
 */
const ROUND_WORDS = /^refined(?:, round (\d+)| is ready)(?:$| \((.*)$)/
export function roundOf(line) {
  const hit = ROUND_WORDS.exec(wordsOf(line).trimEnd())
  return hit === null ? null : { round: hit[1] === undefined ? null : Number(hit[1]), ready: hit[1] === undefined, why: hit[2] === undefined ? null : hit[2].replace(/\)$/, '') }
}

/**
 * B667, B1714 (entry 25, and stepAsks.mjs's copy of the same rule): a refine round written: its round words (`roundOf`) with no why, by
 * any writer. A "refined is ready" with more words after it ("(from the how of G60)") is none here (goalGuard.mjs counts it as a refine).
 */
export const isRoundWritten = line => roundOf(line)?.why === null

/**
 * The History line (and the daily note's why) of an answer the board took from the advice (autopilot.mjs re-exports it). B1885 (chat 1's
 * review, 1): it stands here, as refineGate.mjs reads it too: an import of autopilot.mjs there closed refineGate → autopilot → recapRound →
 * stepStatus → refineGate, and autopilot.mjs's top level then threw for an entry that loads recapRound first.
 */
export const TOOK_ADVICE = 'autopilot: took the advice'

/**
 * B1885 (B1687's remark 2): how many rounds a step's History says were written or made ready ("refined, round N", "refined is ready",
 * `isRoundWritten`), its lines with or without their "- ". The person's Refine word keeps this count (say.mjs `refineCheck`,
 * `roundsBefore`), and its line says "Done: refined" only once there are more (waitLine.mjs `refineDone`): an ask that opens, is
 * answered or withdrawn, and an answer to the refine's own question change the block's key, never this count.
 */
export const roundsWrittenOf = history => (Array.isArray(history) ? history : []).filter(line => isRoundWritten(`- ${String(line).replace(/^[-*]\s+/, '')}`)).length

/**
 * B1714: whether a History line's words are exactly `words`, or `words` and then ": " and more (the board's own line with its detail,
 * "check run again by the board: failed: ..."), by `writer` when one is given ("server"): never words that only start so ("<words> and
 * then ...") or quote them further on.
 */
export function saysOf(line, words, writer = null) {
  if (writer !== null && writerOf(line) !== writer) return false
  const own = wordsOf(line).trimEnd()
  return own === words || own.startsWith(`${words}: `)
}

/**
 * B1715 (entries 15 to 18, 22 to 24 and 30 of logs/b1642-other-patterns.md): the board's own words with more after their first ones (a
 * time, a step's id, a fix's id, the go words), read from the START of a line's words (`wordsOf`, its end trimmed), by `writer` when given
 * ("server"): `rule` begins with "^", and ends with "$" where the board writes the whole line ("parked (resumes after B12)"). Its match (with
 * its groups), or null. Never the same words further on in a line: a checkpoint, a plan, a hold or a why that quotes them is none.
 */
export function ownWordsOf(line, rule, writer = null) {
  if (writer !== null && writerOf(line) !== writer) return null
  return rule.exec(wordsOf(line).trimEnd())
}

/** B1715: a chat's claim of a step, as api.mjs `take` writes it in the chat's own line (with "server" when the board takes it for one). */
export const CLAIM_WORDS = 'claimed (in progress)'

/**
 * B1715 (entries 11 and 14): a chat's own take of a step: its move (`moveOf`) to taken, from taken to in progress, or its claim
 * (`CLAIM_WORDS`, the whole words), by any writer: the reader compares the writer with the chat it asks for. The board's take FOR a chat
 * is `takenForOf`. Never "→ taken" in a checkpoint, a plan or a why (held.mjs `takenAtOf`: a row's "since" moved to a checkpoint's minute;
 * rethinkFocus.mjs: the wrong former worker of a stopped step).
 */
export function isTakeLine(line) {
  const move = moveOf(line)
  if (move !== null) return move.to === 'taken' || (move.from === 'taken' && move.to === 'in progress')
  return wordsOf(line).trimEnd() === CLAIM_WORDS
}

/** B1715: a History line's time as the store writes it ("YYYY-MM-DD HH:MM", seconds too), and its writer, for the readers below. */
const LINE_HEAD = /^-\s+(\d{4}-\d\d-\d\d \d\d:\d\d(?::\d\d)?)\s+([^:]{1,80}):\s/

/**
 * B1715 (chat 1's early core review, 2 and 4): THE take from the queue, read here once: a move (`moveOf`) from queued to taken or in
 * progress, by any writer: `{ at, who }` (its time as written, and its writer; B1854: the chat the board took it for, when that is the
 * board's own line "server: queued → taken (for <chat>)", `takenForOf`), or null. Read by handover.mjs `lastTakeAt` and
 * holderTimers.mjs (`lastTakenAt`, `givenBackFrom`; before, its own copy TAKE_LINE). A cheap look for ": queued → " goes first: the
 * hand-out asks it of every line of every step (about 4 ms a pass again instead of 20). Never those words in a checkpoint or a why.
 */
export function queuedTakeOf(line) {
  const text = String(line ?? '')
  if (!text.includes(': queued → ')) return null
  const move = moveOf(text)
  if (move?.from !== 'queued' || !['taken', 'in progress'].includes(move.to)) return null
  const head = LINE_HEAD.exec(text)
  if (head === null) return null
  // B1854: the board's own take FOR a chat ("server: queued → taken (for X)", `takenForOf`, the whole line) is X's take; the same words
  // in a chat's line or a why stay that chat's (or none), and any other take by the board stays the server's.
  return { at: head[1], who: takenForOf(text) ?? head[2].trim() }
}

/**
 * B1715 (chat 1's early core review, 2): THE move to done, read here once: its time as written (seconds too), or null for every other
 * line. A move (`moveOf`) from any state, also one of several words ("in progress → done"; the old copies took one word only), by any
 * writer. Read by doneDays.mjs (the finished steps), supervisor/rules/watch.mjs (when an incident's fix went done), state.mjs `doneTimes`
 * and api.mjs `doneAtOf`. Never "→ done" in a checkpoint or a why.
 */
export function doneMoveAt(line) {
  return moveOf(line)?.to === 'done' ? LINE_HEAD.exec(String(line))?.[1] ?? null : null
}

/** The board's own line of its check of a report ("- 2026-10-27 21:03 server: check failed: ..."); the result check is another line. */
const CHECKED = /^-\s+\S+ \S+ server: check (passed|failed)\b/

/** How the board's check of a report ended, by its own line: 'passed' or 'failed'; null for every other line, also one that quotes it. */
export const boardCheckOf = line => CHECKED.exec(String(line))?.[1] ?? null

/**
 * B1727 (entry 27 of logs/b1642-other-patterns.md): a move the board wrote itself (api.mjs `move` with the writer "server"), read as the
 * WHOLE line: the time (seconds too), "server: ", the state it left and the state it went to, and its why in brackets to the line's end,
 * or nothing. The states must be ones the board's own move of that kind leaves from and goes to (`from`, `to`: real state names, the
 * flow's): the early core review found that "<a chat's title> renamed to <another>" could pass with any words before its arrow (Main's
 * title as "→ refined (given back by the board: ...)": "Main renamed to" read as a state). `{ at, from, to, why }` (`why` null for none),
 * or null. Several of the board's own lines repeat a chat's or the person's words (the list below), so neither "the board wrote it" nor
 * the line's start is proof: a reader of a give, a take or a give-back asks this, then reads only its own why, whole, in the form the
 * board writes it (holderTimers.mjs `givenBackLine`, handover.mjs `takenBackLine`, `takenForOf` and `givenToOf` below). A line such as
 * "server: landed ...: no longer waits on chat 1 (<a wait's words>)" is no move at all, whatever its words say. A rename ("<old> renamed
 * to <new>") writes its names without move marks (`nameInLine`), so its line is none either.
 *
 * The board's lines with a chat's or the person's free words in them (B1727, point 5; DESIGN.md "A chat's words inside the board's own
 * lines" has the same list): on a step, the landing's line (a wait's words, who landed), the sync check's and a take's "no longer waits
 * for: <a hold's words>" (and its why), "no longer waits on <chat> (<what>, since ...)", a check line and a check run again (the report's
 * facts, git's words, the why), the go-live line's return, hold and own lines (their why, the gate's words), a take-back's why (also the
 * app's error text), a put-down's why (the wait's words), the result check's line (the checker's score, and chats' names after its fix)
 * and "checked B<n>: <summary>", a chat's rename, and the go words of a step in the line; on an ask, the recap's close (the person's
 * answer), "to the person: <why>", "withdrawn: <why>", its answers and words that joined it; on an incident or an instruction, what it was
 * closed as, and a re-key's why. None of them is a move of the board's from and to the states a reader asks with that reader's why, read
 * whole: the take-back's and the go-live line's return are moves to refined, but their why starts with their own words; a chat's name in
 * a give, a take or a give-back has no brackets; a rename's names have no arrow and no brackets.
 */
const BOARD_MOVE = new RegExp(`^-\\s+(\\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d(?::\\d\\d)?)\\s+server: (${STATE_WORDS}) → (${STATE_WORDS})(?: \\((.*)\\))?$`, 'u')
export function boardMoveOf(line, from, to) {
  const hit = BOARD_MOVE.exec(String(line ?? '').trimEnd())
  if (hit === null || !from.includes(hit[2]) || !to.includes(hit[3])) return null
  return { at: hit[1], from: hit[2], to: hit[3], why: hit[4] ?? null }
}

/**
 * B1727 (the early core review, finding 1): a chat's name as the board writes it inside one of its own lines that names chats (a rename):
 * "→" as "->" and brackets as "[" "]", so no name makes the line read as a move of the board's (`boardMoveOf`), as `writerName` does for
 * ": " in a writer's name.
 */
export const nameInLine = name => String(name).replace(/→/g, '->').replace(/\(/g, '[').replace(/\)/g, ']')

/**
 * B1727 (entry 27): the chat the board took a step for (api.mjs `take`: "server: queued → taken (for <chat>)"), read whole; null for
 * every other line. A chat's name has no brackets here. Read by held.mjs `takenAtOf`, qaTask.mjs `buildersOf` and rethinkFocus.mjs.
 */
const TAKEN_FOR_WHY = /^for ([^()]+)$/
export function takenForOf(line) {
  const move = boardMoveOf(line, ['queued'], ['taken'])
  return move === null || move.why === null ? null : TAKEN_FOR_WHY.exec(move.why)?.[1].trim() ?? null
}

/**
 * B1727 (entry 27): the board's give of a step to a chat (api.mjs `give`: "server: refined → queued (given by the board to <chat>)"), read
 * whole: `{ at, chat }`, null for every other line. Read by watch.mjs `fiveHourStopIgnored`.
 */
const GIVEN_TO_WHY = /^given by the board to ([^()]+)$/
export function givenToOf(line) {
  const move = boardMoveOf(line, ['refined'], ['queued'])
  const chat = move === null || move.why === null ? null : GIVEN_TO_WHY.exec(move.why)?.[1].trim() ?? null
  return chat === null ? null : { at: move.at, chat }
}

/**
 * B1728 (entry 32 of logs/b1642-other-patterns.md): the route the board gave an ask (api.mjs `makeAsk` and `routeAsk`: "server: autopilot:
 * routed to <route>", keptLook.mjs `routedWords`), read whole: its words are exactly those, written by the board ("server"); the route,
 * or null. Read by autopilot.mjs `isAutopilotRouted` and `routedAt`, and stepAsks.mjs (an ask kept for the recap). Before, " autopilot:
 * routed to <word>" at the end of any line: another chat's question that joined the ask ("also from <chat>: ...") or a hand-over's why
 * ("to the person: ...") could end so, and Autopilot took the ask for routed and left it, or gave it another routing time.
 */
const ROUTED_WORDS = /^autopilot: routed to (\w+)$/
export const routedToOf = line => ownWordsOf(line, ROUTED_WORDS, 'server')?.[1] ?? null

/**
 * B1728 (entry 36, and stability.mjs COMEBACK_LINE: one rule for the three readers): an incident's "came back" as api.mjs `reportIncident`
 * writes it, read whole: "came back (seen <n> times)", or with "; old case outlived its close" or "its fix" before the bracket closes. By
 * any writer: the one that files the finding writes it (the board's rules as "server", the Supervisor's sweep as its own chat, whose
 * name the project's settings give). Its time as written (seconds too), or null. Read by supervisor/incidents.mjs (when it was last
 * found), supervisor/rules/watch.mjs `obsoleteWrong` and stability.mjs (the day it came back). Before, ": came back" anywhere: the why of a
 * close ("closed: no fault: came back once") gave the incident a later found time, or filed a false obsolete-wrong.
 */
const CAME_BACK_WORDS = /^came back \(seen \d+ times(?:; old case outlived its (?:close|fix))?\)$/
export const cameBackAt = line => (ownWordsOf(line, CAME_BACK_WORDS) === null ? null : LINE_HEAD.exec(String(line))?.[1] ?? null)
