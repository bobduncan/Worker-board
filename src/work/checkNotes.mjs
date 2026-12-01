// B1682 (B1577's check B1673, 2026-12-01 08:21): the notes meant for a step's checker. Main had filed chat 1's word that 37% was fine
// where a point said 60%, 23 minutes before the check was taken; the checker's `work next` showed no note, it failed the 60%, and the
// board made a fix nobody needed (B1678). This file holds the one rule for such notes, for the note itself, the check task, the check,
// the fix it makes and the next check of the step alike.
//
// The rule (chat 1): only a note by the main chat or the partner changes a point, and it names that point. Who wrote it is the role the
// board kept when the note was filed (its first History line, `notedWords`), never a name in its text: a word the main chat passes on
// is the main chat's note, and a worker's note that says "Main" is a worker's. Every other note is for information only. A note without
// a role (filed before this rule, or by the board itself) is one of those. The role stands in History, not in a key of the head, so an
// older board still reads the note. The note's text can't write it, nor a `## Changes`: the board puts a space before a line of the
// text that would start a section (api.mjs `makeNote`).
//
// How a note changes a point: two lines, "Changes point: <its first words>" and "Now: <what counts instead>", as often as it changes
// points; its other lines are the reason. The board ties each to one agreed point when the note is filed and keeps that in the note's
// `## Changes`: how often the points had been agreed ("refined is ready" in the step's History), then each point whole and its new
// words. Nothing reads the lines again. A change counts until the points are agreed anew (a count, as both stand to the minute), or
// until a newer note changes the same point. A check says it followed a change by ending that point with the note's id, as it names
// an ask: "pass: <point> (N2783)".
//
// What failing would look like: a check task with a note of the main chat or the partner that says "Changes point:" and stands under
// "For information only" with no reason; a step closed or failed whose newest check names no note though its `## Changes` still counts;
// a fix whose "Makes pass" line has the words a note had replaced; or a checker refused again and again over the same note.
//
// PURE: it reads the items' own fields only. It never imports resultCheck.mjs or qaTask.mjs, which read it.

import { madeAtMs, owedPoints, sinceMs, valueOf } from './item.mjs'
import { isReport, wordsOf } from './reportLines.mjs'

/** The roles whose note can change a point of a step. */
const MAY_CHANGE = ['main', 'advisor']
export const mayChangePoints = role => MAY_CHANGE.includes(role)
/** The first History line's words of a note a chat files: the author's role in the list at that moment (main, advisor, worker ...). */
export const notedWords = role => `noted (role: ${role})`
/** The role kept in a note when it was filed (`notedWords`); null for a note without one. */
export const authorRoleOf = note => String((note?.sections?.get('History') ?? [])[0] ?? '').match(/: noted \(role: ([a-z]+)\)$/)?.[1] ?? null
/** The section of a note with the changes the board tied to agreed points when it was filed (`changesSection`). */
export const NOTE_CHANGES = 'Changes'
/** A note is shown whole up to this many characters, and all notes for information together up to the second; any other is named by its file. */
export const NOTE_SHOWN = 2000
export const NOTES_SHOWN = 6000
/** How many of a point's first words a checked point must start with to be that point (a shorter point: all of them). */
const SAME_WORDS = 5
const POINT_LISTED = 120

