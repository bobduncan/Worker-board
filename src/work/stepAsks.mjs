// B309: a step's asks count as its refine questions. Seen live on 2026-10-18: the board sent the Advisor a fold round
// for B306 while its asks Q27 and Q28 (filed by its worker, not by the refine) were still open, because only the
// questions inside the refine block counted. Every ask under a step (`Of: <step>`) counts as one of its refine
// questions: open, the step waits for the person; answered since the block was last written, its answer waits for the
// Advisor's next round, as an answered question in the block does. PURE.

import { HOLD_ROUTE } from './askHold.mjs'
import { valueOf } from './item.mjs'
import { isKeptLook } from './keptLook.mjs'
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
 * open ask under it, and every one answered since its refine block was last written (but the refine's own questions,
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
    if (state === 'open') return [{ ...shown, answer: null }]
    // The refine's own question (`Via: refine`) stands in the block with its answer: answered, it counts there only.
    if (state !== 'answered' || valueOf(ask, 'Via') === 'refine') return []
    const words = (ask.sections.get('Answer') ?? []).join(' ').trim()
    // A do asks for an action, not a choice: its answer (a go, "after B986, on chat 1's go") changes no part of the refine, so it
    // waits for no fold round. Seen live 2026-11-04 (chat 1): B986 sat 4 h on "waits for the partner to fold in the answer to Q637"
    // after Main had answered its do, and three steps waited behind it, with nothing to fold. A no ("No, merge it into B5 instead")
    // may change the work: that one still waits for the fold (the review).
    if (valueOf(ask, 'Asks') === 'do' && answerReading(words) !== 'no') return []
    const said = history.findLastIndex(one => one.endsWith(`: ${id} answered`))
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

/**
 * The open asks under a step: `refined` is refused while one is, and a queue asked before the refine waits for them.
 * With the step itself (`step`), the decisions an agreed how brings to the person are left out (`isHowDecision`). And a look the partner
 * handed over that Autopilot keeps for the recap (2026-11-02): it holds no worker and no refine, so only the step's done guard ("no open
 * look", guards.mjs) still counts it. Rule 15: and an ask held for the person's words (Route asker) asks nobody and holds nothing.
 */
export const openAsksOf = (items, stepId, step = null) => asksOfStep(items, stepId).filter(ask => valueOf(ask, 'State') === 'open' && valueOf(ask, 'Route') !== HOLD_ROUTE && !isHowDecision(ask, step) && !isKeptLook(ask))
