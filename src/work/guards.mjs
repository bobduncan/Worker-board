// B296: the guards a flow may name in `when`, and the actions it may name in `then` (spec 2026-10-17, section 4).
// A new guard is a new name here, a few lines each. `ctx = { store: { items }, freeChats: Set, now, overlaps }`;
// `overlaps(item)` is the server's: the id of a taken step whose Touches overlap this one's, or null.

import { valueOf } from './item.mjs'
import { isHeld } from './askHold.mjs'
import { REST_GUARD, workingOnOther } from './parked.mjs'
import { fixesThrough, gitCheckPassed, owesResultCheck, resultCheckOf } from './resultCheck.mjs'
import { holdsBack, refineAsksOf } from './stepAsks.mjs'
import { rethinkWords } from './rethink.mjs'
import { putDownOf } from './holderTimers.mjs'
import { isReturned } from './goliveLine.mjs'

const idsIn = value => (value ?? '').match(/\b[A-Z]\d+\b/g) ?? []
const asksOf = (item, ctx) => [...(ctx.store?.items?.values() ?? [])]
  .filter(one => valueOf(one, 'Kind') === 'ask' && valueOf(one, 'Of') === valueOf(item, 'Id'))
const isOpen = ask => valueOf(ask, 'State') === 'open'
// A look the partner handed over that Autopilot keeps for the goal's recap holds no worker (2026-11-02): it parks no step and its step goes on.
// Rule 15: nor does an ask held for the person's words (Route asker): it asks nobody until its chat re-asks, withdraws or releases it.
const isHeldBlocking = ask => isHeld(ask) && valueOf(ask, 'Blocking') === 'yes'
// B1666: the one rule (stepAsks.mjs `holdsBack`).
const isHolding = holdsBack
/** B305: what a step's `Blocked by` names no longer holds it: a step done or dropped, an ask answered or withdrawn. */
export const CLEARED = ['done', 'dropped', 'answered', 'withdrawn']
/** B306: the steps and asks a step's `Waits for` names (B<n>, Q<n>); its other words are only what they wait for. */
export const waitIds = item => (valueOf(item, 'Waits for') ?? '').match(/\b[BQ]\d+\b/g) ?? []
/** B306: the words of a `Waits for` that names no id: they hold the step until the main chat or the person clears them. */
export const waitWords = item => (waitIds(item).length === 0 ? valueOf(item, 'Waits for') : rethinkWords(item))
/**
 * B1885 (B1824's remark 4, one rule, one place): the words of a step's `Waits for` that hold it as its status says it (stepStatus.mjs
 * `holdWordsOf`), trimmed; null for none (no field, empty, or "-": valueOf reads "-" as none). The refine repair reads the same (refineWait.mjs `refineWaitOf`).
 */
export const holdWaitWords = item => {
  const words = waitWords(item)
  return typeof words === 'string' && words.trim() !== '' ? words.trim() : null
}
/**
 * The ids the step's `Blocked by` and (B306) `Waits for` name that still hold it (one the store does not hold counts
 * as open). B1571: on purpose not `openBlockersOf` (item.mjs): this is the hand-out gate, which also reads asks (Q<n>,
 * answered or withdrawn) and errs on holding: a step blocked by an id it cannot find is not handed out until someone
 * clears it. The watch rules and the summary read an unknown id as gone, since nothing they say depends on it.
 */
export const blockersOpen = (item, ctx) => [...new Set([...idsIn(valueOf(item, 'Blocked by')), ...waitIds(item)])].filter(id => {
  const other = ctx.store?.items?.get(id)
  return other === undefined || !CLEARED.includes(valueOf(other, 'State'))
})
/** B306: nothing holds the step: no id it is blocked by or waits for is open, and no words wait to be cleared. */
const isFree = (item, ctx) => blockersOpen(item, ctx).length === 0 && waitWords(item) === null

