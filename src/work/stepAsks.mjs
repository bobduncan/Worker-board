// B309: a step's asks count as its refine questions. Seen live on 2026-10-18: the board sent the Advisor a fold round
// for B306 while its asks Q27 and Q28 (filed by its worker, not by the refine) were still open, because only the
// questions inside the refine block counted. Every ask under a step (`Of: <step>`) counts as one of its refine
// questions: open, the step waits for the person; answered since the block was last written, its answer waits for the
// Advisor's next round, as an answered question in the block does. PURE.

import { heldAtMinute, isHeld } from './askHold.mjs'
import { valueOf } from './item.mjs'
import { isKeptLook, isPutUnder, routedWords } from './keptLook.mjs'
import { minuteOf, wordsOf } from './reportLines.mjs'
import { linksOf } from './links.mjs'
import { answerReading } from './resultCheck.mjs'

/** A History line of the Advisor's write of the block: a round (`refine`) or the ready form (`refined`). */
const WRITTEN = /^-\s+(\d{4}-\d\d-\d\d \d\d:\d\d)\s+[^:]+:\s+refined(?:, round \d+| is ready)\s*$/
const STAMP = /\d{4}-\d\d-\d\d[ T]\d\d:\d\d/
const msOf = text => {
  const at = typeof text === 'string' ? Date.parse(text.replace(' ', 'T')) : NaN
  return Number.isFinite(at) ? at : null
}
const numberOf = id => Number(String(id).replace(/\D/g, '')) || 0

/** Focus 2: the mark in the head of a refine block of a step the partner made from a how the person agreed. */
export const HOW_MARK = 'from the how of'
const HOW_HEAD = /;\s*from the how of (G\d+) by ([^;)]+)\)/

/**
 * Focus 2 (the review): on a step made from an agreed how, a decide ask its maker (the partner) filed is a decision the
 * how brings to the person, not a refine question: it holds nothing back.
 */
function isHowDecision(ask, step) {
  const head = step?.sections?.get('Refined')?.[0]?.match(HOW_HEAD) ?? null
  if (head === null || valueOf(ask, 'Asks') !== 'decide' || valueOf(ask, 'Via') === 'refine') return false
  return String(valueOf(ask, 'Owner') ?? '').trim().toLowerCase() === head[2].trim().toLowerCase()
}

/** The ask items under a step (`Of: <id>`), by id. B917: from the rebuild's index while one runs (links.mjs). */
export function asksOfStep(items, stepId) {
  const links = typeof stepId === 'string' ? linksOf(items) : null
  const under = links !== null
    ? [...(links.asks.get(stepId) ?? [])]
    : [...(items?.values() ?? [])].filter(one => valueOf(one, 'Kind') === 'ask' && valueOf(one, 'Of') === stepId)
  return under.sort((a, b) => numberOf(valueOf(a, 'Id')) - numberOf(valueOf(b, 'Id')))
}

/**
 * The asks that count as the step's refine questions now, `[{ id, title, answer }]` (`answer` null while open): every
 * open ask under it that holds back a refined step (B1666: `holdsRefined`, as `openAsksOf`), and every one answered since its refine block was last written (but the refine's own questions,
 * `Via: refine`, whose answers the block holds and counts itself). Which came last is read from the
 * step's History ("<id> answered" after "refined, round n" or "refined is ready"), else from the times (the ask's
 * Since, the block's head), an answer in the same minute counting as after. None while the step has no refine block:
 * its first round is no fold round.
 */
export function refineAsksOf(items, step) {
  const block = step?.sections?.get('Refined') ?? []
  if (block.length === 0) return []
  const history = (step.sections.get('History') ?? []).map(one => one.trim())
  const last = history.findLastIndex(one => WRITTEN.test(one))
  const writtenAt = last >= 0 ? msOf(history[last].match(WRITTEN)[1]) : msOf(block[0].match(STAMP)?.[0])
  return asksOfStep(items, valueOf(step, 'Id')).filter(ask => !isHowDecision(ask, step)).flatMap(ask => {
    const id = valueOf(ask, 'Id')
    const state = valueOf(ask, 'State')
    const shown = { id, title: valueOf(ask, 'Title') ?? '' }
    // B1666: an open one counts only when it holds back the refined step (`holdsRefined`, the one rule `openAsksOf` reads too).
    if (state === 'open') return holdsRefined(ask, step) ? [{ ...shown, answer: null }] : []
    // The refine's own question (`Via: refine`) stands in the block with its answer: answered, it counts there only.
    if (state !== 'answered' || valueOf(ask, 'Via') === 'refine') return []
    const words = (ask.sections.get('Answer') ?? []).join(' ').trim()
    // A do asks for an action, not a choice: its answer (a go, "after B986, on chat 1's go") changes no part of the refine, so it
    // waits for no fold round. Seen live 2026-11-04 (chat 1): B986 sat 4 h on "waits for the partner to fold in the answer to Q637"
    // after Main had answered its do, and three steps waited behind it, with nothing to fold. A no ("No, merge it into B5 instead")
    // may change the work: that one still waits for the fold (the review).
    if (valueOf(ask, 'Asks') === 'do' && answerReading(words) !== 'no') return []
    // B1714 (entry 26): the line's words (reportLines.mjs `wordsOf`) are exactly "<id> answered" (api.mjs writes them so), never a
    // line that only ends so ("Main: no longer waits for: Q12 answered", a checkpoint "go on: Q12 answered"): such free words after the
    // last round made an answer already folded in count as new, so a ready step was not handed out and the Advisor got a refine word
    // for nothing.
    const said = history.findLastIndex(one => wordsOf(one).trimEnd() === `${id} answered`)
    let isAfter
    if (said >= 0 && last >= 0) isAfter = said > last
    else {
      const at = said >= 0 ? msOf(history[said].match(STAMP)?.[0]) : msOf(valueOf(ask, 'Since'))
      isAfter = writtenAt === null || at === null || at >= writtenAt
    }
    return isAfter ? [{ ...shown, answer: words === '' ? 'answered' : words }] : []
  })
}

