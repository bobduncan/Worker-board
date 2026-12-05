// B1682: made-up steps, changes and checks from a fixed seed, for the test of checkNotes.mjs (and for a longer run by hand): the words
// are few, so points, fail texts and new words often start alike or are the same. And the check's rule written out slowly, with a
// sharing that tries every way, to compare the code's answer with.

import { ANOTHER_WAY, changesOf, changesSection, fixLines, followNotes, namedNoteIds, pairsOf, pointNamed } from '../../src/work/checkNotes.mjs'
import { agreedPoints, owedPoints } from '../../src/work/item.mjs'

/** Numbers from 0 up to 1, the same ones for the same seed (mulberry32). */
export function seeded(seed) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6D2B79F5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const WORDS = ['lamp', 'gate', 'warm', 'light', 'never', 'white', 'iron', 'path']
const LONG = 'the very same long words that stand at the start of some points and go on far past the place where a quote in an answer of the board is cut'

export const noteOf = (id, section, about = 'B8', from = 'Keeper') => ({
  head: new Map([['Id', id], ['Kind', 'note'], ['From', from]]), problem: null,
  sections: new Map([['Text', ['x']], ['About', [about]], ['Changes', section], ['History', [`- 2026-10-27 09:01 ${from}: noted (role: main)`]]]),
})

/** A step with changes that count: `{ step, items, changes }`; `small` keeps it to a few lines. */
export function madeUpCase(random, { small = false } = {}) {
  const one = list => list[Math.floor(random() * list.length)]
  const is = chance => random() < chance
  const some = (least, most) => least + Math.floor(random() * (most - least + 1))
  const words = (least = 1, most = 8) => Array.from({ length: some(least, most) }, () => one(WORDS)).join(is(0.1) ? ', ' : ' ')
  const base = [words(5, 7), words(3, 6), ...(is(0.15) ? [LONG] : [])]
  const text = () => {
    let made = is(0.6) ? `${one(base)}${is(0.6) ? ` ${words(1, 4)}` : ''}` : words()
    if (is(0.15)) made += `: ${words(1, 3)}`
    if (is(0.08)) made += ` (Q${some(1, 3)})`
    if (is(0.08)) made += ` (the person said: ${one(['No', 'Rejected. too dark', 'no (really)', words(1, 4)])})`
    if (is(0.08)) made += ` (N${some(1, 3)})`
    if (is(0.04)) made += '…'
    return made
  }
  const kind = one(['step', 'step', 'pairs', 'pairs', 'pairs', 'refined', 'odd'])
  let lines
  if (kind === 'pairs') {
    const points = Array.from({ length: some(1, 3) }, text)
    const pairs = Array.from({ length: some(1, small ? 3 : 6) }, () => {
      const makes = one(points)
      return { fail: is(0.2) ? `Makes pass: ${makes}${is(0.6) ? `: ${words(1, 2)}` : ''}` : is(0.3) ? `${makes}: ${words(1, 2)}` : is(0.2) ? one(points) : text(), makes }
    })
    lines = fixLines(pairs, is(0.3) ? ['B5', 'B7'] : []).map(line => line.slice(2))
  } else {
    lines = Array.from({ length: some(1, small ? 5 : 10) }, () => `${kind !== 'step' && is(0.4) ? 'Makes pass: ' : ''}${text()}`)
    if (is(0.2)) lines.push(one(lines))
    if (is(0.2)) lines.push('Not in it: new paths')
  }
  const step = {
    head: new Map([['Id', 'B8'], ['Kind', 'step'], ['State', 'review'], ...(kind === 'step' ? [] : [['Fix of', 'B7']])]), problem: null,
    sections: new Map([['What we build', lines.map(line => `- ${line}`)], ['History', kind === 'refined' ? ['- 2026-10-27 09:00 Partner: refined is ready'] : []]]),
  }
  const items = new Map([['B8', step]])
  for (let id = 11; id < 11 + some(0, 3); id += 1) {
    const asked = Array.from({ length: some(1, 2) }, () => ({ point: one(owedPoints(step)), now: is(0.4) ? one(lines).replace(/^Makes pass: /, '') : is(0.3) ? `${one(base)} ${words(1, 2)}` : words(1, 7) }))
    for (const changes of [asked, asked.slice(0, 1)]) {
      const kept = changesSection(step, items, { changes, problems: [] })
      if (!kept.ok) continue
      items.set(`N${id}`, noteOf(`N${id}`, kept.section))
      break
    }
  }
  return { step, items, changes: changesOf(step, items) }
}