/**
 * Redesign Part 2 (2026-10-25): why a refined step is not ready for a worker, in one line, or null when it is: its refine
 * is not ready, an id it is blocked by or waits for is open, words it waits for are not cleared, an ask under it with
 * Blocking yes is open, or (B309) an ask under it counts as a refine question still (open, or answered and not folded in).
 * B1666: an open ask held for the person's words or kept for the recap holds neither (stepAsks.mjs `holdsBack`, `holdsRefined`).
 */
export function readyHold(item, ctx) {
  if (valueOf(item, 'Refined') !== 'ready') return 'its refine is not ready'
  const items = ctx.store?.items ?? new Map()
  const open = blockersOpen(item, ctx)
  if (open.length > 0) return `blocked by ${open.map(id => `${id} (${items.has(id) ? valueOf(items.get(id), 'State') : 'not in the store'})`).join(', ')}`
  if (waitWords(item) !== null) return `waits for: ${waitWords(item)}`
  const blocking = asksOf(item, ctx).filter(ask => holdsBack(ask) && valueOf(ask, 'Blocking') === 'yes').map(ask => valueOf(ask, 'Id'))
  if (blocking.length > 0) return `waits for the answer to ${blocking.join(', ')}`
  const asks = refineAsksOf(items, item)
  if (asks.length === 0) return null
  const unanswered = asks.filter(one => one.answer === null).map(one => one.id)
  return unanswered.length > 0 ? `waits for the answer to ${unanswered.join(', ')}` : `waits for the partner to fold in the answer to ${asks.map(one => one.id).join(', ')}`
}

/** Redesign Part 2: a refined step the board may hand out, but for its standard and who is free (`readyHold`). */
export const isReady = (item, ctx) => readyHold(item, ctx) === null

/** Redesign Part 2: the guard of the board's give (flow.mjs DEFAULT_FLOW). */
export const GIVE_GUARD = 'the board hands it out'
/**
 * Signals change 3, the second half (the person's yes on the flow.json give-back rule, 2026-11-01): the guard of the
 * board's give-back of a held step (taken, in progress, or waiting on you for a holder gone from the list) back to refined.
 * It holds only for the one step the work API's give-back path names in its context (`ctx.giveBack`, api.mjs
 * `giveBackHeld`), and the reconciler skips its moves by name as well: no refresh ever gives a step back.
 */
export const GIVE_BACK_GUARD = 'the board gives it back'
/** The states whose Touches a task to give may not overlap: given (queued) or under way. */
const GIVEN_OR_UNDER_WAY = ['queued', 'taken', 'in progress', 'waiting on you']