/**
 * B1659: the asks under a step that closed (answered or withdrawn), `[{ id, since }]` by id, `since` the minute each closed.
 * The key of the step's refine block holds them (backlog.mjs `withAsks`), so once one closes, the block is asked about once
 * more (src/refineGate.mjs), and the cap of its words counts from the last of them. Not the refine's own questions (the
 * block holds their answers, and each new round withdraws the open ones) nor the decisions of an agreed how (`isHowDecision`).
 */
export const closedAsksOf = (items, step) => asksOfStep(items, valueOf(step, 'Id'))
  .filter(ask => valueOf(ask, 'State') !== 'open' && valueOf(ask, 'Via') !== 'refine' && !isHowDecision(ask, step))
  .map(ask => ({ id: valueOf(ask, 'Id'), since: valueOf(ask, 'Since') }))

/** B1666: an ask routed to the goal's recap, in the words every route writes (keptLook.mjs `routedWords`). */
const KEPT_WORDS = routedWords('recap')

/**
 * B1666 (chat 1's review): the open asks under a step that stopped holding it at some point, `[{ id, since }]` by id, `since` the minute
 * of the last time one did: held for the person's words (its newest hold line), or routed to the goal's recap after its filing (a look
 * kept later, by the partner's or the main chat's hand-over or a later pass). The key of the step's refine block holds them
 * (backlog.mjs `withAsks`, as `freed`) and the gate's rounds count from them (refineGate.mjs `countsFrom`), as B1659 does for a
 * closed ask: once an ask stops holding, the block is asked about once more, also when its one word went before the ask was filed.
 * An entry stays while the ask is open, so a released hold or a look no longer kept never brings back an old key. Not a look kept at
 * its filing (its routed line right after its "asked" line, in the same minute: makeAsk writes both in one call) nor one put under
 * the step only as it was kept ("autopilot: put under <step>" right after the routed line): neither held the step, so neither
 * changes its key. A later Autopilot pass that keeps a look filed in the same minute (Autopilot switched on within that minute)
 * reads as kept at filing: a known limit. Not the refine's own questions nor the decisions of an agreed how (`isHowDecision`), as
 * `closedAsksOf`. A writer whose name holds ": " is not read here (reportLines.mjs `wordsOf`): a known limit, as there.
 */
export const freedAsksOf = (items, step) => asksOfStep(items, valueOf(step, 'Id'))
  .filter(ask => valueOf(ask, 'State') === 'open' && valueOf(ask, 'Via') !== 'refine' && !isHowDecision(ask, step))
  .flatMap(ask => {
    const history = (ask.sections?.get('History') ?? []).map(line => String(line).trim())
    const held = heldAtMinute(ask)
    const kept = history.findLastIndex(line => wordsOf(line) === KEPT_WORDS)
    // Kept at its filing: makeAsk (api.mjs) writes the route's line right after the "asked (...)" line, in the same call and minute.
    const atFiling = kept > 0 && /^asked \(/.test(wordsOf(history[kept - 1])) && minuteOf(history[kept - 1]) === minuteOf(history[kept])
    // Put under this step only as it was kept (api.mjs `routeAsk` writes that line right after the routed one): it never held it.
    const placedNow = kept >= 0 && isPutUnder(wordsOf(history[kept + 1] ?? ''), valueOf(step, 'Id'))
    const keptLater = kept > 0 && !atFiling && !placedNow ? minuteOf(history[kept]) : null
    const since = [held, keptLater].filter(Boolean).sort().at(-1) ?? null
    return since === null ? [] : [{ id: valueOf(ask, 'Id'), since }]
  })

/**
 * B1666: whether an open ask holds back its step: not one held for the person's words (rule 15, Route asker: it asks nobody and
 * holds nothing until its chat re-asks, withdraws or releases it) nor a look the partner handed over that Autopilot keeps for the
 * recap (2026-11-02: it holds no worker and no refine). The ready list's line for blocking asks (guards.mjs `readyHold`), the
 * flow's rest and parked guards, the rest planner (parked.mjs `openAskIds`) and the recap wait (waitsOn.mjs) read this; a closed ask holds nothing here (an answer to fold in is `refineAsksOf`'s).
 */
export const holdsBack = ask => valueOf(ask, 'State') === 'open' && !isHeld(ask) && !isKeptLook(ask)

/**
 * B1666: the one rule for which open asks hold back a refined step: those that hold back the step (`holdsBack`), but for the
 * decisions an agreed how brings to the person (`isHowDecision`, with the step). `refined` (`openAsksOf`), the refine gate, the
 * ready list and the Advisor tab's Refine part (`refineAsksOf`) all go by it. One difference stays (chat 1 decides, B1666): a how's
 * decision marked blocking still holds the hand-out (readyHold's blocking line reads `holdsBack`), never `refined`.
 */
export const holdsRefined = (ask, step) => holdsBack(ask) && !isHowDecision(ask, step)

/**
 * The open asks under a step: `refined` is refused while one is, and a queue asked before the refine waits for them. Those that
 * hold back a refined step (`holdsRefined`): with the step itself (`step`), the decisions an agreed how brings to the person are
 * left out. A look kept for the recap is left out here, so only the step's done guard ("no open look", guards.mjs) still counts it.
 */
export const openAsksOf = (items, stepId, step = null) => asksOfStep(items, stepId).filter(ask => holdsRefined(ask, step))
