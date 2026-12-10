// B1728 (entries 32 to 37 of logs/b1642-other-patterns.md, and stability.mjs's false alarms): the readers of an ask's or an incident's
// History read the board's own line whole, never the same words in a chat's or the person's free words: a question that joined the ask,
// a hand-over's why, an answer, a withdrawal, a close's why, the person's words. Each phrase alone, at the start, in the middle and at the
// end of such words. Made-up names only. The real calls (holds, releases, an old case) are in historyReaders3Real.test.mjs.

import assert from 'node:assert/strict'
import test from 'node:test'

import { WATCH_RULES } from '../src/supervisor/rules/watch.mjs'
import { incidentsOf } from '../src/supervisor/incidents.mjs'
import { alarmsOf } from '../src/stability.mjs'
import { isAutopilotRouted, isBoardRoutedPerson, routedAt } from '../src/work/autopilot.mjs'
import { decidedTodayOf } from '../src/work/lists.mjs'
import { cameBackAt, routedToOf } from '../src/work/reportLines.mjs'
import { freedAsksOf } from '../src/work/stepAsks.mjs'
import { item, line, mapOf, MIN, NOW, ago, placed } from './work/historyLines.mjs'
import { stamp } from '../src/work/migrate.mjs'

/** Every kind of an ask's or an incident's line with free words in it, as the board writes them for a chat or the person (api.mjs). */
const KINDS = [
  ['a question that joined the ask', text => `also from Planter: ${text}`],
  ['the same question again', text => `Planter asked the same: ${text}`],
  ['a hand-over\'s why', text => `to the person: ${text}`],
  ['the person\'s answer', text => `answered: ${text}`],
  ['an answer in the chat', text => `answered in the chat: ${text}`],
  ['a withdrawal', text => `withdrawn: ${text}`],
  ['a close', text => `closed: ${text}`],
  ['a close as obsolete', text => `closed: obsolete: ${text}`],
  ['a re-key\'s why', text => `re-keyed: ${text}`],
  ['a hold that is over', text => `no longer waits for: ${text}`],
]
/** Every free line with these phrases, `minutes` ago, by each writer (a chat, the person, the board quoting them). */
const freeLines = (phrases, minutes) => ['Digger', 'person', 'server'].flatMap(who => KINDS.flatMap(([kind, words]) => phrases.flatMap(placed).map(text => ({ kind, who, line: line(minutes, who, words(text)) }))))

const ask = (id, history, more = {}) => item({ Id: id, Kind: 'ask', Title: `Ask ${id}`, State: 'open', Owner: 'Digger', Route: 'person', Since: stamp(ago(300)), ...more }, { History: history })
const incident = (id, history, more = {}) => item({ Id: id, Kind: 'incident', Title: `Incident ${id}`, State: 'open', Source: 'sweep', Subject: 'Digger', Key: `k ${id}`, Since: stamp(ago(300)), 'First seen': stamp(ago(300)), 'Last seen': stamp(ago(1)), Count: '2', ...more }, { History: history })
const asked = line(300, 'Digger', 'asked (decide)')

// -- 32: the board's route of an ask --------------------------------------------------------------------------------------------------

test('32: the board\'s route line counts: its route and time, by isAutopilotRouted and routedAt, for every route', () => {
  for (const route of ['person', 'partner', 'advice', 'recap', 'main', 'asker']) {
    const real = line(100, 'server', `autopilot: routed to ${route}`)
    assert.equal(routedToOf(real), route)
    const one = ask('Q1', [asked, real])
    assert.equal(isAutopilotRouted(one), true, route)
    assert.equal(routedAt(one), ago(100), route)
    assert.equal(routedAt(one, route), ago(100), route)
    assert.ok(Number.isNaN(routedAt(one, route === 'main' ? 'person' : 'main')), route)
  }
})

test('32: the route\'s words in a joined question, a hand-over\'s why, an answer, a close or another writer\'s line never count', () => {
  const free = freeLines(['autopilot: routed to main', 'server: autopilot: routed to partner'], 50)
  assert.ok(free.length > 300)
  for (const { kind, who, line: one } of free) {
    assert.equal(routedToOf(one), null, `${who}, ${kind}: ${one}`)
    // An ask the board routed to the person once: a later quote neither makes another route nor moves its time.
    const routed = ask('Q1', [asked, line(100, 'server', 'autopilot: routed to person'), one])
    assert.equal(routedAt(routed), ago(100), one)
    assert.ok(Number.isNaN(routedAt(routed, 'main')), one)
    // An ask the board never routed stays unrouted: Autopilot routes it.
    assert.equal(isAutopilotRouted(ask('Q2', [asked, one])), false, one)
  }
  // The route's words by a chat, whole, are no route of the board's either.
  assert.equal(routedToOf(line(50, 'Digger', 'autopilot: routed to main')), null)
  assert.equal(routedToOf(line(50, 'server', 'autopilot: routed to main and then')), null)
  assert.equal(routedToOf(line(50, 'server', 'autopilot: routed to main (why)')), null)
})

