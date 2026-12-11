// B356: the result check before "done". A step with agreed points (its "What we build") or a Standard line is done
// only after a helper that did not build it checked the result: the partner files it with the work tool's `checked`
// (the evidence picture, every agreed point pass, fail or ask, the score). It reads only the step's own points and its
// standard; nothing of the project's work is named here.

import { changesOf, followedOf, makesOfFailed, namedIds, newPoint, placesOf, pointNamed, wordsIn } from './checkNotes.mjs'
import { agreedPoints, askFiledMs, madeAtMs, openBlockersOf, owedPoints, sinceMs, valueOf } from './item.mjs'
import { linksOf } from './links.mjs'
import { isHandedIn, isReport, isRoundWritten, minuteOf, moveOf, ownWordsOf, saysOf, wordsOf, writerOf } from './reportLines.mjs'
import { standardOf } from './standard.mjs'

export { agreedPoints, owedPoints } from './item.mjs'
export { ANOTHER_WAY } from './checkNotes.mjs'

const VERDICTS = ['pass', 'fail', 'ask']
/** How many points a check or a self-check keeps (the most a step ever had is 31; every agreed point is owed, so the cap stays well above). */
export const POINTS_MAX = 80
/** B701: the plain lines of a check the person's task window shows (what was tried, why it fell short, the one-line conclusion). */
export const NOTES = ['tried', 'why', 'conclusion']
const NOTE_MAX = 400
/**
 * B449, T9.1.1: how long after a result check that waits for the person the worker that checked is given to file its ask point
 * (`reviewWaitOf`): until then the step waits for the person, not for a check again. After it, with still no ask of the step
 * filed since the check line, it waits for a check again, so a checker that never asked wedges nothing. The repair `unchecked`
 * (repair.mjs) shares it.
 */
export const UNCHECKED_MS = 30 * 60_000

/**
 * Whether a step's points and Standard ask for the result check: it has agreed points ("What we build", "Not in it" lines
 * left out) or a Standard line that is not "none (...)". T9.1.1: never a Quality Assurance task (its head `Checks` names the
 * step it checks): it is the result check itself, ended by the holder's `work checked` on that step, and has no check of its own.
 * B1629: this is today's text: a report reads it (`reportOwes`), and `owesResultCheck` for a step reported before that record.
 * Whether a step in review owes its check is `owesResultCheck`, never this.
 */
export function needsResultCheck(item) {
  if (item?.head !== undefined && valueOf(item, 'Checks') !== null) return false
  const points = (item?.sections?.get('What we build') ?? []).map(one => one.replace(/^\s*[-*]\s+/, '').trim()).filter(one => one !== '' && !/^Not in it\b/i.test(one))
  const standard = standardOf(item)
  return points.length > 0 || (standard !== null && !/^none\b/i.test(standard))
}

/**
 * The points of a `checked`: each "pass: <point>", "fail: <point>" or "ask: <point>" (a point only the person can
 * judge). `{ ok: true, points: [{ verdict, text }], notes }`, or `{ ok: false, why }`. B701, B706: among them stand the
 * plain lines the person's task window reads, "tried: <the way>", "why: <why it fell short>" and, from the second failed
 * try, "conclusion: <one line>": no points (never counted as pass or fail), kept apart in `notes`.
 */
export function parsePoints(value) {
  const all = (Array.isArray(value) ? value : typeof value === 'string' ? value.split('\n') : []).filter(one => typeof one === 'string' && one.trim() !== '')
  if (all.length === 0) return { ok: false, why: 'Give every agreed point in "points", each "pass: <point>", "fail: <point>" or "ask: <point>".' }
  const points = []
  const notes = {}
  // P1 (chat 1's re-check, 2): the first POINTS_MAX point lines are kept; the plain lines are read apart and never count toward it.
  for (const one of all) {
    const found = one.trim().replace(/^[-*]\s+/, '').match(/^(\w+)\s*[:–-]\s*(.+)$/)
    const verdict = found?.[1].toLowerCase()
    // B701: the lines the person's task window reads (`tried`, `why`, `conclusion`) are no points: kept apart, never counted.
    if (found !== null && NOTES.includes(verdict)) {
      notes[verdict] = found[2].replace(/\s+/g, ' ').trim().slice(0, NOTE_MAX)
      continue
    }
    if (found === null || !VERDICTS.includes(verdict)) return { ok: false, why: `"${one.trim().slice(0, 60)}" is no point: write "pass: <point>", "fail: <point>" or "ask: <point>" (or "tried: <the way>", "why: <why it fell short>", "conclusion: <one line>").` }
    // B381: a point is kept whole (a long one up to 4000 characters), so its fix step carries all of it.
    if (points.length < POINTS_MAX) points.push({ verdict, text: found[2].replace(/\s+/g, ' ').trim().slice(0, 4000) })
  }
  if (points.length === 0) return { ok: false, why: 'Give every agreed point in "points", each "pass: <point>", "fail: <point>" or "ask: <point>": the lines "tried:", "why:" and "conclusion:" are no points.' }
  return { ok: true, points, notes }
}

const historyOf = item => item?.sections?.get('History') ?? []
/**
 * B1715 (chat 1's line on the patterns called strict, and the round-4 line on `wordsOf` without its writer): the words of a line the
 * BOARD wrote (writer "server"), '' for any other. Its own check of a report ("check passed", "check failed", "check pending") and "owes
 * a result check" are only ever the board's (all 2,115 such lines on 2026-12-10), while two lines start with someone else's free words:
 * the person's tick of a step (its verdict, writer "person") and a chat's rename ("<old name> renamed to <new name>"). A rename's chat
 * named "check failed: x" would otherwise read as a failed check. The result check's own lines ("result check passed ...", `RESULT`) are
 * written by the checker, a worker, the partner or the person: there the writer is not asked, and only the person's verdict or a chat's
 * name could start the same; neither is a check the board acts on (a ticked step is done already, and no chat's name starts so).
 */
const boardWordsOf = line => (writerOf(line) === 'server' ? wordsOf(line) : '')
const RESULT = /^result check (?:passed|failed|waits)\b/

/** The words of the step's History since its last report (reportLines.mjs): a report anew asks for a check anew (the review). */
function sinceReport(item) {
  const lines = historyOf(item)
  return lines.slice(Math.max(0, lines.findLastIndex(one => isReport(one)))).map(wordsOf)
}

/** The step's last result check line since its last report, or undefined. */
const lastResult = item => sinceReport(item).filter(one => RESULT.test(one)).at(-1)

/**
 * B1727 (entry 31 of logs/b1642-other-patterns.md): the fix a failed result check made, read from its whole line as api.mjs `checked`
 * writes it: "result check failed: <n> of <m> points pass[, score <the checker's score, 1 to 60 characters>]; fix B<n> for <owner>...". The
 * score is the checker's free words and may hold "; fix B<n> for" itself, and the owner's and the followed notes' writers' names after the
 * fix are chats' words too (the early core review, finding 3: a writer named "Spare; fix B9 for x" fell inside the longest score that
 * fits). So the score is the one the same check stored (its "## Checked" Score line, `checkedOf`), and what follows it must be the board's
 * "; fix B<n> for ". A line with no score when none was stored reads the same. Only a line whose check record is not its own (written
 * before the Score line was kept, or replaced since) is read by the longest score that fits, as at first. The one reader of it
 * (`fixesThrough`, `roundFixOf`, `reviewWaitOf`); undefined for none.
 */
const FAILED_HEAD = /^result check failed: \d+ of \d+ points pass/
const FIX_AFTER = /^ *; fix (B\d+) for /
const FIX_NAMED = /^result check failed: \d+ of \d+ points pass(?:, score .{1,60})?; fix (B\d+) for /
function fixNamedOf(item) {
  const line = lastResult(item)
  const head = line === undefined ? null : FAILED_HEAD.exec(line)?.[0] ?? null
  if (head === null) return undefined
  const rest = line.slice(head.length)
  const score = checkedOf(item)?.score ?? null
  if (score !== null && rest.startsWith(`, score ${score}`)) return FIX_AFTER.exec(rest.slice(`, score ${score}`.length))?.[1]
  if (score === null && !rest.startsWith(', score ')) return FIX_AFTER.exec(rest)?.[1]
  return FIX_NAMED.exec(line)?.[1]
}

/**
 * B1715 (entry 22): every fix a failed result check of the step named, each from its whole line as `checked` writes it: the last one
 * since the last report by its stored score (`fixNamedOf`), an older one by the longest score that fits (its record is no longer its
 * own). Read by handOut.mjs `isNearlyFinished`, never "result check failed: ... fix B<n>" quoted in a checkpoint or inside a score.
 */
export function failedFixesOf(item) {
  const last = lastResult(item)
  return historyOf(item).map(wordsOf).filter(words => FAILED_HEAD.test(words))
    .map(words => (words === last ? fixNamedOf(item) : FIX_NAMED.exec(words)?.[1])).filter(id => id !== undefined)
}

/**
 * B1619 (chat 1's review, finding 85): whether a step is a fix ROUND that a failed result check made: its direct parent (`Fix of`) is a
 * step in review or done whose failed result check named it (`failedFixesOf`). The one rule: handOut.mjs `isNearlyFinished` (with the
 * person's Send back besides) and leaving.mjs `mayGet` (without it) read it. A Send back fix is none: it goes to any worker.
 */
export function isCheckFix(item, items) {
  const id = valueOf(item, 'Id')
  const parentId = String(valueOf(item, 'Fix of') ?? '').match(/\bB\d+\b/)?.[0] ?? null
  const parent = parentId === null ? undefined : items?.get(parentId)
  if (parent === undefined || !['review', 'done'].includes(valueOf(parent, 'State'))) return false
  return failedFixesOf(parent).includes(id)
}

/**
 * Where the step's last result check since its last report stands: 'passed', 'failed', 'waits' (for the person), or
 * null (none yet).
 */
export function resultCheckOf(item) {
  const last = lastResult(item)
  return last === undefined ? null : last.startsWith('result check passed') ? 'passed' : last.startsWith('result check failed') ? 'failed' : 'waits'
}

/**
 * T9.1.1: the words of the step's last result check line without its verdict, up to the first ";" ("2 of 2 points pass, score
 * 82 of 75"), or null when it has none: what the QA task's History says it checked, when the board ends the task itself.
 */
export function resultCheckSummary(item) {
  const last = historyOf(item).map(wordsOf).filter(one => RESULT.test(one)).at(-1)
  return last === undefined ? null : last.replace(/^result check (?:passed|failed|waits for you|waits)\s*:?\s*/, '').split(';')[0].trim() || null
}

/** B1629: the report's record in History: "owes a result check: ..." or "owes no result check: ...". */
const OWES = /^owes (a|no) result check\b/

/**
 * B1629: the record written since the step was last handed in (reportLines.mjs `isHandedIn`: a report, or its builder's move into
 * the go-live line): 'a' (it owes a result check), 'no', or null for none.
 */
function owesRecordOf(item) {
  const lines = historyOf(item)
  return lines.slice(Math.max(0, lines.findLastIndex(one => isHandedIn(one)))).map(one => OWES.exec(boardWordsOf(one))?.[1]).filter(Boolean).at(-1) ?? null
}

/**
 * B1629: whether the record of the step's last hand-in is written: one record per hand-in. A report always writes its own; a landing
 * finds the one its step got as it went in the line, and writes one only for a step that was in the line before the record.
 */
export const isOwesRecorded = item => owesRecordOf(item) !== null

/** When the step was last handed in (ms): that History line's own minute; NaN when it never was. */
function handedInAtMs(item) {
  const line = historyOf(item).filter(one => isHandedIn(one)).at(-1)
  return line === undefined ? Number.NaN : sinceMs(line.match(/^-\s+(\d{4}-\d{2}-\d{2} \d{2}:\d{2})/)?.[1])
}

/**
 * B1629 (2026-11-30 15:29: a refine of B1582 and B1567, both in review, took their points away, their Standard was "none", and
 * the board closed both unchecked): the board's ONE rule for whether a step in review owes a result check. Its report fixed that
 * from the points and the Standard of that moment and wrote it in History (`reportOwes`); no edit after it, by a call or by hand,
 * changes the answer. Whether an owed check is over is each reader's own question, as before: a passed check (`resultCheckOf`),
 * its fix done (`fixesThrough`), the person's tick or Accept (the step is done), or a board whose settings name no partner (guards.mjs).
 * A step reported before this record owes one when its points or Standard ask for it, when a check task of it is still open
 * (one made before its last report serves that report too: api.mjs `qaStep`), or when one was made for it since its last report,
 * whatever became of that task (both times are to the minute: a task of the report's own minute counts).
 * Never a Quality Assurance task. `items` is the store's items by id. Read by guards.mjs (review → done), api.mjs (`recapOnDone`,
 * `check`), `reviewWaitOf` and repair.mjs (`isMergedAndChecked`); nobody works it out from the points or the Standard again.
 */
