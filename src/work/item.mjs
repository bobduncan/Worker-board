// B296: one item of the work store, `<work>/<id>.md` (spec 2026-10-17, section 3). The head is the lines up to the
// first blank line, `Key: value`, with keys fixed per kind; the body is markdown under `## ` sections, kept verbatim.
// The person reads the file as it is; the board renders it.

/** The keys a head may hold, per kind, in the order they are written. */
export const HEAD_KEYS = {
  // `Queue note` and `Line` keep what the backlog wrote when its words do not come back from the fields alone (see
  // migrate.mjs); `Asks` on a step keeps a "Decide:" a step without @you may start with. B303: `Queue when refined`
  // keeps a queue asked before the step's refine ("for Board; after B293; about 1.5 h"); the board carries it out.
  // Fix first: `Priority: fix` marks a step as a fix for the worker board; it goes first wherever the board picks the
  // next step (its owner's queue, `work next`, the delivery), and stays with its owner. Pause and resume (spec
  // 2026-10-18): `Checkpoint` is the holder's last checkpoint, "<commit or none> · <next action> · <date time>".
  // Redesign Part 2 (2026-10-25): `Pinned` the worker the person pinned the task to: the board gives it to that one only.
  // The Backlog tab's blocks (2026-10-25): `Queued by: person, <stamp>` the person added the task to the queue ("Add to
  // queue", the work API's `add-to-queue`): outside the focus goal it is handed out too, in the order added.
  // T9.1.1 (2026-10-27): a Quality Assurance task: `Checks` the step it checks (resultCheck.mjs, qaTask.mjs), `Not by` the
  // chats that built that step (names joined with ", "), which the board never gives the task to.
  // T13 (2026-10-28): `Plan` the holder's plan saved with the step: its parts, the part it is on and the absolute times its
  // estimate runs out (stepPlan.mjs), so a chat that takes the step over shows the plan and the time left at once.
  // Signals change 7 (B914, 2026-11-02): `Taken for` the minutes its take named ("90 min"), a fixed record nothing later
  // overwrites (B855's take of 90 min was gone from the Plan's `until` 4 minutes after it): the size of a step with no
  // refine Size (work/held.mjs).
  // P3 (2026-11-28): `Returned` a step the go-live line gave back (goliveLine.mjs): "<why> · <gate log> · failing: <files>"; it goes out first, to its builder.
  step: ['Id', 'Kind', 'Title', 'Priority', 'State', 'Owner', 'Pinned', 'Queued by', 'Activity', 'Goal', 'Blocked by', 'Waits for', 'Waits on', 'Put down', 'Since', 'Estimate', 'Branch', 'Returned', 'Checkpoint', 'Plan', 'Taken for', 'Fix of', 'Checks', 'Not by', 'Attempts', 'Pictures', 'Refined', 'Asks', 'Queue when refined', 'Queue note', 'Line'],
  // B299: `Advice` is the option the asking chat advises; `Via` says how it was asked: form (the app's question form,
  // answered in the chat only) or refine (a question of the Advisor's refine of the step it is Of). Warnings
  // (2026-10-19): `Filed` when it was filed, to the millisecond, as an instruction's (`askFiledMs`). Partner answers
  // (2026-10-19): `Route` partner (the partner answers it first) or person (handed on, or its answer taken back);
  // `Answered by: partner` when the partner answered it, `Daily note` the note whose line lists that answer.
  ask: ['Id', 'Kind', 'Title', 'State', 'Owner', 'Activity', 'Goal', 'Blocked by', 'Waits for', 'Since', 'Filed', 'Estimate', 'Branch', 'Pictures', 'Refined', 'Asks', 'Blocking', 'Of', 'Options', 'Advice', 'Via', 'Route', 'Answered by', 'Daily note', 'Queue note', 'Line'],
  // B298: `Via` says where the words were typed (chat: in the chat's own box; board: on the worker board), `Missed` how
  // many of the chat's turns ended while it stood open, `Filed` when it was filed to the millisecond (review: the
  // turn's start is compared with it).
  instruction: ['Id', 'Kind', 'Chat', 'State', 'Since', 'Filed', 'Via', 'Missed', 'Text', 'Closed as'],
  // Focus 3: `Of` names the goal of the partner's daily note (dailyNote.mjs). Focus 4: `Via: report` marks the board's
  // note of a report; `Main read` when the main chat read it with work next (the person's read is its State). B360:
  // `Recap` marks a recap of finished work (recap.mjs: open, approved, seen, overturned or feedback), `Evidence` its picture.
  // P5 (2026-11-09): `Incidents` the X<n> a Supervisor's note is about (X1, X2): the board marks it read once they are all over (stillTrue.mjs).
  note: ['Id', 'Kind', 'From', 'To', 'Of', 'Via', 'Incidents', 'State', 'Since', 'Main read', 'Recap', 'Evidence', 'Text'],
  // The supervisor (spec 2026-10-24): an incident, `X<n>`, what the board's watch rules or its sweep found. `Source` the
  // rule's id or "sweep", `Subject` the chat or step it is about, `Key` the finding's key (the same key counts the same
  // incident), `First seen`, `Last seen` and `Count` how long and how often it was seen, `Fix` the step that fixes it,
  // `Rule wanted` the rule that could catch it (a sweep's finding), `Evidence` what was seen last. Its State: open,
  // with the supervisor (signals change 6; before it: with the advisor), fix (its Fix step under way), fixed, closed (B685:
  // no fault left), gone (signals change 6: not seen for an hour of running time), or came back (ended, then seen again).
  incident: ['Id', 'Kind', 'Title', 'State', 'Source', 'Subject', 'Key', 'Since', 'First seen', 'Last seen', 'Count', 'Fix', 'Rule wanted', 'Evidence'],
}
const REQUIRED = ['Id', 'Kind', 'State', 'Since']
const KIND_NAME = { step: 'a step', ask: 'an ask', instruction: 'an instruction', note: 'a note', incident: 'an incident' }
/**
 * B1631: the most characters an incident's `Evidence` keeps (api.mjs `incident`; every other line of one stays at 300). At 300
 * board-slow's record was cut before the cause it names; the rule now says its cause first, its named calls within a share of this
 * (watch.mjs `SLOW_WORDS_CHARS`).
 */