/** The places a check goes by, worked out here anew: `{ text, note }`, `note` of the change that covers the place, or null. */
export function slowPlaces({ step, changes }) {
  const lines = agreedPoints(step)
  const pairs = pairsOf(step)
  const from = pairs !== null && lines[0].startsWith(ANOTHER_WAY) ? 1 : 0
  return lines.map((text, at) => {
    const point = pairs === null || at < from ? text : (at - from) % 2 === 0 ? lines[at + 1] : text
    return { text, note: changes.find(one => one.point === point)?.note ?? null }
  }).filter(one => !/^Not in it\b/i.test(one.text))
}

/** The check's rule, slowly: whether `points` pass. */
export function slowPasses(made, points) {
  const places = slowPlaces(made)
  if (made.changes.length === 0 && points.every(one => namedNoteIds(one.text).length === 0)) return true
  const lines = points.map(({ text }) => {
    const is = pointNamed(text, made.step, made.changes)
    const named = is === null ? [] : is.unclear ?? [is.point]
    return { ids: namedNoteIds(text), named, can: places.filter(one => named.includes(one.text)) }
  })
  for (const { ids, named, can } of lines) {
    if (!ids.every(id => can.some(one => one.note === id) || named.some(one => namedNoteIds(one).includes(id)))) return false
    if (can.length > 0 && can.every(one => one.note !== null) && !can.some(one => ids.includes(one.note))) return false
  }
  const covered = places.filter(one => one.note !== null)
  const share = (at, left) => at === covered.length
    || left.some((line, place) => line.ids.includes(covered[at].note) && line.can.includes(covered[at]) && share(at + 1, left.filter((_, other) => other !== place)))
  return share(0, lines)
}

/** The whole lines of the step with the ids they need: a check that always passes. */
export const wholeLines = made => slowPlaces(made).map(({ text, note }) => ({ verdict: 'pass', text: note === null ? text : `${text} (${note})` }))

/** A check of the step, right in some lines and wrong in others: whole lines, starts, new words and other words, with and without ids. */
export function madeUpCheck(random, made, { small = false } = {}) {
  const one = list => list[Math.floor(random() * list.length)]
  const is = chance => random() < chance
  const notes = [...made.items.keys()].filter(id => id.startsWith('N'))
  const points = []
  const add = (text, note) => {
    let line = text
    if (is(0.25)) line = line.split(' ').slice(0, 1 + Math.floor(random() * 7)).join(' ')
    else if (is(0.15) && made.changes.length > 0) line = one(made.changes).now
    if (is(0.2)) line += `: ${one(WORDS)} of ${one(WORDS)}`
    const ids = [...(note !== null && is(0.85) ? [note] : []), ...(is(0.08) && notes.length > 0 ? [one(notes)] : []), ...(is(0.03) ? ['N99'] : [])]
    points.push({ verdict: is(0.7) ? 'pass' : 'fail', text: ids.length === 0 ? line : `${line} (${[...new Set(ids)].join(', ')})` })
  }
  for (const { text, note } of slowPlaces(made)) if (is(0.9)) add(text, note)
  if (is(0.3)) add(one(slowPlaces(made)).text, is(0.5) ? null : one([null, ...notes]))
  if (is(0.2)) points.push({ verdict: 'fail', text: 'something else is wrong' })
  return small ? points.slice(0, 7) : points
}

/**
 * The check as a checker that follows the refusal files it next: a note's id it calls wrong taken off, an id it asks for put on, and
 * every line it gives added just as it stands.
 */
export function followed(points, why) {
  let next = points.map(one => ({ ...one }))
  const idsOf = text => text.match(/\(([^()]*)\)\s*$/)?.[1].split(', ') ?? []
  const without = (text, id) => {
    const ids = idsOf(text).filter(one => one !== id)
    const start = text.slice(0, text.lastIndexOf('(')).trim()
    return ids.length === 0 ? start : `${start} (${ids.join(', ')})`
  }
  // A quote is the line whole, or its start with "…" when no line is the quote whole.
  const isQuoted = (text, quote) => (points.some(one => one.text === quote) ? text === quote : quote.endsWith('…') && text.startsWith(quote.slice(0, -1)))
  for (const line of why.split('\n')) {
    const wrong = line.match(/^(N\d+) does not change "(.*)", which names/)
    const never = line.match(/^(N\d+) (?:is|has) /)
    const asks = line.match(/^"(.*)" stands for a changed point: .* end it with \((N\d+)\)/)
    const given = line.match(/^- (pass): (.*)$/)
    if (wrong !== null) next = next.map(one => (namedNoteIds(one.text).includes(wrong[1]) && isQuoted(one.text, wrong[2]) ? { ...one, text: without(one.text, wrong[1]) } : one))
    else if (never !== null) next = next.map(one => (namedNoteIds(one.text).includes(never[1]) ? { ...one, text: without(one.text, never[1]) } : one))
    else if (asks !== null) next = next.map(one => (isQuoted(one.text, asks[1]) ? { ...one, text: `${one.text} (${asks[2]})` } : one))
    else if (given !== null && why.includes('\nA change counts for each of these')) next.push({ verdict: given[1], text: given[2] })
  }
  return next
}