export function owesResultCheck(item, items) {
  if (item?.head !== undefined && valueOf(item, 'Checks') !== null) return false
  const kept = owesRecordOf(item)
  if (kept !== null) return kept === 'a'
  if (needsResultCheck(item)) return true
  const id = item?.head === undefined ? null : valueOf(item, 'Id')
  const at = handedInAtMs(item)
  return id !== null && [...(items?.values() ?? [])].some(one => valueOf(one, 'Checks') === id && (isOpenStep(one) || !(madeAtMs(one) < at)))
}

/**
 * B1629: the record a report writes in History (`owesResultCheck` reads it). Worked out anew at every report, from the step's
 * points as they stand (the last agreed ones while a refine round is open, `setRefine`) and its Standard. A check that the step
 * (`before`, as it was when it was reported) owed since it was handed in before, and that has not passed, nor its fix, stays owed
 * whatever they say now. (In a flow with a go-live line it is written as the step goes in the line: `isOwesRecorded`.)
 */
export function reportOwes(before, items) {
  if (needsResultCheck(before)) {
    const points = agreedPoints(before).filter(one => !/^Not in it\b/i.test(one)).length
    return `owes a result check: ${points === 0 ? 'its Standard asks for it' : `${points} agreed point${points === 1 ? '' : 's'}`}`
  }
  const isStillOwed = Number.isFinite(handedInAtMs(before)) && owesResultCheck(before, items) && resultCheckOf(before) !== 'passed' && !fixesThrough(before, items)
  return isStillOwed ? 'owes a result check: the one owed since its last report has not passed' : 'owes no result check: no agreed points and no Standard to check'
}

/** When the step's last result check line was written (ms), or NaN: the History line's own minute. */
export function resultCheckAtMs(item) {
  const line = historyOf(item).filter(one => RESULT.test(wordsOf(one))).at(-1)
  return line === undefined ? Number.NaN : sinceMs(line.match(/^-\s+(\d{4}-\d{2}-\d{2} \d{2}:\d{2})/)?.[1])
}

/**
 * B1272 (F35: the person's "Q817 A (accept B1205 at 58 of 75)" in the main chat read as a Send back): an answer given in a chat often
 * starts with the ask's id or the "For you" item's number ("Q817 A", "Q817: A", "1 A", "1. yes"); the reading starts after it. Only
 * when words follow it: a lone "1" or "Q817" stays as it is.
 */
const ASK_ID_FIRST = /^(?:Q\d+|\d{1,2})\s*[.:)]?\s+(?=\S)/i
export const pastAskId = words => String(words ?? '').replace(ASK_ID_FIRST, '')

/**
 * B449: how the person's answer to a check's ask point reads: 'yes' (Approved, Done, yes, keep it ...), 'no' (Rejected,
 * no, redo ...), or null when the board cannot tell: their own words, or a yes with a "but" in it. `text` is the
 * answer's lines as the store keeps them ("Approved. words", or the words alone). B1272: past a leading ask id or item number.
 */
export function answerReading(text) {
  const words = pastAskId(String(Array.isArray(text) ? text.join(' ') : text ?? '').trim())
  if (/^(?:rejected|reject|no|nope|redo|not good)\b/i.test(words)) return 'no'
  if (/^(?:approved?|done|yes|yep|ok|okay|keep(?: it)?|accepted|accept|agreed|good|fine)\b/i.test(words)) return /\b(?:but|however|except|although)\b/i.test(words) ? null : 'yes'
  return null
}

/**
 * P1 (the delivery review's proposal 1, 2026-11-28): the builder checks its own result before it reports. A report of a step that
 * needs the result check (`needsResultCheck`) carries the check's own fields, `points` (every agreed point, read by `parsePoints`:
 * one parser; fewer than the step's agreed points is refused, `fewPointsWhy`) and `score` (owed when the Standard line has a target,
 * `scoreWanted`), and at will `evidence`; the report keeps them under "## Self-check" in the shape of "## Checked" and writes the
 * History line "self-check: 5 of 7 points pass, 1 fail, 1 ask, score 70 of 75" (`selfCheckWords`). The independent check (`checked`)
 * stays as it is and decides; the retrospective reads both lines per step. A report with no points on such a step is refused with the
 * points to tick (`selfCheckWanted`); one that fails a point or scores under its target (`selfCheckMissOf`) is refused the first time
 * (`selfCheckRefused`, the self-check kept on the step) and goes through with the same miss (`sameMiss`), said back (`selfCheckStands`).
 */
export const SELF_CHECK = 'Self-check'
const SELF_CHECK_LINE = /^self-check: /

/** Chat 1's condition (c): the refusal's list of points is cut before the chat's message limit, so the instruction always arrives. */
export const SELF_CHECK_LIST_CHARS = 1200
const SELF_CHECK_POINT_CHARS = 160

/**
 * The points of the refusal, each cut to SELF_CHECK_POINT_CHARS, the list to SELF_CHECK_LIST_CHARS with "… and n more" (the step's
 * record has them all: `work next`). An empty list for a step with no agreed points (a Standard line alone).
 */
export function selfCheckPointLines(points) {
  const lines = []
  let used = 0
  for (const [index, point] of points.entries()) {
    const text = point.length > SELF_CHECK_POINT_CHARS ? `${point.slice(0, SELF_CHECK_POINT_CHARS - 1).trimEnd()}…` : point
    if (used + text.length > SELF_CHECK_LIST_CHARS && index > 0) {
      lines.push(`… and ${points.length - index} more (work next shows them all)`)
      break
    }
    lines.push(`- ${text}`)
    used += text.length
  }
  return lines
}

/**
 * One rule for the report's self-check and for `checked` (chat 1's re-check, 1): every agreed point is owed (`owedPoints`; a fix:
 * every fail text and every "Makes pass" line). The refusal's words when fewer are ticked, with the points listed, or null. The
 * independent check keeps its reach (`fixOnly`: B526, a fix's check ticks every fail text and Makes pass line; on any other step a
 * checker may add, split or fold points, and `parentPointsOf` ties them back), so there the count binds a fix alone.
 */
export function fewPointsWhy(id, item, ticked, { fixOnly = false } = {}) {
  const fixOf = valueOf(item, 'Fix of')
  if (fixOnly && fixOf === null) return null
  const owed = owedPoints(item)
  if (ticked >= owed.length) return null
  const head = fixOf === null
    ? `${id} has ${owed.length} agreed points: tick each of them in "points" (pass:, fail: or ask:), not ${ticked}.`
    : `${id} is a fix of ${fixOf}: tick each of its ${owed.length} agreed points, every fail text, every "Makes pass" line of its What we build and its "Target N:" line where it has one, not ${ticked}.`
  return [head, ...selfCheckPointLines(owed)].join('\n')
}

/** The refusal of a report without the self-check on a step that needs the result check: the exact points to tick. */
export function selfCheckWanted(id, item) {
  const points = owedPoints(item)
  const standard = standardOf(item)
  const target = targetOf(standard)
  return [
    `Before reporting ${id}, check your own result against its agreed points and standard: tick each in "points" ("pass: <point>", "fail: <point>", or "ask: <point>" for a point only the person can judge)${target === null ? ', score it ("score": "<n> of <target>") where the kind\'s definition of done gives a rubric' : `, and score it against the kind's definition of done ("score": "<n> of ${target}")`}, then report again. A near miss is fixed in this step first.`,
    ...(points.length === 0 ? [] : ['The points:', ...selfCheckPointLines(points)]),
    ...(standard === null ? [] : [`Standard: ${standard}`]),
  ].join('\n')
}

/** Chat 1's condition (b): the refusal of a self-check without a score on a step whose Standard line has a target. */
export const scoreWanted = (id, target) => `${id}'s standard has the target ${target}: give your self-check's score too ("score": "<n> of ${target}", the judges' middle score against the kind's definition of done), then report again.`

/** The target of a Standard line ("map · <picture> · target 75"), as a number, or null. */
export const targetOf = standard => {
  const found = String(standard ?? '').match(/\btarget\s+(\d{1,4})\b/i)
  return found === null ? null : Number(found[1])
}

/** The first number of a score ("66 of 75" → 66), or null. */
export const scoreOf = score => {
  const found = String(score ?? '').match(/^\s*(\d{1,4})\b/)
  return found === null ? null : Number(found[1])
}

/**
 * Chat 1's core review (1): what a self-check misses: `{ fails: [the fail texts], under: { scored, target } | null }`, or null when
 * every point passes (an ask point is no miss) and the score is not under the step's target.
 */
export function selfCheckMissOf(points, score, item) {
  const fails = points.filter(one => one.verdict === 'fail').map(one => one.text)
  const target = targetOf(standardOf(item))
  const scored = scoreOf(score)
  const under = target !== null && scored !== null && scored < target ? { scored, target } : null
  return fails.length === 0 && under === null ? null : { fails, under }
}

/**
 * Whether the step's recorded self-check (`selfCheckOf`, the one a refusal kept) misses the same: the same fail texts (any order)
 * and under the target alike. The second report with the same miss goes through: the builder says it cannot pass in this step.
 */
export function sameMiss(recorded, miss, item) {
  if (recorded === null || miss === null) return false
  const before = selfCheckMissOf(recorded.points, recorded.score ?? '', item)
  if (before === null) return false
  const sorted = list => [...list].sort().join('\n')
  return sorted(before.fails) === sorted(miss.fails) && (before.under === null) === (miss.under === null)
}

const missWords = miss => [miss.fails.length > 0 ? `fails ${miss.fails.length} point${miss.fails.length === 1 ? '' : 's'}` : null, miss.under === null ? null : `scores ${miss.under.scored} under its target ${miss.under.target}`].filter(Boolean).join(' and ')
const missIt = miss => (miss.fails.length > 0 && miss.under === null ? (miss.fails.length === 1 ? 'it' : 'them') : 'that')

/** The refusal (409) of a first report whose self-check misses: fix it in this step now; a second report with the same miss goes through. */
// First-check-pass (chat 1's review, 2): under the target, the look rule of roles/worker.md, not "report again"; a failed point keeps it.
export const selfCheckRefused = (id, miss) => [`Your self-check ${missWords(miss)}: fix ${missIt(miss)} in ${id} now, then report (a point only the person can judge is an "ask:" point).`,
  ...(miss.fails.length > 0 ? [`When ${miss.under === null ? 'it' : 'a failed point'} cannot pass in this step, report again with the same points and say why in the result: the result check then decides.`] : []),
  ...(miss.under === null ? [] : [`A look under its target: ask the person "keep it at ${miss.under.scored}, or try again?" before you report (roles/worker.md, the self-check).`]),
  POINT_MOVED].join(' ')

/** First-check-pass (B1653, B1786, B1718: points changed with no note in time): the refusal names the rule of roles/worker.md, the self-check. */
export const POINT_MOVED = 'A point chat 1, the partner or a review moved or changed needs Main\'s work note with "Changes point:" / "Now:" lines before you report again: the check follows the note, not your words (roles/worker.md, the self-check).'

/** What the answer says when a report with the same miss goes through: the check will fail it. */
export const selfCheckStands = miss => `Your self-check still ${missWords(miss)}: the result check will fail ${missIt(miss)} and make a fix step.`

/** The lines of the "## Self-check" section a report writes: the shape of "## Checked" (Evidence, Score, the points). */
export const selfCheckLines = (points, score, evidence) => [...(evidence === '' ? [] : [`Evidence: ${evidence}`]), ...(score === '' ? [] : [`Score: ${score}`]), ...points.map(one => `- ${one.verdict}: ${one.text}`)]

/**
 * The History line's words of a self-check: "self-check: 5 of 7 points pass, 1 fail, 1 ask, score 70 of 75" (the fail and ask counts
 * when there are any; chat 1's review (5)); `refused` for the first report a miss sent back: "self-check refused: ...: fix it in this
 * step first". The retrospective (selfcheck/a.mjs) reads both.
 */
export function selfCheckWords(points, score, refused = false) {
  const count = verdict => points.filter(one => one.verdict === verdict).length
  const counts = [`${count('pass')} of ${points.length} points pass`, count('fail') > 0 ? `${count('fail')} fail` : null, count('ask') > 0 ? `${count('ask')} ask` : null, score === '' ? null : `score ${score}`].filter(Boolean).join(', ')
  return refused ? `self-check refused: ${counts}: fix it in this step first` : `self-check: ${counts}`
}

/**
 * The step's self-check as its "## Self-check" section keeps it: `{ evidence, score, points, passed, total }`, or null when its last
 * report carried none (a report without one, allowed on a step that needs no result check, leaves no section).
 */