test('32: what the board then does: a board-routed person ask is judged anew only when the board routed it, never on a quote', () => {
  const routed = ask('Q1', [asked, line(100, 'server', 'autopilot: routed to person')])
  assert.equal(isBoardRoutedPerson(routed), true)
  const quoted = ask('Q2', [asked, line(100, 'Planter', 'also from Planter: so it was autopilot: routed to person')])
  assert.equal(isBoardRoutedPerson(quoted), false)
})

test('32, read a second time (stepAsks.mjs): a look kept for the recap later frees its step only by the board\'s own route line', () => {
  const stepB1 = item({ Id: 'B1', Kind: 'step', Title: 'Step B1', State: 'in progress', Since: stamp(ago(400)) })
  const look = last => ask('Q1', [asked, last], { Of: 'B1', Asks: 'look' })
  assert.deepEqual(freedAsksOf(mapOf(stepB1, look(line(100, 'server', 'autopilot: routed to recap'))), stepB1), [{ id: 'Q1', since: stamp(ago(100)) }])
  for (const who of ['Digger', 'person']) assert.deepEqual(freedAsksOf(mapOf(stepB1, look(line(100, who, 'autopilot: routed to recap'))), stepB1), [], who)
})

// -- 35: decided for the person today ----------------------------------------------------------------------------------------------

test('35: an answered refine question whose last line is the board\'s "took the advice" counts as decided today; the person\'s quote does not', () => {
  const refine = (id, last) => ask(id, [asked, last], { State: 'answered', Via: 'refine', Since: stamp(ago(5)) })
  const real = refine('Q1', line(5, 'server', 'autopilot: took the advice: A'))
  assert.equal(decidedTodayOf({ ok: true, items: mapOf(real) }, NOW), 1)
  assert.equal(decidedTodayOf({ ok: true, items: mapOf(refine('Q2', line(5, 'server', 'autopilot: took the advice'))) }, NOW), 1, 'the words alone')
  for (const { kind, who, line: one } of freeLines(['autopilot: took the advice', 'autopilot: took the advice: A'], 5)) {
    if (who === 'server' && /^- \S+ \S+ server: autopilot: took the advice(?:$|: )/.test(one)) continue
    assert.equal(decidedTodayOf({ ok: true, items: mapOf(refine('Q3', one)) }, NOW), 0, `${who}, ${kind}: ${one}`)
  }
  assert.equal(decidedTodayOf({ ok: true, items: mapOf(refine('Q4', line(5, 'Digger', 'autopilot: took the advice: A'))) }, NOW), 0, 'a chat\'s line')
  assert.equal(decidedTodayOf({ ok: true, items: mapOf(refine('Q5', line(5, 'person', 'answered: autopilot: took the advice'))) }, NOW), 0, 'the person\'s own answer')
})

// -- 36: an incident's comeback ---------------------------------------------------------------------------------------------------

test('36: the board\'s "came back" line counts, by the board or the Supervisor\'s sweep, with its old case or not, seconds too', () => {
  for (const words of ['came back (seen 3 times)', 'came back (seen 41 times; old case outlived its close)', 'came back (seen 2 times; old case outlived its fix)']) {
    for (const who of ['server', 'Supervisor']) assert.equal(cameBackAt(line(30, who, words)), stamp(ago(30)), `${who}: ${words}`)
  }
  assert.equal(cameBackAt('- 2026-12-09 11:30:12 server: came back (seen 3 times)'), '2026-12-09 11:30:12')
  const back = incident('X1', [line(300, 'server', 'opened by the rule stale'), line(30, 'server', 'came back (seen 2 times)')], { State: 'came back' })
  assert.equal(incidentsOf(mapOf(back), NOW)[0].foundAt, ago(30))
})

test('36: "came back" in a close\'s why, a re-key, a hand-over or the person\'s words neither moves when it was found nor counts on a day', () => {
  const day = stamp(NOW).slice(0, 10)
  for (const { kind, who, line: one } of freeLines(['came back', 'came back (seen 3 times)', ': came back'], 10)) {
    assert.equal(cameBackAt(one), null, `${who}, ${kind}: ${one}`)
    const found = incident('X1', [line(300, 'server', 'opened by the rule stale'), one], { 'First seen': '2026-11-01 09:00' })
    assert.equal(incidentsOf(mapOf(found), NOW)[0].foundAt, Date.parse('2026-11-01T09:00:00'), one)
    assert.deepEqual(alarmsOf([found], day).ids, [], one)
  }
  for (const words of ['came back (seen 3 times) and more', 'came back', 'came back once more']) {
    assert.equal(cameBackAt(line(10, 'server', words)), null, words)
    assert.deepEqual(alarmsOf([incident('X1', [line(10, 'server', words)], { 'First seen': '2026-11-01 09:00' })], day).ids, [], `a day's comeback: ${words}`)
  }
})