export const GUARDS = {
  'refined is ready': item => valueOf(item, 'Refined') === 'ready',
  // Signals change 3: only the give-back path's own step (never at a refresh, which passes no `giveBack`).
  [GIVE_BACK_GUARD]: (item, ctx) => typeof ctx.giveBack === 'string' && ctx.giveBack === valueOf(item, 'Id'),
  // Redesign Part 2 (2026-10-25): the board gives a ready task (nothing holds it: `readyHold`) whose Touches overlap no
  // step given or under way (principle 5: two refreshes cannot give two overlapping tasks).
  [GIVE_GUARD]: (item, ctx) => isReady(item, ctx) && overlapIn(ctx.store?.items ?? new Map(), item, GIVEN_OR_UNDER_WAY) === null,
  // Redesign Part 2: retired with Main's queue and the board's queue of incident fixes; kept so an older flow.json still
  // reads (its moves never hold).
  'a queue was asked before its refine': () => false,
  'an incident fix is ready': () => false,
  'Touches overlaps no taken step': (item, ctx) => (ctx.overlaps?.(item) ?? null) === null,
  // B305: the worker's own take needs only what it is blocked by resolved; Owner free is the board's delivery.
  // B306: "Blocked by" here means what the step waits for too: the ids `Waits for` names, and words not yet cleared.
  'Blocked by all done': (item, ctx) => isFree(item, ctx),
  'Blocked by all done and Owner free': (item, ctx) => {
    const owner = valueOf(item, 'Owner')
    return isFree(item, ctx) && owner !== null && (ctx.freeChats?.has(owner) ?? false)
  },
  'an ask with Blocking yes is open': (item, ctx) => asksOf(item, ctx).some(ask => holdsBack(ask) && valueOf(ask, 'Blocking') === 'yes'),
  // B567: an ask under it is open; how long its worker has rested on it is the reconciler's to see (the lanes).
  [REST_GUARD]: (item, ctx) => asksOf(item, ctx).some(isHolding),
  // B567: and its worker is not on another step now: it stays parked until that one is reported.
  // Rule 15: a blocking ask held for the person's words keeps the step where it is: its chat re-checks the ask, and the step goes on or waits with it.
  'its asks are answered': (item, ctx) => !asksOf(item, ctx).some(isHolding) && !asksOf(item, ctx).some(isHeldBlocking) && workingOnOther(ctx.store?.items ?? new Map(), item, ctx.prefix ?? '') === null,
  // B1629: whether a step owes the result check was fixed at its report (`owesResultCheck`), never read from its text now.
  // B356: "the check" is the board's own, and for a step with agreed points or a Standard line also the result check
  // by a helper that did not build it (resultCheck.mjs), on a board whose settings name a partner
  // (`hasPartner`, B1634: config.mjs `namesPartner`, whether or not its chat is in the list now). T9.1.1: a Quality Assurance task
  // (its head `Checks`) has no board check and no result check of its own: its worker's `work checked` ends it.
  'the check passed and no ask of kind look is open': (item, ctx) => (valueOf(item, 'Checks') !== null || (gitCheckPassed(item)
    && (!owesResultCheck(item, ctx.store?.items) || ctx.hasPartner === false || resultCheckOf(item) === 'passed' || fixesThrough(item, ctx.store?.items))))
    && !asksOf(item, ctx).some(ask => isOpen(ask) && valueOf(ask, 'Asks') === 'look'),
}

/** The actions a move's `then` may name; the server carries them out (increment 2 and later). */
export const ACTIONS = ['wake Owner', 'notify Main', 'check: base equals remote, branch gone, result named']