export const INCIDENT_EVIDENCE_CHARS = 2000

export const ASK_KINDS = ['decide', 'look', 'provide', 'do']

const HEAD_LINE = /^([A-Z][A-Za-z ]{1,24}): (.*)$/
const SECTION = /^## (.*)$/

/**
 * One item file's text → `{ head: Map<key, value>, sections: Map<name, lines>, problem }`. A line that is no head line
 * ends the head; when it is not the blank line, `problem` names it (the item is still read as far as it goes). Lines
 * before the first section stand under the section ''. Each section's trailing blank lines are left out.
 */
export function parseItem(text) {
  const lines = String(text).replace(/^\uFEFF/, '').split('\n').map(line => line.replace(/\r$/, ''))
  if (lines.at(-1) === '') lines.pop()
  const head = new Map()
  let problem = null
  let at = 0
  for (; at < lines.length; at += 1) {
    const found = lines[at].match(HEAD_LINE)
    if (found === null) break
    if (head.has(found[1])) {
      problem ??= `line ${at + 1}: ${found[1]} stands twice`
      continue
    }
    head.set(found[1], found[2].trim())
  }
  if (at < lines.length && lines[at] !== '') problem ??= `line ${at + 1} is no head line: "${lines[at].slice(0, 60)}"`
  else at += 1
  const sections = new Map()
  let current = null
  for (; at < lines.length; at += 1) {
    const found = lines[at].match(SECTION)
    if (found !== null) {
      current = found[1].trim()
      if (sections.has(current)) problem ??= `line ${at + 1}: the section ${current} stands twice`
      sections.set(current, sections.get(current) ?? [])
      continue
    }
    if (current === null) {
      current = ''
      sections.set('', [])
    }
    sections.get(current).push(unescapeLine(lines[at]))
  }
  for (const [name, kept] of sections) {
    while (kept.length > 0 && kept.at(-1).trim() === '') kept.pop()
    if (name === '' && kept.length === 0) sections.delete('')
  }
  return { head, sections, problem }
}

/** Every way a text may end a line: what a chat sends may hold any of them, also inside an entry of a list. */
export const LINE_ENDS = /\r\n|[\n\v\f\r\u0085\u2028\u2029]/

/**
 * B420 (place 8 of docs/robustness-2026-10.md): a section's line that starts "## " after any backslashes ("## What changed" in a
 * note, "\## " too) gets one backslash more when written, and `parseItem` takes one off. So free text never opens a section, and
 * what was written is what is read, word for word. (B1682 wrote a space before such a line and never took it off; the store held
 * none on 2026-12-01, and one written so is read as it stands.)
 */