/** The lines a refusal gives. */
export const givenLines = why => why.split('\n').filter(one => one.startsWith('- pass: ')).map(one => ({ verdict: 'pass', text: one.slice('- pass: '.length) }))

/**
 * Every promise of the rule for one made-up step and check; a list of what is broken ([] for none), and what was seen in `count`.
 */
export function brokenPromises(random, count, { small = false } = {}) {
  const made = madeUpCase(random, { small })
  const broken = []
  const passes = points => followNotes(made.step, made.items, points)
  const show = (what, points, more = '') => broken.push([what, ...agreedPoints(made.step).map(one => `  line: ${one}`), ...made.changes.map(one => `  ${one.note}: ${one.point} → ${one.now}`), ...points.map(one => `  check: ${one.verdict}: ${one.text}`), more].join('\n'))
  const seen = name => { count[name] = (count[name] ?? 0) + 1 }
  seen('steps')
  if (made.changes.length > 0) seen('steps with a change')
  if (pairsOf(made.step) !== null) seen('fixes read as pairs')
  const whole = wholeLines(made)
  if (!passes(whole).ok) show('the whole lines with the right ids are refused', whole, passes(whole).why)
  // A copy of a whole line can always name that line, with any ids after it.
  for (const text of new Set(owedPoints(made.step))) {
    for (const tail of ['', ' (N11)', ' (Q4, N12)', ' (N3) (N12)']) {
      const is = pointNamed(`${text}${tail}`, made.step, made.changes)
      if (!(is?.unclear ?? [is?.point]).includes(text)) show(`a copy cannot name its line: ${text}${tail}`, [])
    }
  }
  // Every point can still be changed by its whole words, also beside new words that are the same; a fail text alone never.
  for (const text of new Set(owedPoints(made.step))) {
    const kept = changesSection(made.step, made.items, { changes: [{ point: text, now: 'something new' }], problems: [] })
    const pairs = pairsOf(made.step) ?? []
    const isFail = pairs.some(one => one.fail === text) && !pairs.some(one => one.makes === text)
    if (isFail ? kept.ok || !kept.why.includes('is a fail text') : !kept.ok || kept.changes[0].point !== text) show(`changing it by its whole words: ${text}`, [], kept.why ?? kept.changes[0].point)
  }
  // The line the refusal gives for a missing place passes in the place of the whole one, with a result after its words too.
  for (const [at, place] of slowPlaces(made).entries()) {
    if (place.note === null) continue
    const refused = passes(whole.filter((_, other) => other !== at))
    const lines = refused.ok ? [] : givenLines(refused.why)
    if (lines.length !== 1) show(`a missing line is not given once: ${place.text}`, whole.filter((_, other) => other !== at), refused.why)
    for (const line of lines) {
      seen('given lines sent back')
      const result = { ...line, text: line.text.replace(/ (\(N\d+\))$/, ': done, 40 of 40 $1') }
      for (const back of [line, result]) {
        const is = passes(whole.map((one, other) => (other === at ? back : one)))
        if (!is.ok) show(`a given line is refused: ${back.text}`, [back], is.why)
      }
    }
  }
  const points = madeUpCheck(random, made, { small })
  const is = passes(points)
  seen(is.ok ? 'checks taken' : 'checks refused')
  if (passes(points).why !== is.why) show('the same check gets another answer', points)
  if (is.ok !== slowPasses(made, points)) show(`the code says ${is.ok}, the slow rule ${!is.ok}`, points, is.why)
  let next = points
  let answer = is
  for (let round = 0; !answer.ok && round < 5; round += 1) {
    next = followed(next, answer.why)
    answer = passes(next)
  }
  if (!answer.ok) show('a checker that does what the refusal says is still refused', next, answer.why)
  else if (!is.ok) seen('refusals followed to the end')
  return { broken, made, points, isTaken: is.ok }
}