export function selfCheckOf(item) {
  const lines = (item?.sections?.get(SELF_CHECK) ?? []).map(one => one.trim()).filter(Boolean)
  if (lines.length === 0) return null
  const named = name => lines.find(one => one.startsWith(`${name}: `))?.slice(name.length + 2) ?? null
  const points = lines.flatMap(one => {
    const found = one.match(/^-\s+(pass|fail|ask):\s+(.+)$/)
    return found === null ? [] : [{ verdict: found[1], text: found[2] }]
  })
  return { evidence: named('Evidence'), score: named('Score'), points, passed: points.filter(one => one.verdict === 'pass').length, total: points.length }
}

/** Whether the step's History holds a self-check line since its last report (the retrospective's and the tests' reading). */
export const selfCheckedSinceReport = item => sinceReport(item).some(one => SELF_CHECK_LINE.test(one))

/** Whether the board's own check (git) passed last: its History's last "check passed", "failed" or "pending". */
export function gitCheckPassed(item) {
  const last = historyOf(item).map(boardWordsOf).filter(one => /^check (?:passed|failed|pending)\b/.test(one)).at(-1)
  return last !== undefined && last.startsWith('check passed')
}

const BOARD_CHECK_LINE = /^check (?:passed|failed|pending)\b/
const WARNED = /^check passed with warnings:\s*(.*)$/
/** Between a pass's lines and its warnings in the History line ("check passed with warnings: <lines> | warnings: <warnings>"). */
export const WARNINGS_MARK = ' | warnings: '

/**
 * 2026-10-25: the warnings the step's newest board check passed with, as one text, or null: its newest check line in the
 * History is "check passed with warnings: <the pass lines> | warnings: <the warnings>" (a line without the pass lines is
 * all warnings). A report since has its check pending again, or failed, so the warnings are gone then.
 */
export function boardWarningsOf(item) {
  const words = historyOf(item).map(boardWordsOf)
  const at = words.findLastIndex(one => BOARD_CHECK_LINE.test(one))
  const found = at < 0 ? null : WARNED.exec(words[at])
  if (found === null) return null
  const mark = found[1].indexOf(WARNINGS_MARK)
  const text = (mark < 0 ? found[1] : found[1].slice(mark + WARNINGS_MARK.length)).trim()
  return text === '' ? null : text
}

/**
 * 2026-10-25: the board's warning for a change that touches tests and a report that names no mutant (check.mjs
 * `noMutantWords`) stands in the warnings text: the result check then demands a mutant of the checker.
 */
export const hasNoMutantWarning = warnings => /the change touches tests \(.*?\) but the result names no mutant/.test(String(warnings ?? ''))

/** 2026-10-25: what the result check demands when the report names no mutant for a change that touches tests (roles/partner.md, "The check"). */
const NO_MUTANT_DEMAND = 'the report names no mutant for a change that touches tests: the helper makes one in a scratch copy (never on the branch), undoing the fix and running the new tests, and a test that still passes is a fail point; it files the mutant it made'

/**
 * 2026-10-25: the lines a word asking the partner for a step's result check carries for the warnings its board check
 * passed with (`warnings`, `boardWarningsOf`): "Board warnings: ..." and, for a report that names no mutant for a change
 * touching tests, "Demand: ...". [] for none.
 */
export function warningLines(warnings) {
  const text = String(warnings ?? '').replace(/\s+/g, ' ').trim()
  return text === '' ? [] : [`Board warnings: ${text.slice(0, 700)}`, ...(hasNoMutantWarning(text) ? [`Demand: ${NO_MUTANT_DEMAND}`] : [])]
}

/**
 * T17.1 / T20.1 (one count for the recap, the person's "These numbers are all over the place"): whether the board's own check of a
 * step's report is still running: its newest board check line says "check pending". A step with no such line (a fixture, a step
 * reported before the board kept the lines) has none to wait for.
 */
export function boardCheckPending(item) {
  const last = historyOf(item).map(boardWordsOf).filter(one => BOARD_CHECK_LINE.test(one)).at(-1)
  return last !== undefined && last.startsWith('check pending')
}

/**
 * B585 (X33: B522 read as waiting 39 min for its first check, counted from its move to review at 21:41, while its
 * board check passed only at 22:04, when the check word went to the partner): when the board's own check last passed
 * (ms), or NaN: the History line's own minute.
 */
export function gitCheckAtMs(item) {
  const line = historyOf(item).filter(one => boardWordsOf(one).startsWith('check passed')).at(-1)
  return line === undefined ? Number.NaN : sinceMs(line.match(/^-\s+(\d{4}-\d{2}-\d{2} \d{2}:\d{2})/)?.[1])
}

/** The steps of the store (`items`) made as fixes of the step `id`. B917: from the rebuild's index while one runs (links.mjs). */
export function fixesOf(id, items) {
  const links = typeof id === 'string' ? linksOf(items) : null
  if (links !== null) return [...(links.fixes.get(id) ?? [])]
  return [...(items?.values() ?? [])].filter(one => valueOf(one, 'Kind') === 'step' && valueOf(one, 'Fix of') === id)
}

/**
 * 2026-11-05: the steps up the `Fix of` chain of the step `id`, nearest first (B1048 → B1018 → B991): only steps, a loop ends it,
 * at most 40 hops. Next to `fixesOf`, which goes down.
 */
export function fixRootsOf(id, items) {
  const roots = []
  const seen = new Set([id])
  const upOf = at => (items?.get(at) === undefined ? null : valueOf(items.get(at), 'Fix of'))
  for (let up = upOf(id); typeof up === 'string' && roots.length < 40 && !seen.has(up); up = upOf(up)) {
    seen.add(up)
    if (items?.get(up) === undefined || valueOf(items.get(up), 'Kind') !== 'step') break
    roots.push(up)
  }
  return roots
}

/**
 * The review of B356: a step whose result check failed counts as checked once the fix that check made is done, and no
 * point of the check waits for the person. The second review: only that fix, named in the check's own line ("fix B<n>
 * for ..."), so a fix of an earlier round counts for nothing; a dropped one counts for nothing either. B1784: nor does a fix
 * done without its worker's hand-in (`builtFix`: the person's tick) while the check is stale (`staleChangesOf`): nothing built
 * judged the points as they stand now, so the step waits for its check again (`reviewWaitOf`) and nothing closes it unchecked.
 * B1727 (entry 31): the fix as the check's own line names it (`fixNamedOf`), and never while any fix of the step is open (`openFixesOf`,
 * B1081's one rule), whatever the line says: the step closes once its own fix is done.
 */
export function fixesThrough(item, items) {
  if (resultCheckOf(item) !== 'failed' || (checkedOf(item)?.points ?? []).some(one => one.verdict === 'ask')) return false
  if (openFixesOf(valueOf(item, 'Id'), items).length > 0) return false
  const fix = fixNamedOf(item)
  const made = fix === undefined ? undefined : items?.get(fix)
  if (made === undefined || valueOf(made, 'Fix of') !== valueOf(item, 'Id') || valueOf(made, 'State') !== 'done') return false
  return builtFix(made) || staleChangesOf(item, items).length === 0
}

/** B1784: whether a fix was handed in by its worker (a report, or its move into the go-live line: reportLines.mjs `isHandedIn`). */
const builtFix = fix => historyOf(fix).some(one => isHandedIn(one))

/**
 * B1784 (B1653: its check failed at 19:05 with fix B1783; at 19:07 Main changed the three failed points, N3051-N3053, chat 1's word;
 * at 19:08 it dropped B1783, nothing left to build; B1653 got no check task, and the person's Accept card was due at 19:18): THE one
 * rule for a stale check. A step's failed result check is stale when a change of its points that counts now (checkNotes.mjs
 * `changesOf`, by the main chat or the partner, B1682) was not followed by that check (its "Followed:" lines, `followedOf`, which
 * `checked` writes once `followNotes` let it through). No minute is compared: a check filed after a note had to follow it. The changes
 * not followed, oldest first; [] when the step's last check did not fail or followed every change that counts.
 * Read by `reviewWaitOf` (a stale check whose fix was dropped, or made none, waits for its check again; never the person's Accept
 * card), `fixesThrough` (a fix done without a hand-in does not make it through) and `checkWhy` (the check task's Why).
 */
export function staleChangesOf(item, items) {
  if (resultCheckOf(item) !== 'failed') return []
  const followed = new Set(followedOf(item).map(one => one.match(/^Followed: (N\d+) /)?.[1]).filter(Boolean))
  return changesOf(item, items).filter(one => !followed.has(one.note))
}

/** B1784: the notes of the stale changes (`staleChangesOf`), each once, and when the newest was filed (ms, NaN for none). */
function staleNotesOf(item, items) {
  const notes = [...new Set(staleChangesOf(item, items).map(one => one.note))]
  const times = notes.map(one => madeAtMs(items?.get(one))).filter(Number.isFinite)
  return { notes, at: times.length === 0 ? Number.NaN : Math.max(...times) }
}

/**
 * B1784 (R2): a fix the person's (or the partner's) Send back on an Accept card made (api.mjs `acceptAnswer`, its first History line:
 * "made by your Send back in Q<n>, open: the partner refines it from your words"). B1715 (entry 22): the one rule for it, read from the
 * start of the line's words (reportLines.mjs `ownWordsOf`), also by handOut.mjs `isNearlyFinished`; never the words quoted in a
 * checkpoint or a why. Its writer is the person's or the partner's role, so none is asked. Failing would look like: a quote makes a fix
 * the newest round of its step, or ranks it as nearly finished; or a real Send back's fix not seen as one.
 */
const SEND_BACK = /^made by your (?:partner's )?Send back in Q\d+, open: /
export const isSendBackLine = line => ownWordsOf(line, SEND_BACK) !== null
/**
 * B1784 (chat 1's review, 2 and R2): the fix of the newest round of the step, among its fixes `fixes` (sorted by id): the one its last
 * check named, unless a Send back made a later one (then the newest fix); the newest fix when the check named none. undefined for none.
 */
function roundFixOf(item, fixes) {
  const id = fixNamedOf(item)
  const named = id === undefined ? undefined : fixes.find(one => valueOf(one, 'Id') === id)
  if (named === undefined) return fixes.at(-1)
  const later = fixes.filter(one => numberOf(one) > numberOf(named))
  return later.some(one => historyOf(one).some(isSendBackLine)) ? fixes.at(-1) : named
}

/** B1784: the words of a stale check's wait. */
const staleWords = notes => `its points changed since its check (${notes.join(', ')}): waits for its check again`

/**
 * B1784 (chat 1's review, 1): whether a review wait is a stale check whose fix was dropped or which made none (kind 'check' with
 * `stale` and no done fix). Such a step is no work under way (recapRound.mjs `isUnderWay`): the person's recap verdict comes first.
 */
export const isStaleDrop = wait => wait?.kind === 'check' && Array.isArray(wait.stale) && wait.fix === null

const numberOf = item => Number(String(valueOf(item, 'Id')).slice(1))
const isOpenStep = item => !['done', 'dropped'].includes(valueOf(item, 'State'))

/**
 * B1081: the open fixes of the step `id` (neither done nor dropped), ids oldest first. The one rule of an open fix: while it
 * names one, the step waits for that fix (`reviewWaitOf` kind 'fix', a report again included), the board makes no Quality
 * Assurance task for it (api.mjs `qaStep`), `checked` refuses its check and `report` refuses a report again of it once its
 * board check passed; the step closes by itself once that fix passes (`closeFixed`, B356).
 */
export const openFixesOf = (id, items) => fixesOf(id, items).filter(isOpenStep).sort((a, b) => numberOf(a) - numberOf(b)).map(one => valueOf(one, 'Id'))

/**
 * B665: when a step left the open steps (ms): its last move to done or dropped in its History, else its Since; NaN while it is open.
 * B1715 (entry 19): the move as the line's own words with no why (reportLines.mjs `moveOf`), as before only one that ends there; never
 * free words that end in "→ done". Failing would look like: a dropped fix's wait counted from a later checkpoint or hold (or from an
 * older move when a real one is not seen).
 */
const isLeftLine = one => { const move = moveOf(one); return move !== null && ['done', 'dropped'].includes(move.to) && move.why === null }
export function leftAtMs(item) {
  if (isOpenStep(item)) return Number.NaN
  const line = historyOf(item).filter(isLeftLine).at(-1)
  return sinceMs(line?.match(/^-\s+(\d{4}-\d{2}-\d{2} \d{2}:\d{2})/)?.[1] ?? valueOf(item, 'Since'))
}

/**
 * B878 (X116: B821's block by B674 ended at 12:54, B574 took B674 out of its Blocked by at once, so B665 found no blocker
 * and counted from the drop 96 min before): the newest "no longer blocked by B<n>" line in a step's History, `{ id, at }`
 * (ms), or undefined.
 */
// B1715 (chat 1's line on the patterns called strict): from the start of the line's words (reportLines.mjs `ownWordsOf`), the one
// reading of where the words start, by any writer (the chat's own unblock, the board's); the same lines as before.
const UNBLOCKED = /^no longer blocked by (B\d+)\b/
export function unblockedOf(item) {
  const line = historyOf(item).filter(one => ownWordsOf(one, UNBLOCKED) !== null).at(-1)
  return line === undefined ? undefined : { id: ownWordsOf(line, UNBLOCKED)[1], at: sinceMs(minuteOf(line)) }
}

/**
 * B878: the recap part a step waits in (src/recaps.mjs `recapWaitsOf`: `[{ step, goal, path, key, title, verdict, at }]`,
 * verdict null while the person has not judged the part, 'sent-back' after their Send back at `at`), or null.
 */
export function recapPartOf(recaps, id) {
  const parts = (Array.isArray(recaps) ? recaps : []).filter(one => one?.step === id)
  // T20.1: a part being reworked (a step of it, or a fix in its chains, is under way: `rework`) waits for no verdict.
  return parts.find(one => one.verdict === null && !one.rework) ?? parts.find(one => one.verdict === 'sent-back') ?? null
}

/**
 * B656 (X8 again: B603 sat in review behind its fix B614, which the ready list held, while its line said only "waits for
 * its fix B614"): the open fixes under the step `id`, followed down: its newest open fix, that one's newest open fix, and
 * so on (a loop ends it). [] when it has none.
 */
export function openFixChain(id, items) {
  const chain = []
  for (let from = id; chain.length < 20;) {
    const next = fixesOf(from, items).filter(isOpenStep).sort((a, b) => numberOf(a) - numberOf(b)).at(-1)
    const at = next === undefined ? null : valueOf(next, 'Id')
    if (at === null || at === id || chain.includes(at)) break
    chain.push(at)
    from = at
  }
  return chain
}

/** B664: the first step of the chain of fixes the step `id` is in: its `Fix of` followed up (a loop ends it). */
export function chainRootOf(id, items) {
  const seen = new Set()
  let at = id
  for (let up = valueOf(items?.get(at), 'Fix of'); up !== null && items?.has(up) && !seen.has(up); up = valueOf(items.get(at), 'Fix of')) {
    seen.add(at)
    at = up
  }
  return at
}

/**
 * B664 (X8 a third time: map steps patched four and five times the same way, 46 to 71 of 75): the tries of the chain the
 * step `id` is in, ids in order: its first step and every fix under it, a fix of a fix too; a dropped fix (and what
 * hangs under it) was no try.
 */
export function chainTries(id, items) {
  const root = chainRootOf(id, items)
  const tries = [root]
  for (let at = 0; at < tries.length && tries.length < 50; at += 1) {
    for (const fix of fixesOf(tries[at], items).filter(one => valueOf(one, 'State') !== 'dropped')) {
      if (!tries.includes(valueOf(fix, 'Id'))) tries.push(valueOf(fix, 'Id'))
    }
  }
  return tries.sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)))
}