/** B378: a bare test folder never overlaps on its own: every step has tests. */
const TEST_FOLDERS = new Set(['test', 'tests'])
/** B378: a word that names a repository before its paths ("worker-board src"): a folder name with a hyphen, no dot. */
const isRepoWord = word => /^[a-z0-9][\w]*(?:-[\w]+)+$/i.test(word)
/** B378: a word that is a path: one with a slash, or a file with its extension; a lone word only when it is all there is. */
/** B1665: a number ("About 2.5 h") is no path, though it looks like a file with its extension. */
const isNumber = word => /^\d+(?:[.,]\d+)*$/.test(word)
const isPathWord = (word, isAlone) => !isNumber(word) && (word.includes('/') || /\.[a-z0-9]{1,8}$/i.test(word) || (isAlone && /^[\w.-]+$/.test(word)))
/** B378: a path as one writes it, made comparable: forward slashes, no "./", no line number, no closing stop or slash. */
const pathOf = word => word.replace(/\\/g, '/').replace(/^\.\//, '').replace(/[.,:;]+$/, '').replace(/:\d+(?::\d+)?$/, '').replace(/\/+$/, '')

/**
 * B378: the paths a step's "Touches:" lines name (under Context or a Touches section), read as paths: `{ repo, path }`.
 * The words around a path are not one ("src/run (the end screens)", "public art for the two screens"): a part's first
 * path is its path. A part's first word names a repository when a path follows it ("my-game src/menu/mainMenu.ts"),
 * for that part and the rest of the line until another is named; a line without one has repo null, which matches any.
 * A bare test folder is left out.
 */
export function touchesOf(item) {
  const lines = [...(item.sections.get('Context') ?? []), ...(item.sections.get('Touches') ?? []).map(one => `Touches: ${one}`)]
  return lines.flatMap(one => {
    const said = one.trim().match(/^Touches:\s*(.*)$/)?.[1]
    if (said === undefined) return []
    let repo = null
    // Parentheses hold words, nested ones too.
    let plain = said
    while (/\([^()]*\)/.test(plain)) plain = plain.replace(/\([^()]*\)/g, ' ')
    return plain.split(/[,;]\s*|\s+and\s+/).flatMap(part => {
      const words = part.replace(/^\s*(?:[-*]\s+|and\s+)/, '').replace(/`/g, '').trim().split(/\s+/).filter(Boolean)
      if (words.length >= 2 && isRepoWord(words[0].replace(/:$/, ''))) repo = words.shift().replace(/:$/, '')
      const path = words.map(pathOf).find(word => word !== '' && isPathWord(word, words.length === 1))
      if (path === undefined || TEST_FOLDERS.has(path)) return []
      return [{ repo, path }]
    })
  })
}

/**
 * B1665: the readings of a path, as two spellings name one file: "worker-board src/x.mjs" and "worker-board/src/x.mjs".
 * The first is as touchesOf reads it, so no overlap found before is lost (also when a hyphened folder is no repository).
 * The second: with no repository named, a first part that looks like one (isRepoWord) is the repository ("worker-board/src"
 * → worker-board, "src"; "worker-board" alone → the whole repository, path ""); with one named, its name again at the
 * path's start goes ("worker-board worker-board/src" → worker-board, "src"). A bare test folder gives no second reading.
 */
const readingsOf = touch => {
  const second = (() => {
    if (touch.repo !== null) return touch.path.startsWith(`${touch.repo}/`) ? { repo: touch.repo, path: touch.path.slice(touch.repo.length + 1) } : null
    const [first, ...rest] = touch.path.split('/')
    return isRepoWord(first) ? { repo: first, path: rest.join('/') } : null
  })()
  return second === null || TEST_FOLDERS.has(second.path) ? [touch] : [touch, second]
}
/** B378: two readings overlap when they are one path, or one is a folder that holds the other, in the same repository (null matches any).
 * B1665: a whole repository (path "") holds every path of it, but never one whose repository is not named. */
const coversReading = (a, b) => {
  if (a.path === '' || b.path === '') return a.repo !== null && a.repo === b.repo
  return (a.repo === null || b.repo === null || a.repo === b.repo)
    && (a.path === b.path || b.path.startsWith(`${a.path}/`) || a.path.startsWith(`${b.path}/`))
}
/** B1665: two touches overlap when a reading of one covers a reading of the other. */
const covers = (a, b) => readingsOf(a).some(one => readingsOf(b).some(other => coversReading(one, other)))
const named = touch => (touch.repo === null ? touch.path : `${touch.repo} ${touch.path}`)

/**
 * B1887: the board's docs that nearly every board step edits, each in its own part. A touch that names one never makes an
 * overlap (paths inside the worker-board repository, or with no repository named). This is the one list.
 */
const SHARED_DOCS = [/^DESIGN\.md$/, /^roles\/[^/]+\.md$/]
const isSharedDoc = touch => readingsOf(touch).some(one => (one.repo === null || one.repo === 'worker-board') && SHARED_DOCS.some(doc => doc.test(one.path)))
const heldTouches = item => touchesOf(item).filter(touch => !isSharedDoc(touch))

/** The states in which a step's Touches count against another's: its worker works in them. */
export const UNDER_WAY = ['taken', 'in progress', 'waiting on you']

/**
 * The first taken or in-progress step whose Touches overlap the item's: `{ id, mine, theirs }` (the two paths, as
 * "repo path"), or null. Redesign Part 2: `states` the states that count (the hand-out counts a step given, queued, too).
 */
export function overlapIn(items, item, states = UNDER_WAY) {
  const mine = heldTouches(item)
  if (mine.length === 0) return null
  // F74 (chat 1's re-check 2): between two READY put-down steps only the older put-down (its stamp, then the lower id) holds the other, never both
  // ways, or neither would be handed out and nothing would say so.
  const ownPutDown = valueOf(item, 'State') === 'refined' ? putDownOf(item) : null
  // P3 × F74 (chat 1's core review of the combo, 2026-11-30): a step the go-live line returned (refined, `Returned`) is first of all in the
  // hand-out (handOut.mjs RETURNED_RANK): a ready put-down step never holds it, and it holds the put-down and new steps on its files.
  const ownReturned = valueOf(item, 'State') === 'refined' && isReturned(item)
  const ownReady = (ownPutDown !== null || ownReturned) && blockersOpen(item, { store: { items } }).length === 0
  for (const other of items.values()) {
    // F74: a step the board put down (refined, its builder named) holds its files again once its blocker is done (it is ready, nearly finished):
    // new work on them waits for it, not the other way round. While it is still blocked it holds nothing (chat 1's re-check: two put-down
    // steps never hold each other).
    const otherRefined = valueOf(other, 'State') === 'refined'
    const otherReady = otherRefined && blockersOpen(other, { store: { items } }).length === 0
    const isReturnedOne = otherReady && isReturned(other)
    const isPutDown = otherReady && !isReturnedOne && putDownOf(other) !== null
    if (other === item || valueOf(other, 'Id') === valueOf(item, 'Id') || (!states.includes(valueOf(other, 'State')) && !isPutDown && !isReturnedOne)) continue
    // A ready returned step is held by no put-down step; between two ready returned steps the lower id holds (one order, never both ways).
    if (isPutDown && ownReady && ownReturned) continue
    if (isReturnedOne && ownReady && ownReturned && byIdOrder(valueOf(other, 'Id'), valueOf(item, 'Id')) > 0) continue
    if (isPutDown && ownReady && ownPutDown !== null && isNewerPutDown(putDownOf(other), other, ownPutDown, item)) continue
    for (const theirs of heldTouches(other)) {
      const own = mine.find(one => covers(one, theirs))
      if (own !== undefined) return { id: valueOf(other, 'Id'), state: isReturnedOne ? 'returned' : isPutDown ? 'put down' : valueOf(other, 'State'), mine: named(own), theirs: named(theirs) }
    }
  }
  return null
}

const byIdOrder = (a, b) => String(a).localeCompare(String(b), 'en', { numeric: true })

/** Whether the put-down `theirs` (of `other`) is the newer of two: a later stamp, or the same stamp and the higher id; a stamp not known counts oldest. */
const isNewerPutDown = (theirs, other, own, item) => {
  const at = value => (Number.isFinite(value?.at) ? value.at : -Infinity)
  return at(theirs) > at(own) || (at(theirs) === at(own) && String(valueOf(other, 'Id')).localeCompare(String(valueOf(item, 'Id')), 'en', { numeric: true }) > 0)
}

/**
 * The flow's `overlaps` for the server: the id of a taken or in-progress step whose Touches name a path the item's
 * Touches name too (a folder covers what is in it), or null. B378: `.why(item)` says which two paths.
 */
export function overlapsIn(items) {
  const overlaps = item => overlapIn(items, item)?.id ?? null
  overlaps.why = item => {
    const found = overlapIn(items, item)
    return found === null ? null : `${found.id} is ${found.state} and works in ${found.theirs}, which overlaps ${found.mine} of this step`
  }
  return overlaps
}

/** B378: what a guard that does not hold adds to the refusal, when it can say more than its name. */
export const GUARD_WHY = {
  'Touches overlaps no taken step': (item, ctx) => ctx.overlaps?.why?.(item) ?? null,
  // Redesign Part 2: what holds a task back from the board's give, or the two overlapping paths.
  [GIVE_GUARD]: (item, ctx) => {
    const hold = readyHold(item, ctx)
    if (hold !== null) return hold
    const found = overlapIn(ctx.store?.items ?? new Map(), item, GIVEN_OR_UNDER_WAY)
    return found === null ? null : `${found.id} is ${found.state} and works in ${found.theirs}, which overlaps ${found.mine} of this step`
  },
}
