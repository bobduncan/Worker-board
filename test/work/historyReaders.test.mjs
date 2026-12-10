// B1714 (entries 1 to 10, 25 and 26 of logs/b1642-other-patterns.md): twelve readers of a step's History looked for their words
// anywhere in a line, so a chat's free words (a checkpoint, a plan, a wait, a hold, a block, the why of a move, a check line that
// quotes something, Touches) could count as the board's own line. Each now asks src/work/reportLines.mjs (`wordsOf`, `writerOf`,
// `moveOf`, `saysOf`, `boardCheckOf`) or resultCheck.mjs's re-run lines. For each reader: its real line counts, free words at the start,
// in the middle and at the end do not, and what the reader then does. The lines the board alone writes come from the real calls.
// Made-up names only.

import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { goalAttempts } from '../../src/goalGuard.mjs'
import { findStuck } from '../../src/supervisor/rules/repair.mjs'
import { WATCH_RULES } from '../../src/supervisor/rules/watch.mjs'
import { buildView } from '../../src/supervisor/view.mjs'
import { DEFAULT_FLOW } from '../../src/work/flow.mjs'
import { readyHold } from '../../src/work/guards.mjs'
import { followUpOf } from '../../src/work/handOut.mjs'
import { parseItem, valueOf } from '../../src/work/item.mjs'
import { migrateBacklog, stamp } from '../../src/work/migrate.mjs'
import { reconcile } from '../../src/work/reconcile.mjs'
import { boardCheckOf, isReport, moveOf, saysOf, writerOf } from '../../src/work/reportLines.mjs'
import { AGAIN_FAILED, AGAIN_START, backStandOf, endsRerun, isAgainFailed, isAgainStart, reviewWaitOf, unrefinedFixOf } from '../../src/work/resultCheck.mjs'
import { refineAsksOf } from '../../src/work/stepAsks.mjs'
import { STUCK_RETRIES, stuckChecks, workApi } from '../../src/work/api.mjs'
import { readStore, share, writeStore } from '../../src/work/store.mjs'

share.ms = 0

