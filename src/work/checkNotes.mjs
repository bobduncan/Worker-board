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
// WHICH POINTS a text can name is one function's answer (`pointNamed`), for the note, the check, the fix and the next check: it compares
// the text with ALL the step's points, so a text is never taken for one point while it names another as well or better. A copy of a
// whole point can always name that point: the way out of every refusal rests on it.
//
// WHICH LINES a change covers (`linesOf`): the point, all its copies and, in a fix as the board made it, the fail texts that stand with
// it (`pairsOf`, which reads what `fixLines` writes). Such a fail text only says what was wrong, so it is never changed itself. In a
// fix that was refined, as in any other step, each line is a point of its own.
//
// THE CHECK: the id says which change, and the words only have to fit it. A checked point is judged by the new words and ends with the
// note's id, as it names an ask: "pass: <point> (N2783)". The checked points with ids must share out over the covered lines: each
// covered line has one of its own that can name it and has its change's id (`followNotes`). Nobody says which belongs to which.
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
const quote = (text, max = POINT_LISTED) => `"${cut(text, max)}"`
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
export const fixLines = (pairs, tried = [], target = null) => [...(tried.length === 0 ? [] : [`${ANOTHER_WAY} (tried: ${tried.join(', ')})`]),
  ...(target === null ? [] : [targetAsk(target)]),
  ...pairs.flatMap(({ fail, makes }) => [fail, ...(makes === null ? [] : [`Makes pass: ${makes}`])])].map(one => `- ${one}`)

/** How the line a fix of a scored Standard carries starts (first-check-pass, B1664/B1765: a look merged under its target). */
export const TARGET_ASK = 'Under the target, ask before merging'
/** That line: the rule stands in roles/worker.md (the self-check); the line names the target. */
export const targetAsk = target => `${TARGET_ASK}: a middle score under ${target}, within the judges' spread of it, or a judge's veto goes to the person as a look ask ("keep it at N, or try again?") before any merge or report (roles/worker.md, the self-check)`
/**
 * The pairs of a fix as the board made it, `[{ fail, makes }]`, both whole lines: by their order alone, as a fail text may start with
 * "Makes pass:" too (the checker failed that line; B1678). Null when the fix was refined since (a chat wrote its lines), when the
 * lines are no such pairs throughout (an older form, a point with nothing to make pass, a file edited by hand), and for no fix:
 * every line is then a point of its own.
 */
export function pairsOf(step) {
  if (valueOf(step, 'Fix of') === null || agreedTimes(step) > 0) return null
  const all = agreedPoints(step)
  const another = all[0]?.startsWith(`${ANOTHER_WAY} (tried: `) ? 1 : 0
  const lines = all.slice(another + (all[another]?.startsWith(`${TARGET_ASK}: `) ? 1 : 0))
  if (lines.length === 0 || lines.length % 2 !== 0 || lines.some((one, place) => place % 2 === 1 && !MAKES_PASS.test(one))) return null
  return lines.flatMap((fail, place) => (place % 2 === 0 ? [{ fail, makes: lines[place + 1] }] : []))
}