test('36: obsolete-wrong: a close from the obsolete check followed by the board\'s "came back" is one finding; a later close or answer that says so is none', () => {
  const rule = WATCH_RULES.find(one => one.id === 'obsolete-wrong')
  const closed = more => incident('X4', [line(200, 'person', 'closed: obsolete: it did not come back'), ...more], { State: 'closed' })
  const view = one => ({ now: NOW, items: mapOf(one) })
  assert.deepEqual(rule.check(view(closed([line(100, 'server', 'came back (seen 2 times)')]))).map(one => one.key), ['obsolete-wrong X4'])
  for (const { kind, who, line: one } of freeLines(['came back', ': came back (seen 2 times)'], 100)) {
    assert.deepEqual(rule.check(view(closed([one]))), [], `${who}, ${kind}: ${one}`)
  }
})

// -- stability.mjs: which close is a false alarm (chat 1's decision, 2026-12-01) ---------------------------------------------------

/** An incident raised and closed today with `why`. */
const closedWith = (why, who = 'Supervisor') => incident('X9', [line(300, 'server', 'opened by the rule stale'), line(200, who, `closed: ${why}`)], { State: 'closed', 'First seen': stamp(ago(300)) })
const today = stamp(NOW).slice(0, 10)
const falseOf = (why, version, who) => alarmsOf([closedWith(why, who)], today, version).false

test('false alarm: only "No fault" and "obsolete" as whole first words, then ":", ",", ".", " (" or the end, in any case', () => {
  for (const why of ['No fault: the PC slept', 'No fault, the hand-out moment (as X76)', 'No fault. Fine', 'No fault (as X2)', 'No fault', 'no fault: the PC slept', 'NO FAULT: x',
    'obsolete: it went', 'obsolete, old', 'obsolete. Old', 'obsolete (gone)', 'obsolete', 'Obsolete: it went']) {
    assert.equal(falseOf(why), 1, why)
    assert.equal(falseOf(why, 2), 1, `version 2: ${why}`)
  }
  for (const who of ['Advisor', 'Supervisor', 'person', 'server']) assert.equal(falseOf('No fault: x', undefined, who), 1, who)
})

test('a real alarm: "No fault left", "obsolete config value was the cause", other words, and those words further on (version 2 took the first two)', () => {
  for (const why of ['No fault left: the PC slept', 'No fault left in the board: the old case', 'obsolete config value was the cause: a real fault', 'No faults: x', 'No fault-finding', 'obsoleted: x']) {
    assert.equal(falseOf(why), 0, why)
    assert.equal(falseOf(why, 2), 1, `version 2 took it: ${why}`)
  }
  for (const why of ['handled: No fault: x', 'a false alarm (No fault)', 'Stale, from before: obsolete', 'The same case as X1: No fault']) {
    assert.equal(falseOf(why), 0, why)
    assert.equal(falseOf(why, 2), 0, `version 2: ${why}`)
  }
  // Not a close at all: the words in a re-key's why or the person's words.
  const rekeyed = incident('X9', [line(300, 'server', 'opened by the rule stale'), line(200, 'Supervisor', 're-keyed: closed: No fault: x')], { State: 'closed', 'First seen': stamp(ago(300)) })
  assert.equal(alarmsOf([rekeyed], today).false, 0)
  // Version 2's rule reads from the words' start too (chat 1's review: its anchor), never "closed: No fault" further on.
  assert.equal(alarmsOf([rekeyed], today, 2).false, 0, 'version 2')
  assert.equal(falseOf('handled, as it was closed: No fault: x', 2), 0, 'version 2, further on in a close')
})

test('the real closes of the store, names stood in for: 26 false by today\'s rule, 44 by version 2 (the other 18 all "No fault left")', () => {
  // The first words of each of the 99 real closes on 2026-12-01 (logs/false-alarm-trial/closes.txt), with how many there were.
  const REAL = [['No fault: Worker 1 is off', 26], ['No fault left: the waiting words reached Lead', 18], ['false alarm (the person\'s yes): a closed chat', 14],
    ['Stale, from before the redesign', 8], ['superseded: the key form changed', 7], ['Handled with no step of its own', 3], ['No board fault: the rule works', 3],
    ['handled (the person\'s yes): a real lapse', 2], ['handled: its step was dropped', 2], ['Same case as X1', 2], ['B12 names "Tried before:"', 2],
    ['False alarm: the rule counted', 1], ['The same case as X2', 1], ['By design: the lazy clear', 1], ['Planned wait: B1 waits on B2', 1],
    ['The net did its job', 1], ['Main\'s chat is not running', 1], ['Last seen 11-05, then the PC was off', 1], ['Worker 4\'s chat does not run', 1],
    ['Worker 5 is off and B1 was given back', 1], ['The stale-checkpoint rule owns this', 1], ['B1 is done now', 1], ['B2 was dropped', 1]]
  assert.equal(REAL.reduce((sum, [, n]) => sum + n, 0), 99)
  // "No fault: " here stands for "No fault," too: the real ones with a comma are among the 26.
  const count = version => REAL.reduce((sum, [why, n]) => sum + n * falseOf(why, version), 0)
  assert.deepEqual([count(), count(2)], [26, 44])
})

test('ago and MIN are what the lines use', () => assert.equal(ago(1), NOW - MIN))