const MIN = 60_000
const NOW = new Date(2026, 11, 9, 12, 0).getTime()
const ago = minutes => NOW - minutes * MIN
const line = (minutes, who, words) => `- ${stamp(ago(minutes))} ${who}: ${words}`
const item = (head, sections = {}) => parseItem(`${Object.entries(head).map(([key, value]) => `${key}: ${value}`).join('\n')}\n${Object.entries(sections).map(([name, lines]) => `\n## ${name}\n${lines.join('\n')}\n`).join('')}`)
const step = (id, state, more = {}, history = []) => item({ Id: id, Kind: 'step', Title: `Step ${id}`, State: state, Since: stamp(ago(300)), ...more }, { History: history })
const mapOf = (...all) => new Map(all.map(one => [valueOf(one, 'Id'), one]))

/** Every kind of line with free words in it, as the board writes them for a chat (api.mjs), and a check line that quotes. */
const KINDS = [
  ['a checkpoint with a commit', text => `checkpoint 1a2b3c4d · ${text}`],
  ['a checkpoint with none', text => `checkpoint none · ${text}`],
  ['a step of a plan', text => `step 2/4, ${text}, about 30 min left`],
  ['a new plan', text => `a new plan, ${text}`],
  ['a wait on a chat', text => `waits on Lead · ${text}`],
  ['a wait that is over', text => `no longer waits on Lead (${text}, since 2026-12-09 11:00)`],
  ['a hold', text => `held: waits for ${text}`],
  ['a hold that is over', text => `no longer waits for: ${text}`],
  ['a block', text => `blocked by B9 (${text})`],
  ['Touches', text => `Touches corrected: "a" → "${text}"`],
  ['a check line that quotes', text => `check passed with warnings: merged | warnings: ${text}`],
  ['the why of a move', text => `in progress → waiting on you (${text})`],
]
/** A phrase alone, at the start, in the middle and at the end of the free words. */
const placed = phrase => [phrase, `${phrase} (the last part)`, `${phrase}, then wait`, `mend it, ${phrase}, then wait`, `mend it ${phrase} then wait`, `mend it: ${phrase}`, `mend it ${phrase}`]
/** Every free line with these phrases, `minutes` ago, by `who`: `{ kind, line }`. `skip`: kinds left out (a reader's own kind of line). */
const freeLines = (phrases, minutes, who = 'Digger', skip = []) => KINDS.filter(([kind]) => !skip.includes(kind))
  .flatMap(([kind, words]) => phrases.flatMap(placed).map(text => ({ kind, line: line(minutes, who, words(text)) })))

// ---- The shared functions ----

test('moveOf: two state names with the arrow, then the end or " (" and its why; never free words, never more after the new state', () => {
  assert.deepEqual(moveOf(line(5, 'Digger', 'queued → taken')), { from: 'queued', to: 'taken', why: null })
  assert.deepEqual(moveOf(line(5, 'server', 'queued → refined (taken back from Digger: its clear did not run (a prompt))')), { from: 'queued', to: 'refined', why: 'taken back from Digger: its clear did not run (a prompt)' })
  assert.deepEqual(moveOf(line(5, 'Digger', 'in progress → waiting on you (Q12)')), { from: 'in progress', to: 'waiting on you', why: 'Q12' })
  // A state of a project's own flow: letters, up to four words each.
  assert.deepEqual(moveOf(line(5, 'far Digger 12', 'à-revoir → revue finale')), { from: 'à-revoir', to: 'revue finale', why: null })
  for (const words of ['in progress → review board', 'in progress → review, then done', 'in progress → review → done', 'in progress → reviewed!', 'one two three four five → review', 'in progress →review', 'checkpoint none → review']) {
    const got = moveOf(line(5, 'Digger', words))
    assert.ok(got === null || got.from !== 'in progress' || got.to !== 'review', words)
  }
  // Free words are no move, or (the why of a move) only the move they stand in: their own arrows never count.
  for (const { kind, line: free } of [...freeLines(['in progress → review', 'queued → taken', 'refined → queued'], 5), ...freeLines(['in progress → review'], 5, 'server')]) {
    assert.equal(kind === 'the why of a move' ? moveOf(free)?.to : moveOf(free), kind === 'the why of a move' ? 'waiting on you' : null, `${kind}: ${free}`)
  }
})

test('writerOf and saysOf: who wrote a line, and the board\'s own words exactly, or with ": " and their detail', () => {
  assert.equal(writerOf(line(5, 'server', 'check pending')), 'server')
  assert.equal(writerOf(line(5, 'Worker 3', 'checkpoint none · x: y')), 'Worker 3')
  assert.equal(writerOf('no line'), null)
  assert.equal(saysOf(line(5, 'server', AGAIN_START), AGAIN_START, 'server'), true)
  assert.equal(saysOf(line(5, 'server', `${AGAIN_START}: the branch is gone`), AGAIN_START, 'server'), true)
  assert.equal(saysOf(line(5, 'Digger', AGAIN_START), AGAIN_START, 'server'), false, 'another writer')
  assert.equal(saysOf(line(5, 'server', `${AGAIN_START} and more`), AGAIN_START, 'server'), false, 'words that only start so')
  for (const { kind, line: free } of [...freeLines([`server: ${AGAIN_START}`, AGAIN_START], 5), ...freeLines([AGAIN_START], 5, 'server')]) assert.equal(saysOf(free, AGAIN_START, 'server'), false, `${kind}: ${free}`)
})

// ---- 1. watch.mjs handledSince (the rule handover-unanswered) ----

test('1. handover-unanswered: a move, a give or the person\'s line after the net handles the step; free words, quoted arrows, Touches and the board\'s take-back from that worker do not', () => {
  const lane = (name, more = {}) => ({ name, isMain: false, isLeftover: false, state: 'free', isRunning: true, session: `s-${name}`, ...more })
  const digger = lane('Digger', { onSequence: true, mod: '0.27.0', report: { state: 'idle', since: ago(40), background: false, at: ago(0) }, handover: { state: 'unknown', why: 'did not answer its hand-over (B13)', step: 'B13' } })
  const sent = { id: 'e1', at: ago(12), to: 'Digger', command: 'handover', about: 'Digger', kind: 'task', step: 'B13', clear: null, restart: false, set: null, line: 'work: B13 is yours; run work next', state: 'dropped', netAt: ago(2) }
  const found = history => WATCH_RULES.find(one => one.id === 'handover-unanswered').check(buildView({
    state: { chats: [lane('Lead', { isMain: true, state: 'working' }), digger], today: [], limits: {}, pause: null, chatPrefix: '', readyList: null, gaps: [], wakes: {} },
    items: mapOf(step('B13', 'in progress', { Owner: 'Weeder' }, history)), outbox: [sent], settings: {}, now: NOW,
  }), { seen: new Map(), observed: [] }).length
  // The real lines that handle it: a take, a give, a move, an old give's words, the person's line.
  for (const real of [line(1, 'Weeder', 'queued → taken'), line(1, 'server', 'queued → taken (for Weeder)'), line(1, 'server', 'refined → queued (given by the board to Weeder)'),
    line(1, 'Weeder', 'taken → in progress'), line(1, 'server', 'given to Weeder'), line(1, 'person', 'dropped: not needed'), line(1, 'server', 'queued → refined (taken back from Weeder: its clear did not run)')]) {
    assert.equal(found([real]), 0, real)
  }
  // Free words with a move or a give in them, by the worker or quoted in the board's check line: not handled, the net's incident stands.
  const phrases = ['queued → taken', 'in progress → review', 'given to Weeder', 'given by the board to Weeder', 'a → b']
  // (The why of a move is left out here: the move itself handles the step.)
  for (const { kind, line: free } of [...freeLines(phrases, 1, 'Weeder', ['the why of a move']), ...freeLines(phrases, 1, 'server', ['the why of a move'])]) assert.equal(found([free]), 1, `${kind}: ${free}`)
  // The kinds that the old rule took (2026-12-09: 179 check lines, 105 Touches, 63 checkpoints, 22 failed checks, 5 renames).
  for (const other of [line(1, 'server', 'check passed with warnings: merged | warnings: the result names no Context → none'), line(1, 'server', 'check failed: back: the branch a → b is still there'),
    line(1, 'Lead', 'Touches corrected: "(none)" → "src/a.mjs"'), line(1, 'Lead', 'owner renamed Units → Worker 4 (the chat was renamed)'), line(1, 'Weeder', 'checkpoint edfaac6e · Landing; landed → mutant on the live case')]) {
    assert.equal(found([other]), 1, other)
  }
  // B1703: the board's own take-back from that worker handles nothing; a chat's words that name one are no move either.
  assert.equal(found([line(1, 'server', 'queued → refined (taken back from Digger: its clear did not run)')]), 1)
  assert.equal(found([line(1, 'Digger', 'checkpoint none · queued → refined (taken back from Digger: x)')]), 1)
  // B1849: only that line is left out, every other move still handles the step: the same move by a chat (only the board's counts as
  // its take-back), the board's move whose why names a take-back after its first words, and the board's move to another state.
  for (const other of [line(1, 'Lead', 'queued → refined (taken back from Digger: by hand)'), line(1, 'server', 'queued → refined (given back: was taken back from Digger: x)'),
    line(1, 'server', 'in progress → queued (taken back from Digger: x)')]) {
    assert.equal(found([other]), 0, other)
  }
  // A move before the net does not count.
  assert.equal(found([line(5, 'Weeder', 'queued → taken')]), 1)
})

// ---- 2. api.mjs heldByChat (an ask under a step nobody owns, filed by its pictures) ----

const ROLES = { Lead: 'main', Digger: 'worker', Weeder: 'worker' }
const text = (head, sections = {}) => `${Object.entries(head).map(([key, value]) => `${key}: ${value}`).join('\n')}\n${Object.entries(sections).map(([name, lines]) => `\n## ${name}\n${lines.join('\n')}`).join('\n')}\n`
async function storeOf(files) {
  const dir = await mkdtemp(join(tmpdir(), 'history-readers-'))
  for (const [id, body] of Object.entries(files)) await writeFile(join(dir, `${id}.md`), body)
  await writeFile(join(dir, 'activities.json'), `${JSON.stringify({ preamble: [], activities: [{ name: 'Garden', steps: Object.keys(files) }] }, null, 1)}\n`)
  return dir
}
const ctxOf = (dir, more = {}) => ({ dir, now: NOW, prefix: '', roleOf: name => ROLES[name] ?? null, chats: Object.keys(ROLES), pictureProblem: async () => null, shownFolders: ['shots'], ...more })

test('2. heldByChat: a chat held a step nobody owns only by its own take; the word "taken" in its other lines, or the board\'s, is none', async t => {
  const stepText = (id, fields, history) => text({ Id: id, Kind: 'step', Title: `Step ${id}`, State: 'in progress', Activity: 'Garden', Since: stamp(ago(90)), ...fields }, { History: [line(90, 'Lead', 'made'), ...history] })
  const ofAsk = async history => {
    const dir = await storeOf({ B1: stepText('B1', { Owner: 'Weeder' }, [line(80, 'Weeder', 'queued → taken')]), B2: stepText('B2', { State: 'queued' }, history) })
    t.after(() => rm(dir, { recursive: true, force: true }))
    const done = await workApi({ action: 'ask', chat: 'Weeder', of: 'B1', kind: 'look', title: 'Is the bed round?', text: ['It looks round now.'], advice: 'yes', pictures: ['shots/B2/bed.png'] }, ctxOf(dir))
    assert.equal(done.ok, true, done.why)
    return (await readStore(dir)).items.get(done.result.id).head.get('Of')
  }
  // Its own take, or its own move on from taken: it held B2, so the ask is filed of B2, the step its pictures name.
  assert.equal(await ofAsk([line(80, 'Weeder', 'queued → taken')]), 'B2')
  assert.equal(await ofAsk([line(80, 'Weeder', 'taken → in progress')]), 'B2')
  // Free words with "taken" in them, or the board's take-back: it never held B2, so the ask stays of B1.
  for (const history of [[line(80, 'Weeder', 'checkpoint 909b964c · hand-taken branch, land it')], [line(80, 'Weeder', 'held: waits for queued → taken')], [line(80, 'server', 'queued → refined (taken back from Weeder: x)')], [line(80, 'Digger', 'queued → taken')]]) {
    assert.equal(await ofAsk(history), 'B1', history[0])
  }
})

// ---- 3. goalGuard.mjs firstRefinedAt (a goal's count of failed checks) ----

test('3. a goal\'s failed checks count from its first step\'s first refine: a round or a move to or from refined, never the word in a hold or a checkpoint', () => {
  const node = { id: 'G1' }
  const failed = line(50, 'Checker', 'result check failed: 1 of 2 points pass; fix B2 for Digger')
  const countWith = (...history) => goalAttempts(node, [step('B1', 'review', { Goal: 'G1' }, [line(70, 'Lead', 'made'), ...history, failed, line(30, 'Advisor', 'refined, round 1')])]).count
  // Each real refine line before the failure: the failure counts.
  for (const real of ['refined, round 1', 'refined is ready', 'refined is ready (from the how of G60)', 'new → refined', 'refined → queued']) assert.equal(countWith(line(60, 'Advisor', real)), 1, real)
  // Free words with "refined" in them before the failure: the first refine is the later round, so the failure is from before it.
  for (const { kind, line: free } of freeLines(['refined, round 1', 'refined is ready', 'new → refined', 'refined'], 60, 'Digger')) assert.equal(countWith(free), 0, `${kind}: ${free}`)
  assert.equal(countWith(), 0)
  assert.equal(goalAttempts(node, [step('B1', 'review', { Goal: 'G1' }, [line(70, 'Lead', 'made'), line(65, 'Advisor', 'held: waits for chat 1: refined after the reset'), failed, line(30, 'Advisor', 'refined, round 1')])]).since, stamp(ago(30)))
})

// ---- 4. handOut.mjs finishedAt (a follow-up's worker) ----

test('4. a follow-up is kept for the worker of a blocker finished within followUpMinutes: by its own move to review or done, never by a checkpoint "→ review"', () => {
  const follow = (...history) => followUpOf(step('B2', 'refined', { 'Blocked by': 'B1' }), mapOf(step('B1', 'review', { Owner: 'Digger' }, history)), { now: NOW, followUpMs: 60 * MIN })
  assert.deepEqual(follow(line(10, 'Digger', 'in progress → review')), { worker: 'Digger', until: ago(10) + 60 * MIN, at: ago(10) })
  assert.deepEqual(follow(line(10, 'server', 'in line → review')), { worker: 'Digger', until: ago(10) + 60 * MIN, at: ago(10) })
  assert.equal(follow(line(10, 'server', 'review → done (its fix B3 passed)'))?.at, ago(10))
  // Finished two hours ago: no follow-up any more, whatever free words came after it.
  for (const { kind, line: free } of freeLines(['in progress → review', '→ done', 'review → done'], 10)) assert.equal(follow(line(120, 'Digger', 'in progress → review'), free), null, `${kind}: ${free}`)
})

// ---- 5. reconcile.mjs's check flag, 6. watch.mjs report-check-twice ----

const flagsOf = history => reconcile({ store: { items: mapOf(step('B1', 'review', { Owner: 'Digger' }, history)), flow: DEFAULT_FLOW, problems: [] }, flow: DEFAULT_FLOW, lanes: [{ name: 'Digger', state: 'free', isMain: false, isLeftover: false, isRunning: true, lastActivityAt: ago(30), task: null }], now: NOW, times: { graceMs: 10 * MIN, askMs: 60 * MIN, idleMs: 30 * MIN }, prefix: '' }).flags.map(one => one.kind)

test('5. the flag of a failed check reads only the board\'s own check lines: a quoted pass does not take it away, a quoted failure does not set it', () => {
  const failedLine = line(30, 'server', 'check failed: back: the branch b1-beds is still there')
  assert.deepEqual(flagsOf([line(40, 'Digger', 'in progress → review'), failedLine]), ['back'])
  assert.deepEqual(flagsOf([line(40, 'Digger', 'in progress → review'), failedLine, line(20, 'server', 'check passed: merged')]), [])
  for (const { kind, line: free } of freeLines(['server: check passed', 'check passed: merged'], 20, 'Digger')) assert.deepEqual(flagsOf([line(40, 'Digger', 'in progress → review'), failedLine, free]), ['back'], `${kind}: ${free}`)
  for (const { kind, line: free } of freeLines(['server: check failed: back: x', 'check failed: back: x'], 20, 'Digger')) assert.deepEqual(flagsOf([line(40, 'Digger', 'in progress → review'), line(30, 'server', 'check passed: merged'), free]), [], `${kind}: ${free}`)
})

test('6. report-check-twice counts only the board\'s own check lines: quoted failures make no case, a quoted pass hides none', () => {
  const cases = (...history) => WATCH_RULES.find(one => one.id === 'report-check-twice').check(buildView({ state: {}, items: mapOf(step('B1', 'review', { Owner: 'Digger' }, history)), now: NOW, settings: { reportCheckMinutes: 30 } }), { seen: new Map(), observed: [] }).length
  const failedAt = (minutes, words) => line(minutes, 'server', `check failed: ${words}`)
  assert.equal(cases(failedAt(90, 'the branch b1 is still there'), failedAt(60, 'the worktree w1 is left')), 1)
  for (const { kind, line: free } of freeLines(['server: check passed', 'check passed: merged'], 30, 'Digger')) assert.equal(cases(failedAt(90, 'a'), failedAt(60, 'b'), free), 1, `${kind}: ${free}`)
  for (const { kind, line: free } of freeLines(['server: check failed: x', 'check failed: x'], 90, 'Digger')) assert.equal(cases(free, failedAt(60, 'b')), 0, `${kind}: ${free}`)
})

// ---- 7 to 10: the board's own lines, written by the real calls ----

const BACKLOG = ['# Backlog', '', '## Beds', '- [ ] B1 Dig the beds (for Digger; about 1 h)', ''].join('\n')
/** A store with B1 taken and reported by Digger; `at(minutes, as)` calls the work API at that minute after 08:00, as Digger or `as`. */
async function reported(t, result = 'The beds are dug.') {
  const dir = await mkdtemp(join(tmpdir(), 'history-readers-board-'))
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))
  const start = new Date(2026, 11, 9, 8, 0).getTime()
  await writeStore(dir, migrateBacklog(BACKLOG, { now: start }), undefined, { now: start })
  const at = (minutes, as) => body => workApi(as === undefined ? { chat: 'Digger', ...body } : body, { dir, now: start + minutes * MIN, prefix: '', roleOf: chat => ({ Lead: 'main', Digger: 'worker' })[chat] ?? null, freeChats: new Set(['Digger']), ...(as === undefined ? {} : { as }) })
  assert.equal((await at(1)({ action: 'take', minutes: 30, id: 'B1', branch: 'b1-beds' })).ok, true)
  const done = await at(2)({ action: 'report', id: 'B1', result, merged: 'c0ffee1' })
  assert.equal(done.ok, true, done.why)
  const item = async () => (await readStore(dir)).items.get('B1')
  /** A checkpoint of Digger's with these words, by the real call. */
  const checkpoint = (minutes, words) => at(minutes)({ action: 'step', id: 'B1', commit: 'none', next: words })
  /** A line written into B1's History by hand (a line no call of a chat can write: the board's own words by another writer). */
  const write = async one => {
    const file = join(dir, 'B1.md')
    const body = await readFile(file, 'utf8')
    await writeFile(file, body.replace(/(## History\n(?:- .*\n)*)/, `$1${one}\n`))
  }
  return { at, item, history: async () => (await item()).sections.get('History'), checkpoint, start, write }
}

test('7. the cut of a report: only the board\'s own cut line after the last report counts, never one a checkpoint quotes', async t => {
  const board = await reported(t, `Context: x Change: y Details: ${'z'.repeat(2390)}`)
  const cut = (await board.history()).find(one => / server: result cut: /.test(one))
  assert.match(cut, / server: result cut: \d+ characters, the first 2000 kept$/)
  const length = Number(cut.match(/cut: (\d+)/)[1])
  const recheck = async minutes => (await board.at(minutes, 'person')({ action: 'recheck', id: 'B1' })).result?.check?.cut
  assert.equal((await board.at(3, 'server')({ action: 'check', id: 'B1', passed: false, lines: ['work in garden', 'back: the branch b1-beds is still there'] })).ok, true)
  assert.equal(await recheck(4), length)
  // A second report, not cut, and a checkpoint that quotes a cut after it: no cut.
  await board.at(10)({ action: 'report', id: 'B1', result: 'Context: x Change: y Details: short', merged: 'c0ffee2' })
  await board.at(11, 'server')({ action: 'check', id: 'B1', passed: false, lines: ['work in garden', 'back: the branch b1-beds is still there'] })
  // The board's words exactly, by another writer, count for nothing either.
  await board.write(`- 2026-12-09 08:11 Digger: result cut: 2400 characters, the first 2000 kept`)
  assert.equal(await recheck(12), undefined, 'by another writer')
  for (const words of ['server: result cut: 2400 characters', 'result cut: 2400 characters, the first 2000 kept']) {
    assert.equal((await board.checkpoint(12, words)).ok, true)
    assert.equal(await recheck(13), undefined, words)
  }
})

test('8. a stuck check is run again at most STUCK_RETRIES times after a report: only the board\'s own run-again lines count, never quoted ones', async t => {
  const board = await reported(t)
  const ids = async minutes => stuckChecks([await board.item()], board.start + minutes * MIN)
  // The report's check stands on "check pending": the board runs it again, by the real call, until STUCK_RETRIES.
  let minute = 5
  for (let run = 0; run < STUCK_RETRIES; run += 1) {
    assert.deepEqual(await ids(minute), ['B1'], `run ${run + 1}`)
    assert.deepEqual((await board.at(minute, 'server')({ action: 'recheck-stuck' })).result.checks.map(one => one.id), ['B1'])
    // A checkpoint that quotes the run-again line between the runs counts as none.
    assert.equal((await board.checkpoint(minute, 'server: check run again: it stood on check pending for more than 2 minutes')).ok, true)
    minute += 5
  }
  assert.equal((await board.history()).filter(one => writerOf(one) === 'server' && one.endsWith(': check run again: it stood on check pending for more than 2 minutes')).length, STUCK_RETRIES)
  assert.deepEqual(await ids(minute), [], 'the third run was the last: it waits for the person')
  // With the quoted lines alone (no real run): it still runs.
  const quoted = step('B5', 'review', {}, [line(30, 'Digger', 'in progress → review'), line(30, 'server', 'check pending'), ...[1, 2, 3].map(() => line(20, 'Digger', 'checkpoint none · server: check run again: it stood on check pending for more than 2 minutes')),
    // The board's words exactly, by another writer.
    ...[1, 2, 3].map(() => line(20, 'Digger', 'check run again: it stood on check pending for more than 2 minutes'))])
  assert.deepEqual(stuckChecks([quoted], NOW), ['B5'])
})

test('9. the board\'s own re-run (faults gone): its start holds the step on Checking, its failure ends it; a checkpoint that quotes either does nothing', async t => {
  const board = await reported(t)
  await board.at(3, 'server')({ action: 'check', id: 'B1', passed: false, lines: ['work in garden', 'back: the branch b1-beds is still there'] })
  assert.equal(backStandOf(await board.item()).kind, 'back')
  // A quoted start: still back with its worker, no pending check, the next failed check is a failed check.
  for (const words of [`server: ${AGAIN_START}`, `${AGAIN_START}: x`, null]) {
    // null: the board's words exactly, by another writer.
    if (words === null) await board.write(`- 2026-12-09 08:04 Digger: ${AGAIN_START}`)
    else await board.checkpoint(4, words)
    assert.equal(backStandOf(await board.item()).kind, 'back', words)
    assert.equal(endsRerun(await board.item()), false, words)
    assert.deepEqual(stuckChecks([await board.item()], board.start + 30 * MIN), [], words)
  }
  // The real start, by the real call: Checking, a pending check that runs again when stuck.
  assert.equal((await board.at(5, 'server')({ action: 'recheck-base', id: 'B1', why: 'the branch b1-beds is gone', again: true })).ok, true)
  const started = (await board.history()).at(-1)
  assert.equal(isAgainStart(started), true, started)
  assert.equal(backStandOf(await board.item()).kind, 'checking')
  assert.equal(endsRerun(await board.item()), true)
  assert.deepEqual(stuckChecks([await board.item()], board.start + 30 * MIN), ['B1'])
  // A quoted failure after it ends nothing.
  await board.checkpoint(6, `server: ${AGAIN_FAILED}: x`)
  assert.equal(backStandOf(await board.item()).kind, 'checking')
  assert.deepEqual(stuckChecks([await board.item()], board.start + 30 * MIN), ['B1'])
  // The real failure, by the real call: written as the re-run's (no new failed check), and back with its worker again.
  assert.equal((await board.at(7, 'server')({ action: 'check', id: 'B1', passed: false, lines: ['work in garden', 'back: the branch b1-beds is still there'] })).ok, true)
  const failedLine = (await board.history()).at(-1)
  assert.equal(isAgainFailed(failedLine), true, failedLine)
  assert.equal((await board.history()).filter(one => boardCheckOf(one) === 'failed').length, 1)
  assert.equal(backStandOf(await board.item()).kind, 'back')
  assert.deepEqual(stuckChecks([await board.item()], board.start + 30 * MIN), [])
})

test('9. a failed check after a quoted start is a failed check of its own (with its "back to you"), not a re-run\'s', async t => {
  const board = await reported(t)
  await board.at(3, 'server')({ action: 'check', id: 'B1', passed: false, lines: ['work in garden', 'back: the branch b1-beds is still there'] })
  await board.at(10)({ action: 'report', id: 'B1', result: 'Mended.', merged: 'c0ffee2' })
  await board.checkpoint(11, `${AGAIN_START}: the branch is gone`)
  await board.at(12, 'server')({ action: 'check', id: 'B1', passed: false, lines: ['work in garden', 'back: the worktree w1 is left'] })
  assert.equal(boardCheckOf((await board.history()).at(-1)), 'failed')
  assert.equal((await board.history()).filter(one => boardCheckOf(one) === 'failed').length, 2)
})

test('10. faults-gone checks a step again once its faults are gone: a quoted re-run line after the failed check does not leave it', async t => {
  const REPO = [{ name: 'garden', base: 'main', heads: ['main'], remotes: ['origin/main'], remoteUnmerged: [], worktrees: ['D:/proj/garden'] }]
  const found = item => findStuck({ items: mapOf(item), lanes: [], now: NOW, branches: REPO }).filter(one => one.check === 'faults-gone').length
  const failed = line(30, 'server', 'check failed: work in garden; back: the branch b1-beds is still there')
  const inReview = (...after) => step('B1', 'review', { Owner: 'Digger' }, [line(40, 'Digger', 'in progress → review'), failed, ...after])
  assert.equal(found(inReview()), 1)
  for (const { kind, line: free } of freeLines([`server: ${AGAIN_START}`, AGAIN_START, `${AGAIN_FAILED}: x`, 'check run again by the board'], 20, 'Digger')) assert.equal(found(inReview(free)), 1, `${kind}: ${free}`)
  // The board's own re-run lines, by the real calls, do leave it (its re-run ran).
  const board = await reported(t)
  await board.at(3, 'server')({ action: 'check', id: 'B1', passed: false, lines: ['work in garden', 'back: the branch b1-beds is still there'] })
  const check = async minutes => findStuck({ items: mapOf(await board.item()), lanes: [], now: board.start + minutes * MIN, branches: REPO }).filter(one => one.check === 'faults-gone').length
  assert.equal(await check(30), 1)
  await board.at(31, 'server')({ action: 'recheck-base', id: 'B1', why: 'the branch b1-beds is gone', again: true })
  assert.equal(await check(40), 0)
  await board.at(41, 'server')({ action: 'check', id: 'B1', passed: false, lines: ['work in garden', 'back: the branch b1-beds is still there'] })
  assert.equal(await check(50), 0)
})

// ---- 25. resultCheck.mjs ROUND_WRITTEN (an open fix not refined yet) ----

test('25. a fix waits for its refine until a round is written: a hold or a checkpoint that ends in "refined is ready" does not hide it', () => {
  const fix = (...history) => step('B3', 'new', { 'Fix of': 'B2', Refined: 'open' }, [line(90, 'Checker', 'made by the result check of B2'), ...history])
  const reviewed = item({ Id: 'B2', Kind: 'step', Title: 'Step B2', State: 'review', Owner: 'Digger', Since: stamp(ago(120)) }, { 'What we build': ['- round beds'], History: [line(120, 'server', 'check passed: merged'), line(95, 'Checker', 'result check failed: 1 of 2 points pass; fix B3 for Digger')] })
  const waitOf = (...history) => reviewWaitOf(reviewed, mapOf(reviewed, fix(...history))).text
  assert.notEqual(unrefinedFixOf(fix()), null)
  assert.equal(waitOf(), 'waits for its fix B3, not refined yet')
  for (const real of ['refined, round 1', 'refined is ready']) {
    assert.equal(unrefinedFixOf(fix(line(10, 'Advisor', real))), null, real)
    assert.equal(waitOf(line(10, 'Advisor', real)), 'waits for its fix B3', real)
  }
  // As before: a "refined is ready" with more words after it is no round here.
  assert.notEqual(unrefinedFixOf(fix(line(10, 'Advisor', 'refined is ready (from the how of G60)'))), null)
  for (const { kind, line: free } of freeLines(['refined is ready', 'refined, round 2', 'Advisor: refined is ready'], 10, 'Advisor')) {
    if (!free.endsWith('refined is ready') && !free.endsWith('refined, round 2')) continue
    assert.notEqual(unrefinedFixOf(fix(free)), null, `${kind}: ${free}`)
    assert.equal(waitOf(free), 'waits for its fix B3, not refined yet', `${kind}: ${free}`)
  }
  // The rule open-fix names it past its hour, as with no line at all.
  const openFix = history => WATCH_RULES.find(one => one.id === 'open-fix').check(buildView({
    state: { chats: [{ name: 'Lead', isMain: true, isLeftover: false, state: 'free', isRunning: true, queue: [] }], advisor: { name: 'Advisor' }, today: [], limits: {}, pause: null, chatPrefix: '', readyList: { ready: [], held: [] } },
    items: mapOf(reviewed, fix(...history)), outbox: [], settings: {}, seen: null, now: NOW,
  }), { seen: new Map(), observed: [] }).length
  assert.equal(openFix([]), 1)
  assert.equal(openFix([line(10, 'Advisor', 'held: waits for chat 1: refined is ready')]), 1)
  assert.equal(openFix([line(10, 'Advisor', 'refined, round 1')]), 0)
})

// ---- 26. stepAsks.mjs refineAsksOf (an answer the partner has folded in) ----

test('26. an answer is folded in once a round came after its "<id> answered" line; free words that end in it after the round do not make it new', () => {
  const ask = item({ Id: 'Q12', Kind: 'ask', Title: 'Round or square?', State: 'answered', Of: 'B1', Asks: 'decide', Since: stamp(ago(60)) }, { Answer: ['Round.'], History: [line(60, 'Digger', 'asked')] })
  const ready = (...history) => step('B1', 'refined', { Refined: 'ready' }, [line(70, 'Advisor', 'refined, round 1'), line(50, 'Digger', 'Q12 answered'), line(40, 'Advisor', 'refined, round 2'), ...history])
  const withBlock = history => { const one = ready(...history); one.sections.set('Refined', [`  Refined (round 2, by Advisor, ${stamp(ago(40))}; ready):`]); return one }
  const ctx = one => ({ store: { items: mapOf(one, ask), flow: DEFAULT_FLOW }, flow: DEFAULT_FLOW, now: NOW })
  assert.deepEqual(refineAsksOf(mapOf(withBlock([]), ask), withBlock([])), [])
  assert.equal(readyHold(withBlock([]), ctx(withBlock([]))), null)
  // The real line after the round: it waits for the fold.
  const after = withBlock([line(30, 'Digger', 'Q12 answered')])
  assert.deepEqual(refineAsksOf(mapOf(after, ask), after).map(one => one.id), ['Q12'])
  assert.equal(readyHold(after, ctx(after)), 'waits for the partner to fold in the answer to Q12')
  for (const { kind, line: free } of [...freeLines(['Q12 answered'], 30, 'Lead'), { kind: 'the main chat\'s wait over', line: line(30, 'Main', 'no longer waits for: Q12 answered') }]) {
    if (!free.endsWith('Q12 answered')) continue
    const one = withBlock([free])
    assert.deepEqual(refineAsksOf(mapOf(one, ask), one), [], `${kind}: ${free}`)
    assert.equal(readyHold(one, ctx(one)), null, `${kind}: ${free}`)
  }
})

// ---- B1642's readers keep their answers on the shared pattern ----

test('isReport on moveOf: the same answers as B1642\'s own pattern for a report, the line\'s landing and free words', () => {
  assert.equal(isReport(line(5, 'Digger', 'in progress → review')), true)
  assert.equal(isReport(line(5, 'server', 'in line → review (landed abc)')), true)
  assert.equal(isReport(line(5, 'Digger', 'reported again')), true)
  assert.equal(isReport(line(5, 'Digger', 'in progress → review board')), false)
  for (const { kind, line: free } of freeLines(['in progress → review', 'reported again'], 5)) assert.equal(isReport(free), false, `${kind}: ${free}`)
})

// ---- The round words: one rule (reportLines.mjs `roundOf`), read by three readers (chat 1's early core review, small 1) ----

test('the round words are one rule: isRoundWritten, a goal\'s first refine and checkNotes\' agreed times all follow roundOf', async () => {
  const { agreedTimes } = await import('../../src/work/checkNotes.mjs')
  const { isRoundWritten, roundOf } = await import('../../src/work/reportLines.mjs')
  const failed = line(50, 'Checker', 'result check failed: 1 of 2 points pass; fix B2 for Digger')
  const goalCounts = one => goalAttempts({ id: 'G1' }, [step('B1', 'review', { Goal: 'G1' }, [line(70, 'Lead', 'made'), one, failed, line(30, 'Advisor', 'refined, round 1')])]).count === 1
  const table = [
    // words, roundOf, isRoundWritten, a goal's first refine, an agreed time
    ['refined, round 2', { round: 2, ready: false, why: null }, true, true, 0],
    ['refined is ready', { round: null, ready: true, why: null }, true, true, 1],
    ['refined is ready (from the how of G60)', { round: null, ready: true, why: 'from the how of G60' }, false, true, 1],
    ['refined, round 3 (questions for the person)', { round: 3, ready: false, why: 'questions for the person' }, false, true, 0],
    ['refined is ready and more', null, false, false, 0],
    ['held: waits for chat 1: refined is ready', null, false, false, 0],
    ['checkpoint none · refined, round 2', null, false, false, 0],
  ]
  for (const [words, round, written, counts, agreed] of table) {
    const one = line(60, 'Advisor', words)
    assert.deepEqual(roundOf(one), round, words)
    assert.equal(isRoundWritten(one), written, words)
    assert.equal(goalCounts(one), counts, words)
    assert.equal(agreedTimes(step('B1', 'refined', {}, [one])), agreed, words)
  }
  // No reader keeps a copy of its own: each reads the round words through reportLines.mjs (refineGate.mjs's copies are a later step's).
  for (const file of ['src/goalGuard.mjs', 'src/work/checkNotes.mjs', 'src/work/resultCheck.mjs', 'src/work/stepAsks.mjs']) {
    const source = await readFile(new URL(`../../${file}`, import.meta.url), 'utf8')
    assert.doesNotMatch(source, /\/[^/\n]*refined(?:\(\?:, round|,? round \d| is ready)[^/\n]*\//, `${file} has a round pattern of its own`)
  }
})