/** B664: a chain that had this many tries gets no patch of the same way: its next fix waits for the partner's other way. */
export const TRIES_BEFORE_ANOTHER_WAY = 2
/** B1042 (X152): "Tried before:", or a short part before the colon ("Tried before, bridges:"; at most 40 characters, one line). */
const TRIED_BEFORE = /\bTried before\b[^:\n]{0,40}:/i

/** B664: whether a step's what (its What we build, or its refine block) names the ways tried before ("Tried before: ..."). */
export function hasTriedBefore(item) {
  // B1629: never by the points kept from an earlier round while this one is open.
  const sections = withoutKeptPoints(item)?.sections
  return ['What we build', 'Refined'].some(name => (sections?.get(name) ?? []).some(one => TRIED_BEFORE.test(one)))
}

/**
 * B1236 (X202: B1155 → B1196 → B1214 → B1230, a round written with no "Tried before:" was handed out): a fix that is the
 * newest of a chain with three tries or more and names no "Tried before:" is a patch of the same way. Null when `item` is
 * no such fix; else the chain's tries (ids in order). `work refined` refuses it and the chain-long rule sees it: both
 * count alike through this one helper.
 */
export function noTriedBefore(item, items) {
  const id = valueOf(item, 'Id')
  if (valueOf(item, 'Fix of') === null || id === null) return null
  const tries = chainTries(id, items)
  return tries.length < TRIES_BEFORE_ANOTHER_WAY + 1 || tries.at(-1) !== id || hasTriedBefore(item) ? null : tries
}

/** B1236: the refusal's line: what to add to a fix's what, and where the rule stands. */
export const triedBeforeWanted = (id, tries) =>
  `${id} is another way after ${tries.length} tries (${tries.join(' → ')}): start its what with "Tried before: <each way, its score, why it fell short>" (roles/partner.md, Two rounds, then another way).`

/**
 * B667 (B664's result check: an open fix the partner never refines had no follow-up, probed at +3 h and +2 d): a fix that
 * waits for the partner's refine: new, with no refine round written since it was made (a round with questions waits for
 * the person, not the partner). `{ since }`, when it was made (ms), or null.
 */
export function unrefinedFixOf(item) {
  if (valueOf(item, 'State') !== 'new' || valueOf(item, 'Fix of') === null) return null
  // B667, B1714 (entry 25): a round written (reportLines.mjs `isRoundWritten`: its words exactly, never a hold or a checkpoint that ends
  // in "refined is ready", which hid that a fix was never refined: no "not refined yet", the rule open-fix silent).
  if (historyOf(item).some(isRoundWritten)) return null
  const since = sinceMs(valueOf(item, 'Since'))
  return Number.isFinite(since) ? { since } : null
}

/** 2026-10-31 (B689): how many characters of a step's title the wait words carry beside its id. */
const WAIT_TITLE_CHARS = 60
/** 2026-10-31 (B689): a step as the wait words name it: its id and its title, cut to WAIT_TITLE_CHARS at a word. */
function namedStep(id, items) {
  const found = items?.get(id)
  const title = found === undefined ? '' : String(valueOf(found, 'Title') ?? '').replace(/\s+/g, ' ').trim()
  if (title === '') return id
  return `${id} ${title.length <= WAIT_TITLE_CHARS ? title : `${title.slice(0, WAIT_TITLE_CHARS).replace(/\s+\S*$/, '')}…`}`
}
/** 2026-10-31 (B689): the open steps a step waits for (its `Blocked by` and `Waits for`), itself left out; B1571: through the one rule openBlockersOf (item.mjs). */
const openWaitStepsOf = (item, items) => openBlockersOf(item, items, ['Blocked by', 'Waits for']).filter(one => one !== valueOf(item, 'Id'))
/** 2026-10-31 (B689): the open Quality Assurance task that checks the step `id` (its head `Checks`), the oldest of two, or null. */
function openCheckOf(id, items) {
  const open = [...(items?.values() ?? [])].filter(one => valueOf(one, 'Checks') === id && isOpenStep(one))
  return open.sort((a, b) => numberOf(a) - numberOf(b))[0] ?? null
}
/** 2026-10-31 (B689): the states in which a link of a chain is with a worker that took it or was given it. */
const WITH_A_WORKER = ['queued', 'taken', 'in progress']

/**
 * 2026-10-31 (B689: its part read "Worker 1 is on it" and "its fix B821 is being checked" while B821 waited for the recap B674
 * and nobody worked on it): what the last link of a chain of open fixes waits for itself, `{ kind, text, ... }`, or null when
 * the board cannot tell. `text` is a verb phrase for the wait words ("waits for B674 <its title>"), null where the old words
 * stay true. Kinds: 'checking', a Quality Assurance task of it is in progress (`qa`, `who` its owner: "is being checked by
 * <who>"); 'qa-queued', one is open and not taken up yet (`qa`, `who` the worker it was given to, or null); 'blocked', it is
 * blocked by open steps (`blockers`); for a link in review its own wait (`reviewWaitOf`): 'dropped' (its own check failed and
 * its fix was dropped, `fix`), 'check', 'answer' (the person), 'report' (back with its worker), 'board' (the board's check of
 * its report); 'you', its worker waits on the person; 'worker', it is queued, taken or in progress (`who` its owner, `state`;
 * no text: the store names no card, so the words name no worker).
 */
function lastLinkWaitOf(link, items, held, now, recaps = null) {
  if (link === undefined) return null
  const id = valueOf(link, 'Id')
  const state = valueOf(link, 'State')
  const qa = openCheckOf(id, items)
  if (qa !== null) {
    const qaId = valueOf(qa, 'Id')
    const who = valueOf(qa, 'Owner')
    if (valueOf(qa, 'State') === 'in progress' && who !== null) return { kind: 'checking', qa: qaId, who, text: `is being checked by ${who}` }
    return { kind: 'qa-queued', qa: qaId, who, text: `waits for its check ${qaId}${who === null ? '' : `, given to ${who}`}` }
  }
  const blockers = openWaitStepsOf(link, items)
  if (blockers.length > 0) return { kind: 'blocked', blockers, text: `waits for ${blockers.map(one => namedStep(one, items)).join(' and ')}` }
  if (state === 'review') {
    if (!gitCheckPassed(link) && reportCheckFailedOf(link) === null) return { kind: 'board', text: 'waits for the board\'s check of its report' }
    const own = waitOf(link, items, held, now, 1, recaps)
    if (own === null || own.kind === 'fix' || own.kind === 'blocked') return null
    if (own.kind === 'dropped') return { kind: 'dropped', fix: own.fix, text: `stopped: ${own.text}` }
    if (own.kind === 'report') return { kind: 'report', text: own.text.startsWith('waits for ') ? own.text : `is ${own.text}` }
    return { kind: own.kind, text: own.text, ...(typeof own.ask === 'string' ? { ask: own.ask } : {}) }
  }
  if (state === 'waiting on you') return { kind: 'you', text: 'waits for your answer' }
  if (WITH_A_WORKER.includes(state)) return { kind: 'worker', who: valueOf(link, 'Owner'), state, text: null }
  return null
}

/**
 * 2026-10-31 (B689): where the chain of open fixes under the step `id` stands: `{ fix, chain, end, last }` (`fix` its newest
 * open fix, `chain` the open fixes followed down, B656 `openFixChain`, `end` the last, `last` what that one waits for itself,
 * `lastLinkWaitOf`), or null when it has no open fix. `atWork`: some link is with a worker (queued, taken, in progress) or its
 * last is being checked or queued for its check: only then is the step being fixed; otherwise its chain waits.
 */
export function chainWaitOf(id, items, held = null, now = null, recaps = null) {
  const chain = openFixChain(id, items)
  if (chain.length === 0) return null
  const end = chain.at(-1)
  const last = lastLinkWaitOf(items?.get(end), items, held, now, recaps)
  const atWork = chain.some(link => WITH_A_WORKER.includes(valueOf(items.get(link), 'State'))) || ['checking', 'qa-queued'].includes(last?.kind)
  return { fix: chain[0], chain, end, last, atWork }
}

/**
 * B916 (X123: B851 behind B890, blocked by B871, whose fix B889 waited for the person's verdict in a recap; the rule review-held
 * raised it every 3 min): whether a step (a blocker of a held fix) waits for the person and for nobody else: it waits for their
 * answer, their verdict in a goal's recap or their Accept (`reviewWaitOf` kinds 'answer', 'recap', 'accept'), or in review
 * behind a chain of open fixes whose last link waits so (`chainWaitOf`, `lastLinkWaitOf`: answer, recap, accept or 'you') with no
 * link of the chain at work. A step waiting on you waits for them too. A step that waits for a check, a worker, the board or a
 * hold does not.
 */
export function waitsForPerson(item, items, held = null, now = null, recaps = null) {
  if (item === undefined) return false
  const state = valueOf(item, 'State')
  if (state === 'waiting on you') return true
  if (state !== 'review') return false
  const own = reviewWaitOf(item, items, held, now, recaps)
  if (own === null) return false
  if (['answer', 'recap', 'accept'].includes(own.kind)) return true
  if (own.kind !== 'fix') return false
  const chain = chainWaitOf(valueOf(item, 'Id'), items, held, now, recaps)
  return chain !== null && !chain.atWork && ['answer', 'recap', 'accept', 'you'].includes(chain.last?.kind)
}

/**
 * B1619 (chat 1's review, finding 88): whether a step in review waits ONLY for the person's answer, for a worker that leaves after it: an
 * answer to an ask filed (kind 'answer' with its `ask`; without one the checker is still filing its ask point and it may turn back into a
 * check), an Accept card or a recap; or its chain of open fixes ends so with no link at work. Never 'waiting on you' (the worker still
 * holds the step), never a dropped fix's card. waitsForPerson stays as its callers read it.
 */