/** How often the step's points were agreed: its "refined is ready" lines (0: they came with the step, as a fix's do). */
export const agreedTimes = step => (step?.sections?.get('History') ?? []).filter(one => /^refined is ready(?:$| \()/.test(wordsOf(one))).length

/**
 * Every line of the step's "What we build", in order: `{ text, stands, change }`. `stands` is the point a line stands for: in a pair
 * (`pairsOf`) the pair's point, for its fail text too; else itself. So each place has one point, also when the same fail text stands
 * with two. `change` is the change that covers it (of `changes`, those that count), or null.
 */
export function placesOf(step, changes) {
  const pairs = pairsOf(step)
  const all = agreedPoints(step)
  // The "another way" line stands before the pairs, for itself.
  const stands = pairs === null ? all : [...all.slice(0, all.length - pairs.length * 2), ...pairs.flatMap(one => [one.makes, one.makes])]
  return all.map((text, at) => ({ text, stands: stands[at], change: changes.find(one => one.point === stands[at]) ?? null }))
}

/** The places a check of the step goes by: all but the "Not in it" lines. */
function linesOf(step, changes) {
  const owed = new Set(owedPoints(step))
  return placesOf(step, changes).filter(one => owed.has(one.text))
}

const unique = all => [...new Set(all)]
/** The fail texts that stand with the point of a change, each once ([] but in a fix as the board made it). */
const failsOf = (change, step) => unique(linesOf(step, [change]).filter(one => one.change !== null && one.text !== change.point).map(one => one.text))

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
/** A text as it stands, then without each bracket of ids that ends it, one after the other. */
function idStages(text) {
  const stages = [oneLine(text)]
  while (namedIds(stages.at(-1)).length > 0) stages.push(withoutIds(stages.at(-1)))
  return stages
}

const SAID = ' (the person said: '
/** A point with the person's answer: before the ids that end it when they name a note, so a note's id stays the last. */
export function withAnswer(text, spoken) {
  const answer = `${SAID}${spoken})`
  return namedNoteIds(text).length === 0 ? `${text}${answer}` : `${withoutIds(text)}${answer} ${text.slice(text.lastIndexOf('(')).trim()}`
}

// ---- which point a text names ----

/**
 * The agreed points a text can name, for everything here: `{ point }`, `{ unclear: [points] }` when it names more than one alike, or
 * null. `changes` are the step's changes that count. Every different point of the step is compared ("Not in it" lines left out), and
 * the new words of a changed point are another name for it. Only words count (letters and digits, in any case), without the ids that
 * end the text or the point. "Makes pass:" may be left out; a text that has it names only a line that has it, where there is one. The
 * person's answer in a line the board filed again (`withAnswer`) is left out, but not beside a point that holds an answer itself.
 *
 * A text names a point when both start with the same SAME_WORDS words, when it starts with the whole of a shorter point, or when it is
 * the point's first words (one cut with "…" may end inside a word). New words of under SAME_WORDS words must be the whole text. The
 * longest shared start wins. When several share as much, those that are the text whole are left: as it stands (with or without the ids
 * that end it), else by its words. A copy of a whole point, with any ids after it, can so always name that point.
 */
export const pointNamed = (text, step, changes) => pointNamedIn(text, namesOf(step, changes))

const bare = words => tokensOf(words.replace(MAKES_PASS, ''))
/**
 * Every name of a step's points (`pointNamed`), with its words (`its`): made once for all the points of a check. One that ends with
 * ids has its words with them too: a result may follow them in a checked point.
 */
const namesOf = (step, changes) => [
  ...unique(owedPoints(step)).map(point => ({ point, name: point, isNew: false })),
  ...changes.map(one => ({ point: one.point, name: MAKES_PASS.test(one.point) ? `Makes pass: ${one.now}` : one.now, isNew: true })),
].flatMap(one => idStages(one.name).map(words => ({ ...one, its: bare(words), hasAnswer: one.name.includes(SAID) })))

function pointNamedIn(text, names) {
  const read = given => ({ given, said: bare(given), isCut: /(?:…|\.\.\.)\W*$/.test(given) })
  const stages = idStages(text)
  const whole = read(stages.at(-1))
  const asked = read(idStages(stages.at(-1).split(SAID)[0]).at(-1))
  const isMakes = MAKES_PASS.test(whole.given) && names.some(one => MAKES_PASS.test(one.name))
  const fits = names.filter(one => !isMakes || MAKES_PASS.test(one.name)).map(one => {
    const { its } = one
    const { given, said, isCut } = one.hasAnswer ? whole : asked
    let shared = 0
    while (shared < said.length && said[shared] === its[shared]) shared += 1
    if (isCut && shared === said.length - 1 && its[shared]?.startsWith(said[shared])) shared += 1
    const isAsIs = stages.includes(oneLine(one.name)) || oneLine(one.name) === given
    const isWhole = said.length > 0 && shared === said.length && shared === its.length
    const isStart = !one.isNew && shared > 0 && (shared === its.length || shared === said.length)
    return { ...one, shared, isAsIs, isWhole, isKind: MAKES_PASS.test(one.name) === MAKES_PASS.test(given), isNamed: isAsIs || isWhole || isStart || shared >= SAME_WORDS }
  }).filter(one => one.isNamed)
  const most = Math.max(...fits.map(one => one.shared))
  const best = fits.filter(one => one.shared === most)
  const wholes = [one => one.isAsIs, one => one.isWhole && one.isKind, one => one.isWhole]
  const found = unique(best.map(one => one.point)).length < 2 ? best : wholes.map(is => best.filter(is)).find(one => one.length > 0) ?? best
  const points = unique(found.map(one => one.point))
  return points.length === 0 ? null : points.length === 1 ? { point: points[0] } : { unclear: points }
}

/** The points of `pointNamed`'s answer, as a list. */
const allNamed = named => (named === null ? [] : named.unclear ?? [named.point])

/** Points quoted so far that each differs from the others, at least POINT_LISTED characters of a longer one. */
function quotes(points) {
  const apart = points.map(one => Math.max(0, ...points.filter(other => other !== one).map(other => {
    let same = 0
    while (same < one.length && one[same] === other[same]) same += 1
    return same
  })))
  return points.map((one, at) => quote(one, Math.max(POINT_LISTED, apart[at] + 40)))
}

/** How a text that names several points alike is made clear. */
const unclearWords = (text, points) => `${quote(text)} may be any of these ${points.length} points: ${quotes(points).join(', ')}. Write more of its words, or all of them${points.some(one => MAKES_PASS.test(one)) ? ', with "Makes pass:" before them if the point has it' : ''}.`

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
 * and the step's points. `asked` is `readChanges`'s.
 */
export function changesSection(step, items, asked) {
  const points = unique(owedPoints(step))
  const counting = changesOf(step, items)
  const lines = linesOf(step, counting)
  const problems = [...asked.problems]
  const tied = []
  for (const { point: words, now } of asked.changes) {
    // A point that is these words as they stand goes before one whose new words (or whose words without its ids) they are.
    const read = pointNamed(words, step, counting)
    const named = read?.unclear?.includes(oneLine(words)) === true ? { point: oneLine(words) } : read
    const behind = unique(lines.filter(one => one.text === named?.point).map(one => one.stands))
    if (named === null) problems.push(`${quote(words)} names no agreed point.`)
    else if (named.unclear !== undefined) problems.push(unclearWords(words, named.unclear))
    else if (!behind.includes(named.point)) problems.push(`${quote(words)} is a fail text: it only says what was wrong. Change the point it stands with: ${quotes(behind).join(', ')}.`)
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
  const covered = new Set(linesOf(step, changes).filter(one => one.change !== null).map(one => one.text))
  return unique(owedPoints(step)).filter(one => !covered.has(one) && changes.some(change => {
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

/**
 * The places (`places`) that get no line of their own when as many as can be get one that `fits(line, place)`, each line for one place
 * (plain matching: a line already given is given again when its place can have another). The same answer for the same check, always.
 */
function unshared(places, lines, fits) {
  const given = new Map()
  const give = (place, seen) => lines.some(line => {
    if (seen.has(line) || !fits(line, place)) return false
    seen.add(line)
    if (given.has(line) && !give(given.get(line), seen)) return false
    given.set(line, place)
    return true
  })
  return places.filter(place => !give(place, new Set()))
}

/**
 * A line the check takes for `place`: its shortest start, of at least SAME_WORDS words, that names only that point, else all of it
 * (never a text that was cut), with the id. A result may stand before the id, but not one that starts with the words another line
 * goes on with: the text is then that line's (B1405's fail text repeats its whole point). The line as it stands is always taken.
 */
function suggested(place, names) {
  const id = `(${place.change.note})`
  const words = place.text.split(' ')
  const starts = words.map((_, at) => words.slice(0, at + 1).join(' ')).slice(0, -1).filter(one => bare(one).length >= SAME_WORDS)
  return `${starts.find(one => pointNamedIn(`${one} ${id}`, names)?.point === place.text) ?? place.text} ${id}`
}

/**
 * The check's rule: the id says which change, and the words only have to fit it.
 * - A note's id stands only on a checked point that can name (`pointNamed`) a line its change covers (`linesOf`): when it can name
 *   several, one that fits is enough. A fix's own point may end with a note's id (`newPoint`): a copy of it names nothing.
 * - A checked point without such an id is refused when every line it can name is covered. When it can name a covered and an uncovered
 *   one, it counts as the uncovered one (a known limit: it may then judge the covered one by its old words, beside the line with the id).
 * - Each covered line, a copy too, has a checked point of its own that can name it and has its change's id (`unshared`: the code only
 *   looks whether the lines can be shared out so, over the whole check). More lines with an id are fine. A count per change was
 *   weaker: in B1577 a fail text split in two lines with the id would have stood for its point too, and the checker's real line on
 *   that point, which names no point, would have failed it by the old words.
 * So no check goes by words a note replaced, also when the note came after the task was taken. No matching can see a line that names
 * no point at all (the other known limit). A check of a step with no change, whose points name no note, is never looked at. A copy
 * of every whole line with the right ids always passes, and so does each line a refusal gives.
 * `{ ok: true, followed }` (the changes followed), or `{ ok: false, why }` with all of it. `points` are the check's (`parsePoints`).
 */
export function followNotes(step, items, points) {
  const changes = changesOf(step, items)
  if (changes.length === 0 && points.every(one => namedNoteIds(one.text).length === 0)) return { ok: true, followed: [] }
  const names = namesOf(step, changes)
  const places = linesOf(step, changes)
  // Each checked point quoted so far that it differs from the others, so the answer says which one it means.
  const shown = quotes(points.map(one => one.text))
  const wrong = new Set()
  const checked = points.map(({ text }, at) => {
    const named = allNamed(pointNamedIn(text, names))
    return { shown: shown[at], ids: namedNoteIds(text), named, can: places.filter(one => named.includes(one.text)) }
  })
  const fits = (line, place) => place.change !== null && line.ids.includes(place.change.note) && line.can.includes(place)
  for (const line of checked) {
    const { ids, named, can } = line
    for (const noteId of ids) {
      if (can.some(place => place.change?.note === noteId) || named.some(one => namedNoteIds(one).includes(noteId))) continue
      const past = allChanges(step, items).find(one => one.note === noteId && one.ended !== null && one.ended !== 'points' && can.some(place => place.stands === one.point))
      const why = past !== undefined ? `is replaced by a newer change of that point, ${past.ended}` : whyNot(noteId, step, items)
      wrong.add(why === null
        ? `${noteId} does not change ${line.shown}, which ${named.length === 0 ? `names no agreed point: start it with the first ${SAME_WORDS} words of one` : `names ${quotes(named).join(' or ')}`}.`
        : `${noteId} ${why}.`)
    }
    if (can.length > 0 && can.every(place => place.change !== null) && !can.some(place => fits(line, place))) {
      wrong.add(`${line.shown} stands for a changed point: judge it by its new words and end it with ${unique(can.map(place => `(${place.change.note})`)).join(' or ')}.`)
    }
  }
  const missed = unshared(places.filter(one => one.change !== null), checked, fits)
  if (wrong.size === 0 && missed.length === 0) return { ok: true, followed: changes }
  return {
    ok: false,
    why: [`Nothing was filed for ${idOf(step)}.`, ...wrong,
      ...(missed.length === 0 ? [] : [
        `A change counts for each of these, and each needs a line of its own. Judge them by the new words (pass, fail or ask) and add these lines; your result may stand between the words and the id (if such a line is refused, use it as it stands):`,
        ...missed.map(one => `- pass: ${suggested(one, names)}`),
      ]),
      ...(changes.length === 0 ? [] : ['The changes that count:', ...changes.flatMap(one => changeLines(one, step))]),
    ].join('\n'),
  }
}

/**
 * What a failed point of a check (`text`) makes pass in the fix, where changes count: a list of points without "Makes pass:", or null
 * when it goes as it would without them (resultCheck.mjs `parentPointsOf`). With ids: the new words of every change it follows, of the
 * lines it can name. Without one, in a fix as the board made it: the pairs it can stand for, when there are several only those whose
 * point no change covers (the check refuses a line without an id when all are covered).
 */
export function makesOfFailed(text, step, changes) {
  if (changes.length === 0) return null
  const named = allNamed(pointNamed(text, step, changes))
  const ids = namedNoteIds(text)
  const can = linesOf(step, changes).filter(one => named.includes(one.text))
  const words = one => (one.change === null ? one.stands.replace(MAKES_PASS, '') : newPoint(one.change))
  const followed = can.filter(one => one.change !== null && ids.includes(one.change.note))
  if (followed.length > 0) return unique(followed.map(words))
  if (pairsOf(step) === null || can.length === 0) return null
  const open = unique(can.map(one => one.stands)).length > 1 ? can.filter(one => one.change === null) : []
  return unique((open.length > 0 ? open : can).map(words))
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
  return unique(owedPoints(step)).flatMap(point => namedNoteIds(point).flatMap(noteId => {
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