const CHANGES_POINT = /^\s*(?:[-*]\s+)?Changes point:\s*(.*)$/i
const NOW_IS = /^\s*(?:[-*]\s+)?Now:\s*(.*)$/i
const MAKES_PASS = /^Makes pass:\s*/i
const numberOf = id => Number(String(id).slice(1))
const idOf = item => valueOf(item, 'Id')
const oneLine = text => String(text ?? '').replace(/\s+/g, ' ').trim()
const cut = (text, max) => (text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`)
/** The words of a text, for comparing: letters and digits only, so quotes, code marks and punctuation never count. */
const tokensOf = text => String(text ?? '').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []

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

/** A point with words added (the person's answer): before the brackets that end it when they name a note, so that id stays the last. */
export function withWords(text, words) {
  if (namedNoteIds(text).length === 0) return `${text} ${words}`
  const at = text.lastIndexOf('(')
  return `${text.slice(0, at).trimEnd()} ${words} ${text.slice(at).trim()}`
}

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
    if (open !== null) problems.push(`"Changes point: ${cut(open, POINT_LISTED)}" has no "Now:" line after it.`)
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
      const words = oneLine(now[1])
      if (words === '') problems.push(`"Changes point: ${cut(open, POINT_LISTED)}" has an empty "Now:" line.`)
      else changes.push({ point: open, now: words })
      open = null
    } else if (now !== null) extra.push(`"Now: ${cut(oneLine(now[1]), POINT_LISTED)}" has no "Changes point:" line of its own before it.`)
  }
  unfinished()
  // A "Now:" alone is no change: ordinary words, unless the note changes points.
  if (changes.length > 0 || problems.length > 0) problems.push(...extra)
  return { changes, problems }
}

/** Whether the words speak of a change anywhere, also inside a line, where it is none (`readChanges`). */
export const speaksOfChange = lines => lines.some(one => /\bchanges point:/i.test(one))

/**
 * The agreed points (`points`) that start with `words`, in any case and punctuation; one cut with "…" may end inside a word. A fix's
 * "Makes pass:" may be left out when no point starts with the words as they stand. Of several, one that is those words whole.
 */
export function pointsFor(words, points) {
  const given = tokensOf(words)
  if (given.length === 0) return []
  const isCut = /(?:…|\.\.\.)\W*$/.test(words)
  const fits = text => {
    const all = tokensOf(text)
    return given.every((one, place) => all[place] === one || (isCut && place === given.length - 1 && all[place]?.startsWith(one) === true))
  }
  const asIs = points.filter(one => fits(one))
  const found = asIs.length > 0 ? asIs : points.filter(one => fits(one.replace(MAKES_PASS, '')))
  if (found.length < 2) return found
  const wholes = [one => oneLine(one) === oneLine(words), one => tokensOf(one.replace(MAKES_PASS, '')).join(' ') === given.join(' ') || tokensOf(one).join(' ') === given.join(' ')]
  for (const isWhole of wholes) {
    const whole = found.filter(isWhole)
    if (whole.length === 1) return whole
  }
  return found
}

/** How often the step's points were agreed: its "refined is ready" lines (0: they came with the step, as a fix's do). */
export const agreedTimes = step => (step?.sections?.get('History') ?? []).filter(one => /^refined is ready(?:$| \()/.test(wordsOf(one))).length

/**
 * A change note by the main chat or the partner, tied to the step it is for: `{ ok: true, section, count }`, `section` the lines of its
 * `## Changes`, or `{ ok: false, why }` with every fault and the step's points. `read` is `readChanges`'s.
 */
export function changesSection(step, read) {
  const points = owedPoints(step)
  const problems = [...read.problems]
  const tied = []
  for (const { point, now } of read.changes) {
    const found = pointsFor(point, points)
    if (found.length !== 1) problems.push(`"${cut(point, POINT_LISTED)}" ${found.length === 0 ? 'is the start of no agreed point' : `is the start of ${found.length} agreed points: give more of its words`}.`)
    else if (tied.some(one => one.point === found[0])) problems.push(`"${cut(point, POINT_LISTED)}" is changed twice: give it one "Now:" line.`)
    else tied.push({ point: found[0], now })
  }
  if (problems.length > 0) {
    return {
      ok: false,
      why: [`Nothing was filed. Change a point of ${idOf(step)} with two lines of their own: "Changes point: <its first words>", then "Now: <what counts instead>".`,
        ...problems, points.length === 0 ? `${idOf(step)} has no agreed points.` : `${idOf(step)}'s agreed points:`, ...points.map(one => `- ${cut(one, POINT_LISTED)}`)].join('\n'),
    }
  }
  return { ok: true, count: tied.length, section: [`Agreed: ${agreedTimes(step)}`, ...tied.flatMap(one => [`Point: ${one.point}`, `Now: ${one.now}`])] }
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

/** What a note's `## Changes` holds: `{ agreed, changes: [{ point, now }] }`; null for a note with none. */
function keptChanges(note) {
  const lines = note.sections?.get(NOTE_CHANGES)
  if (lines === undefined) return null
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
  const all = notesOf(idOf(step), items).filter(note => mayChangePoints(authorRoleOf(note))).flatMap(note => {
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

/** A change as the check task and a refused check show it. */
export const changeWords = one => `${one.note} (${one.who}) changes this point: ${one.point}. Now: ${one.now}`

/** An agreed point by its new words, with the note that gave them: what a fix makes pass. */
export const newPoint = change => `${change.now} (${change.note})`

// ---- which point a checked point is ----

/** How many first words two texts share, from the first one on. */
function sharedStart(a, b) {
  let count = 0
  while (count < a.length && count < b.length && a[count] === b[count]) count += 1
  return count
}

/**
 * Which of `changes` a checked point (`text`) is for: the one whose point, or whose new words, it starts with (SAME_WORDS words, all of
 * a shorter one; a fix's "Makes pass:" at will), the longest start first; null for none, or when two fit it alike.
 */
function changeAt(text, changes) {
  const said = [tokensOf(text), tokensOf(String(text).replace(MAKES_PASS, ''))]
  const fits = changes.map(change => {
    const tries = [[said[0], tokensOf(change.point), 0], [said[1], tokensOf(change.point.replace(MAKES_PASS, '')), 0.5], [said[1], tokensOf(change.now), 0.5]]
    const scores = tries.map(([mine, its, less]) => {
      const shared = sharedStart(mine, its)
      // Of two points that start alike, the one that is whole in it: a point may be the start of another.
      return its.length === 0 || shared < Math.min(SAME_WORDS, its.length) ? 0 : shared - less + (shared === its.length ? 0.25 : 0)
    })
    return { change, score: Math.max(...scores) }
  }).filter(one => one.score > 0).sort((a, b) => b.score - a.score)
  return fits.length === 0 || fits[1]?.score === fits[0].score ? null : fits[0].change
}

/** The change a checked point says it follows: of those its notes make (`namedNoteIds`), the one it is for; null for none. */
export function followedBy(text, changes) {
  const ids = namedNoteIds(text)
  return ids.length === 0 ? null : changeAt(text, changes.filter(one => ids.includes(one.note)))
}

// ---- the check ----

/** Why the note `noteId` changes no point of the step: its first reason, as words after its id. */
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
  if (changes.every(one => one.ended === 'points')) return `is older than ${id}'s points: they were agreed again after it`
  const newer = changes.find(one => one.ended !== null && one.ended !== 'points')
  return newer === undefined ? null : `is replaced by a newer change of that point, ${newer.ended}`
}

/**
 * The check's rule: each note a point names must change that very point and still count, and each change that counts must be named by
 * its point, so no check goes by words a note replaced, also when the note came after the task was taken. `{ ok: true, followed }`
 * (the changes followed), or `{ ok: false, why }` with all of it. `points` are the check's (`parsePoints`). A fix's own point may
 * end with a note's id (`newPoint`): a checker that copies it names nothing.
 */
export function followNotes(step, items, points) {
  const id = idOf(step)
  const counting = changesOf(step, items)
  const own = new Set(owedPoints(step).flatMap(namedNoteIds))
  const followed = new Set()
  const wrong = new Set()
  for (const { text } of points) {
    for (const noteId of namedNoteIds(text)) {
      const its = counting.filter(one => one.note === noteId)
      const change = changeAt(text, its)
      // The very point a newer note changed again: this note may still change another one.
      const past = change === null ? changeAt(text, allChanges(step, items).filter(one => one.note === noteId && one.ended !== null)) : null
      if (change !== null) followed.add(change)
      else if (own.has(noteId)) continue
      else if (past !== null && past.ended !== 'points') wrong.add(`${noteId} is replaced by a newer change of that point, ${past.ended}.`)
      else if (its.length === 0) wrong.add(`${noteId} ${whyNot(noteId, step, items)}.`)
      else wrong.add(`${noteId} does not change "${cut(text, POINT_LISTED)}": a point that follows it starts with the first ${SAME_WORDS} words of the point it changes: ${its.map(one => `"${cut(one.point, POINT_LISTED)}"`).join(' or ')}.`)
    }
  }
  const missed = counting.filter(one => !followed.has(one))
  if (wrong.size === 0 && missed.length === 0) return { ok: true, followed: counting }
  return {
    ok: false,
    why: [`Nothing was filed for ${id}.`,
      ...(wrong.size === 0 ? [] : ['A point names a note it can\'t go by. Judge it by its agreed words, or by the change that counts:', ...wrong]),
      ...(missed.length === 0 ? [] : [`${missed.length === 1 ? 'A change counts' : 'Changes count'} that no point names. Judge each such point by its new words, start it with the first ${SAME_WORDS} words of the point and end it with the note's id, as in "pass: ${cut(missed[0].point, POINT_LISTED)} (${missed[0].note})":`, ...missed.map(changeWords)]),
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

/**
 * What a check task (`task`) shows of the notes for the step it checks: first the changes that count, with the note's other lines as
 * the reason, then the rest for information only: the step's notes since its newest report (its minute counts) and the task's own,
 * newest first. Left out: the board's copies of a report and its recaps. [] for none. `folder` is the store's, as the chat reaches it.
 */
export function noteLines(task, step, items, folder = '') {
  const file = note => `${folder}${idOf(note)}.md`
  const changes = changesOf(step, items)
  const changing = new Set(changes.map(one => one.note))
  const reasons = [...changing].flatMap(noteId => {
    const note = items.get(noteId)
    const why = textOf(note).filter(one => !CHANGES_POINT.test(one) && !NOW_IS.test(one)).join('\n')
    return why === '' ? [] : [`${noteId}'s reason: ${why.length <= NOTE_SHOWN ? why : `${why.length} characters, in ${file(note)}`}`]
  })
  const reported = reportedAtMs(step)
  const told = notesOf(idOf(step), items).filter(note => valueOf(note, 'Via') !== 'report' && valueOf(note, 'Recap') === null && !changing.has(idOf(note))
    && (aboutOf(note) === idOf(task) || (aboutOf(note) === idOf(step) && !(madeAtMs(note) < reported)))).reverse()
  let used = 0
  const shown = told.map(note => {
    const text = textOf(note).join('\n')
    const not = speaksOfChange(textOf(note)) ? whyNot(idOf(note), step, items) : null
    const head = `- ${idOf(note)} (${valueOf(note, 'From') ?? 'the board'}, ${stampOf(note)}${not === null ? '' : `; changes no point: it ${not}`})`
    if (text.length > NOTE_SHOWN || used + text.length > NOTES_SHOWN) return `${head}: ${text.length} characters, in ${file(note)}`
    used += text.length
    return `${head}: ${text}`
  })
  return [
    ...(changes.length === 0 ? [] : [...changes.map(changeWords), ...reasons,
      `Judge each changed point by its new words. Start it with the first ${SAME_WORDS} words of the point and end it with the note's id, as in "pass: <point> (${changes[0].note})".`]),
    ...(shown.length === 0 ? [] : ['For information only, these change no point:', ...shown]),
  ]
}
