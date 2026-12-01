// B1682 (B1577's check B1673, 2026-12-01 08:21): the notes meant for a step's checker. Main had filed chat 1's word that 37% was fine
// where a point said 60%, 23 minutes before the check was taken; the checker's `work next` showed no note, it failed the 60%, and the
// board made a fix nobody needed (B1678). This file holds the one rule for such notes, for the note itself, the check task, the check,
// the fix it makes and the next check of the step alike.
//
// WHO (chat 1): only a note by the main chat or the partner changes a point, and it names that point. Who wrote it is the role the
// board kept when the note was filed (its first History line, `notedWords`), never a name in its text: a word the main chat passes on
// is the main chat's note, and a worker's note that says "Main" is a worker's. Every other note is for information only. A note without
// a role (filed before this rule, or by the board itself) is one of those. The role stands in History, not in a key of the head, so an
// older board still reads the note. No text can write it, nor a `## Changes`: the store writes no words as a section or as a line of
// History of their own (item.mjs `serializeItem`), and a note whose file has a problem (a section that stands twice) has no role.
//
// HOW: two lines, "Changes point: <its first words>" and "Now: <what counts instead>", as often as the note changes points; its other
// lines are the reason. The board ties each to one agreed point when the note is filed and keeps that in the note's `## Changes`: how
// often the points had been agreed ("refined is ready" in the step's History), then each point whole and its new words. Nothing reads
// the lines again. A change counts until the points are agreed anew (a count, as both stand to the minute), or until a newer note
// changes the same point.
//
// WHICH POINT a text names is one function's answer (`pointNamed`), for the note, the check, the fix and the next check: it compares the
// text with ALL the step's points, so a text is never taken for one point while it names another as well or better.
//
// WHICH LINES a change covers: the point, all its copies and, in a fix as the board made it, the fail texts that stand with it
// (`pairsOf`, which reads what `fixLines` writes). Such a fail text only says what was wrong, so it is never changed itself. In a fix
// that was refined, as in any other step, each line is a point of its own. Every checked point that stands for a covered line is judged
// by the new words and ends with the note's id, as a point names an ask: "pass: <point> (N2783)".
//
// What failing would look like: a check task with a note of the main chat or the partner that says "Changes point:" and stands under
// "For information only" with no reason; a step closed or failed whose newest check names no note though its `## Changes` still counts;
// a fix whose "Makes pass" line has the words a note had replaced; or a checker refused again and again over the same note.
//
// PURE: it reads the items' own fields only. It never imports resultCheck.mjs or qaTask.mjs, which read it.

import { LINE_ENDS, agreedPoints, madeAtMs, owedPoints, sinceMs, valueOf } from './item.mjs'
import { isReport, wordsOf } from './reportLines.mjs'

/** The roles whose note can change a point of a step. */
const MAY_CHANGE = ['main', 'advisor']
export const mayChangePoints = role => MAY_CHANGE.includes(role)
/** The first History line's words of a note a chat files: the author's role in the list at that moment (main, advisor, worker ...). */
export const notedWords = role => `noted (role: ${role})`
/** The role kept in a note when it was filed (`notedWords`); null for a note without one, and for one whose file has a problem. */
export const authorRoleOf = note => ((note?.problem ?? null) !== null ? null : String((note?.sections?.get('History') ?? [])[0] ?? '').match(/: noted \(role: ([a-z]+)\)$/)?.[1] ?? null)
/** The section of a note with the changes the board tied to agreed points when it was filed (`changesSection`). */
export const NOTE_CHANGES = 'Changes'
/** A note is shown whole up to this many characters, and all notes for information together up to the second; any other is named by its file. */
export const NOTE_SHOWN = 2000
export const NOTES_SHOWN = 6000
/** How many of a point's first words a text must start with to name it (`pointNamed`). */
const SAME_WORDS = 5
const POINT_LISTED = 120

