// B1642: which History lines report a step, for the ten readers listed in DESIGN.md ("What counts as a report"). A step's History ("- <date time> <who>: <words>") holds
// the board's own words (a move, "reported again", "check failed: ...") beside free words of a chat: a checkpoint's next action, a
// step of its plan, a wait, a hold, the why of a move. Ten readers each looked for "→ review" anywhere in the line, so a worker whose
// report the board's check had handed back could hide that by writing a checkpoint such as "land it, then → review": the step read as
// reported anew, its check as still running ("Checking"), no "back to you" line went out, its row lost the step, and the worker could
// be told to stop its own tests. It had not happened: all 1,391 such lines on 2026-12-01 were real. B1629 wrote the strict rule for
// the owed result check; it stands here once, and the ten readers listed in DESIGN.md ask it, as resultCheck.mjs does. A pattern of
// its own in one of them is the old fault. handOut.mjs FINISHED_MOVE still has one (DESIGN.md, "Not changed").
//
// What failing would look like: a step the board handed back shows "Checking" with no "back to you" line, or a step in review whose
// History has a checkpoint with "→ review" or "server: check failed" after its newest report line. A real report that no longer
// counts shows as the opposite: no clear owed after a report, a step left out of "Last task", a check never called stuck.
//
// It imports nothing, so a reader in any folder takes it without a loop. PURE.

const HISTORY_TIME = /^-\s+\d{4}-\d{2}-\d{2} \d{2}:\d{2}\s+/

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
const handIn = (states, { notFrom = null, also = ['reported again'] } = {}) => {
  const move = `${notFrom === null ? '' : `(?!${notFrom} → )`}[\\p{L}-]+(?: [\\p{L}-]+){0,3} → (?:${states})`
  return new RegExp(`^(?:${[move, ...also].join('|')})(?:$| \\()`, 'u')
}

const REPORT = handIn('review')
const HANDED_IN = handIn('review|in line', { notFrom: 'in line' })
const MOVE_TO_REVIEW = handIn('review', { also: [] })
const REPORT_OR_ASKED = handIn('review', { also: ['reported again', 'check asked again'] })

/** A report's line: a move to review (the go-live line's landing too, "in line → review"), or "reported again". */
export const isReport = line => REPORT.test(wordsOf(line))

/**
 * B1629, P3: a line with which a step was handed in by its worker: its move to review, its move into the go-live line (its step ends
 * for it there, with all that a report needs), or "reported again". The line's landing ("in line → review") is the board's, never one.
 */
export const isHandedIn = line => HANDED_IN.test(wordsOf(line))

/** B148: a move to review alone, never "reported again". */
export const isMoveToReview = line => MOVE_TO_REVIEW.test(wordsOf(line))

/** B404, P2: a report, or the person's "Check again" ("check asked again"): each has the board check the step anew. */
export const isReportOrAsked = line => REPORT_OR_ASKED.test(wordsOf(line))

/** The board's own line of its check of a report ("- 2026-10-27 21:03 server: check failed: ..."); the result check is another line. */
const CHECKED = /^-\s+\S+ \S+ server: check (passed|failed)\b/

/** How the board's check of a report ended, by its own line: 'passed' or 'failed'; null for every other line, also one that quotes it. */
export const boardCheckOf = line => CHECKED.exec(String(line))?.[1] ?? null