const ESCAPED = /^\\(\\*## )/
const unescapeLine = line => line.replace(ESCAPED, '$1')
// Only at a line's start as `parseItem` splits it (after "\n"): a "\r" or other line end inside an entry starts no line there.
const escapeLines = text => text.replace(/(^|\n)(\\*## )/g, '$1\\$2')

/**
 * An item as its file's text: the head, a blank line, each section with a blank line between, a final newline. B1682 (a worker's note
 * made itself the main chat's with a "## History" in its text): no words become the board's own record, whatever call brought them.
 * A head value and a History line stay one line, and a line that would start a section ("## ") is escaped (B420, above).
 */
export function serializeItem({ head, sections: given = new Map() }) {
  const inOne = value => String(value).split(LINE_ENDS).join(' ')
  const sections = new Map([...given].map(([name, lines]) => [name, lines.map(one => escapeLines(name === 'History' ? inOne(one) : String(one)))]))
  const parts = [[...head].map(([key, value]) => `${key}: ${inOne(value)}`).join('\n')]
  for (const [name, lines] of sections) {
    const kept = [...lines]
    while (kept.length > 0 && kept.at(-1).trim() === '') kept.pop()
    parts.push(name === '' ? kept.join('\n') : [`## ${name}`, ...kept].join('\n'))
  }
  return `${parts.join('\n\n')}\n`
}

// B298: an instruction's Since carries the second it was filed, so a turn that started a moment later can tell it.
const DATE = /^\d{4}-\d\d-\d\d(?: \d\d:\d\d(?::\d\d)?)?$/
// B296: `L-<8 hex>` is a step the backlog gave no id (migrate.mjs `legacyId`).
const ID = /^(?:[A-Z]\d+|L-[0-9a-f]{8})$/

/** What is wrong with a head for its kind, as one line naming the key, or null when it is fine. */
export function validateHead(head, kind = head.get('Kind')) {
  const keys = HEAD_KEYS[kind]
  if (keys === undefined) return `Kind is not step, ask, instruction, note or incident: ${kind ?? '(none)'}`
  for (const key of REQUIRED) if (!head.has(key) || head.get(key) === '') return `${key} is missing`
  for (const key of head.keys()) if (!keys.includes(key)) return `${key} is no key of ${KIND_NAME[kind]}`
  if (head.get('Kind') !== kind) return `Kind is ${head.get('Kind')}, not ${kind}`
  if (!ID.test(head.get('Id'))) return `Id is no id: ${head.get('Id')}`
  const since = head.get('Since')
  if (since !== '-' && !DATE.test(since)) return `Since is no date: ${since}`
  const asks = head.get('Asks')
  if (asks !== undefined && asks !== '-' && !ASK_KINDS.includes(asks)) return `Asks is not decide, look, provide or do: ${asks}`
  const blocking = head.get('Blocking')
  if (blocking !== undefined && !['yes', 'no', '-'].includes(blocking)) return `Blocking is not yes or no: ${blocking}`
  const priority = head.get('Priority')
  if (priority !== undefined && !['fix', '-', ''].includes(priority)) return `Priority is not fix: ${priority}`
  return null
}

/** Fix first: whether a step is marked as a fix for the worker board (`Priority: fix`). */
export const isFix = item => item?.head?.get('Priority') === 'fix'

/** Fix first: the order in which the board picks steps: a fix before the others, else as they stood. */
export const fixFirst = (a, b) => Number(isFix(b)) - Number(isFix(a))

/** A head value, or null for none: a missing key, '' and '-' all mean none. */
export function valueOf(item, key) {
  const value = item.head.get(key)
  return value === undefined || value === '' || value === '-' ? null : value
}

/** A report line of a step's Context, as the work tool writes it (api.mjs `report`): its result words and the commit it merged. */
const REPORTED = /^Reported (?:again )?by .+? on \d{4}-\d\d-\d\d at \d\d:\d\d: (.*?)(?: \(merged ([^()\s]+)\))?$/

/**
 * B1299 (chat 1's review: one reading of a report): the step's reports, oldest first, each `{ result, merged }`: the result
 * words without the "(merged …)" part, and the commit it merged (null for none). Every reader of a report reads this:
 * api.mjs `lastReport` and `changeOf`, recapWords.mjs `lastResultOf`, qaTask.mjs `namedBuildersOf`.
 */
export const reportsOf = item => (item?.sections?.get('Context') ?? []).map(one => String(one).trim().match(REPORTED)).filter(Boolean)
  .map(found => ({ result: found[1], merged: found[2] ?? null }))

/** B1299: the step's newest report (`reportsOf`), a "Reported again by" one too, or null for none. */
export const newestReportOf = item => reportsOf(item).at(-1) ?? null

/**
 * B1571 (X263): the steps that still hold a step: those its `Blocked by` names (and, with `fields`, its `Waits for` too)
 * that are in the store and not done or dropped (one in review still holds; an id the store does not hold does not),
 * each once, in the order named. The board's one rule for "blocked by a step not done and not dropped" (an id the store
 * lacks counts as gone): the stale-checkpoint rule, the health summary's planned wait, a lane's held step (`blockedBy`)
 * and the waiting-workers check read it; never a copy of its own.
 */
export function openBlockersOf(item, items, fields = ['Blocked by']) {
  const named = fields.flatMap(field => String(valueOf(item, field) ?? '').match(/\bB\d+\b/g) ?? [])
  return [...new Set(named)].filter(id => items?.has(id) === true && !['done', 'dropped'].includes(valueOf(items.get(id), 'State')))
}

/** B298: a Since as a time; the start of its minute (or second) as written. NaN when it is none. */
export function sinceMs(value) {
  const found = String(value ?? '').match(/^(\d{4})-(\d\d)-(\d\d)(?: (\d\d):(\d\d)(?::(\d\d))?)?$/)
  if (found === null) return Number.NaN
  const [, y, m, d, h = 0, min = 0, sec = 0] = found
  return new Date(Number(y), Number(m) - 1, Number(d), Number(h), Number(min), Number(sec)).getTime()
}

const BULLET = /^\s*[-*]\s+/

/**
 * B526: a step's agreed points as its "What we build" holds them, a "Not in it" line too: one per bullet, a line
 * without a bullet joined to the one before, the bullet taken off. (B1682: here for checkNotes.mjs and resultCheck.mjs alike.)
 */
export function agreedPoints(item) {
  const points = []
  for (const one of item?.sections?.get('What we build') ?? []) {
    if (BULLET.test(one)) points.push(one.replace(BULLET, '').trim())
    else if (one.trim() !== '' && points.length > 0) points[points.length - 1] += ` ${one.trim()}`
  }
  return points.filter(Boolean)
}

/** The points a check, a self-check or a note that changes one goes by: every agreed point but the "Not in it" lines. */
export const owedPoints = item => agreedPoints(item).filter(one => !/^Not in it\b/i.test(one))

const MINUTE = 60_000
const FIRST_STAMP = /^-\s+(\d{4}-\d{2}-\d{2} \d{2}:\d{2}(?::\d{2})?)\s/

/**
 * Warnings (2026-10-19): when an ask was filed, for every "since this turn began" the board reads: its `Filed`, to the
 * millisecond. An older ask without it, by its first History line (else its Since), at the end of what that wrote (a
 * minute's last millisecond, or a second's): an ask filed in the minute a turn began counts as filed in that turn,
 * never before it. NaN when nothing says.
 */
export function askFiledMs(item) {
  const filed = valueOf(item, 'Filed')
  if (/^\d+$/.test(filed ?? '')) return Number(filed)
  const written = (item.sections?.get('History') ?? [])[0]?.match(FIRST_STAMP)?.[1] ?? valueOf(item, 'Since')
  const start = sinceMs(written)
  if (!Number.isFinite(start)) return Number.NaN
  return start + (/:\d\d:\d\d$/.test(written) ? 1000 : MINUTE) - 1
}

const ANY_STAMP = /^-\s+(\d{4}-\d\d-\d\d \d\d:\d\d(?::\d\d)?)\s/

/** When an item was made (ms): its first History line, else its Since; NaN when neither says. (B1629: here for qaTask.mjs and resultCheck.mjs alike.) */
export function madeAtMs(item) {
  const first = (item?.sections?.get('History') ?? []).map(one => ANY_STAMP.exec(String(one))?.[1]).find(Boolean)
  return sinceMs(first ?? valueOf(item, 'Since'))
}