const CHANGES_POINT = /^\s*(?:[-*]\s+)?Changes point:\s*(.*)$/i
const NOW_IS = /^\s*(?:[-*]\s+)?Now:\s*(.*)$/i
const MAKES_PASS = /^Makes pass:\s*/i
const numberOf = id => Number(String(id).slice(1))
const idOf = item => valueOf(item, 'Id')
const oneLine = text => String(text ?? '').replace(/\s+/g, ' ').trim()
const cut = (text, max = POINT_LISTED) => (text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`)
const quote = text => `"${cut(text)}"`
/** The words of a text, for comparing: letters and digits only, so quotes, code marks and punctuation never count. */
const tokensOf = text => String(text ?? '').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
// Words too common to tie two points.
const COMMON = new Set(['with', 'that', 'this', 'from', 'when', 'each', 'every', 'they', 'them', 'their', 'have', 'into', 'only', 'once', 'then', 'than', 'what', 'which', 'does', 'there', 'step', 'still', 'stays', 'more'])
/** The words that tell a point from another: four letters or digits and more, the common ones left out (resultCheck.mjs reads them too). */
export const wordsIn = text => new Set((text.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? []).filter(one => !COMMON.has(one)))

// ---- the lines of a fix the board makes ----

/** B664: the line an open fix of a long chain carries, and the line the partner's other way starts its what with. */
export const ANOTHER_WAY = 'Two rounds, then another way: the partner refines it another way'

/**
 * The lines of a fix's "What we build" as the board makes it (api.mjs `fixStep`): the "another way" line when the chain had `tried`
 * steps, then each pair: the fail text of the check, and under it the point it makes pass (`makes`, null for none). `pairsOf` reads
 * them back: change both together.
 */
export const fixLines = (pairs, tried = []) => [...(tried.length === 0 ? [] : [`${ANOTHER_WAY} (tried: ${tried.join(', ')})`]),
  ...pairs.flatMap(({ fail, makes }) => [fail, ...(makes === null ? [] : [`Makes pass: ${makes}`])])].map(one => `- ${one}`)

/**
 * The pairs of a fix as the board made it, `[{ fail, makes }]`, both whole lines: by their order alone, as a fail text may start with
 * "Makes pass:" too (the checker failed that line; B1678). Null when the fix was refined since (a chat wrote its lines), when the
 * lines are no such pairs throughout (an older form, a point with nothing to make pass, a file edited by hand), and for no fix:
 * every line is then a point of its own.
 */
export function pairsOf(step) {
  if (valueOf(step, 'Fix of') === null || agreedTimes(step) > 0) return null
  const all = agreedPoints(step)
  const lines = all[0]?.startsWith(`${ANOTHER_WAY} (tried: `) ? all.slice(1) : all
  if (lines.length === 0 || lines.length % 2 !== 0 || lines.some((one, place) => place % 2 === 1 && !MAKES_PASS.test(one))) return null
  return lines.flatMap((fail, place) => (place % 2 === 0 ? [{ fail, makes: lines[place + 1] }] : []))
}

/** How often the step's points were agreed: its "refined is ready" lines (0: they came with the step, as a fix's do). */
export const agreedTimes = step => (step?.sections?.get('History') ?? []).filter(one => /^refined is ready(?:$| \()/.test(wordsOf(one))).length

/**
 * The points of a step that a line of its "What we build" (`text`) stands for: itself, or the points of the pairs it is the fail text
 * of. What may be changed, and what a change covers, both follow from it.
 */
function pointsBehind(text, step) {
  const pairs = pairsOf(step) ?? []
  const makes = pairs.filter(one => one.fail === text).map(one => one.makes)
  return [...new Set(makes.length === 0 || pairs.some(one => one.makes === text) ? [text, ...makes] : makes)]
}

/** The fail texts that stand with the point of a change, each once ([] but in a fix as the board made it). */
const failsOf = (change, step) => [...new Set((pairsOf(step) ?? []).filter(one => one.makes === change.point && one.fail !== change.point).map(one => one.fail))]
/** The changes that cover a line of the step: those of the points it stands for. */
const covering = (text, step, changes) => (changes.length === 0 ? [] : changes.filter(one => pointsBehind(text, step).includes(one.point)))

/** The change by whose new words a line of the step goes (`changes`: those that count); null for none. */
export const changeOfLine = (text, step, changes) => covering(text, step, changes)[0] ?? null

// ---- the ids a checked point ends with ----

/**
 * The ids a point names in the brackets that end it: "ask: <point> (Q712)" names the ask that carries it (B1103), "pass: <point>
 * (N2783)" the note it follows; "(Q712, N2783)" names both; [] when its last brackets hold anything else. The one reading of both.
 */
export function namedIds(text) {
  const tail = String(text ?? '').match(/\(([^()]*)\)\s*$/)?.[1]
  if (tail === undefined) return []
  const ids = tail.split(/\s*(?:,|;|\band\b)\s*/).map(one => one.trim()).filter(Boolean)
  return ids.length > 0 && ids.every(one => /^[QN]\d+$/.test(one)) ? ids : []
}

/** The notes a point says it follows (`namedIds`). */
export const namedNoteIds = text => [...new Set(namedIds(text).filter(one => one.startsWith('N')))]
/** A text without the ids that end it. */
const withoutIds = text => (namedIds(text).length === 0 ? oneLine(text) : oneLine(text.slice(0, text.lastIndexOf('('))))

const SAID = ' (the person said: '
/** A point with the person's answer: before the ids that end it when they name a note, so a note's id stays the last. */
export function withAnswer(text, spoken) {
  const answer = `${SAID}${spoken})`
  return namedNoteIds(text).length === 0 ? `${text}${answer}` : `${withoutIds(text)}${answer} ${text.slice(text.lastIndexOf('(')).trim()}`
}

// ---- which point a text names ----

/**
 * The agreed point a text names, for everything here: `{ point }`, `{ unclear: [points] }` when it names more than one alike, or null.
 * `changes` are the step's changes that count. Every different point of the step is compared ("Not in it" lines left out), and the new
 * words of a changed point are another name for it. Only words count (letters and digits, in any case), without the ids that end the
 * text or the point. "Makes pass:" may be left out; a text that has it names only a line that has it, where there is one.
 *
 * A text names a point when both start with the same SAME_WORDS words, when it starts with the whole of a shorter point, or when it is
 * the point's first words (one cut with "…" may end inside a word). New words of under SAME_WORDS words must be the whole text. The
 * longest shared start wins. When several share as much, only one that is the text whole decides: as it stands, else by its words.
 */
export const pointNamed = (text, step, changes) => pointNamedIn(text, namesOf(step, changes))

const bare = words => tokensOf(words.replace(MAKES_PASS, ''))
/** Every name of a step's points (`pointNamed`), with its words (`its`): made once for all the points of a check. */
const namesOf = (step, changes) => [
  ...[...new Set(owedPoints(step))].map(point => ({ point, name: point, isNew: false })),
  ...changes.map(one => ({ point: one.point, name: MAKES_PASS.test(one.point) ? `Makes pass: ${one.now}` : one.now, isNew: true })),
].map(one => ({ ...one, its: bare(withoutIds(one.name)) }))

function pointNamedIn(text, names) {
  const given = withoutIds(String(text ?? '').split(SAID)[0])
  const isCut = /(?:…|\.\.\.)\W*$/.test(given)
  const said = bare(given)
  if (said.length === 0) return null
  const isSaid = MAKES_PASS.test(given) && names.some(one => MAKES_PASS.test(one.name))
  const fits = names.filter(one => !isSaid || MAKES_PASS.test(one.name)).map(one => {
    const { its } = one
    let shared = 0
    while (shared < said.length && said[shared] === its[shared]) shared += 1
    if (isCut && shared === said.length - 1 && its[shared]?.startsWith(said[shared])) shared += 1
    const isWhole = shared === said.length && shared === its.length
    return { ...one, shared, isWhole, isNamed: isWhole || shared >= SAME_WORDS || (!one.isNew && shared > 0 && (shared === its.length || shared === said.length)) }
  }).filter(one => one.isNamed)
  const most = Math.max(...fits.map(one => one.shared))
  const best = fits.filter(one => one.shared === most)
  const points = found => [...new Set(found.map(one => one.point))]
  // The ways a text may be a point whole, the closest first: with its ids, without them, by its words with and without "Makes pass:".
  const isSame = [one => oneLine(one.name) === oneLine(text), one => oneLine(one.name) === given, one => one.isWhole && MAKES_PASS.test(one.name) === MAKES_PASS.test(given), one => one.isWhole]
  const found = points(best).length < 2 ? best : isSame.map(same => best.filter(same)).find(one => one.length > 0) ?? best
  const all = points(found)
  return all.length === 0 ? null : all.length === 1 ? { point: all[0] } : { unclear: all }
}

/** How a text that names several points alike is made clear. */
const unclearWords = (text, points) => `${quote(text)} may be any of these ${points.length} points: ${points.map(quote).join(', ')}. Write more of its words, or all of them${points.some(one => MAKES_PASS.test(one)) ? ', with "Makes pass:" before them if the point has it' : ''}.`

// ---- what a note says when it is filed ----

/**
 * The changes in a note's lines: `{ changes: [{ point, now }], problems }`, `problems` a line for each "Changes point:" or "Now:" that
 * stands alone or is empty. Only a line that starts with the words counts (a list mark may stand before them).
 */
export function readChanges(lines) {
  const changes = []
  const problems = []
  let open = null
  const unfinished = () => {
    if (open !== null) problems.push(`"Changes point: ${cut(open)}" has no "Now:" line after it.`)
    open = null
  }
  const extra = []
  for (const one of lines) {
    const named = CHANGES_POINT.exec(one)
    const now = NOW_IS.exec(one)
    if (named !== null) {
      unfinished()
      open = oneLine(named[1])
    } else if (now !== null && open !== null) {
      // The words alone: a fix writes its own "Makes pass:" before them.
      const words = oneLine(now[1]).replace(MAKES_PASS, '')
      if (tokensOf(words).length === 0) problems.push(`"Changes point: ${cut(open)}" has an empty "Now:" line.`)
      else changes.push({ point: open, now: words })
      open = null
    } else if (now !== null) extra.push(`"Now: ${cut(oneLine(now[1]))}" has no "Changes point:" line of its own before it.`)
  }
  unfinished()
  // A "Now:" alone is no change: ordinary words, unless the note changes points.
  if (changes.length > 0 || problems.length > 0) problems.push(...extra)
  return { changes, problems }
}

/** Whether the words speak of a change anywhere, also inside a line, where it is none (`readChanges`). */
export const speaksOfChange = lines => lines.some(one => /\bchanges point:/i.test(one))

/**
 * A change note by the main chat or the partner, tied to the step it is for: `{ ok: true, changes, section }`, `changes` what it
 * changes (`{ point, now }`, the points whole) and `section` the lines of its `## Changes`, or `{ ok: false, why }` with every fault
 * and the step's points. `read` is `readChanges`'s.
 */
export function changesSection(step, items, read) {
  const points = [...new Set(owedPoints(step))]
  const counting = changesOf(step, items)
  const problems = [...read.problems]
  const tied = []
  for (const { point: words, now } of read.changes) {
    const named = pointNamed(words, step, counting)
    const behind = named?.point === undefined ? [] : pointsBehind(named.point, step)
    if (named === null) problems.push(`${quote(words)} names no agreed point.`)
    else if (named.unclear !== undefined) problems.push(unclearWords(words, named.unclear))
    else if (!behind.includes(named.point)) problems.push(`${quote(words)} is a fail text: it only says what was wrong. Change the point it stands with: ${behind.map(quote).join(', ')}.`)
    else if (tied.some(one => one.point === named.point)) problems.push(`${quote(words)} is changed twice: give it one "Now:" line.`)
    else tied.push({ point: named.point, now })
  }
  if (problems.length > 0) {
    return {
      ok: false,
      why: [`Nothing was filed. Change a point of ${idOf(step)} with two lines of their own: "Changes point: <its first words>", then "Now: <what counts instead>".`,
        ...problems, points.length === 0 ? `${idOf(step)} has no agreed points.` : `${idOf(step)}'s agreed points:`, ...points.map(one => `- ${cut(one)}`)].join('\n'),
    }
  }
  return { ok: true, changes: tied, section: [`Agreed: ${agreedTimes(step)}`, ...tied.flatMap(one => [`Point: ${one.point}`, `Now: ${one.now}`])] }
}

/**
 * The points of a step that may say the old words of a changed point too (`changes`: what one note changed): a hint for the note's
 * answer, which changes nothing. The rule: no change covers the point, and it has at least four of the old point's words (`wordsIn`)
 * and at least half of the words of the one that has fewer.
 */
export function alikePoints(step, changes) {
  return [...new Set(owedPoints(step))].filter(one => covering(one, step, changes).length === 0 && changes.some(change => {
    const [its, old] = [wordsIn(one), wordsIn(change.point)].map(words => new Set([...words].filter(word => !['makes', 'pass'].includes(word))))
    const shared = [...its].filter(word => old.has(word)).length
    return shared >= 4 && shared * 2 >= Math.min(its.size, old.size)
  }))
}

// ---- the notes of a step ----

const aboutOf = note => (note.sections?.get('About') ?? [])[0]?.trim() ?? null

/** The step a note is for: the step it is about, or the step the check task it is about checks; null for none. */
function stepIdOf(note, items) {
  const about = aboutOf(note)
  const item = about === null ? undefined : items?.get(about)
  return item === undefined ? about : valueOf(item, 'Checks') ?? about
}

/** The notes for the step `id`, its check tasks' too, oldest first. */
const notesOf = (id, items) => [...(items?.values() ?? [])].filter(one => valueOf(one, 'Kind') === 'note' && stepIdOf(one, items) === id)
  .sort((a, b) => numberOf(idOf(a)) - numberOf(idOf(b)))

/** What a note by the main chat or the partner changes, as its `## Changes` has it: `{ agreed, changes: [{ point, now }] }`; null for none. */
function keptChanges(note) {
  const lines = note?.sections?.get(NOTE_CHANGES)
  if (lines === undefined || !mayChangePoints(authorRoleOf(note))) return null
  const changes = []
  for (const [at, one] of lines.entries()) {
    const now = one.startsWith('Point: ') ? lines[at + 1] : undefined
    if (now?.startsWith('Now: ')) changes.push({ point: one.slice('Point: '.length), now: now.slice('Now: '.length) })
  }
  return { agreed: Number(lines.find(one => one.startsWith('Agreed: '))?.slice('Agreed: '.length)), changes }
}

/**
 * Every change of the step's points by the main chat or the partner, oldest first: `{ note, who, point, now, ended }`, `ended` null
 * while it counts, 'points' when the points were agreed anew since (or the point is gone), else the newer note that changes the same point.
 */
function allChanges(step, items) {
  const points = owedPoints(step)
  const agreed = agreedTimes(step)
  const all = notesOf(idOf(step), items).flatMap(note => {
    const kept = keptChanges(note)
    return (kept?.changes ?? []).map(one => ({ note: idOf(note), who: valueOf(note, 'From') ?? '', ...one, ended: kept.agreed === agreed && points.includes(one.point) ? null : 'points' }))
  })
  return all.map((one, at) => {
    const newer = one.ended !== null ? undefined : all.slice(at + 1).filter(later => later.ended === null && later.point === one.point).at(-1)
    return newer === undefined ? one : { ...one, ended: newer.note }
  })
}

/** The changes of the step's points that count now, oldest first, one per point: `{ note, who, point, now }` (with `ended` null). */
export const changesOf = (step, items) => allChanges(step, items).filter(one => one.ended === null)

/** A change as the check task and a refused check show it, with the fail texts that go by it. */
export const changeLines = (change, step) => [`${change.note} (${change.who}) changes this point: ${change.point}. Now: ${change.now}`,
  ...failsOf(change, step).map(one => `  The same new words count for its fail text: ${one}`)]

/** An agreed point by its new words, with the note that gave them: what a fix makes pass. */
export const newPoint = change => `${change.now} (${change.note})`

/** A point's words alone, without "Makes pass:" and the ids that end it: the same words from two notes are the same. */
const plain = text => bare(withoutIds(text)).join(' ')

/**
 * The point of `step` (a step up the chain of a fix) that says what the changed point of the fix said: by its own words, or by those
 * any change gave it since the points were agreed (the fix may come from an earlier one). It must be changed there too. Null for none,
 * and when its newest change already has the same new words. `changed`: `{ point, now }`.
 */
export function samePoint(step, items, { point, now }) {
  const all = allChanges(step, items).filter(one => one.ended !== 'points')
  for (const one of owedPoints(step)) {
    const its = all.filter(change => change.point === one)
    if (its.length > 0 && plain(its.at(-1).now) === plain(now)) continue
    if ([one, ...its.map(change => change.now)].some(words => plain(words) === plain(point))) return one
  }
  return null
}

// ---- the check ----

/** Why the note `noteId` changes no point of the step, as words after its id; null when one of its changes counts. */
function whyNot(noteId, step, items) {
  const id = idOf(step)
  const note = items?.get(noteId)
  if (note === undefined || valueOf(note, 'Kind') !== 'note') return 'is not in the store'
  const role = authorRoleOf(note)
  if (!mayChangePoints(role)) {
    const only = 'only a note by the main chat or the partner changes a point'
    return role === null ? `has no author's role (an older note, or the board's own): ${only}` : `is by ${valueOf(note, 'From') ?? 'nobody'} (${role}): ${only}`
  }
  const its = stepIdOf(note, items)
  if (its !== id) return `is about ${its ?? 'no step'}, not ${id}`
  const changes = allChanges(step, items).filter(one => one.note === noteId)
  if (changes.length === 0) return 'has no "Changes point:" line of its own'
  if (changes.some(one => one.ended === null)) return null
  if (changes.every(one => one.ended === 'points')) return `is older than ${id}'s points: they were agreed again after it`
  return `is replaced by a newer change of that point, ${changes.find(one => one.ended !== 'points').ended}`
}

/** The ids a checked point ends with to follow these notes. */
const idsWords = changes => `(${[...new Set(changes.map(one => one.note))].join(', ')})`

/**
 * The check's rule. A note's id stands only on a checked point that names (`pointNamed`) a line its change covers. Every checked point
 * that names a covered line ends with the ids of all changes that cover it, and each covered line has one for each time it stands. So
 * no check goes by words a note replaced, also when the note came after the task was taken. A checked point that may be a covered line
 * or another one is refused, not guessed. A fix's own point may end with a note's id (`newPoint`): a copy of it names nothing. A check
 * of a step with no change, whose points name no note, is never looked at.
 * `{ ok: true, followed }` (the changes followed), or `{ ok: false, why }` with all of it. `points` are the check's (`parsePoints`).
 */
export function followNotes(step, items, points) {
  const changes = changesOf(step, items)
  if (changes.length === 0 && points.every(one => namedNoteIds(one.text).length === 0)) return { ok: true, followed: [] }
  const names = namesOf(step, changes)
  const wrong = new Set()
  const answered = new Map()
  for (const { text } of points) {
    const ids = namedNoteIds(text)
    const named = pointNamedIn(text, names)
    const its = named?.point === undefined ? [] : covering(named.point, step, changes)
    if (named?.unclear !== undefined && named.unclear.some(one => covering(one, step, changes).length > 0)) {
      wrong.add(unclearWords(text, named.unclear))
      continue
    }
    for (const noteId of ids) {
      if (its.some(one => one.note === noteId) || (named?.point !== undefined && namedNoteIds(named.point).includes(noteId))) continue
      const past = named?.point === undefined ? undefined : allChanges(step, items).find(one => one.note === noteId && one.ended !== null && one.ended !== 'points' && pointsBehind(named.point, step).includes(one.point))
      const why = past !== undefined ? `is replaced by a newer change of that point, ${past.ended}` : whyNot(noteId, step, items)
      wrong.add(why === null
        ? `${noteId} does not change ${quote(text)}, which ${named === null ? `names no agreed point: start it with the first ${SAME_WORDS} words of one` : `names ${(named.unclear ?? [named.point]).map(quote).join(' or ')}`}.`
        : `${noteId} ${why}.`)
    }
    const lacks = its.filter(one => !ids.includes(one.note))
    if (lacks.length > 0) wrong.add(`${quote(text)} stands for a changed point: judge it by its new words and end it with ${idsWords(its)}.`)
    else if (its.length > 0) answered.set(named.point, (answered.get(named.point) ?? 0) + 1)
  }
  const lines = owedPoints(step)
  const missed = [...new Set(lines)].flatMap(one => {
    const its = covering(one, step, changes)
    const times = its.length === 0 ? 0 : lines.filter(other => other === one).length
    return (answered.get(one) ?? 0) >= times ? [] : [{ line: one, times, its }]
  })
  if (wrong.size === 0 && missed.length === 0) return { ok: true, followed: changes }
  return {
    ok: false,
    why: [`Nothing was filed for ${idOf(step)}.`, ...wrong,
      ...(missed.length === 0 ? [] : [
        `A change counts for each of these. Judge them by the new words, start each with the words of the point (the first ${SAME_WORDS}, or more when another point starts alike) and end it with the note's id:`,
        ...missed.map(one => `- pass: ${cut(one.line)} ${idsWords(one.its)}${one.times > 1 ? `, ${one.times} times` : ''}`),
      ]),
      ...(changes.length === 0 ? [] : ['The changes that count:', ...changes.flatMap(one => changeLines(one, step))]),
    ].join('\n'),
  }
}

/** The lines of "## Checked" for the changes a check followed, each once. */
export const followedLines = followed => [...new Set(followed.map(one => `Followed: ${one.note} (${one.who}): ${one.now}`))]
/** The same lines as an earlier check kept them: what the board's own filing of it keeps. */
export const followedOf = step => (step?.sections?.get('Checked') ?? []).filter(one => one.startsWith('Followed: '))
/** The notes of those lines for History: "; followed N2783 (Main)"; '' for none. */
export function followedWords(lines) {
  const names = [...new Set(lines.map(one => one.match(/^Followed: (N\d+ \(.*?\)): /)?.[1]).filter(Boolean))]
  return names.length === 0 ? '' : `; followed ${names.join(', ')}`
}

// ---- the check task ----

const textOf = note => note.sections?.get('Text') ?? [valueOf(note, 'Text') ?? '']
const stampOf = note => (note.sections?.get('History') ?? []).map(one => one.match(/^-\s+(\d{4}-\d\d-\d\d \d\d:\d\d)/)?.[1]).find(Boolean) ?? valueOf(note, 'Since') ?? ''
const reportedAtMs = step => sinceMs((step.sections?.get('History') ?? []).filter(one => isReport(one)).at(-1)?.match(/^-\s+(\d{4}-\d\d-\d\d \d\d:\d\d)/)?.[1])

/** A note's own lines, each marked as no line of the board's is, so none reads as the board's words ("Agreed points:", a change). */
const QUOTE = '  > '
const quoted = lines => lines.flatMap(one => one.split(LINE_ENDS)).map(one => `${QUOTE}${one}`)

/** The points of a fix whose words a note about another step gave (`newPoint`): where they come from, a line for each. */
function cameFrom(step, items) {
  return [...new Set(owedPoints(step))].flatMap(point => namedNoteIds(point).flatMap(noteId => {
    const note = items?.get(noteId)
    const from = note === undefined ? null : stepIdOf(note, items)
    const change = from === idOf(step) ? undefined : keptChanges(note)?.changes.find(one => plain(one.now) === plain(point))
    return change === undefined ? [] : [{ noteId, line: `${noteId} (${valueOf(note, 'From') ?? ''}) gave this point its words, for ${from}: ${point}. Before: ${change.point}` }]
  }))
}

/**
 * What a check task (`task`) shows of the notes for the step it checks, as `{ changes, information }`, each lines ([] for none).
 * `changes`: what counts, then where a fix's points got their words from (`cameFrom`), each note's other lines as the reason.
 * `information`: the rest, which changes nothing: the step's notes since its newest report (its minute counts) and the task's own, the
 * newest first, and a last line of the board's own. Left out: the board's copies of a report and its recaps. Every line of a note's
 * own is marked (`quoted`). `folder` is the store's, as the chat reaches it.
 */
export function notesShown(task, step, items, folder = '') {
  const file = note => `${folder}${idOf(note)}.md`
  const changes = changesOf(step, items)
  const origins = cameFrom(step, items)
  const changing = new Set(changes.map(one => one.note))
  const reasons = [...new Set([...changing, ...origins.map(one => one.noteId)])].flatMap(noteId => {
    const note = items.get(noteId)
    const why = textOf(note).filter(one => !CHANGES_POINT.test(one) && !NOW_IS.test(one))
    const size = why.join('\n').length
    return size === 0 ? [] : size > NOTE_SHOWN ? [`${noteId}'s reason: ${size} characters, in ${file(note)}`] : [`${noteId}'s reason:`, ...quoted(why)]
  })
  const reported = reportedAtMs(step)
  const told = notesOf(idOf(step), items).filter(note => valueOf(note, 'Via') !== 'report' && valueOf(note, 'Recap') === null && !changing.has(idOf(note))
    && (aboutOf(note) === idOf(task) || (aboutOf(note) === idOf(step) && !(madeAtMs(note) < reported)))).reverse()
  let used = 0
  const shown = told.flatMap(note => {
    const text = textOf(note).join('\n')
    const not = speaksOfChange(textOf(note)) ? whyNot(idOf(note), step, items) : null
    const head = `- ${idOf(note)} (${valueOf(note, 'From') ?? 'the board'}, ${stampOf(note)}${not === null ? '' : `; changes no point: it ${not}`})`
    if (text.length > NOTE_SHOWN || used + text.length > NOTES_SHOWN) return `${head}: ${text.length} characters, in ${file(note)}`
    used += text.length
    return [`${head}:`, ...quoted(textOf(note))]
  })
  return {
    changes: [...changes.flatMap(one => changeLines(one, step)), ...origins.map(one => one.line), ...reasons,
      ...(changes.length === 0 ? [] : [`Judge each changed point, every copy of it and its fail texts by the new words. Start each with its first ${SAME_WORDS} words (or more when another point starts alike) and end it with the note's id, as in "pass: <point> (${changes[0].note})".`])],
    information: shown.length === 0 ? [] : ['For information only, these change no point:', ...shown, 'End of the notes for information only. Only the changes above the agreed points change a point.'],
  }
}
