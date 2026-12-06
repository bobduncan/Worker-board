// B296: the flow as data, `<work>/flow.json` (spec 2026-10-17, section 4): per kind of item its states and its moves,
// who makes each move (`by`: a role from the list of chats, `person` or `server`) and what must hold first (`when`, a
// guard of guards.mjs). Changing the file changes the order; no code.

import { ACTIONS, GIVE_BACK_GUARD, GIVE_GUARD, GUARD_WHY, GUARDS } from './guards.mjs'
import { valueOf } from './item.mjs'

export { GIVE_BACK_GUARD, GIVE_GUARD }

/**
 * Today's agreement, the default when the store has no flow.json; examples/work/flow.json is its text. A move added here reaches
 * a project that has its own flow.json through `npm run setup` (src/flowSetup.mjs), on the person's y.
 */
export const DEFAULT_FLOW = {
  step: {
    states: ['new', 'refined', 'queued', 'taken', 'in progress', 'waiting on you', 'in line', 'review', 'done', 'dropped'],
    moves: [
      { from: 'new', to: 'refined', by: 'advisor', when: 'refined is ready' },
      // Redesign Part 2 (2026-10-25): the board hands out all work. It gives a ready task to an idle worker (queued, for
      // that worker), takes it back when it is not taken in time, and puts the tasks queued before the redesign back.
      { from: 'refined', to: 'queued', by: 'server', sets: ['Owner'], when: GIVE_GUARD },
      { from: 'queued', to: 'taken', by: 'server', when: 'Blocked by all done and Owner free', then: 'wake Owner' },
      { from: 'queued', to: 'taken', by: ['worker', 'advisor', 'main'], when: 'Blocked by all done' },
      { from: 'queued', to: 'refined', by: 'server' },
      { from: 'queued', to: 'new', by: 'server' },
      { from: 'taken', to: 'in progress', by: ['worker', 'advisor', 'main'] },
      { from: 'in progress', to: 'waiting on you', by: ['worker', 'advisor', 'main'], when: 'an ask with Blocking yes is open' },
      { from: 'in progress', to: 'waiting on you', by: 'server', when: 'its worker rests on an open ask' },
      { from: 'waiting on you', to: 'in progress', by: 'server', when: 'its asks are answered', then: 'wake Owner' },
      // Signals change 3 (the person's yes, 2026-11-01): the board gives a held step back to refined, its checkpoint kept:
      // its holder did not go on (taken, in progress), or left the list (waiting on you too). Its guard holds only on the
      // give-back path of the work API (api.mjs `giveBackHeld`); the reconciler never applies it.
      { from: 'taken', to: 'refined', by: 'server', when: GIVE_BACK_GUARD },
      { from: 'in progress', to: 'refined', by: 'server', when: GIVE_BACK_GUARD },
      { from: 'waiting on you', to: 'refined', by: 'server', when: GIVE_BACK_GUARD },
      // B1657 (F106): and a step in review back with its worker after a failed check (the one rule), when that worker did not go on.
      { from: 'review', to: 'refined', by: 'server', when: GIVE_BACK_GUARD },
      { from: 'in progress', to: 'review', by: ['worker', 'advisor', 'main'], then: 'check: base equals remote, branch gone, result named' },
      { from: 'review', to: 'review', by: ['worker', 'advisor', 'main'], then: 'check: base equals remote, branch gone, result named' },
      // P3, the go-live line (chat 1's go, 2026-11-28): a reviewed board branch waits in the line, its worker free (src/work/goliveLine.mjs).
      // The worker puts it in (the work action `line`); the line lands it (→ review, the check as after a report) or returns it
      // (→ refined, first in the hand-out); the main chat or the person takes it out (→ refined as well, back to its builder first).
      { from: 'in progress', to: 'in line', by: 'worker' },
      { from: 'in line', to: 'review', by: 'server', then: 'check: base equals remote, branch gone, result named' },
      { from: 'in line', to: 'refined', by: ['server', 'main', 'person'] },
      { from: '*', to: 'done', by: 'person' },
      // The review of Autopilot v2 (2026-11-04): the person's Undo of an Accept decided for them puts the step back in review.
      { from: 'done', to: 'review', by: 'person' },
      { from: 'review', to: 'done', by: 'server', when: 'the check passed and no ask of kind look is open' },
      { from: '*', to: 'dropped', by: ['person', 'main'] },
    ],
  },
}

/**
 * Redesign Part 2: whether the flow lets the board hand out a task: it names the server's move refined → queued with the
 * give's guard. A project's older flow.json does not until its rollout; the board then gives nothing and says so.
 */
export const flowHandsOut = flow => (flow?.step?.moves ?? []).some(move => move.from === 'refined' && move.to === 'queued'
  && (Array.isArray(move.by) ? move.by : [move.by]).includes('server') && move.when === GIVE_GUARD)