export function onlyPersonLeft(item, items, held = null, now = null, recaps = null) {
  if (item === undefined || valueOf(item, 'State') !== 'review') return false
  const own = reviewWaitOf(item, items, held, now, recaps)
  if (own === null) return false
  const isAsked = wait => (wait?.kind === 'answer' && typeof wait.ask === 'string') || ['recap', 'accept'].includes(wait?.kind)
  if (isAsked(own)) return true
  if (own.kind !== 'fix') return false
  const chain = chainWaitOf(valueOf(item, 'Id'), items, held, now, recaps)
  return chain !== null && !chain.atWork && isAsked(chain.last)
}

/** B656: the ready list's held steps (handOut.mjs `readyList`'s `held`, `[{ id, why }]`, or a Map of id to why) as a Map. */
const heldMapOf = held => (held instanceof Map ? held : new Map((Array.isArray(held) ? held : []).map(one => [one.id, one.why])))
/** B656: a held why in a few words: the person's choice outside the focus goal without its how ("waits until you add it ..."). */
const heldWords = why => String(why).replace(/^(outside the focus goal):.*$/, '$1')

/** The clauses of a board check line that name what the report passed: a failed check's reason is the first clause that is none. */
const PASS_CLAUSE = /^(?:work (?:in|outside git)\b|no change made\b)/
/** 2026-10-31 (B799): a failed check's reason begins so when the work is on a branch that is not merged: the step is back with its worker. */
export const NOT_MERGED = 'not merged: '
/**
 * T8, 2026-10-31 (what counts as finished, check.mjs `finishedVerdict`): a failed check's reason begins so when what is short
 * is a mismatch its worker can fix (a branch or worktree left, a file not there, no reason for a step with no change): the
 * step is back with its worker, as for NOT_MERGED, never a failure for the person.
 */
export const BACK = 'back: '

/**
 * T8: whether the words of a failed check line (after "check failed:") hand the step back to its worker: `{ notMerged, words }`
 * (`words` the words for the worker, from the first clause that is no pass line on, its mark left off), or null.
 */
export function backWordsOf(detail) {
  const clauses = String(detail ?? '').split(';').map(one => one.trim())
  const from = clauses.findIndex(one => one !== '' && !PASS_CLAUSE.test(one))
  if (from < 0) return null
  if (clauses[from].startsWith(NOT_MERGED)) return { notMerged: true, words: clauses[from].slice(NOT_MERGED.length).trim() }
  if (clauses[from].startsWith(BACK)) return { notMerged: false, words: [clauses[from].slice(BACK.length), ...clauses.slice(from + 1)].join('; ').trim() }
  return null
}
/** P2: the History words that start the board's own re-run of a failed check (the rule faults-gone), and the start of the failure that ends it (B1657: here, beside the one rule that reads them; api.mjs writes them). */
export const AGAIN_START = 'check run again by the board (faults gone)'
export const AGAIN_FAILED = 'check run again by the board: failed'

/**
 * B1714 (entries 9 and 10 of logs/b1642-other-patterns.md): the board's own re-run lines, read here once for every reader (api.mjs
 * `stuckChecks` and `check` through `endsRerun`, repair.mjs `faultsGone`, `backStandOf` below): by "server", their words exactly these or
 * these and ": <why>" (reportLines.mjs `saysOf`), never a checkpoint or a hold that quotes them. Failing would look like: a quoted start
 * holds a step on Checking (the board checks a step again that needs none), a quoted failure hides a pending re-run, or a failed check
 * is written as a re-run's (no "back to you"); faults-gone leaves a step it should check again.
 */
export const isAgainStart = line => saysOf(line, AGAIN_START, 'server')
export const isAgainFailed = line => saysOf(line, AGAIN_FAILED, 'server')

/**
 * B1657 (chat 1's must 1 and its review findings 1, 3 and 6, 2026-12-05): THE one rule for a step its worker's report check sent back,
 * per step, by the order of its History lines (never by their minutes): `{ kind, failed }` or null.
 * - `back`: in review, its newest board check line failed with no report since (reportCheckFailedOf), and no re-run of the board's own
 *   stands after that line (an AGAIN_START with no AGAIN_FAILED after it): the step is back with its worker.
 * - `checking`: the same failed check is being checked again: an AGAIN_START stands after it, or a "check pending" line (Check again, a
 *   stuck re-run) is the newest check line with that failed check after the last report. Its worker is held by it (the hand-over says
 *   Checking and gives nothing), and once the re-check fails it is back again, with the same failed check (AGAIN_FAILED) or a new one.
 * `failed` the failed check (reportCheckFailedOf's answer). Its Owner is the caller's (clearOwed.mjs `backStepsOf`, `checkingStepsOf`).
 */
export function backStandOf(item) {
  if (valueOf(item, 'State') !== 'review') return null
  const lines = historyOf(item)
  const words = lines.map(boardWordsOf)
  const at = words.findLastIndex(one => BOARD_CHECK_LINE.test(one))
  if (at < 0) return null
  if (words[at].startsWith('check failed')) {
    const failed = failedCheckOf(item)
    if (failed === null) return null
    const start = lines.findLastIndex(isAgainStart)
    return { kind: start > at && !lines.slice(start + 1).some(isAgainFailed) ? 'checking' : 'back', failed }
  }
  if (!words[at].startsWith('check pending')) return null
  const report = lines.findLastIndex(one => isReport(one))
  const failedAt = words.slice(0, at).findLastIndex(one => one.startsWith('check failed'))
  if (failedAt < 0 || failedAt < report || lines.slice(at + 1).some(one => isReport(one))) return null
  return { kind: 'checking', failed: failedLineOf(lines[failedAt], words[failedAt]) }
}

/** B1657: the failed check of a step back with its worker (backStandOf `back`), or null. */
export const backCheckOf = item => { const stand = backStandOf(item); return stand?.kind === 'back' ? stand.failed : null }
/** B1657 (finding 1): the failed check a re-check of a step back with its worker runs for now (backStandOf `checking`), or null. */
export const checkingCheckOf = item => { const stand = backStandOf(item); return stand?.kind === 'checking' ? stand.failed : null }
/**
 * B1657 (finding 3): whether a failed check now ends the board's own re-run: an AGAIN_START stands after the step's newest board check
 * line (by position; any line may stand between, a checkpoint of its worker's too). api.mjs `check` then writes AGAIN_FAILED.
 */
export function endsRerun(item) {
  const lines = historyOf(item)
  const at = lines.map(boardWordsOf).findLastIndex(one => BOARD_CHECK_LINE.test(one))
  const start = lines.findLastIndex(isAgainStart)
  return start > at && !lines.slice(start + 1).some(isAgainFailed)
}

/** B740: how long a failed check's reason may be on the wait line. */
const WHY_CHARS = 80

/**
 * B740 (X92: B727's report check failed at 21:03 and its worker never reported it again; the step sat in review an hour
 * while health's line said nothing of what it waits for): a step in review whose board check of its report failed, with
 * no report after it. `{ at, stamp, clock, why, notMerged }`: when the check line was written (ms, to the minute), its "YYYY-MM-DD HH:MM" and "HH:MM", and the
 * refusal in a few words (the first clause that is no pass line, cut before its detail; "no reason given" for none). null
 * for any other step. `notMerged` (2026-10-31, B799): the words that went back to the worker when the work sits on a branch not
 * merged (NOT_MERGED, check.mjs `notMergedWords`), else null. `back` (T8): the words that went back to the worker for any
 * reason it can fix (NOT_MERGED or BACK, `backWordsOf`), else null.
 */
export function reportCheckFailedOf(item) {
  return valueOf(item, 'State') !== 'review' ? null : failedCheckOf(item)
}

/**
 * B1657 (advice F): reportCheckFailedOf's reading in any state: the step's newest board check of a report failed, no report since
 * (a step the board gave back after it, refined or queued, still carries it for its next worker's line). null for none.
 */
export function failedCheckOf(item) {
  const lines = historyOf(item)
  const words = lines.map(boardWordsOf)
  const at = words.findLastIndex(one => BOARD_CHECK_LINE.test(one))
  if (at < 0 || !words[at].startsWith('check failed') || lines.slice(at + 1).some(one => isReport(one))) return null
  return failedLineOf(lines[at], words[at])
}

/** The failed check line `line` (its words `words`) read: `{ at, stamp, clock, notMerged, back, why }` (failedCheckOf's answer). */
function failedLineOf(line, words) {
  const when = String(line).match(/^-\s+(\d{4}-\d{2}-\d{2} (\d{2}:\d{2}))/)
  const detail = words.replace(/^check failed:?\s*/, '')
  const reason = detail.split(';').map(one => one.trim()).find(one => one !== '' && !PASS_CLAUSE.test(one)) ?? ''
  const handed = backWordsOf(detail)
  const short = (reason.startsWith(BACK) ? reason.slice(BACK.length) : reason).split(/ \(|: /)[0].trim()
  const notMerged = handed?.notMerged === true ? handed.words : null
  const back = handed === null ? null : handed.words
  return { at: sinceMs(when?.[1]), stamp: when?.[1] ?? '', clock: when?.[2] ?? '', notMerged, back, why: short === '' ? 'no reason given' : short.length > WHY_CHARS ? `${short.slice(0, WHY_CHARS).trim()}…` : short }
}

/**
 * B543 (the fix of X8: steps sat in review for days behind a dropped fix): what a step in review waits for, or null
 * (not in review, its board check not passed, no result check needed, or its check passed). `{ kind, fix, since, text }`:
 * kind 'check', its result check (never filed, "waits for its first check"; or to be filed again once its ask point is
 * answered or its fix is done, "waits for its check again"); 'answer', the person's answer to an ask point of its check;
 * 'fix', its open fix `fix` ("waits for its fix B<n>"), also while that fix waits in review for one of its own; 'dropped',
 * its check failed and no fix of it is open or done ("its fix B<n> was dropped"); 'report' (B740), the board's check of its
 * report failed and it was not reported again (`reportCheckFailedOf`; `since` the failed check, `clock`, `why`); 'blocked' (B630), the same but the step
 * is blocked by open steps `blockers`, so the drop is a plan. `since`: when the wait began (ms); B665: for 'dropped' the
 * later of the drop and the end of the block (`blockEnded`, `{ id, at }`: the last blocker to leave, dropped or done).
 * `items` is the store's items by id. B656: kind 'fix' also names its chain of open fixes followed down (`chain`, its
 * fix first; `end`, the last) and, when `held` (the ready list's held steps) holds that last one, why (`held`, else null):
 * "waits for its fix B614, held: outside the focus goal". T9.1.1: `now` (ms), for a caller with a clock: a result check that waits
 * for the person with no ask of the step filed since its line is not yet kind 'check' (UNCHECKED_MS): the checker is filing it.
 * B1103 (X163): an ask point that names the open ask carrying it ("ask: <point> (Q712)", of the step or its goal; or a note about
 * the step since the line that names it) makes it kind 'answer' (`ask`, and "in Q712" for an ask of the goal) while that ask is
 * open, and kind 'check' once it was withdrawn since the line, or answered at any time (B1118: an answer from before the line is the
 * check's to judge from, not the person's to give again); a named ask withdrawn before the line counts for nothing. Past
 * UNCHECKED_MS with no ask filed or named it is kind 'check' with `unasked` (its task's Why says so, `UNASKED_WHY`), but kind
 * 'unasked' ("its checker filed no ask point", `points` the ask points, `since` the line + UNCHECKED_MS) when the task whose check
 * it is was made that way already: no third task. B1118: likewise kind 'unasked' with `answered` and `asks` ("its checker left an
 * answered ask for the person") when the task whose check it is was made for an answered ask point (`ANSWERED_WHY`) and its check
 * again names only asks answered by its line.
 * 2026-10-31 (B689): kind 'fix' also says what the chain's last link waits for itself (`last`, `chainWaitOf`), unless a hold or
 * a missing refine says it already: "waits for its fix B821, which waits for B674 <its title>", "waits for its fix B821: being
 * checked by <the owner of its QA task>", "waits for its fix B8, whose fix B9 waits for its first check".
 * B878: `recaps` (src/recaps.mjs `recapWaitsOf`): a step whose fix was dropped while its part waits for the person's verdict
 * in a goal's recap is kind 'recap' (`goal`, `path`, `part`), "waits for your verdict in the recap of G<n>"; a part sent back
 * counts the dropped wait from the Send back (`sentBack`); a "no longer blocked by" line ends a block as B665's blocker does.
 * B1081: the order. A failed report check first (kind 'report'), then an open fix (`openFixesOf`) before any check: a step with an
 * open fix is kind 'fix' also when it was reported again since its check (no check line since its report) or its check waits
 * for the person, as `checked` refuses its check while that fix is open; the board makes no check task for it (api.mjs `qaStep`).
 * B1784 (B1653): a stale check (`staleChangesOf`: the main chat or the partner changed its points since it) whose fix was dropped, or
 * which made none, is kind 'check' with `stale` (the notes) and `dropped` (the fix, or null), "its points changed since its check
 * (N3051, N3052, N3053): waits for its check again", after B630's block and B878's recap and before B883's card; so is one whose fix
 * was done without its worker's hand-in (`fix` that fix, `stale`). Every other dropped fix stays kind 'dropped' (the card): a check
 * again of an accept below the bar (B875 for B851) would fail the same way.
 */
export function reviewWaitOf(item, items, held = null, now = null, recaps = null) {
  return waitOf(item, items, held, now, 0, recaps)
}

/** `reviewWaitOf`, with how deep it was asked: the last link's own wait (depth 1) says nothing of its last link again. */
function waitOf(item, items, held, now, depth, recaps = null) {
  // B740: the board's check of the report failed and the worker has not reported again: the step waits for the worker.
  // B1657 (finding 6): by the one rule: while the board's own re-run checks the failed check again (the History still ends on that failed
  // check: no "check pending" line), it waits for that check, never "back with". A "check pending" line was never read as back here.
  const stand = backStandOf(item)
  if (stand?.kind === 'checking' && reportCheckFailedOf(item) !== null) return { kind: 'report', fix: null, since: stand.failed.at, clock: stand.failed.clock, why: stand.failed.why, text: `its check runs again (it failed at ${stand.failed.clock}: ${stand.failed.why})` }
  const refused = reportCheckFailedOf(item)
  if (refused !== null) {
    if (refused.notMerged !== null) return { kind: 'report', fix: null, since: refused.at, clock: refused.clock, why: refused.why, text: `not merged yet: back with ${valueOf(item, 'Owner') ?? 'its worker'}` }
    // T8: a mismatch the worker can fix: back with it, never a failure for the person.
    if (refused.back !== null) return { kind: 'report', fix: null, since: refused.at, clock: refused.clock, why: refused.why, text: `back with ${valueOf(item, 'Owner') ?? 'its worker'}: ${refused.why}` }
    return { kind: 'report', fix: null, since: refused.at, clock: refused.clock, why: refused.why, text: `waits for ${valueOf(item, 'Owner') ?? 'its worker'} to report again: its report check failed at ${refused.clock} (${refused.why})` }
  }
  if (valueOf(item, 'State') !== 'review' || !gitCheckPassed(item) || !owesResultCheck(item, items)) return null
  const id = valueOf(item, 'Id')
  const result = resultCheckOf(item)
  if (result === 'passed') return null
  const fixes = fixesOf(id, items).sort((a, b) => numberOf(a) - numberOf(b))
  const open = fixes.filter(isOpenStep).at(-1)
  // B585: the first check is asked when the board's own check passes, not when the step went to review. B1081 (B934 reported
  // again at 10:42 while its fix B978 was open: the board made the checks B1078 and B1080, and `checked` refused both): a step
  // with an open fix waits for that fix, a report again included; it has no first check while that fix is open.
  if (result === null && open === undefined) {
    const asked = gitCheckAtMs(item)
    return { kind: 'check', fix: null, since: Number.isFinite(asked) ? asked : sinceMs(valueOf(item, 'Since')), text: 'waits for its first check' }
  }
  if (result === 'waits' && open === undefined) {
    const asks = [...(items?.values() ?? [])].filter(one => valueOf(one, 'Kind') === 'ask' && valueOf(one, 'Of') === id)
    const at = resultCheckAtMs(item)
    // B1103 (X163: B1091's checks left 7 look points the evaluation ask Q712 of its goal already asked; the checkers rightly filed
    // none, and the board made a new check task every 30 minutes, five in all): an ask point may name the open ask that carries it,
    // of the step or of its goal (`namedAsksOf`). While one of them is open the step waits for the person's answer there.
    const named = namedAsksOf(item, items, at)
    const carrier = [...asks, ...named].find(one => valueOf(one, 'State') === 'open')
    const answer = { kind: 'answer', fix: null, since: at, text: 'waits for your answer to its check' }
    if (carrier !== undefined) {
      const ask = valueOf(carrier, 'Id')
      return valueOf(carrier, 'Of') === id ? { ...answer, ask } : { ...answer, ask, text: `waits for your answer to its check in ${ask}` }
    }
    // T9.1.1 (a second Quality Assurance task right after `checked`): the worker that checked files its ask point after the check
    // line. Until it has (an ask of the step filed since the line, answered or withdrawn by now), and for UNCHECKED_MS after the
    // line, the step still waits for the person; later it waits for a check again, so a checker that never asked wedges nothing.
    // B1103: an ask of the step, or a named one, answered or withdrawn since the line counts too: its answer is the check's to read.
    // Both times are to the minute: an answer in the check line's own minute may be from before it, so only a later minute counts.
    const endedSince = one => valueOf(one, 'State') !== 'open' && sinceMs(valueOf(one, 'Since')) > at
    // B1118 (B1096: its check at 21:53 named Q718, which the person had approved at 21:50, and waited 30 minutes): a named ask that
    // is answered counts whenever it was answered, before the line or after: the checker judges from that answer. A withdrawn one
    // counts only after the line, as before.
    const answered = named.filter(one => valueOf(one, 'State') === 'answered')
    const hasAsked = asks.some(one => askFiledMs(one) >= at || endedSince(one)) || named.some(endedSince) || answered.length > 0
    // B1118, the guard: a check task made because its ask point was answered, whose check again left an ask point for the person
    // naming an ask answered by its line (the checker saw the answer and still did not judge from it): no third task. The step says
    // so, and the repair `unchecked` gives the partner one word. An answer after the line is new to that check: no guard.
    const seen = answered.filter(one => !(sinceMs(valueOf(one, 'Since')) > at))
    if (seen.length > 0 && answered.length === seen.length && madeFor(id, items, ANSWERED_WHY)) {
      const points = checkedOf(item)?.points.filter(one => one.verdict === 'ask').length ?? 0
      return { kind: 'unasked', fix: null, since: at, points, answered: true, asks: seen.map(one => valueOf(one, 'Id')), text: 'its checker left an answered ask for the person' }
    }
    if (!hasAsked && Number.isFinite(now) && Number.isFinite(at) && now - at < UNCHECKED_MS) return answer
    // B1103, the guard: a check task made because its checker filed no ask point gets no second one when its own check waited with
    // no ask filed or named again; the step says so, and the repair `unchecked` gives the partner one word to file or name it.
    if (!hasAsked && madeFor(id, items, UNASKED_WHY)) {
      const points = checkedOf(item)?.points.filter(one => one.verdict === 'ask').length ?? 0
      return { kind: 'unasked', fix: null, since: Number.isFinite(at) ? at + UNCHECKED_MS : at, points, text: 'its checker filed no ask point' }
    }
    return { kind: 'check', fix: null, since: at, ...(hasAsked ? {} : { unasked: true }), text: 'waits for its check again' }
  }
  if (open !== undefined) {
    const fix = valueOf(open, 'Id')
    const chain = openFixChain(id, items)
    const end = chain.at(-1) ?? fix
    // B656: a fix the board does not hand out (the ready list holds a refined one) leaves the whole chain waiting.
    const why = valueOf(items?.get(end), 'State') === 'refined' ? heldMapOf(held).get(end) ?? null : null
    // B667: a last fix that waits for the partner's refine (`unrefinedFixOf`).
    const unrefined = unrefinedFixOf(items?.get(end))
    const hold = why !== null ? (end === fix ? `, held: ${heldWords(why)}` : `, whose fix ${end} is held: ${heldWords(why)}`)
      : unrefined !== null ? (end === fix ? ', not refined yet' : `, whose fix ${end} is not refined yet`) : ''
    // 2026-10-31 (B689): what the last link waits for itself, where a hold or a missing refine does not say it already.
    const last = depth > 0 || hold !== '' ? null : chainWaitOf(id, items, held, now, recaps)?.last ?? null
    const tail = typeof last?.text !== 'string' ? ''
      : end !== fix ? `, whose fix ${end} ${last.text}`
        : last.kind === 'checking' ? `: being checked by ${last.who}` : `, which ${last.text}`
    return { kind: 'fix', fix, chain, end, held: why, unrefined, last, since: resultCheckAtMs(item), text: `waits for its fix ${fix}${hold}${tail}` }
  }
  // B1784 (chat 1's review, 2 and R2): the newest round's fix decides (none is open here): the fix the last check named, unless a Send
  // back (B883) made a later one; else, and for a check that named none, the step's newest fix. An earlier round's done fix never hides
  // a later round's dropped one (that goes on below: a stale check, or the card), and a later fix made outside a check (a next try
  // with `work new`) never hides the done fix of the check it came after.
  const done = [roundFixOf(item, fixes)].find(one => one !== undefined && valueOf(one, 'State') === 'done')
  if (done !== undefined) {
    // B1784: a fix done without its worker's hand-in on a stale check (`fixesThrough` does not count it): the wait says why.
    const stale = builtFix(done) ? null : staleNotesOf(item, items)
    const since = sinceMs(valueOf(done, 'Since'))
    if (stale !== null && stale.notes.length > 0) return { kind: 'check', fix: valueOf(done, 'Id'), stale: stale.notes, since: !(stale.at <= since) ? stale.at : since, text: staleWords(stale.notes) }
    return { kind: 'check', fix: valueOf(done, 'Id'), since, text: 'waits for its check again' }
  }
  // B1727 (the early core review, finding 3): the fix the line names only when it is a fix of this step (`fixes`: Fix of this step).
  const own = fixNamedOf(item)
  const named = (fixes.some(one => valueOf(one, 'Id') === own) ? own : undefined) ?? fixes.at(-1)?.head.get('Id') ?? null
  const gone = named === null ? undefined : items?.get(named)
  const since = gone === undefined ? resultCheckAtMs(item) : sinceMs(valueOf(gone, 'Since'))
  // B630 (X54): a dropped fix with the step blocked by an open step is a plan (the fix is made again after that step).
  const blocking = [...new Set(`${valueOf(item, 'Blocked by') ?? ''} ${valueOf(item, 'Waits for') ?? ''}`.match(/\bB\d+\b/g) ?? [])]
    .filter(one => one !== id && items?.has(one))
  const blockers = blocking.filter(one => isOpenStep(items.get(one)))
  if (blockers.length > 0) {
    return { kind: 'blocked', fix: named, blockers, since, text: `${named === null ? 'its check failed and made no fix' : `its fix ${named} was dropped`}, waits for ${blockers.join(' and ')}` }
  }
  const text = named === null ? 'its check failed and made no fix' : `its fix ${named} was dropped`
  // B878: the step's part waits for the person's verdict in a goal's recap: a plan, which their Approve or Send back ends.
  const part = recapPartOf(recaps, id)
  if (part?.verdict === null) return { kind: 'recap', fix: named, goal: part.goal, path: part.path, part: part.key, since, text: `waits for your verdict in the recap of ${part.goal}` }
  // B1784 (B1653): a stale check (`staleChangesOf`: its points changed since it, by the main chat or the partner) whose fix was dropped
  // or which made none waits for its check again, by the points as they stand now: no Accept card (B883), and an open one is withdrawn
  // (api.mjs `acceptCards`: its step went on). After the plans above (B630's block, B878's recap), before the card. `dropped` the fix
  // that was dropped (null: the check made none); `since` the drop or the newest of those notes, the later. A check that followed
  // them and failed again by the new words is no longer stale: its dropped fix gets the card as below, never a third task.
  const stale = staleNotesOf(item, items)
  if (stale.notes.length > 0) return { kind: 'check', fix: null, dropped: named, stale: stale.notes, since: !(stale.at <= since) ? stale.at : since, text: staleWords(stale.notes) }
  // B665 (X70, X71: B608 and B609 raised one minute after the steps that blocked them were dropped, counted from their
  // fix's drop hours before): the wait counts from when the last blocker left (dropped or done), when that is later.
  // B878 (X116): also from the step's own "no longer blocked by B<n>" line, as the blocker leaves its Blocked by when done
  // (B574); and from the person's Send back in a recap (the partner makes the next try from then).
  const ended = [...blocking.map(one => ({ id: one, at: leftAtMs(items.get(one)) })), unblockedOf(item)]
    .filter(one => one !== undefined && Number.isFinite(one.at)).sort((a, b) => a.at - b.at).at(-1)
  const back = part?.verdict === 'sent-back' && Number.isFinite(part.at) ? part : null
  // B883 (X117): the person's card for a step nothing else closes: open, it is a plan; sent back, the partner's next try counts from then.
  const card = acceptStandOf(id, items)
  if (card?.state === 'open') return { kind: 'accept', fix: named, ask: card.id, since: card.at, text: `waits for your Accept in ${card.id}` }
  const sent = card?.state === 'back' && Number.isFinite(card.at) && !(card.at <= since) && !(card.at <= (ended?.at ?? Number.NaN)) && !(card.at <= (back?.at ?? Number.NaN)) ? card : null
  if (sent !== null) return { kind: 'dropped', fix: named, since: sent.at, acceptBack: { ask: sent.id, at: sent.at }, text: `${text}; sent back by you in ${sent.id}: the partner makes its next try` }
  const words = back === null ? text : `${text}; sent back in the recap of ${back.goal}: the partner makes its next try`
  if (back !== null && !(back.at <= since) && !(back.at <= (ended?.at ?? Number.NaN))) return { kind: 'dropped', fix: named, since: back.at, sentBack: { goal: back.goal, at: back.at }, text: words }
  return ended !== undefined && !(ended.at <= since) ? { kind: 'dropped', fix: named, since: ended.at, blockEnded: ended, text: words } : { kind: 'dropped', fix: named, since, text: words }
}

/**
 * B1103: the `Why:` of a check task the board made because the last check waited for the person with no ask of the step filed or
 * named for UNCHECKED_MS (`reviewWaitOf`, `unasked`); a check that waits that way again after such a task makes none (kind 'unasked').
 */
export const UNASKED_WHY = 'its checker filed no ask point: file its check again'
/** B1784: the end of the `Why:` of a check task the board made for a stale check (`checkWhy`, `staleChangesOf`). */
export const STALE_WHY = 'file its check again by the points as they stand now'
/** B1118: the `Why:` of a check task the board made because an ask point's ask was answered (`checkWhy`). */
export const ANSWERED_WHY = 'its ask point is answered: file its check again'
/** B1118: how a checker reads an ask point whose ask the person answered: in the QA brief (`NAME_THE_ASK`) and such a task's `Why:`. */
export const JUDGE_ANSWERED = 'an ask point whose named ask is answered is judged from that answer, pass or fail, never left for the person'
/** B1103: how a checker carries an ask point, in such a task's `Why:` and the QA brief (api.mjs `qaWords`). */
export const NAME_THE_ASK = 'name the open ask that carries each ask point ("ask: <point> (Q<n>)", of the step or its goal) rather than ask the person again; file an ask under the step only when no open ask asks it; ' + JUDGE_ANSWERED

/**
 * B1103: the asks an ask point names as the one that carries it: "ask: <point> (Q712)", the ask ids in the brackets that end it
 * ("(Q711, Q712)" names two); [] when they hold anything else. B1682: a note's id may stand with them ("(Q712, N2783)"): one rule
 * reads both (checkNotes.mjs `namedIds`).
 */
export const namedAskIds = text => namedIds(text).filter(one => one.startsWith('Q'))

/**
 * B1103: the asks that carry the ask points of the step's last check: each one an ask point names (`namedAskIds`), and each one a
 * note about the step names that was filed since the check line `at` (the partner's way to name it: `work note` of the step). Only
 * asks of the step itself or of its goal count; any other id counts for nothing.
 */
function namedAsksOf(item, items, at) {
  const id = valueOf(item, 'Id')
  const goal = valueOf(item, 'Goal')
  const fromPoints = (checkedOf(item)?.points ?? []).filter(one => one.verdict === 'ask').flatMap(one => namedAskIds(one.text))
  const fromNotes = [...(items?.values() ?? [])]
    .filter(one => valueOf(one, 'Kind') === 'note' && (one.sections?.get('About') ?? [])[0]?.trim() === id && askFiledMs(one) >= at)
    .flatMap(one => `${valueOf(one, 'Text') ?? ''} ${(one.sections?.get('Text') ?? []).join(' ')}`.match(/\bQ\d+\b/g) ?? [])
  return [...new Set([...fromPoints, ...fromNotes])].map(one => items?.get(one))
    .filter(one => one !== undefined && valueOf(one, 'Kind') === 'ask' && (valueOf(one, 'Of') === id || (goal !== null && valueOf(one, 'Of') === goal)))
}

/**
 * B1103: whether the newest Quality Assurance task of the step that ended (done) was made for `why`: because its checker filed no
 * ask point (`UNASKED_WHY`); B1118: because its ask point was answered (`ANSWERED_WHY`).
 */
function madeFor(id, items, why) {
  const done = [...(items?.values() ?? [])].filter(one => valueOf(one, 'Checks') === id && valueOf(one, 'State') === 'done')
    .sort((a, b) => numberOf(a) - numberOf(b)).at(-1)
  return (done?.sections?.get('Context') ?? []).some(one => one.trim().startsWith(`Why: ${why}`))
}

/**
 * B883 (X117: B851 sat in review after its fix B875 was dropped on the partner's accept at 74 of 75; only the person's done
 * closes a step below its bar, nobody told them, and the rule dropped-fix raised it again and again): the board's card for
 * the person on a step in review that nothing else closes, an ask with `Via` ACCEPT_VIA under it. Accept marks the step done,
 * Send back gives the person's words to the partner, who makes its next try.
 */
export const ACCEPT_VIA = 'accept'
/** B883: how long after the drop (or the end of what held it) the card waits for a new fix, check or block first. */
export const ACCEPT_GRACE_MS = 10 * 60_000
/** B883: the options of the card, as the store keeps them; the first is the Accept. */
export const ACCEPT_OPTIONS = ['A Accept: done as it is', 'B Send back: the partner makes another try from your note']

/**
 * B1272, chat 1's review: the person's choice on a card as a chat records it, past a leading ask id or item number: 'accept' (A, Accept,
 * a plain yes), 'back' (B, Send back), or null when the words do not start with either ("approve" is a yes; "looks good, keep it", a date
 * or "The person: A" first, a quoted "Q817 A" read as neither), so answered-in-chat refuses them instead of reading a Send back.
 */
export function acceptChoiceOf(text) {
  const words = pastAskId(String(Array.isArray(text) ? text.join('\n') : text ?? '').trim())
  if (/^(?:A\b|Accept)/i.test(words)) return 'accept'
  if (/^(?:B\b|Send back)/i.test(words)) return 'back'
  return answerReading(words) === 'yes' ? 'accept' : null
}

/**
 * B883: how the person's answer to a card reads: 'accept' (A, Accept, yes ...) or 'back' (B, Send back, or any other words). B1272: past a
 * leading ask id or item number ("Q817 A (accept ...)" accepts).
 */
export function acceptReading(text) {
  return acceptChoiceOf(text) ?? 'back'
}

/**
 * B883: the newest card of the step `id` (an ask with `Via` ACCEPT_VIA), `{ id, state, at }`: state 'open', 'accept' or 'back'
 * (answered, as `acceptReading` reads it), or 'withdrawn'; `at` when it was filed (open) or answered (ms). undefined for none.
 */
export function acceptStandOf(id, items) {
  const cards = [...(items?.values() ?? [])].filter(one => valueOf(one, 'Kind') === 'ask' && valueOf(one, 'Of') === id && valueOf(one, 'Via') === ACCEPT_VIA)
  const card = cards.sort((a, b) => numberOf(a) - numberOf(b)).at(-1)
  if (card === undefined) return undefined
  const state = valueOf(card, 'State')
  if (state === 'open') return { id: valueOf(card, 'Id'), state, at: askFiledMs(card) }
  const at = sinceMs(valueOf(card, 'Since'))
  if (state !== 'answered') return { id: valueOf(card, 'Id'), state: 'withdrawn', at }
  return { id: valueOf(card, 'Id'), state: acceptReading(card.sections?.get('Answer') ?? []), at }
}

/**
 * B883: whether the board files the person's card for a step now: it waits in review with its fix dropped (or its check made
 * none) and nothing planned (`reviewWaitOf` kind 'dropped': no open fix, check, block or recap verdict; B1784: nor a stale check,
 * `staleChangesOf`, which waits for its check again instead), for ACCEPT_GRACE_MS
 * since then, not sent back by the person or in a recap since, and no card of it was filed since the drop (one answered Accept
 * that did not close it, or withdrawn, is not filed again: the rule dropped-fix raises that).
 */
export function acceptCardDue(item, items, now, recaps = null) {
  const wait = reviewWaitOf(item, items, null, now, recaps)
  if (wait?.kind !== 'dropped' || wait.acceptBack !== undefined || wait.sentBack !== undefined) return false
  if (!(now - wait.since >= ACCEPT_GRACE_MS)) return false
  const card = acceptStandOf(valueOf(item, 'Id'), items)
  if (card === undefined) return true
  const filed = askFiledMs(items.get(card.id))
  return !(filed >= wait.since - 60_000)
}

/**
 * B565 (X19: B510's fix B558 passed, the partner read B510 as waiting only for the person's answer Q339 and answered the
 * board's "check step B510" with no new check): why a step in review is to be checked again, for the board's check word
 * and its repair `unchecked`, from `reviewWaitOf`: "its fix B<n> is done: file its check again" or "its ask point is
 * answered: file its check again", with "; keep Q<n> as an ask point" for each ask of it still open. B1784: for a stale check,
 * "its points changed since its check (N...) and its fix B<n> was dropped: " STALE_WHY (or "its check made no fix", "its fix B<n>
 * was done without a report"); the task's checker then judges each changed point by its new words (B1682). null when the step
 * waits for no check again (its first check, an open fix, the person's answer).
 */
export function checkWhy(item, items) {
  const wait = reviewWaitOf(item, items)
  if (wait?.kind !== 'check') return null
  // B1103: a check again because its checker filed no ask point says so (`UNASKED_WHY`), and how to carry the points this time.
  // B1784: a stale check (`staleChangesOf`) says which notes changed its points and what became of its fix.
  const ended = wait.fix !== null ? `its fix ${wait.fix} was done without a report` : wait.dropped === null ? 'its check made no fix' : `its fix ${wait.dropped} was dropped`
  const why = Array.isArray(wait.stale) ? `its points changed since its check (${wait.stale.join(', ')}) and ${ended}: ${STALE_WHY}`
    : wait.fix !== null ? `its fix ${wait.fix} is done: file its check again`
    : wait.unasked === true ? `${UNASKED_WHY}; ${NAME_THE_ASK}`
      : resultCheckOf(item) === 'waits' ? `${ANSWERED_WHY}; ${JUDGE_ANSWERED}` : null
  if (why === null) return null
  const id = valueOf(item, 'Id')
  const asks = [...(items?.values() ?? [])].filter(one => valueOf(one, 'Kind') === 'ask' && valueOf(one, 'Of') === id && valueOf(one, 'State') === 'open')
    .map(one => valueOf(one, 'Id')).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
  return asks.length === 0 ? why : `${why}; keep ${asks.join(' and ')} as ${asks.length === 1 ? 'an ask point' : 'ask points'}`
}

/**
 * The step's last result check as its "## Checked" section keeps it: `{ evidence, score, points: [{ verdict, text }],
 * passed, total }`, or null when it has none.
 */
export function checkedOf(item) {
  const lines = (item?.sections?.get('Checked') ?? []).map(one => one.trim()).filter(Boolean)
  if (lines.length === 0) return null
  const named = name => lines.find(one => one.startsWith(`${name}: `))?.slice(name.length + 2) ?? null
  const points = lines.flatMap(one => {
    const found = one.match(/^-\s+(pass|fail|ask):\s+(.+)$/)
    return found === null ? [] : [{ verdict: found[1], text: found[2] }]
  })
  // B701: the plain lines of the check ("Tried:", "Why:", "Conclusion:"), only the ones it has.
  const notes = Object.fromEntries(NOTES.map(name => [name, named(name[0].toUpperCase() + name.slice(1))]).filter(([, text]) => text !== null && text !== ''))
  return { evidence: named('Evidence'), score: named('Score'), points, passed: points.filter(one => one.verdict === 'pass').length, total: points.length, ...notes }
}

/**
 * B504: where the fixes of a step's failed check stand, for the Focus page: the chain of its fix steps followed to the
 * last one (a fix of a fix, over any number of rounds; of several fixes of one step the newest counts; a dropped one
 * is no fix), and what the last one says. null: no fix (yet). Otherwise `{ by, isFixed, passed, total, evidence, note }`:
 * isFixed when the last fix is done with none of its points failed; else `note` says what goes on, "its fix B501 is
 * being checked", "its fix B499 failed too, B501 fixes it". `items` is the store's steps by id.
 */
export function fixOutcomeOf(id, items) {
  const chain = []
  for (let from = id; chain.length < 20;) {
    const next = fixesOf(from, items).filter(one => valueOf(one, 'State') !== 'dropped')
      .sort((a, b) => Number(valueOf(a, 'Id').slice(1)) - Number(valueOf(b, 'Id').slice(1))).at(-1)
    if (next === undefined || chain.includes(next)) break
    chain.push(next)
    from = valueOf(next, 'Id')
  }
  const last = chain.at(-1)
  if (last === undefined) {
    // B690: a fix that was dropped says so ("its fix B657 stopped"); the newest one named.
    const stopped = fixesOf(id, items).sort((a, b) => Number(valueOf(a, 'Id').slice(1)) - Number(valueOf(b, 'Id').slice(1))).at(-1)
    if (stopped === undefined) return null
    const by = valueOf(stopped, 'Id')
    return { by, passed: null, total: null, evidence: null, isFixed: false, isOpen: false, note: `its fix ${by} stopped` }
  }
  const by = valueOf(last, 'Id')
  const check = checkedOf(last)
  const state = valueOf(last, 'State')
  const base = { by, passed: check?.passed ?? null, total: check?.total ?? null, evidence: check?.evidence ?? null }
  if ((state === 'done' || state === 'closed') && !(check?.points ?? []).some(one => one.verdict !== 'pass')) return { ...base, isFixed: true, isOpen: false, note: null }
  const finished = state === 'done' || state === 'closed'
  const going = state === 'review' ? 'is being checked' : ['queued', 'new', 'refined'].includes(state) ? 'is waiting to start' : 'is being worked on'
  const before = chain.length > 1 ? valueOf(chain.at(-2), 'Id') : null
  const note = finished ? `its fix ${by} failed too`
    : before === null ? `its fix ${by} ${going}`
      : `its fix ${before} failed too, ${by} ${going === 'is being worked on' ? 'fixes it' : going}`
  return { ...base, isFixed: false, isOpen: !finished, note }
}

const MAKES_PASS = /^Makes pass:\s*/i

/** The section of a step's agreed points. */
const POINTS = 'What we build'

/**
 * B1629: the sections a refine round writes: its Summary, its Picture (a round without one: gone) and the block itself
 * (`Refined`). The points ("What we build") are replaced only by a round that has its own: an open round without them leaves the
 * last agreed ones (kept points), so a step is never without the points it was built to. Every writer of a round goes through
 * here (api.mjs `refine`, `refineText`, `refineByAdvice`) but `refined`, whose round always has its own. `sections` (a Map) is
 * changed in place, to those of `round` (a Map).
 */
export function setRefine(sections, round) {
  for (const name of ['Summary', 'Picture', 'Refined']) {
    if (round.has(name)) sections.set(name, round.get(name))
    else sections.delete(name)
  }
  if (round.has(POINTS)) sections.set(POINTS, round.get(POINTS))
}

/**
 * B1629: whether a step's points are kept from an earlier round (`setRefine`): its refine is not ready, and its block names no
 * "What we build:" of its own (a round's own points always stand in its block too, also in a fix made open).
 */
export function hasKeptPoints(item) {
  const block = item?.sections?.get('Refined') ?? []
  return item?.sections?.has(POINTS) === true && item.head?.get('Refined') !== 'ready' && block.length > 0 && !block.some(one => /^\s*What we build:/.test(one))
}

/**
 * B1629: the step without its kept points: an open refine round has no points of its own until `refined`. What was built is
 * judged by the kept ones all the same (`agreedPoints`: the report's record, a check task's points, a fix's).
 */
export function withoutKeptPoints(item) {
  return hasKeptPoints(item) ? { ...item, sections: new Map([...item.sections].filter(([name]) => name !== POINTS)) } : item
}

/** The states in which nobody holds a step: the next round's points will be the ones it is built to, so kept ones are not shown. */
const NOT_HELD = ['new', 'refined', 'queued']
/** The states in which a step is no longer refined: its kept points are the ones its check goes by, for good. */
const NOT_REFINED = ['review', 'done', 'dropped']
/** The label of kept points, in the record a chat reads and in the step's window. */
export const KEPT_TITLE = 'Agreed points from the last round'

/**
 * B1629 (chat 1's review: a worker that takes a step in an open round is judged by points it could not see): the kept points of a
 * step that somebody holds or held (from taken onwards), as its window and the chats show them, under their own label, never as
 * the open round's: `{ title, note, lines }`, `note` saying which round is open and what goes by them. Null for any other step.
 */
export function keptPointsOf(item) {
  const state = item?.head === undefined ? null : valueOf(item, 'State')
  if (!hasKeptPoints(item) || NOT_HELD.includes(state)) return null
  const round = item.sections.get('Refined')[0].match(/\bround\s+(\d+)/i)?.[1] ?? null
  const note = `${round === null ? 'a new round' : `round ${round}`} is open; the report and its check go by these${NOT_REFINED.includes(state) ? '' : ' until refined'}`
  return { title: KEPT_TITLE, note, lines: item.sections.get(POINTS) }
}

/** B1629: the step as a chat reads its record: its kept points under their own label (`keptPointsOf`), or left out. */
export function withKeptLabel(item) {
  const kept = keptPointsOf(item)
  if (kept === null) return withoutKeptPoints(item)
  return { ...item, sections: new Map([...item.sections].map(([name, lines]) => (name === POINTS ? [`${kept.title} (${kept.note})`, lines] : [name, lines]))) }
}

/**
 * B526: for each failed point of a check (`failed`, each with its `index` in the checked list `points`), the agreed
 * point of the checked step (`origin`) it must make pass, or null. By the list's order when the checker ticked one
 * point per agreed point ("Not in it" ticked or not); otherwise, as checkers add points ("harm: ...", "extra: ...")
 * and split others, the agreed point that shares the most words with it. A step without agreed points, or a failed
 * point that shares too few words with any: its Standard line, else its Summary.
 * A fix of a fix names the first step's point, not the words of an earlier fail: a fix's fail text stands with its
 * "Makes pass" line, which counts; a fix made before B526 has none, and its fail text is followed up the chain of
 * `Fix of` through the checks that made it (`items`, the store's steps by id).
 * B1682: where changes of the step's points count (`changesOf(step)`, checkNotes.mjs), a failed point that names one line is that line
 * (`pointNamed`, the check's own match). A line that a change covers comes back by the new words with the note's id (`newPoint`), and
 * so does the next line it leads to, so a fix is never held to the old ones. Without a change nothing differs. The fix itself asks `fixPairs`.
 */
export const parentPointsOf = (origin, points, failed, items = null, more = {}) => passesOf(origin, points, failed, items, more).map(one => one[0])

/**
 * The points each failed point must make pass, as a list: one (`parentPointsOf`), but for a line that stands more than once in a fix
 * that was refined (B1682: where changes count, its words alone led both copies of a fail text to the first one's point, and the
 * second was lost). Then it goes to the place its order or words lead to, when that is one of them, else to all its places. There each
 * line is its own point, so a change covers all its copies or none: covered, they all give the same new words.
 */
function passesOf(origin, points, failed, items, { depth = 0, changesOf = () => [] }) {
  const raw = agreedPoints(origin)
  const changes = changesOf(origin)
  const places = placesOf(origin, changes)
  const all = raw.map(one => one.replace(MAKES_PASS, ''))
  const kept = all.map((text, place) => ({ text, place })).filter(one => !/^Not in it\b/i.test(one.text)).map(one => one.place)
  const standard = standardOf(origin)
  const summary = (origin?.sections?.get('Summary') ?? []).join(' ').trim()
  const fallback = standard !== null && !/^none\b/i.test(standard) ? `Standard: ${standard}` : summary === '' ? null : summary
  if (all.length === 0) return failed.map(() => [fallback])
  const inOrder = points.length === all.length ? all.map((_, place) => place) : points.length === kept.length ? kept : null
  const placeOf = one => {
    if (inOrder !== null && inOrder[one.index] !== undefined) return inOrder[one.index]
    // A checker's "not in it held: ..." is the Not in it line.
    if (/^not in it\b/i.test(one.text)) {
      const notInIt = all.findIndex(text => /^Not in it\b/i.test(text))
      if (notInIt >= 0) return notInIt
    }
    const said = wordsIn(one.text)
    const scored = all.map((text, place) => {
      const words = wordsIn(text)
      const shared = [...words].filter(word => said.has(word)).length
      // Checkers mostly keep the agreed order and add their own points after: the same place counts for a little.
      return { place, shared, score: shared / Math.max(1, words.size) + (place === one.index ? 0.15 : 0) - Math.abs(place - one.index) * 0.02 }
    }).filter(each => each.shared >= 2)
    scored.sort((a, b) => b.score - a.score || b.shared - a.shared)
    return scored[0]?.place ?? -1
  }
  const isFix = valueOf(origin, 'Fix of') !== null
  const hasPasses = raw.some(one => MAKES_PASS.test(one))
  const pointAt = place => (places[place].change === null ? all[place] : newPoint(places[place].change))
  const passAt = place => {
    if (places[place].change !== null) return pointAt(place)
    if (!isFix) return pointAt(place)
    if (MAKES_PASS.test(raw[place])) return pointAt(place)
    if (MAKES_PASS.test(raw[place + 1] ?? '')) return pointAt(place + 1)
    // A fix made before B526: its fail text was a failed point of the check that made it.
    const parent = hasPasses || items === null || depth >= 10 ? undefined : items.get(valueOf(origin, 'Fix of'))
    const check = parent === undefined ? null : checkedOf(parent)
    const index = check === null ? -1 : check.points.findIndex(point => point.verdict === 'fail' && point.text === raw[place])
    if (index < 0) return pointAt(place)
    return parentPointsOf(parent, check.points, [{ ...check.points[index], index }], items, { depth: depth + 1, changesOf })[0] ?? pointAt(place)
  }
  return failed.map(one => {
    const named = changes.length === 0 ? undefined : pointNamed(one.text, origin, changes)?.point
    const its = raw.flatMap((text, place) => (text === named ? [place] : []))
    const led = its.length === 1 ? its[0] : placeOf(one)
    if (its.length < 2 || its.includes(led)) return [led < 0 ? fallback : passAt(led)]
    return [...new Set(its.map(passAt))]
  })
}

/**
 * B1682: the pairs of a fix, `[{ fail, makes }]` (`makes` null for none), as `fixLines` writes them: each failed point with what it
 * makes pass (`passesOf`). Where changes of the step's points count, a failed point may stand for several (checkNotes.mjs
 * `makesOfFailed`): its fail text then stands there once for each, and the same pair only once, so no point that may have failed is lost.
 */
export function fixPairs(origin, points, failed, items, changesOf) {
  const changes = changesOf(origin)
  const passes = passesOf(origin, points, failed, items, { changesOf })
  const pairs = failed.flatMap((one, at) => (makesOfFailed(one.text, origin, changes) ?? passes[at]).map(makes => ({ fail: one.text, makes })))
  return changes.length === 0 ? pairs : pairs.filter((one, at) => pairs.findIndex(other => other.fail === one.fail && other.makes === one.makes) === at)
}

/** A fix step's title: "Fix: <the failed points in a few words>", no brackets at its end, at most about 100 characters. */
export function fixTitle(failed) {
  const words = failed.map(one => one.text.replace(/\s*\([^()]*\)\s*$/, '').trim()).filter(Boolean).join('; ')
  const cut = words.length <= 100 ? words : `${words.slice(0, 100).replace(/\s+\S*$/, '')}…`
  return `Fix: ${cut.replace(/[\s.;,:]+$/, '')}`
}

/**
 * B701: the tries of the chain a step is in, for the person's task window: each step of the chain (its first step and
 * every fix under it, a fix of a fix too), oldest first, as `{ id, title, state, check }`, `check` the step's own last
 * result check (`checkedOf`) cut to what the window shows: `{ passed, total, failed: [the failed points' words], evidence,
 * score, tried, why, conclusion }`, or null when it has none yet. A step with no fix is a chain of one.
 * B706: a dropped fix that was checked is a try too (B670's B683, 72 of 75: dropped by the person, but tried); a dropped
 * one that never was checked is not (`chainTries` leaves every dropped fix out: it counts the attempts, this the story).
 */
export function triesOf(id, items) {
  const root = chainRootOf(id, items)
  const chain = [root]
  for (let at = 0; at < chain.length && chain.length < 50; at += 1) {
    for (const fix of fixesOf(chain[at], items)) {
      const fixId = valueOf(fix, 'Id')
      if (!chain.includes(fixId) && (valueOf(fix, 'State') !== 'dropped' || checkedOf(fix) !== null)) chain.push(fixId)
    }
  }
  return chain.sort((a, b) => Number(a.slice(1)) - Number(b.slice(1))).map(at => {
    const one = items?.get(at)
    const check = checkedOf(one)
    return {
      id: at, title: valueOf(one, 'Title') ?? '', state: valueOf(one, 'State') ?? '',
      check: check === null ? null : {
        passed: check.passed, total: check.total, points: check.points, failed: check.points.filter(point => point.verdict === 'fail').map(point => point.text),
        evidence: check.evidence, score: check.score, tried: check.tried ?? null, why: check.why ?? null, conclusion: check.conclusion ?? null,
      },
    }
  })
}