/** The states of the kinds the flow does not hold: an ask, an instruction, a note (spec section 3), an incident. */
const FIXED_STATES = {
  ask: ['open', 'answered', 'withdrawn'], instruction: ['open', 'closed'], note: ['unread', 'read'],
  // The supervisor (spec 2026-10-24): an incident's states ("fix" while its Fix step is under way, shown "fix B<n>"). Signals
  // change 6 (B915): "with the supervisor" (its judge word arrived; "with the advisor" stays readable for the records before
  // the change) and "gone" (not seen for an hour of running time: it closed itself).
  incident: ['open', 'with the supervisor', 'with the advisor', 'fix', 'fixed', 'came back', 'closed', 'gone'],
}

const byList = by => (Array.isArray(by) ? by : [by])

/** A flow.json's text → `{ flow, problem }`: the flow, or the default with one line saying what is wrong. */
export function parseFlow(text) {
  let raw
  try {
    raw = JSON.parse(String(text).replace(/^﻿/, ''))
  } catch (error) {
    return { flow: DEFAULT_FLOW, problem: `flow.json is no JSON: ${error.message}` }
  }
  const problem = flowProblem(raw)
  return problem === null ? { flow: raw, problem: null } : { flow: DEFAULT_FLOW, problem }
}

function flowProblem(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return 'flow.json must hold one object, { "step": { ... } }'
  for (const [kind, part] of Object.entries(raw)) {
    if (part === null || typeof part !== 'object' || !Array.isArray(part.states) || !Array.isArray(part.moves)) return `flow.json: "${kind}" needs "states" and "moves"`
    for (const move of part.moves) {
      if (move === null || typeof move !== 'object') return `flow.json: a move of "${kind}" is no object`
      for (const state of [move.from, move.to]) {
        if (state !== '*' && !part.states.includes(state)) return `flow.json: the ${kind} state "${state}" is not in its states`
      }
      if (byList(move.by).length === 0 || !byList(move.by).every(one => typeof one === 'string' && one !== '')) return `flow.json: a move of "${kind}" to "${move.to}" names nobody in "by"`
      if (move.when !== undefined && GUARDS[move.when] === undefined) return `flow.json: no guard is called "${move.when}"`
      if (move.then !== undefined && !ACTIONS.includes(move.then)) return `flow.json: no action is called "${move.then}"`
    }
  }
  return null
}

/** The states an item of `kind` passes, in order. */
export function statesOf(flow, kind) {
  return flow[kind]?.states ?? FIXED_STATES[kind] ?? []
}

const VERBS = { refined: 'refines', queued: 'queues', taken: 'takes', 'in progress': 'starts', 'waiting on you': 'asks on', 'in line': 'puts in the go-live line', review: 'reports', done: 'closes', dropped: 'drops' }

/**
 * Whether `by` may move `item` to `to` now: `{ ok, why }`. `why` is one line naming the item and what is missing:
 * no such move, who may make it, or the guard that does not hold.
 */
export function mayMove(flow, item, to, by, ctx = {}) {
  const id = valueOf(item, 'Id') ?? '?'
  const kind = valueOf(item, 'Kind') ?? 'step'
  const from = valueOf(item, 'State')
  // B304: a move to the state it is in is made only when the flow names it so (review → review: reported again).
  const moves = (flow[kind]?.moves ?? []).filter(move => move.to === to && (to === from ? move.from === from : move.from === from || move.from === '*'))
  if (moves.length === 0) return { ok: false, why: `${id}: no move from ${from} to ${to} (flow.json)` }
  const mine = moves.filter(move => byList(move.by).includes(by))
  if (mine.length === 0) {
    // B303: the board's own moves are named only when nobody else may make that move.
    const all = [...new Set(moves.flatMap(move => byList(move.by)))]
    const who = (all.some(one => one !== 'server') ? all.filter(one => one !== 'server') : all).join(' or ')
    return { ok: false, why: `${id}: only ${who} ${VERBS[to] ?? `moves to ${to}`} a ${kind} (flow.json)` }
  }
  const held = mine.find(move => move.when === undefined || GUARDS[move.when]?.(item, ctx) === true)
  if (held !== undefined) return { ok: true, why: null }
  // B378: a guard that can say more names it (the two overlapping paths).
  const more = GUARD_WHY[mine[0].when]?.(item, ctx) ?? null
  return { ok: false, why: `${id}: "${mine[0].when}" does not hold (flow.json)${more === null ? '' : `: ${more}`}` }
}

/** The moves out of the item's state: where to, who makes it, and what must hold. */
export function nextMoves(flow, item) {
  const kind = valueOf(item, 'Kind') ?? 'step'
  const from = valueOf(item, 'State')
  return (flow[kind]?.moves ?? [])
    .filter(move => (move.from === from || move.from === '*') && move.to !== from)
    .map(move => ({ to: move.to, by: byList(move.by), when: move.when ?? null }))
}
