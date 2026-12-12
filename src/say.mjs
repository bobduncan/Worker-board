// Checks what the page sends before it is kept for delivery. What passes here will be typed into a chat as the
// person's own words, so it must be addressed to a chat on the board and, when it answers a request, fit that
// request: a verdict for work to verify, "done" for something only the person can do, words for a question.

import { isMarkOnly } from './history.mjs'
import { refinedKey } from './backlog.mjs'
import { roundsWrittenOf } from './work/reportLines.mjs'
import { doneWhenText } from './goals.mjs'
import { blockTitlesFor, brainstormFixWords, brainstormStrandedWords, leftOutKey } from './brainstorm.mjs'
export { brainstormFixWords, brainstormStrandedWords }
import { cannotWakeWhy, wakeIdsOf } from './ownChat.mjs'
import { SWITCH_MODES, partnerEffortWords } from './partnerEffort.mjs'
import { RECHECK_HEAD } from './rounds.mjs'
import { stoppedOf } from './stopped.mjs'
import { SYNC_BOARD, lastSyncAnswer } from './sync.mjs'
import { isTalkPicture } from './talkPicture.mjs'
import { OWNER_ROLE, isOwnerName, isTalkWord, talkPartnerOf } from './talkPartner.mjs'
import { isHolding } from './work/pause.mjs'
import { chatWaitWords, isChatWait, isRecapWait, recapSuspensionWords } from './work/waitsOn.mjs'
import { assetWaitWords, isAssetWait } from './work/assetWait.mjs'

const refuse = (status, why) => ({ ok: false, status, why })

/** B124: why the board asks the main chat for workers, in the words it types. */
// Redesign Part 2: `board`, the board's own ask when ready tasks wait and no worker is free (work/handOut.mjs).
const SPAWN_WHY = { alone: 'no worker is in the list', button: 'asked with the button', board: 'ready tasks wait and no worker is free' }

/** B124: the word that asks the main chat for `count` workers. The main chat names, briefs and starts them. */
export const spawnWords = (to, count, why) => ({
  to, ask: null, step: null, title: null, version: null, verdict: null, command: 'spawn', count, why,
  text: `spawn workers\nCount: ${count}\nWhy: ${SPAWN_WHY[why]}`,
})

const pad = value => String(value).padStart(2, '0')
const timeOfDay = ms => `${pad(new Date(ms).getHours())}:${pad(new Date(ms).getMinutes())}`
/** A name or a title from a file a chat wrote: one short plain line without quotes. */
const plainLine = value => String(value ?? '').replace(/["“”]/g, '').replace(/\s+/g, ' ').trim().slice(0, 80)

/**
 * B143: what a worker's lane says it is doing, in one line for the main chat ("working on B140 "Sheet", step 2 of
 * 4; 1 step queued for it: B141"), and whether it is free: free, and nothing queued for it. A worker the board
 * cannot read is not free either.
 */
export function workerState(lane) {
  const task = lane.task ?? null
  const what = task === null ? null : [task.stepId ?? null, task.text ? `"${plainLine(task.text)}"` : null].filter(Boolean).join(' ') || null
  const on = what === null ? '' : Number.isInteger(task.step) && Number.isInteger(task.steps) ? `${what}, step ${task.step} of ${task.steps}` : what
  const until = Number.isFinite(lane.suspended?.until) ? ` until ${timeOfDay(lane.suspended.until)}` : ''
  const words = {
    free: 'free',
    working: on === '' ? 'working' : `working on ${on}`,
    waiting: on === '' ? 'waiting for you' : `waiting for you, on ${on}`,
    suspended: `${isChatWait(lane.suspended) ? `suspended on purpose: ${chatWaitWords(lane.suspended)}` : isRecapWait(lane.suspended) ? `suspended on purpose: ${recapSuspensionWords(lane.suspended)}` : isAssetWait(lane.suspended) ? `suspended on purpose: ${assetWaitWords(lane.suspended)}` : lane.suspended?.by === 'parked' ? `suspended on purpose until ${lane.suspended.on.join(' and ')} done` : `suspended for the limit${until}`}${on === '' ? '' : `, on ${on}`}`,
    // The review of chat-reports: a chat that reported idle with its task open says that, not more.
    interrupted: `${lane.report?.state === 'idle' ? 'idle with its task open' : 'cut off in the middle of its turn'}${on === '' ? '' : `, on ${on}`}`,
    // B315: its card was left "working" by a quit app; its process does not run. A reporting chat says why.
    off: `not running${typeof lane.offWhy === 'string' ? ` (${lane.offWhy})` : ''}${on === '' ? '' : `, on ${on}`}`,
  }[lane.state] ?? 'unknown to the board'
  const queue = (lane.queue ?? []).map(step => step.id ?? `"${plainLine(step.title)}"`)
  const queued = queue.length === 0 ? '' : `; ${queue.length} ${queue.length === 1 ? 'step' : 'steps'} queued for it: ${queue.join(', ')}`
  return { words: `${words}${queued}`, isFree: lane.state === 'free' && queue.length === 0 }
}

/**
 * B143: the word that asks the main chat to remove a worker: stop it at a safe point, take it out, hand its queue on. B1619: `why` the
 * reason in its Why line (the button's by default; the leave of a marked worker names its last step).
 */
export const removeWords = (to, name, state, why = 'removed with the button') => ({
  to, ask: null, step: null, title: null, version: null, verdict: null, command: 'remove', about: name,
  text: `remove worker\nName: ${name}\nState: ${state}\nWhy: ${why}`,
})

/**
 * B1619: the Why of the leave's remove word: what made the leave due (leaving.mjs `fileDue`'s why: "B1601 is done", "B1601 is no longer
 * its: it has none left", "B1601 waits only for your answer") and where the mark came from (the button, or the limit).
 */
export const leaveWhy = leave => {
  const cause = typeof leave.why === 'string' && leave.why !== '' ? leave.why : `${leave.lastStep ?? 'its last step'} no longer holds it`
  const words = leave.lastStep !== null && cause === `${leave.lastStep} is done` ? `finished its last step ${leave.lastStep}` : cause
  return `${words} (${leave.origin === 'limit' ? 'more workers than "Workers at most"' : 'Finish its task, then remove'})`
}

/** B83: a step's id and title as the words name it: one plain line. */
const stepLine = step => `${step.id} ${String(step.title ?? '').replace(/["“”]/g, '').replace(/\s+/g, ' ').trim().slice(0, 160)}`

/**
 * B83: the words that ask the main chat to stop a worker's task, to move a queued step to another worker, or to take
 * it out of its queue. The person, 2026-10-14: stop "A" (the worker reaches a safe point: work committed and pushed,
 * nothing new started) and "A" (the main chat makes the change: it writes the backlog and tells the worker).
 */
const stopWords = (to, name, task) => ({
  to, ask: null, step: null, title: null, version: null, verdict: null, command: 'stop', about: name,
  text: `stop task\nName: ${name}\nTask: ${task}\nWhy: stopped with the button`,
})
/** B438: why a queued step waits, as the board shows it (state.mjs `whyNot`), in a few words for the main chat. */
const WAITS = {
  limit: why => `the ${why.limit === 'week' ? 'weekly' : '5-hour'} limit is full`,
  suspended: () => 'its worker is suspended',
  after: why => `after ${(why.steps ?? []).length > 0 ? why.steps.join(', ') : plainLine(why.words)}`,
  nobody: () => 'no worker',
  busy: () => 'its worker is busy',
  you: () => 'its worker waits for you',
  cut: () => 'its worker was cut off',
  off: () => 'its worker does not run',
  // Redesign Part 2: given to its free worker, which takes it now; or pinned to it, which the board gives it.
  ready: why => (why.isPinned === true ? 'pinned to its worker, given once nothing holds it' : 'given, its worker takes it now'),
}
/** Redesign Part 2: the board's ready list (state.mjs `readyList`) for the main chat: each task, and whom it is kept for. */
const readyWords = list => ((list?.ready ?? []).length === 0 ? 'none' : list.ready.map(one => `${one.id}${one.pinned !== null ? ` (pinned to ${plainLine(one.pinned)})` : one.keptFor !== null ? ` (kept for ${plainLine(one.keptFor)})` : ''}`).join(', '))
const stepsWords = steps => ((steps ?? []).length === 0 ? 'none' : steps.map(step => {
  const wait = step.why === null || step.why === undefined ? null : WAITS[step.why.reason]?.(step.why) ?? plainLine(step.why.reason)
  return `${step.id ?? `"${plainLine(step.title)}"`}${wait === null ? '' : ` (${wait})`}`
}).join(', '))
/**
 * B438: a chat's open asks as the board shows them: for the person (one asked with the app's question form is answered
 * in its chat only), and with the partner.
 */
const asksWords = (name, state) => [
  ...(state.forYou ?? []).filter(need => need.from === name && (need.canAnswer === true || need.isForm === true))
    .map(need => `${need.workId ?? need.id} ${need.isForm === true ? 'in its chat' : 'for you'}`),
  ...[...new Set([...(state.withPartner ?? []).filter(one => one.from === name).map(one => one.id)])].map(id => `${id} with the partner`),
].join(', ') || 'none'
/** B438, the review: the steps the store holds for the chat (state.mjs `storeSteps`), whatever its card says. */
const storeWords = steps => ((steps ?? []).length === 0 ? 'none' : steps.map(step => `${step.id} ${plainLine(step.title)} (${step.state})`).join('; '))
/** B438, the review: the reconciler's flags on the lane (stuck, not taken, card, waits), the board's own sync signals. */
const flagsWords = flags => (flags ?? []).map(flag => String(flag.text ?? flag.kind ?? '').replace(/\s+/g, ' ').trim()).filter(Boolean).join(' · ') || 'none'
const cardWords = lane => {
  const task = lane.task ?? null
  if (task === null) return 'empty'
  const parts = [[task.stepId ?? null, `"${plainLine(task.text)}"`].filter(Boolean).join(' ')]
  if (Number.isInteger(task.step) && Number.isInteger(task.steps)) parts.push(`step ${task.step} of ${task.steps}`)
  if (lane.eta?.isOver === true) parts.push('over its time')
  else if (Number.isFinite(lane.eta?.leftMs)) parts.push(`about ${Math.round(lane.eta.leftMs / 60_000)} min left`)
  return parts.join(', ')
}
const PAUSES = { pausing: 'the board pauses all chats', resuming: 'the board resumes all chats' }
const pauseWords = (lane, state) => [
  lane?.state === 'suspended' && isChatWait(lane.suspended) ? `suspended on purpose: ${chatWaitWords(lane.suspended)}`
    : lane?.state === 'suspended' && isRecapWait(lane.suspended) ? `suspended on purpose: ${recapSuspensionWords(lane.suspended)}`
    : lane?.state === 'suspended' && isAssetWait(lane.suspended) ? `suspended on purpose: ${assetWaitWords(lane.suspended)}`
    : lane?.state === 'suspended' && lane.suspended?.by === 'parked' ? `suspended on purpose until ${lane.suspended.on.join(' and ')} done`
    : lane?.state === 'suspended' ? `suspended for the limit${Number.isFinite(lane.suspended?.until) ? ` until ${timeOfDay(lane.suspended.until)}` : ''}${lane.suspended?.isBack === true ? ', the limit is back' : ''}` : null,
  Object.hasOwn(PAUSES, state.pause?.state ?? '') ? `${PAUSES[state.pause.state]}${Number.isFinite(state.pause.since) ? ` (since ${timeOfDay(state.pause.since)})` : ''}` : null,
].filter(Boolean).join('; ') || 'none'
const limitsWords = limits => [['fiveHour', '5-hour'], ['week', 'week']]
  .map(([key, name]) => (Number.isFinite(limits?.[key]?.used) ? `${name} ${Math.round(limits[key].used)}%${limits[key].level === 'full' ? ' (full)' : ''}` : `${name} unknown`)).join(', ')
const RUNNING = new Map([[true, 'yes'], [false, 'no']])

/**
 * B438: the word that asks the main chat to check whether the board and a worker (`lane`), or the whole board (`lane`
 * null), are in sync, with what the board shows: the worker's state, whether its process runs, the steps the store
 * holds for it, its card, its queue with why each step waits, its open asks, the board's flags on its row, a pause, and
 * the limits. The main chat compares it, fixes what it can and answers with a note `Sync check of <name>: ...`
 * (roles/main.md, "Check sync").
 */
/**
 * B465: what the board's own list (src/supervisor) found and did when the button was pressed, for the main chat,
 * which checks what the list does not know: one line, each finding with its status, at most twelve.
 */
const boardCheckWords = list => {
  if (list === null || list === undefined || !Array.isArray(list.rows)) return []
  // Worktree clean-up: what the board only lists (Left, a worktree a step holds) is no news for the main chat.
  const told = list.rows.filter(row => row.status !== 'Left')
  const rows = told.slice(0, 12).map(row => `${row.status}: ${plainLine(row.text)}`)
  const more = told.length > 12 ? [`and ${told.length - 12} more`] : []
  return [`Board's own check (${timeOfDay(list.at)}): ${[...rows, ...more].join(' · ') || 'nothing stuck'}; ${list.fine} checks fine`]
}

const syncWords = (to, lane, state) => {
  const lines = lane !== null ? [
    `check sync ${plainLine(lane.name)}`,
    `State: ${workerState({ ...lane, queue: [] }).words}`,
    `Running: ${RUNNING.get(lane.isRunning) ?? 'unknown'}`,
    `Steps in the store: ${storeWords(lane.storeSteps)}`,
    `Card: ${cardWords(lane)}`,
    `Queue: ${stepsWords(lane.queue)}`,
    `Open asks: ${asksWords(lane.name, state)}`,
    `Flags: ${flagsWords(lane.flags)}`,
    `Pause: ${pauseWords(lane, state)}`,
  ] : [
    `check sync ${SYNC_BOARD}`,
    ...(state.chats ?? []).filter(one => !one.isMain && !one.isLeftover)
      .map(one => [
        `${plainLine(one.name)}: ${workerState({ ...one, queue: [] }).words}`, `store ${(one.storeSteps ?? []).map(step => `${step.id} (${step.state})`).join(', ') || 'none'}`,
        `queue ${stepsWords(one.queue)}`, `asks ${asksWords(one.name, state)}`, ...((one.flags ?? []).length === 0 ? [] : [`flags ${flagsWords(one.flags)}`]),
      ].join('; ')),
    // Redesign Part 2: the board's ready list, in its order, and why each waits.
    `Ready for a worker: ${readyWords(state.readyList)}`,
    `Board flags: ${(state.workFlags ?? []).map(flag => String(flag).replace(/\s+/g, ' ').trim()).join(' · ') || 'none'}`,
    `Pause: ${pauseWords(null, state)}`,
  ]
  const about = lane === null ? SYNC_BOARD : lane.name
  return {
    to, ask: null, step: null, title: null, version: null, verdict: null, command: 'sync', about,
    // B438, the review: the newest answer there was when it was asked; only a newer one answers this check.
    seen: lastSyncAnswer(state.information, about, state.restart?.main ?? null),
    text: [...lines, `Limits: ${limitsWords(state.limits)}`, ...boardCheckWords(state.syncList), 'Why: the person pressed "Check now" on the worker board'].join('\n'),
  }
}
/** Focus 2: the first line of each word of the Focus page to the partner (spec 2026-10-18, section 6). */
const FOCUS_HEADS = { 'vibe-agreed': 'goal definition: agreed', 'vibe-not-yet': 'goal definition: not yet', 'how-go': 'how: go', 'how-not-yet': 'how: not yet', 'vibe-there-yes': 'goal definition there: yes', 'vibe-there-no': 'goal definition there: no', undo: 'undo:', talk: 'talk:', 'done-when': 'done when:', 'goal-recheck': 'goal re-check:', 'goal-demo': 'goal demo:' }
export const FOCUS_COMMANDS = ['focus', 'backup', ...Object.keys(FOCUS_HEADS)]

/**
 * Focus 2 (spec 2026-10-18, sections 3 and 6): the person's word from the Focus page to the partner (the chat the
 * setting `advisor` names), typed as the person's own. `focus: G<n> <title>` with the talk's thread, the stage it stands
 * at and the partner's job; `goal definition: agreed`, `goal definition: not yet`, `how: go`, `how: not yet` with the goal and the thread,
 * the not-yets with the person's words. The board made the change in goals.md before (src/focus.mjs). Focus 3:
 * `goal definition there: yes` and `goal definition there: no` (with the words) likewise; `undo: <line>` with the goal and the daily note.
 * Focus 4: `talk: <words>` with the goal and the thread, from the run's talk bar while the partner has the turn.
 * B354: `done when: G<n> <title>` with the partner's job (and the person's `Words:` for a goal they just wrote): write
 * the goal's Done when line, so it can become the focus and get its tick.
 */
export function focusWords(command, { to, goal, thread, stage = null, words = null, job = null, note = null, rows = [] }) {
  const about = `${goal.id} ${plainLine(goal.title)}`
  const lines = command === 'focus'
    ? [`focus: ${about}`, `Thread: ${thread}`, `Stage: ${stage}`, `Your job: ${job}, "The focus"`]
    // Focus 3: the person's Undo of a line of the partner's daily note `note`.
    // The backup focus (2026-11-24): draft the goal definition and the how of the goal that comes after the focus, for the person's Go.
    : command === 'backup' ? [`backup focus: ${about}`, `Done when: ${doneWhenText(goal).replace(/\s+/g, ' ').trim()}`, `Your job: ${job}, "The backup focus"`]
    : command === 'undo' ? [`undo: ${String(words).replace(/\s+/g, ' ').trim()}`, `Goal: ${about}`, `Note: ${note}`]
    // Focus 4: the person's words from the run's talk bar while the partner has the turn.
    : command === 'talk' ? [`talk: ${String(words).replace(/\s+/g, ' ').trim()}`, `Goal: ${about}`, `Thread: ${thread}`]
    : command === 'done-when' ? [`done when: ${about}`, ...(words === null ? [] : [`Words: ${String(words).replace(/\s+/g, ' ').trim()}`]), `Your job: ${job}, "Done when"`]
    // B358: the goal's re-check before its tick, against its Done when and its goal definition.
    // Work blocks (2026-10-31): a goal without its one line is checked against its blocks' done-when lines.
    : command === 'goal-recheck' ? [`goal re-check: ${about}`, `Done when: ${doneWhenText(goal).replace(/\s+/g, ' ').trim()}`, ...((goal.vibe ?? []).length === 0 ? [] : [`Goal definition: ${goal.vibe.map(one => String(one).replace(/\s+/g, ' ').trim()).join(' · ')}`]), `Your job: ${job}, "The goal re-check"`]
    // B677: the goal demo before "Did we reach the goal?": the list and the picture, then its Demo line (`again` the number of the word).
    : command === 'goal-demo' ? [`goal demo: ${about}${words === null ? '' : ` (again: ${words === 'by you' ? 'you asked' : `word ${words}`})`}`, `Done when: ${doneWhenText(goal).replace(/\s+/g, ' ').trim()}`,
      // Autopilot (the coordinator's ruling, 2026-10-31): a step in review that waits for the person's verdict at the recap gets a row of its own.
      ...((rows ?? []).length === 0 ? [] : [`Own rows: give each of these steps a row of its own, its id in "steps", so the person's verdict on it closes what waits for the recap: ${rows.map(one => `${one.step}${(one.asks ?? []).length === 0 ? '' : ` (${one.asks.join(', ')})`}`).join(', ')}`]),
      `Your job: ${job}, "The goal demo"`]
    : [FOCUS_HEADS[command], `Goal: ${about}`, `Thread: ${thread}`, ...(words === null ? [] : [`Words: ${String(words).replace(/\s+/g, ' ').trim()}`])]
  return { to, ask: null, step: null, title: null, version: null, verdict: null, command, about: goal.id, text: lines.join('\n') }
}

/**
 * Plan (2026-10-19): the Plan part's word to the partner about an answer of the product plan: `plan: P5 confirmed`
 * (the answer is the person's decision now) or `plan: P5 change` with their words (the partner rewrites the answer).
 * The partner writes the page (roles/partner.md, "The plan interview"), except the person's own decisions: the board writes
 * those first (src/planMoves.mjs `planDecide`), and `written` makes the word say so.
 */
export function planWords(command, { to, id, words = null, job, written = false, start = null }) {
  const said = String(words ?? '').replace(/\s+/g, ' ').trim()
  // 2026-11-09 (reactive board, brief A): the person's own decisions are written into the plan by the board before this word
  // goes out; the word says so, and the partner goes on from it without writing it again.
  const done = {
    'plan-confirm': `The person confirmed ${id}; it is written in the plan. Go on from it.`,
    'plan-settled': `The person marked ${id} good enough; it is written in the plan. Go on from it.`,
    'plan-marks': 'The person marked these features; the marks are written in the plan. Go on from them: run your "Plan changes" check for each marked feature and place it again (a changed mark moves its Milestone).',
    'plan-goals-confirm': 'The person confirmed these goals; they are written in the plan. Go on from them.',
    'plan-standards-confirm': 'The person confirmed these standards; they are written in the plan. Go on from them.',
    'plan-tradeoff': `The person chose ${said} for ${id}; it is written in the plan. Go on from it.`,
    'plan-not-now': `The person put ${id} on not now; it is written in the plan. Go on from it.`,
  }[command]
  const wrote = written && done !== undefined ? [`${done} The board wrote the lines: do not write them again, and commit and push the page as the game's repository says.`] : []
  const head = {
    // The trial's gap 1 (2026-10-24): the empty Vision tab's start slide, what the person builds and their words: the
    // interview begins, with P1 partly answered.
    'plan-start': said === '' ? ['plan interview'] : ['plan interview', `Start: ${said}`],
    'plan-confirm': [`plan: ${id} confirmed`],
    // Vision: an open answer the partner has not asked yet: the person wants its options, as a question to pick from.
    'plan-ask': [`plan: ${id} ask`],
    'plan-change': [`plan: ${id} change`, `Words: ${said}`],
    // Vision (2026-10-19): Go deeper on a vision card; the feature marks and the goal confirms, each sent in one word;
    // a feature the person misses; their words on the whole goal preset; the goals into the goal map.
    'plan-deeper': [`plan: ${id} deeper`],
    'plan-marks': ['plan: features marked', `Marks: ${said}`],
    'plan-feature-add': ['plan: feature add', `Words: ${said}`],
    'plan-goals-confirm': ['plan: goals confirmed', `Goals: ${said}`],
    'plan-goals-change': ['plan: goals change', `Words: ${said}`],
    'plan-goals-agree': ['plan: goals agreed'],
    // Standards (2026-10-20): "Good enough" on a vision card; the standards step proposed, the confirms in one word,
    // the person's words on the whole, a kind measured against its bar, the gaps into goals.
    'plan-settled': [`plan: ${id} settled`],
    'plan-standards': ['plan: standards'],
    'plan-standards-confirm': ['plan: standards confirmed', `Standards: ${said}`],
    'plan-standards-change': ['plan: standards change', `Words: ${said}`],
    'plan-standards-agree': ['plan: standards agreed'],
    'plan-measure': [`plan: ${id} measure`],
    // The new order (2026-10-21): check the whole plan for what is missing; propose the next focus (with the person's
    // words when they want another).
    'plan-check': ['plan: check'],
    'plan-focus': said === '' ? ['plan: focus'] : ['plan: focus', `Words: ${said}`],
    // Tradeoffs (2026-10-21): weigh every complex feature later or not sure; the person's choice for one.
    'plan-tradeoffs': ['plan: tradeoffs'],
    'plan-tradeoff': [`plan: ${id} tradeoff`, `Choice: ${said}`],
    // 2026-10-24: lay the plan in the strategy the person chose; a goal or milestone they set aside for now.
    'plan-strategy': ['plan: strategy', `Strategy: ${said}`],
    'plan-not-now': [`plan: ${id} not now`],
  }[command]
  // P4c: the person's own words stay on the word (`said`), so a Send again of a late word types them again, whatever the box holds now.
  return { to, ask: null, step: null, title: null, version: null, verdict: null, command, about: id === '' ? 'plan' : id, ...(said === '' ? {} : { said }), ...(command === 'plan-start' && start !== null ? { startKind: start.kind, ownWords: start.words } : {}), text: [...head, ...wrote, `Your job: ${job}, "The plan interview"`].join('\n') }
}

/**
 * B233: the word that asks the Advisor to refine a step of the backlog: say the problem the step solves or its goal,
 * and ask what it needs to know, as the step's refine block (roles/partner.md, "Refine a step"). `round` is the round
 * it writes; from round 2 on, the person's answers and feedback stand in the block already. B1659: of a step on the ready
 * list whose round is still open, the word names that round (`openRoundWords`); its `Round:` line and its `round` stay the
 * next round's: a word is answered once its round is written (work/refineWait.mjs `isBlockWritten`), and the open one is.
 */
export const refineWords = (to, step, round) => ({
  to, ask: null, step: null, title: null, version: null, verdict: null, command: 'refine', about: step.id, round,
  // B293: a ready step refined again holds no new answers: it is checked again. B309: answers to the asks under the
  // step stand in the asks, not in the block: the words name them.
  text: `refine step\nStep: ${stepLine(step)}\nRound: ${round}${round === 1 ? '' : answeredAsks(step).length > 0
    ? `\nThe person answered ${answeredAsks(step).join(', ')} under the step: fold the answers in${step.refined?.ready === true ? '' : ', with what the refine block holds'}.`
    : step.refined?.ready === true
      ? '\nThe step is ready: check it again against the backlog and the goals.'
      : isRoundOpen(step) && !hasWords(step.refined) ? '' : '\nThe answers and feedback are written in the step\'s refine block.'}${openRoundWords(step)}${anotherWayWords(step)}`,
})

/** B1659: whether a step is on the ready list (refined in the store) with its refine round still open: `refined` makes it ready. */
const isRoundOpen = step => step.item?.state === 'refined' && (step.refined ?? null) !== null && step.refined.ready !== true
const openRoundWords = step => (isRoundOpen(step) ? `\nRound ${step.refined.round} is open: call refined; write a new round only if something changed.` : '')
/** B1659: whether the block holds words of the person's (an answer, feedback, an accept): each new round starts without them. */
const hasWords = refined => refined.questions.some(question => question.answer !== null) || refined.feedback.length > 0 || refined.accepted !== null

/**
 * B664: the open fix of a chain with two tries behind it: the word says to refine it another way (roles/partner.md, "Two
 * rounds, then another way"), its what starting with "Tried before:".
 */
const anotherWayWords = step => ((step.item?.what ?? []).some(one => /^Two rounds, then another way\b/.test(one))
  ? '\nTwo rounds, then another way: this fix\'s chain failed its check twice. Refine it another way, and start its what with "Tried before: <each way, its score, why it fell short>".'
  : '')

/** B309: the ids of the asks under a step answered since its refine block was written (backlog.mjs `withAsks`). */
const answeredAsks = step => (step.refined?.asks ?? []).filter(ask => ask.answer !== null).map(ask => ask.id)

/** B233: the Advisor refines a step that is not finished; one ask at a time per step. */
function refineCheck(body, state) {
  const advisor = state.advisor?.name ?? null
  if (advisor === null || body.to !== advisor) return refuse(400, 'A step is refined by the Advisor.')
  if ((body.text ?? '') !== '' || (body.ask ?? null) !== null || (body.verdict ?? null) !== null) return refuse(400, 'A command carries nothing else.')
  const step = (state.backlog ?? []).flatMap(activity => activity.steps ?? []).find(one => typeof one.id === 'string' && one.id === body.step)
  if (step === undefined || step.status === 'done') return refuse(409, 'That step is not on the backlog, or it is finished.')
  if (step.refineAsk?.isOpen === true) return refuse(409, 'The Advisor is refining this step already.')
  // B285: the ask remembers the block it is about, so a block that changed since answers it (state.mjs `refineAsk`).
  // T22 wave 2: Autopilot's refine (server.mjs `autopilotNow`) is no action of the person's: it carries no wait line (`isAuto`).
  // B1885 (B1687's remark 2): and how many rounds its History says were written or made ready, so its line says "Done" only for a new one.
  return { ok: true, message: { ...refineWords(body.to, step, (step.refined?.round ?? 0) + 1), before: refinedKey(step.refined), roundsBefore: roundsWrittenOf(step.item?.history), ...(body.isAuto === true ? { isAuto: true } : {}) } }
}

/**
 * B258: the person's ask about a goal of the map, to the Advisor only (spec 2026-10-15, section 4). The page wrote the
 * Ask line under the goal first and names its id: only an ask that stands under that goal, not answered yet, is typed,
 * in the map's own words; the goal's title is read from the board's own state too. Pictures are the ones the board kept
 * from a paste, by their paths in the project; anything else is left out.
 */
function goalAskCheck(body, state) {
  const advisor = state.advisor?.name ?? null
  if (advisor === null || body.to !== advisor) return refuse(400, 'An ask from the goal map goes to the Advisor.')
  const goal = (state.goals?.nodes ?? []).find(one => one.id === body.goal)
  if (goal === undefined) return refuse(409, 'That goal is not in the map.')
  if (typeof body.ask !== 'string' || !/^A\d+$/.test(body.ask)) return refuse(400, 'No ask id.')
  const ask = (goal.asks ?? []).find(one => one.id === body.ask)
  if (ask === undefined) return refuse(409, 'That ask is not under this goal.')
  if ((ask.answer ?? null) !== null) return refuse(409, 'The Advisor answered this ask already.')
  const question = String(ask.text ?? '').replace(/\s+/g, ' ').trim()
  if (question === '') return refuse(409, 'That ask has no question.')
  if ((body.verdict ?? null) !== null) return refuse(400, 'An ask carries no verdict.')
  const pictures = Array.isArray(body.pictures) ? [...new Set(body.pictures.filter(path => isTalkPicture(path, state.pictures ?? 'pictures')))] : []
  const lines = ['ask from the goal map', `Goal: ${goal.id} ${plainLine(goal.title)}`, `Ask (${body.ask}): ${question}`]
  if (pictures.length > 0) lines.push(`Pictures: ${pictures.join(', ')}`)
  return { ok: true, message: { to: body.to, ask: null, step: null, title: null, version: null, verdict: null, command: 'goal-ask', goal: goal.id, about: body.ask, pictures, text: lines.join('\n') } }
}

/** B259: the brainstorm a word is about, as the board reads it (state.brainstorms); the page names its path only. */
const threadIn = (state, path) => (state.brainstorms?.threads ?? []).find(one => one.path === path)
const sayLine = value => String(value ?? '').replace(/\s+/g, ' ').trim()

/**
 * B259: the words of a brainstorm to the Advisor (spec 2026-10-15, section 5), each made from the thread as the board
 * read it after its own write, so one is typed only when the thread is where it says: `brainstorm` for a thread the
 * Advisor has not taken yet (no question, no proposal: no second word for the same thread, Review Focus 4);
 * `brainstorm answer` for the last question once the board wrote its answer; `brainstorm wrap up` once marked so;
 * `brainstorm change` for a proposal not created yet, with the person's words.
 * "Change this goal" (2026-10-31): the `brainstorm` of a change has `Kind: change`; `brainstorm understood` once the
 * board wrote the person's yes under the partner's "what I understand you want" (the partner writes the proposal now);
 * `brainstorm answer` with `Understood: not quite — <their words>` once it wrote their "not quite" (the partner asks
 * on, or says it back anew).
 */
function brainstormCheck(body, state) {
  // The Product owner (2026-10-31): a brainstorm goes to the talk partner, the Product owner when the list names one on the
  // board, else the Advisor as before; a page that still names the Advisor is routed the same way.
  const partner = talkPartnerOf(state)?.name ?? null
  if (partner === null || (body.to !== partner && body.to !== (state.advisor?.name ?? null))) return refuse(400, 'A brainstorm goes to the Advisor.')
  if ((body.ask ?? null) !== null || (body.verdict ?? null) !== null) return refuse(400, 'A command carries nothing else.')
  const thread = threadIn(state, body.thread)
  if (thread === undefined) return refuse(409, 'That brainstorm is not on the board.')
  const isOver = thread.state === 'done' || thread.state === 'discarded'
  const words = text => ({ ok: true, message: { to: partner, ask: null, step: null, title: null, version: null, verdict: null, command: body.command, about: thread.path, text } })
  const head = `Thread: ${thread.path}`
  if (body.command === 'brainstorm') {
    if (thread.state !== 'running' || thread.questions > 0 || thread.proposal !== null) return refuse(409, 'The Advisor has this brainstorm already.')
    return words(`brainstorm\n${head}\nGoal: ${thread.goal === null ? 'new' : `${thread.goal.id} ${plainLine(thread.goal.title)}`}${thread.kind === 'change' ? '\nKind: change' : ''}\nOpening: ${sayLine(thread.opening)}`)
  }
  if (body.command === 'brainstorm-understood' || body.command === 'brainstorm-not-quite') {
    const understood = thread.understood ?? null
    const answer = understood?.answer ?? null
    const wanted = body.command === 'brainstorm-understood'
    if (isOver || thread.kind !== 'change' || understood?.isOpen !== true || answer === null || answer.yes !== wanted) return refuse(409, 'That is not the answer the change waits for.')
    return words(wanted ? `brainstorm understood\n${head}` : `brainstorm answer\n${head}\nUnderstood: not quite — ${sayLine(answer.words)}`)
  }
  if (body.command === 'brainstorm-answer') {
    const latest = thread.latest
    if (isOver || thread.proposal !== null || latest === null || latest.n !== body.n || latest.answer === null) return refuse(409, 'That is not the answer the brainstorm waits for.')
    const answer = latest.answer
    const value = answer.skipped === true ? 'skipped' : Number.isInteger(answer.back) ? `back to Q${answer.back}` : answer.words === '' ? answer.key : `${answer.key} — ${answer.words}`
    return words(`brainstorm answer\n${head}\nQ${latest.n}: ${value}`)
  }
  if (body.command === 'brainstorm-wrap') {
    if (thread.state !== 'wrapping up') return refuse(409, 'Wrap the brainstorm up on the board first.')
    return words(`brainstorm wrap up\n${head}`)
  }
  if (isOver || thread.proposal === null || thread.proposal.created !== null) return refuse(409, 'No proposal of this brainstorm waits for a change.')
  const change = sayLine(body.text)
  if (change === '') return refuse(400, 'Say what to change.')
  return words(`brainstorm change\n${head}\nChange: ${change}`)
}

/**
 * B259: a step of a created proposal, to the main chat in the Design tab's form (one message per step): the goal it
 * serves is the first goal the brainstorm made, else the goal it was about. Only a ticked step of a created proposal.
 */
function goalStepCheck(body, state, text) {
  if (body.to !== state.restart?.main) return refuse(400, 'A step from the goal map goes to the main chat.')
  if (text !== '' || (body.ask ?? null) !== null || (body.verdict ?? null) !== null) return refuse(400, 'A command carries nothing else.')
  const step = goalStepOf(body, state)
  if (!step.ok) return step
  return { ok: true, message: {
    to: body.to, ask: null, step: null, title: null, version: null, verdict: null, command: 'goal-step', about: step.about,
    text: ['backlog step from the goal map', `Title: ${step.title}`, `Goal: ${step.goal ?? 'none'}`, `Description: ${step.description}`, `Time: ${step.cost}`, `Worker: ${step.worker}`].join('\n'),
  } }
}

/**
 * B754 (the person, 2026-10-28: phase out the main chat): the step a ticked step of a created proposal becomes, as the
 * board writes it itself: `{ ok, title, goal (G<n> or null), description, about }`, or a refusal. Its goal is the first
 * goal the brainstorm made, else the goal it was about.
 */
export function goalStepOf(body, state) {
  const thread = threadIn(state, body.thread)
  const created = thread?.proposal?.created ?? null
  if (created === null) return refuse(409, 'Only a created proposal asks for its steps.')
  const step = Number.isInteger(body.step) ? thread.proposal.steps[body.step] : undefined
  if (step === undefined || created.leftOut.includes(leftOutKey(step.title))) return refuse(409, 'That step is not one the proposal created.')
  return goalStepFor(thread, body.step, created.goals[0] ?? thread.goal?.id ?? null)
}

/**
 * 2026-10-31: the step that step `index` of `thread`'s proposal (the thread's path, title, kind and proposal) becomes for
 * `goal` (G<n> or null): the part of goalStepOf that needs no Created line, so the board can make a ticked step while it
 * creates the proposal and name the ids it made in that line.
 */
export function goalStepFor(thread, index, goal) {
  const step = thread.proposal.steps[index]
  const note = thread.proposal.note ? `: ${sayLine(thread.proposal.note)}` : ''
  // "Change this goal": the bullets of the goal's Done when the step is for (its id is added to them once it has one).
  const bullets = thread.kind === 'change' && Array.isArray(step.for) ? step.for.filter(n => Number.isInteger(n) && n > 0) : []
  // Work blocks (2026-10-31): in a proposal of work blocks, the numbers name blocks: the task joins those blocks' Part lines.
  const blocks = thread.kind === 'change' && (thread.proposal.blocks ?? []).length > 0 ? blockTitlesFor(thread.proposal, step) : []
  return { ok: true, title: sayLine(step.title), goal: /^G\d+$/.test(String(goal)) ? goal : null, description: `from the brainstorm "${plainLine(thread.title)}" (${thread.path})${note}`, cost: sayLine(step.cost), worker: sayLine(step.worker), about: `${thread.path}#${index}`, ...(bullets.length === 0 ? {} : { for: bullets }), ...(blocks.length === 0 ? {} : { blocks }) }
}

/** B195: the recommendation an answer is about, `{ ok, rec }`: the one that stands, not answered yet, with nothing else. */
function standingRecommendation(body, state) {
  const rec = state.milestone?.recommendation ?? null
  if (rec === null || body.about !== rec.id) return refuse(409, 'That is no longer the Advisor\'s recommendation.')
  if ((rec.answer ?? null) !== null) return refuse(409, 'This recommendation is answered already.')
  if ((body.text ?? '') !== '' || (body.ask ?? null) !== null || (body.verdict ?? null) !== null) return refuse(400, 'A command carries nothing else.')
  return { ok: true, rec }
}

/**
 * Phasing out the main chat (the person, 2026-10-28: "A, and send note"): a yes to the Advisor's recommendation is the
 * board's own to carry out. `{ ok, rec, step }`: the recommendation that stands, and the step to write (`title`,
 * `description`, `cost`), or null when the recommendation names a step the store holds (`has`: whether it does), which
 * the board hands out as any task. The step goes under the goal the recommendation is on (the server finds it).
 */
export function recommendYesOf(body, state, has = () => false) {
  if (body.answer !== 'yes') return refuse(400, 'Yes only.')
  const standing = standingRecommendation(body, state)
  if (!standing.ok) return standing
  const { rec } = standing
  if (rec.step !== null && has(rec.step)) return { ok: true, rec, step: null }
  const description = sayLine(rec.why ?? '') === '' ? 'the Advisor\'s recommendation on the way to the next milestone' : sayLine(rec.why)
  return { ok: true, rec, step: { title: sayLine(rec.title), description, cost: sayLine(rec.cost ?? '') } }
}

/**
 * The answer to the recommendation as the board keeps it, carried out by the board itself (`step`: the step it wrote, or
 * the one the recommendation named): one record of the outbox, delivered at once, to no chat. It closes the
 * recommendation as an answer the main chat typed did.
 */
export function recommendYesAnswer({ rec, step, id, now }) {
  const named = step === null ? '' : `\nStep: ${step}`
  return {
    id, at: now, to: null, ask: null, step, title: null, version: null, verdict: null, command: 'recommend', about: rec.id, answer: 'yes',
    text: `advisor recommendation: yes (carried out by the board)\nRecommended: ${rec.title}${named}`, state: 'delivered', deliveredAt: now,
  }
}

/**
 * B195: the person's answer to the Advisor's recommendation on the way to the next milestone. Yes goes to the main
 * chat, which puts the step on the backlog when it is not there and hands it out; no goes to the Advisor with the
 * person's reason. What was recommended is read from the board's own state: the page sends the answer and a reason.
 */
function recommendWords(body, state) {
  const standing = standingRecommendation(body, state)
  if (!standing.ok) return standing
  const { rec } = standing
  const base = { ask: null, step: null, title: null, version: null, verdict: null, command: 'recommend', about: rec.id, answer: body.answer }
  const step = rec.step === null ? '' : `\nStep: ${rec.step}`
  if (body.answer === 'yes') {
    if (body.to !== (state.restart?.main ?? null)) return refuse(400, 'A yes goes to the main chat.')
    return { ok: true, message: { ...base, to: body.to, text: `advisor recommendation: yes\nRecommended: ${rec.title}${step}${rec.why === '' ? '' : `\nWhy: ${rec.why}`}` } }
  }
  if (body.answer === 'no') {
    if (body.to !== (state.advisor?.name ?? null)) return refuse(400, 'A no goes to the Advisor.')
    const reason = typeof body.reason === 'string' ? body.reason.replace(/\s+/g, ' ').trim() : ''
    if (reason === '' || reason.length > 1000) return refuse(400, 'Say why, in at most 1000 characters.')
    return { ok: true, message: { ...base, to: body.to, text: `advisor recommendation: no\nRecommended: ${rec.title}${step}\nReason: ${reason}` } }
  }
  return refuse(400, 'Yes or no.')
}

/**
 * `body` is what the page posted; `state` is the board's state (its lanes, its advisor, its For you list).
 * Answers `{ ok: true, message }` with the parts to keep, or `{ ok: false, status, why }`.
 */
export function checkSay(body, state, maxChars) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return refuse(400, 'Not a message.')
  if (body.text !== undefined && typeof body.text !== 'string') return refuse(400, 'No text.')
  const text = (body.text ?? '').trim()
  if (text.length > maxChars) return refuse(413, `At most ${maxChars} characters.`)

  const names = (state.chats ?? []).filter(chat => !chat.isLeftover).map(chat => chat.name)
  if (state.advisor?.name) names.push(state.advisor.name)
  // B424: and the partner's helper, which an answer to its ask goes to.
  if (state.advisorHelper?.name) names.push(state.advisorHelper.name)
  // The supervisor (spec 2026-10-24): and the supervisor's chat, which the board wakes for a sweep.
  if (state.supervisorChat?.name) names.push(state.supervisorChat.name)
  // The Product owner (2026-10-31): the talk words go to it, and the person's own lines; nothing else does (below).
  if (state.productOwner?.name) names.push(state.productOwner.name)
  if (typeof body.to !== 'string' || !names.includes(body.to)) return refuse(400, 'No such chat on the board.')
  if (isOwnerName(state, body.to) && body.command !== undefined && body.command !== null && !isTalkWord(body.command)) return refuse(409, 'The Product owner takes the person\'s talks only.')
  // B167: a picture pasted into Talk to Main, which the board kept beforehand: one of its own names, to the main chat,
  // with a plain message. B282: the same into the Advisor's chat.
  const picture = body.picture ?? null
  if (picture !== null) {
    if (!isTalkPicture(picture, state.pictures ?? 'pictures')) return refuse(400, 'That is no picture the board kept.')
    if (body.to !== state.restart?.main && body.to !== (state.advisor?.name ?? null)) return refuse(400, 'A picture goes to the main chat or the Advisor only.')
    if ((body.ask ?? null) !== null || (body.command ?? null) !== null) return refuse(400, 'A picture goes with a plain message only.')
  }

  if (body.command !== undefined && body.command !== null) {
    // The board's words, never the page's. Pause 2: a pause is pause.json, no word; "resume" is typed after Resume all
    // into a main chat that runs, and its Workers mod gives it whom to wake.
    if (!['resume', 'start', 'spawn', 'remove', 'recommend', 'stop', 'refine', 'recheck', 'goal-ask', 'brainstorm', 'brainstorm-answer', 'brainstorm-wrap', 'brainstorm-change', 'brainstorm-understood', 'brainstorm-not-quite', 'goal-step', 'partner-effort', 'sync'].includes(body.command)) return refuse(400, 'No such command.')
    // B195: the one answer that may go to the Advisor as well as to the main chat.
    if (body.command === 'recommend') return recommendWords(body, state)
    // B233, B258: the commands that go to the Advisor only.
    if (body.command === 'refine') return refineCheck(body, state)
    if (body.command === 'goal-ask') return goalAskCheck(body, state)
    // B259: the words of a brainstorm (to the Advisor), and a step it created (to the main chat).
    if (body.command.startsWith('brainstorm')) return brainstormCheck(body, state)
    if (body.command === 'goal-step') return goalStepCheck(body, state, text)
    // B288: the person asks the Advisor for a round now, off while one runs. The server writes its words
    // (rounds.mjs recheckText), which need the board's folder and the project's settings.
    if (body.command === 'recheck') {
      const advisor = state.advisor?.name ?? null
      if (advisor === null || body.to !== advisor) return refuse(400, 'A re-check of the goals goes to the Advisor.')
      if (text !== '' || (body.ask ?? null) !== null || (body.verdict ?? null) !== null) return refuse(400, 'A command carries nothing else.')
      if (state.advisor.roundRuns === true) return refuse(409, 'A round runs: wait until the Advisor has finished it.')
      return { ok: true, message: { to: advisor, ask: null, step: null, title: null, version: null, verdict: null, command: 'recheck', text: RECHECK_HEAD } }
    }
    // T9.4: the word to start a chat that is not running goes to the main chat or to any chat that runs.
    if (body.command === 'start') return startCheck(body, state, text)
    if (body.to !== state.restart?.main) return refuse(400, 'Only the main chat prepares, resumes and is asked for workers.')
    if (text !== '' || (body.ask ?? null) !== null || (body.verdict ?? null) !== null) return refuse(400, 'A command carries nothing else.')
    // B352: the partner's high effort mode, switched on the Focus page: the main chat sets the partner's chat.
    if (body.command === 'partner-effort') {
      // 2026-10-24: the person's switch sets high effort (Opus at max) or the usual partner, never Fable.
      if (!SWITCH_MODES.includes(body.mode)) return refuse(400, 'High effort or the usual partner.')
      if (!state.advisor?.name) return refuse(409, 'No partner chat is on the board.')
      return { ok: true, message: partnerEffortWords({ to: body.to, partner: state.advisor.name, session: state.advisor.appSession ?? null, mode: body.mode, why: 'switched on the Focus page', forModel: (state.setsRefused ?? null) !== null }) }
    }
    // B438: the person thinks the board and a worker, or the whole board (`board`), are out of sync: the main chat
    // checks and fixes. What the board shows is read here, from its own state: the page names the worker only. Not the
    // main chat itself (the board's check covers it), not a leftover; one open check at a time for each.
    if (body.command === 'sync') {
      const lane = body.chat === SYNC_BOARD ? null : (state.chats ?? []).find(chat => chat.name === body.chat && !chat.isLeftover && !chat.isMain)
      if (lane === undefined) return refuse(409, 'That is no worker on the board.')
      if (state.changeAsks?.sync?.[body.chat]?.isOpen === true) return refuse(409, 'An earlier check of it is still open: the main chat answers on the board.')
      return { ok: true, message: syncWords(body.to, lane, state) }
    }
    // B83: the person stops a worker's task (after confirming once, `sure`). What the worker does is read here, from the
    // board's own state: the page names the worker only. One ask at a time. (B301: moving a queued step and taking it out
    // of its queue are the work API's `requeue` and `unqueue`, no words to the main chat.)
    if (body.command === 'stop') {
      const lane = (state.chats ?? []).find(chat => chat.name === body.chat && !chat.isLeftover && !chat.isMain)
      if (lane === undefined) return refuse(409, 'That is no worker on the board.')
      if (lane.task === null || lane.task === undefined || lane.state === 'free') return refuse(409, 'This worker has no task to stop.')
      if (state.changeAsks?.stop?.[lane.name]?.isOpen === true) return refuse(409, 'An earlier ask to stop this task is still open.')
      if (body.sure !== true) return refuse(409, 'Confirm first: the worker stops at a safe point.')
      const task = [lane.task.stepId ?? null, lane.task.text ? `"${plainLine(lane.task.text)}"` : null].filter(Boolean).join(' ') || 'its task'
      // T22 wave 2 (the review of 2026-11-04): the word names the task it stops and how the worker stood, so its line is Done once the lane
      // no longer holds that task (src/waitLine.mjs `workerDone`), not only when it is free.
      return { ok: true, message: { ...stopWords(body.to, plainLine(lane.name), task), taskStep: lane.task.stepId ?? null, taskText: String(lane.task.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 200), laneState: lane.state } }
    }
    // B124: the person asks for one more worker, or for three when there is none. One ask at a time.
    if (body.command === 'spawn') {
      if (state.workers?.ask?.isOpen === true) return refuse(409, 'An earlier ask for workers is still open.')
      return { ok: true, message: spawnWords(body.to, (state.workers?.count ?? 0) === 0 ? 3 : 1, 'button') }
    }
    // B143: the person removes a worker; the main chat is never removed this way. One ask at a time per worker,
    // and a worker that is not free only once the person confirmed the warning (`sure`). What it is doing is read
    // here, from the board's own state: the page names the worker only.
    if (body.command === 'remove') {
      const lane = (state.chats ?? []).find(chat => chat.name === body.chat && !chat.isLeftover && !chat.isMain)
      if (lane === undefined) return refuse(409, 'That is no worker on the board.')
      if (lane.removal?.isOpen === true) return refuse(409, 'An earlier ask to remove this worker is still open.')
      const now = workerState(lane)
      if (!now.isFree && body.sure !== true) return refuse(409, `This worker is not free (${now.words}): confirm the warning first.`)
      // B1619: the board's own leave word names why, and the rest it found the worker in when it filed it (hands.mjs `stopStep`).
      // B1619: the board's own leave word names why it leaves; the rest it is removed in is stamped by the server from its own state, never
      // taken from a request (server.mjs, the say route).
      const leave = body.leave !== null && typeof body.leave === 'object' ? { lastStep: typeof body.leave.lastStep === 'string' ? body.leave.lastStep.slice(0, 20) : null, origin: body.leave.origin === 'limit' ? 'limit' : 'button', why: typeof body.leave.why === 'string' ? plainLine(body.leave.why).slice(0, 80) : null } : null
      const words = removeWords(body.to, plainLine(lane.name), now.words, leave === null ? undefined : leaveWhy(leave))
      return { ok: true, message: { ...words, ...(leave === null ? {} : { leave: true }) } }
    }
    // A name comes from a chat's title: it is kept to one short plain line.
    const plain = names => (names ?? []).map(name => String(name).replace(/\s+/g, ' ').trim().slice(0, 80))
    const blank = { to: body.to, ask: null, step: null, title: null, version: null, verdict: null }
    const cut = plain(state.restart?.interrupted)
    // A chat that is not running cannot be reached by its name: the main chat has to start it. Itself it knows.
    const down = plain((state.restart?.notRunning ?? []).filter(name => name !== body.to))
    const words = body.command !== 'resume' ? body.command : [
      'resume',
      cut.length > 0 ? `Cut off in the middle of a turn, as the worker board reads it: ${cut.join(', ')}.` : null,
      down.length > 0 ? `Not running, as the worker board reads it: ${down.join(', ')}.` : null,
    ].filter(line => line !== null).join('\n')
    return { ok: true, message: { ...blank, command: body.command, text: words } }
  }

  if (body.ask === undefined || body.ask === null) {
    if (body.verdict !== undefined && body.verdict !== null) return refuse(400, 'A verdict needs the request it is about.')
    if (text === '' && picture === null) return refuse(400, 'No text.')
    return { ok: true, message: { to: body.to, ask: null, step: null, title: null, verdict: null, text, ...(picture === null ? {} : { picture }) } }
  }

  const item = [...(state.forYou ?? []), ...(state.backlogForYou ?? [])].find(need => need.id === body.ask && need.from === body.to)
  if (item === undefined || !item.canAnswer) return refuse(409, 'That request is no longer open.')
  // The request as it stood when it was answered: a step that changes later asks again.
  const about = { to: body.to, ask: item.id, step: item.step ?? null, title: item.title, version: item.version ?? null }
  if (item.kind === 'do') {
    // Something only the person can do: all there is to say is that it is done.
    if (body.verdict !== 'done') return refuse(400, 'Say that it is done.')
    return { ok: true, message: { ...about, verdict: 'done', text } }
  }
  if (item.kind === 'verify') {
    if (body.verdict !== 'approve' && body.verdict !== 'reject') return refuse(400, 'Approve or reject.')
    if (body.verdict === 'reject' && text === '') return refuse(400, 'Say why you reject it.')
    return { ok: true, message: { ...about, verdict: body.verdict, text } }
  }
  if (body.verdict !== undefined && body.verdict !== null) return refuse(400, 'Only work to verify is approved or rejected.')
  if (text === '') return refuse(400, 'This needs your words.')
  return { ok: true, message: { ...about, verdict: null, text } }
}

/**
 * Every chat the board knows by name: the main chat and the workers (not a leftover), the partner, its helper and the
 * supervisor's chat, each as the state gives it (`name`, `isRunning`, `state`, `appSession`).
 */
export const boardLanes = state => [
  ...(state.chats ?? []).filter(chat => !chat.isLeftover),
  ...(state.advisor ? [state.advisor] : []), ...(state.advisorHelper ? [state.advisorHelper] : []), ...(state.supervisorChat ? [state.supervisorChat] : []),
  // The Product owner (2026-10-31): started and woken as any chat, but it never carries a start word (`wakerOrder`).
  ...(state.productOwner ? [state.productOwner] : []),
]

/**
 * T9.4: the board's word that a chat which is not running has to be started. The main chat is its usual addressee (the
 * word waits there, running or not); any other chat takes it only while it runs, because only a running chat can start
 * another (the app's session tools; the board cannot). The first line stays `start "<chat>"`; the rest is for any chat that
 * gets it. A chat that runs, one the board cannot tell about, and the chat itself are left alone. The partner's helper does only
 * what the partner hands it: it never carries the word (review of 2026-10-25).
 */
function startCheck(body, state, text) {
  if (text !== '' || (body.ask ?? null) !== null || (body.verdict ?? null) !== null) return refuse(400, 'A command carries nothing else.')
  const lanes = boardLanes(state)
  if (body.to !== (state.restart?.main ?? null) && body.to === state.advisorHelper?.name) return refuse(409, 'The partner\'s helper does only what the partner hands it.')
  if (isOwnerName(state, body.to)) return refuse(409, 'The Product owner takes the person\'s talks only.')
  if (body.to !== (state.restart?.main ?? null) && lanes.find(chat => chat.name === body.to)?.isRunning !== true) return refuse(409, 'That chat does not run, so it cannot start another.')
  const target = lanes.find(chat => chat.name === body.chat)
  if (target === undefined || target.name === body.to || target.isRunning !== false) return refuse(409, 'That chat runs, or is not on the board.')
  // B986 (X140): the chat its reports name (ownChat.mjs), never the one its title matches; none for a chat that cannot be
  // woken (the review of B986: else the main chat messages the title's chat, the 11:03 mechanism).
  const cannot = cannotWakeWhy(target)
  if (cannot !== null) return refuse(409, `${target.name} cannot be woken: ${cannot}. Tell the person.`)
  const own = wakeIdsOf(target).appSession
  const hasId = typeof own === 'string' && /^[\w-]{1,80}$/.test(own)
  const id = hasId ? `Its session id: ${own}.` : 'The board does not know its session id: find its session by the chat\'s name in the app\'s list of sessions.'
  const words = [
    `start "${plainLine(target.name)}"`,
    'Its chat is not running, and words from the worker board wait for it. Start it now: send it one line with SendMessage to its session id (load it with ToolSearch when it is deferred): "The worker board holds something for you." Nothing else, no reply needed; then go on with your own work.',
  ].join('\n')
  return { ok: true, message: { to: body.to, ask: null, step: null, title: null, version: null, verdict: null, command: 'start', about: target.name, text: `${words} ${id}` } }
}

/**
 * B124: what the board asks by itself when the main chat is alone in the list: three workers. It asks once per
 * empty list: again only after a worker was there (the history, `lines`, holds one since that ask; a line only for the pause
 * mark, B1646, is none) and all went.
 * Only while the main chat's chat is open, so the word is taken and not lost; an ask that is still open, also
 * the person's, stands for it. `outbox` is everything sent, also long ago. Null when nothing is to be asked.
 */
export function spawnWhenAlone(state, outbox, lines) {
  const workers = state.workers ?? null
  const main = workers?.main ?? null
  if (main === null || workers.count > 0 || workers.ask?.isOpen === true) return null
  if ((state.chats ?? []).find(chat => chat.name === main)?.isRunning !== true) return null
  const asked = outbox.findLast(sent => sent.command === 'spawn' && sent.why === 'alone')
  if (asked !== undefined && !lines.some(line => line.gap !== true && !isMarkOnly(line) && typeof line.chat === 'string' && line.chat !== main && line.at > asked.at)) return null
  return spawnWords(main, 3, 'alone')
}

/** The commands the board puts to a chat other than the main one: a word the chat's work stands on (`isWakeWord`). */
// B570: and the board's word that asks the partner to restart the main chat on a new Workers mod.
const PARTNER_WORDS = ['recommend', 'refine', 'result-check', 'evaluate', 'work', 'recheck', 'goal-ask', 'brainstorm', 'brainstorm-answer', 'brainstorm-wrap', 'brainstorm-change', 'brainstorm-understood', 'brainstorm-not-quite', 'brainstorm-fix', 'brainstorm-stranded', 'incident', 'mod-restart', 'obsolete-check', 'recap-feedback', 'recap-round', ...FOCUS_COMMANDS]
export const isPartnerWord = command => typeof command === 'string' && (command.startsWith('plan-') || PARTNER_WORDS.includes(command))

/** 2026-10-26: the command of the board's word that has a worker holding a step go on from its checkpoint (`resumesDue`). */
export const RESUME_STEP = 'resume-step'

/**
 * B532: a word that waits for a busy or closed chat for as long as its purpose stands (store.mjs isLate): a partner word,
 * a round of the board's clock, the main chat's start of a closed chat, and (2026-10-26) the resume of a worker's step.
 * The rest (a pause's resume, a line typed in a talk) is stale in minutes.
 */
export const waitsLong = command => command === 'start' || command === 'wake' || command === 'round' || command === RESUME_STEP || command === 'judge' || isPartnerWord(command)

/**
 * T9.4: whether the board wakes a chat for this word when the chat is not running. Every word to the main chat is an
 * order of the board. Of the words to another chat: a line typed on the board, and the commands that go to a chat other
 * than the main one (B195, B233: the answer to the Advisor's recommendation, a refine and (B300) the work store's line;
 * B288: a re-check of the goals; B258: an ask from the goal map; B259: the words of a brainstorm; Focus 2: the words of
 * the Focus page; B359: the goal guard's evaluate; 2026-10-24: the Vision tab's words on the product plan (`plan-*`),
 * which waited for a stopped partner unseen; the supervisor (spec 2026-10-24): its sweep word to the supervisor's chat,
 * and an incident's word to the partner). The sweep wakes too, but goes stale in minutes (src/supervisor/sweep.mjs), so it
 * is no partner word. 2026-10-26: and the word that resumes a worker holding a step after a crash (`resumesDue`), whose
 * whole purpose is to have its chat started.
 */
export const isWakeWord = (message, state) => {
  // B1160 round 3, item 6: the probe waits for a hand alone: it wakes nobody.
  if (message?.probe === true) return false
  const main = state.restart?.main ?? null
  const command = message.command ?? null
  // Signals change 3: the hand-over's "go on" line to a stopped holder stands in for RESUME_STEP: it wakes its chat too.
  // Signals change 4 (decision 2, 2026-11-02: B855's envelope to an asleep Worker 2 woke nobody): every hand-over
  // envelope (a task, a resume, a restart, a clear) is a wake word, not only the resume.
  // Signals change 6 (B915): the judge word to the Supervisor's chat wakes it too, as the incident word to the partner did.
  return (main !== null && message.to === main) || command === null || isPartnerWord(command) || command === 'sweep' || command === RESUME_STEP
    || command === 'handover' || command === 'judge'
}

/**
 * T9.4: the chats that could carry the start word for `target`, best first: the main chat, the partner, then the workers
 * (the ones that are free first, then the busy ones, each in the list's order), the supervisor's chat last. Never `target`
 * itself, never a leftover, never the partner's helper (it does only what the partner hands it). Review of 2026-10-25: nor a
 * chat that cannot carry a word now: its turn was stopped (src/stopped.mjs: the app drops what it is sent until it gets
 * input; read from `outbox`, so for every chat), its card says Suspended (paused for the limit; every chat's card has it) or
 * it was removed in the last minutes (`removedAt`: its lane stays two; only the lanes carry it, not the partner, its helper
 * or the supervisor's chat). `outbox` is what was sent.
 */
export function wakerOrder(state, target, outbox) {
  const main = state.restart?.main ?? null
  const canCarry = chat => chat !== null && chat !== undefined && chat.name !== target && chat.isLeftover !== true
    && chat.state !== 'suspended' && !Number.isFinite(chat.removedAt) && stoppedOf(outbox, chat) === null
  const lanes = (state.chats ?? []).filter(canCarry)
  const workers = lanes.filter(chat => chat.name !== main)
  const free = chat => chat.state === 'free'
  return [
    lanes.find(chat => chat.name === main), canCarry(state.advisor) ? state.advisor : undefined,
    ...workers.filter(free), ...workers.filter(chat => !free(chat)),
    canCarry(state.supervisorChat) ? state.supervisorChat : undefined,
  ].filter(chat => chat !== undefined)
}

/** A round is the board's own word to the Advisor (B173); it wakes its chat as a message does. */
export const wakeWordOf = message => (message.command === 'round' ? { ...message, command: null } : message)

// Signals change 4, B908 (2026-11-02): the start words the board made to wake a chat (wakeFor, wakesDue, wakerFor, their
// retries MAX_WAKE_TRIES, WAKE_AGAIN_MS, WAKE_PENDING_MS, WAKER_AGAIN_MS, and wakeFailedOf) went into the one wake procedure
// (src/wake.mjs): a word to a chat that does not run simply waits, and the wake's needs bring its chat (a message through any
// running chat's hands, else a launch). nobodyRunsOf moved there as `nobodyRunsSpell`. `isWakeWord` and `wakerOrder` stay.

/** The steps a worker holds in the store that its chat must go on with: taken and in progress (not one that waits for the person, or is in review). */
const RESUMED_STEPS = ['taken', 'in progress']

/**
 * B771: whether the chat holds a step not yet reported: taken or in progress in the store (`storeSteps`, its Owner), or one the
 * board's check handed back (`state.reconciled.handedBack`: its report failed, the worker stays in its turn to fix it). A step in
 * review, or none, holds no work a stop word could stop.
 */
export const holdsOpenStep = (state, lane) => (lane.storeSteps ?? []).some(one => RESUMED_STEPS.includes(one.state)) || (state.reconciled?.handedBack ?? []).includes(lane.name)

/**
 * 2026-10-26: the board's word to a worker that holds a step: `resume your step B<id> from your checkpoint`, the words the
 * main chat sends at Resume all (roles/main.md). Its chat is not running, so the word waits there and the board's wake-up
 * (`wakesDue`) has a chat that runs start it; once it runs, the Workers mod hands the chat its checkpoint.
 */
export const resumeStepWords = (to, stepId) => ({
  to, ask: null, step: null, title: null, version: null, verdict: null, command: RESUME_STEP, about: stepId,
  text: `resume your step ${stepId} from your checkpoint`,
})

/**
 * 2026-10-26 (the crash at 09:16): after a reboot every chat is closed, and nothing woke the worker that held the focus's
 * only task: the wake-up (`wakesDue`) wakes only a chat that board words wait for, and the restart flow ("Resume all")
 * types into the main chat, which was closed too. So the board adds a word of its own, one for each worker that holds a
 * step taken or in progress in the store (`storeSteps`: its Owner) and is known not to run (`isRunning` false, or its
 * lane off); the wake-up then starts that chat through a chat that runs, and the outbox sweep closes the word once the
 * chat runs again or no longer holds the step. Never for the main chat or a leftover (nor one of the partner, its helper
 * and the supervisor: they hold no step), a chat the person stopped (`stoppedOf`), parked or paused for the limit (its lane
 * says suspended), one being removed, or while the person pauses all chats. Once for each off spell: not again while an
 * earlier word for the same chat and step waits, or was sent since the chat last ran (its last write, `lastActivityAt`, or
 * turn), whatever became of it (taken, closed because the chat ran, expired): a chat that was started and quit again
 * without writing a line is not started again and again. The step a chat names as its task first, else the oldest it
 * holds. `outbox` is everything sent.
 */
export function resumesDue(state, outbox) {
  if (isHolding(state.pause)) return []
  const main = state.restart?.main ?? null
  const words = []
  for (const lane of state.chats ?? []) {
    if (lane.isLeftover === true || lane.isMain === true || lane.name === main) continue
    if (!(lane.isRunning === false || lane.state === 'off')) continue
    // T13 part 3: an asleep chat gets its one resume word as a hand's job (hands.mjs `handJobs`), not this one.
    if (lane.asleep === true) continue
    // Signals change 3: a worker on the hand-over's sequence gets its "go on" line from the hand-over's decision (its
    // holder timers, src/work/holderTimers.mjs), not this word.
    if (lane.onSequence === true) continue
    if (lane.state === 'suspended' || (lane.suspended ?? null) !== null || Number.isFinite(lane.removedAt) || lane.removal?.isOpen === true) continue
    if (stoppedOf(outbox, lane) !== null) continue
    // F23: not to a chat whose board link is gone: nothing there takes it; after its restart the chat reports and resumes (src/modGone.mjs).
    if ((lane.modGone ?? null) !== null) continue
    const held = (lane.storeSteps ?? []).filter(one => RESUMED_STEPS.includes(one.state))
    if (held.length === 0) continue
    const step = held.find(one => one.id === lane.task?.stepId) ?? held[0]
    // The chat last ran when it last wrote or began a turn: a word sent after that belongs to this off spell.
    const ranAt = Math.max(-Infinity, ...[lane.lastActivityAt, lane.turnAt].filter(Number.isFinite))
    const isAsked = outbox.some(sent => sent.command === RESUME_STEP && sent.to === lane.name && sent.about === step.id
      && (sent.state === 'waiting' || (Number.isFinite(sent.at) && sent.at > ranAt)))
    if (!isAsked) words.push(resumeStepWords(lane.name, step.id))
  }
  return words
}

/**
 * B739 (X91): the board's one line to a worker that reported its step and ended its turn with background work it started
 * still running: its Workers mod's clear is refused for that work and its next step is held, and nothing told the worker.
 * `reportedAt` is the report's time, so a report again is another word. Typed as it is: the board's word (bridge.mjs).
 */
export const reportedBackgroundWords = (to, step, reportedAt) => ({
  to, ask: null, step: null, title: null, version: null, verdict: null, command: 'report-background', about: step, reportedAt,
  text: `${step} is reported; your background work still runs: stop it or wait for it, then end your turn`,
})

/**
 * F98: how long an idle report with background work stands before the board types its line about it: a minute longer than the mod says
 * so when it is not sure after a load (`UNSURE_MS`, mods/workers/hooks/register.tsx; a change there changes this one too).
 */
export const REPORTED_BACKGROUND_MS = 11 * 60_000

/**
 * B739: the lines still to type, one for each worker whose last report (state.mjs `clearOwed`: newer than its last clear, its
 * Workers mod able to clear, the step not dropped) stands while its turn has ended and background work it started runs.
 * Once for each report: not again while a word for the same chat, step and report time was sent, whatever became of it.
 * Never while the person pauses all chats. `outbox` is everything sent. F98 (the review): the chat's own report of it must have
 * stood for REPORTED_BACKGROUND_MS: after a load of the mod a chat that is not sure says "background" for a while when nothing
 * runs, and the line would start a turn to stop work that is not there. It is never urgent: the clear goes with the next task.
 */
export function reportedBackgroundDue(state, outbox, now) {
  if (isHolding(state.pause)) return []
  const words = []
  for (const lane of state.chats ?? []) {
    const owed = lane.clearOwed ?? null
    if (lane.isLeftover === true || lane.isMain === true || owed === null || owed.canClear !== true || owed.isDropped === true) continue
    if (lane.isRunning === false || lane.isTurnOpen === true || !(lane.background > 0)) continue
    // The lazy clear (Task 4, D7): a worker on its next step owes the clear of its last one while its background work is that
    // step's own: only a worker that holds no step is told to stop it.
    if ((lane.held ?? null) !== null) continue
    // A lane with no report of its own (an older mod) is read from its conversation, as before.
    if (lane.report != null && !(Number.isFinite(lane.report.since) && now - lane.report.since > REPORTED_BACKGROUND_MS)) continue
    const isTold = (outbox ?? []).some(sent => sent.command === 'report-background' && sent.to === lane.name && sent.about === owed.step && sent.reportedAt === owed.reportedAt)
    if (!isTold) words.push(reportedBackgroundWords(lane.name, owed.step, owed.reportedAt))
  }
  return words
}

/**
 * B742 (X95, X96: at 98% of the week three workers kept working, with no word from the board): the line typed to a working
 * worker when the week reaches the person's stop line (2026-10-19: all work stops at 98%).
 */
export const weekStopWords = (to, stopAt, resetsAt) => ({
  to, ask: null, step: null, title: null, version: null, verdict: null, command: 'week-stop', weekResets: Number.isFinite(resetsAt) ? resetsAt : null,
  text: `The weekly limit reached the stop line (${stopAt}%): bring your work to a safe point (commit, checkpoint), then send the paused note`,
})

/**
 * B742: the lines still to type, one for each worker whose card says it works while the week stands at its stop line
 * (state.limits.week: `level` full from `stopAt`, `used` at or over it; a stop held by a reset ahead is no reading of the
 * stop line). Once for each week: not again while a word to the same chat for the same reset of the week was sent, whatever
 * became of it. A worker suspended already, free or off gets none; B771 (X98): nor one that holds no step not yet reported
 * (its step in review, or none: the hand-out already holds, and a word typed then starts a turn before its clear ran; one
 * handed back by a failed check holds its step); never while the person pauses all chats. `outbox` is everything sent.
 */
export function weekStopDue(state, outbox) {
  const week = state.limits?.week ?? null
  if (isHolding(state.pause) || isAccountUnread(state) || week === null || week.level !== 'full' || !Number.isFinite(week.used) || !Number.isFinite(week.stopAt) || week.used < week.stopAt) return []
  const resets = Number.isFinite(week.resetsAt) ? week.resetsAt : null
  const words = []
  for (const lane of state.chats ?? []) {
    // The asset wait: a lane working for the provider's pictures spends nothing of the limit; its word comes once it runs a turn again.
    if (lane.isLeftover === true || lane.isMain === true || lane.state !== 'working' || lane.isRunning === false || lane.heldBy === 'asset' || !holdsOpenStep(state, lane)) continue
    const isTold = (outbox ?? []).some(sent => sent.command === 'week-stop' && sent.to === lane.name && (sent.weekResets ?? null) === resets)
    if (!isTold) words.push(weekStopWords(lane.name, week.stopAt, resets))
  }
  return words
}

/**
 * B758 (X99: at 99% of the 5-hour limit, 25 min before its reset, three steps were given, three workers started and the work
 * ran into paid extra usage): the line typed to a working worker when the 5-hour limit reaches its stop line while its reset
 * is far off (limits.mjs). The time it goes on comes at the end when the board knows it.
 */
export const fiveHourStopWords = (to, stopAt, resetsAt) => ({
  to, ask: null, step: null, title: null, version: null, verdict: null, command: 'five-hour-stop', fiveHourResets: Number.isFinite(resetsAt) ? resetsAt : null,
  text: `The 5-hour limit reached the stop line (${stopAt}%): bring your work to a safe point (commit, checkpoint), then send the paused note${Number.isFinite(resetsAt) ? ` until ${timeOfDay(resetsAt)}` : ''}`,
})

const FIVE_HOUR_WINDOW_MS = 5 * 60 * 60_000

/**
 * B1725 (chat 1's review, finding 3): a build in which the app's account could not be read (appAccount.mjs `seenNext` `unread`): its
 * limits may stand by the last account's readings, so the hand-out holds, but no stop word goes out on it (the next read decides).
 */
const isAccountUnread = state => state?.account?.seen?.unread === true

/**
 * B758: the lines still to type, one for each worker whose card says it works while the 5-hour limit stands at its stop line
 * (state.limits.fiveHour: `level` full, `used` from `stopAt`; a stop held by a reset ahead is no reading of the line). Once for
 * each window: not again while a word to the same chat for the same reset, or sent inside the window that reset ends, was
 * sent, whatever became of it. A worker suspended already, free or off gets none, nor one that holds no step not yet
 * reported (B771, as `weekStopDue`); never while the person pauses all chats. `outbox` is everything sent.
 */
export function fiveHourStopDue(state, outbox) {
  const five = state.limits?.fiveHour ?? null
  if (isHolding(state.pause) || isAccountUnread(state) || five === null || five.level !== 'full' || !Number.isFinite(five.used) || !Number.isFinite(five.stopAt) || five.used < five.stopAt) return []
  const resets = Number.isFinite(five.resetsAt) ? five.resetsAt : null
  const words = []
  for (const lane of state.chats ?? []) {
    if (lane.isLeftover === true || lane.isMain === true || lane.state !== 'working' || lane.isRunning === false || lane.heldBy === 'asset' || !holdsOpenStep(state, lane)) continue
    const isTold = (outbox ?? []).some(sent => sent.command === 'five-hour-stop' && sent.to === lane.name
      && ((sent.fiveHourResets ?? null) === resets || (resets !== null && Number.isFinite(sent.at) && sent.at > resets - FIVE_HOUR_WINDOW_MS)))
    if (!isTold) words.push(fiveHourStopWords(lane.name, five.stopAt, resets))
  }
  return words
}

/** B812 (X109): the board's stop words, the week's (B742) and the 5-hour limit's (B758). */
export const isLimitStopWord = command => command === 'week-stop' || command === 'five-hour-stop'

/**
 * B812 (X109: at 22:06 three looks of the board ran side by side; each read the outbox before the others wrote, so Worker 4
 * got the week's stop word three times): the stop words still due, checked and put in the outbox in one go with no wait in
 * between, so a look beside it sees them and says none again. `sent()` is everything sent as the board sees it now;
 * `store.sayAll` puts the words in at once and writes them after. Answers the words said.
 */
export async function sayStopWords(state, store, sent, now, newId) {
  const said = [...weekStopDue(state, sent()), ...fiveHourStopDue(state, sent())].map(words => ({ id: newId(), at: now, ...words, state: 'waiting' }))
  if (said.length > 0) await store.sayAll(said)
  return said
}

/**
 * B577: the main chat's word to wake a chat whose session was stopped (its turn cut by a stop, the main chat's or the
 * person's): the app drops every word to it until it gets input, and a message by its session id is input. `stop` is
 * the chat's stop (src/stopped.mjs `stoppedOf`), `clock` says a time as "21:40".
 */
export const wakeStoppedWords = (main, lane, stop, clock) => {
  // B986 (X140): the chat its reports name (ownChat.mjs), never the one its title matches.
  const own = wakeIdsOf(lane).appSession
  const id = typeof own === 'string' && /^[\w-]{1,80}$/.test(own) ? ` Its session id: ${own}.` : ''
  const count = `${stop.words} ${stop.words === 1 ? 'word' : 'words'}`
  return {
    to: main, ask: null, step: null, title: null, version: null, verdict: null, command: 'wake', about: lane.name, stoppedAt: stop.since,
    text: `wake "${plainLine(lane.name)}"
Its turn was stopped at ${clock(stop.since)} and the app drops every word to it until it gets input: ${count} from the worker board wait for it. Send it one line by its session id: "The worker board holds words for you; they come in now." If you stopped it, say who and why in a work note.${id}`,
  }
}

/**
 * B577: the words to the main chat to wake each stopped chat, once per stop (the stop's first time, `stoppedAt`): none
 * for the main chat itself, and none when the board knows no main chat. `outbox` is everything sent.
 */
export function wakesStopped(state, stopped, outbox, clock) {
  const main = state.restart?.main ?? null
  if (main === null) return []
  const lanes = boardLanes(state)
  return lanes.filter(lane => lane.name !== main && (stopped.get(lane.name) ?? null) !== null)
    .filter(lane => !outbox.some(sent => sent.command === 'wake' && sent.about === lane.name && sent.stoppedAt === stopped.get(lane.name).since))
    // B986 (the review, 6): no word for a chat that cannot be woken (not in the app's list, not the chat the board shows).
    .filter(lane => cannotWakeWhy(lane) === null)
    // F9's review, round 3: no wake to a chat whose Workers mod was unloaded (src/modGone.mjs): its row says to restart it.
    .filter(lane => (lane.modGone ?? null) === null)
    .map(lane => wakeStoppedWords(main, lane, stopped.get(lane.name), clock))
}

/**
 * B298: a line the person typed on the board to a chat carries an instruction id at its end ("Make it blue [I17]"), so
 * the chat closes the one it was given. B1704: the id is only reserved here (`file(body)` is the work API as the
 * person); the instruction itself is filed once the word is on file (`fileInstructions`), so a chat never sees an
 * instruction for a line that was not sent. An answer to a request and the board's own words are no instruction; when no
 * id is reserved (no store, or the board only shows: the page says so on top), the line goes as it is, without an id.
 */
export async function withInstruction(message, file) {
  if ((message.ask ?? null) !== null || (message.command ?? null) !== null) return message
  const words = String(message.text ?? '').trim()
  const text = typedText(words, message)
  if (text === '') return message
  const filed = await Promise.resolve().then(() => file({ action: 'instruction', chat: message.to, text, reserve: true })).catch(() => null)
  if (filed?.ok !== true || typeof filed.result?.id !== 'string') return message
  return { ...message, text: `${words}${words === '' ? '' : ' '}[${filed.result.id}]`, instruction: filed.result.id }
}

/** What an instruction says: the typed words, or the picture sent without any. */
const typedText = (words, message) => (words !== '' ? words : typeof message.picture === 'string' ? `(a picture: ${message.picture})` : '')

/** B1704: how old a word may be whose instruction is still filed (older ones are never brought back as open). */
export const FILE_WITHIN_MS = 7 * 24 * 60 * 60_000

/**
 * B1704: the instructions of the words that are on file and have none yet (`items` the work store's, by id; `file(body)`
 * the work API as the person): each filed under the id its word carries, with the word's own time. Right after a word is
 * written, and at each look (a failed write, or a board that ended in between). Answers what failed, never throws.
 */
export async function fileInstructions({ words, items, isWritten, file, now }) {
  const failed = []
  for (const word of words) {
    if (typeof word.instruction !== 'string' || items?.has(word.instruction) || !isWritten(word) || !(now - word.at < FILE_WITHIN_MS)) continue
    const mark = `[${word.instruction}]`
    const said = String(word.text ?? '')
    const text = typedText((said.endsWith(mark) ? said.slice(0, -mark.length) : said).trim(), word)
    const done = await Promise.resolve().then(() => file({ action: 'instruction', chat: word.to, text, id: word.instruction, at: word.at }))
      .catch(error => ({ ok: false, why: error instanceof Error ? error.message : String(error) }))
    if (done?.ok !== true) failed.push(`${word.instruction} could not be filed: ${done?.why ?? 'no answer'}`)
  }
  return failed
}

/**
 * B299: the words that wake the chat whose ask the person answered on the board (the work API's `wake`): typed into
 * its chat as `(answered on the worker board, HH:MM) Q12 "<title>": <answer>` (bridge.mjs, messageText). The answer
 * names the ask's own id, so it answers that ask whatever the chat did since.
 */
/**
 * B300: the board's one line to a chat that a step is its own now (the work store's reconciler, or the chat's own pull
 * at the end of a turn): the chat runs `work next` and takes it. Typed as it is: it is the board's word, not the
 * person's (bridge.mjs, messageText). `text` for another line of the reconciler's to the step's Owner.
 */
export const workWords = (to, id, text = `work: ${id} is yours; run work next`) => ({
  to, ask: null, step: null, title: null, version: null, verdict: null, command: 'work', about: id, text,
})

/**
 * The supervisor's Part 2 (spec 2026-10-24, "The supervisor chat"): the board's word that starts a sweep of the supervisor's
 * chat, typed as it is (the board's own line, bridge.mjs `messageText`): read the health summary, file each oddity, end
 * the turn. `subject` the worker "Check now" was pressed for in its menu, or null; `job` where its job is written.
 */
export const sweepWords = (to, { subject = null, job, trigger = null, lines = [] }) => ({
  to, ask: null, step: null, title: null, version: null, verdict: null, command: 'sweep', about: subject ?? 'board',
  // Signals change 6 (B915, Addendum 5): the word names what started it and lists the odd lines no rule owns, so the chat
  // reads those, not everything.
  ...(trigger === null ? {} : { trigger }),
  text: [
    `sweep${trigger === null ? '' : ` (${SWEEP_TRIGGERS[trigger] ?? trigger})`}: run work health, file each oddity with work incident (its own key, evidence and the rule that could catch it), then end your turn${subject === null ? '' : ` (about ${plainLine(subject)})`}`,
    ...(lines.length === 0 ? [] : ['The odd lines no rule owns:', ...lines.slice(0, 20).map(line => `- ${wordsLine(line, 240)}`)]),
    `Your job: ${job}`,
  ].join('\n'),
})

/** Signals change 6: what started a sweep, in the words of its word (sweep.mjs TRIGGER_WORDS). */
const SWEEP_TRIGGERS = {
  line: 'a new odd line that no rule owns', check: 'Check now', daily: 'the daily read',
  limit: 'an old limit reading near a stop: look the limits up', net: 'the safety net',
}

/** One line of a chat's or the board's words, at most `max` characters. */
const wordsLine = (value, max = 300) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max)

/**
 * Signals change 6 (B915, Addendum 7, 4b.1): the board's one word to the Supervisor's chat (`to`) that asks it to judge every
 * incident that waits (`incidents`, as supervisor/incidents.mjs `incidentsOf` gives them): each with its id and what was
 * found, new or came back, its count, its source, subject, evidence and the rule wanted; then its job and the effort the
 * board runs it at for this turn (`effort`, config `supervisorJudgeEffort`; `isSet` false when the setting was not read back
 * before the word went: the word says so, 6c). Its own kind (`judge`), so the sweep's bookkeeping never reads it as a sweep;
 * `incidents` on the record names the ids it lists (the board's one fact for "one in flight", work/judgeWord.mjs).
 */
export function judgeWords(to, incidents, { job, effort = 'medium', isSet = true }) {
  const lines = incidents.map(incident => {
    const count = Number.isFinite(incident.count) && incident.count > 0 ? incident.count : 1
    const state = incident.state === 'came back' ? `came back${incident.fix ? ` after its fix ${incident.fix}` : ''}` : incident.state === 'open' ? 'new' : 'not judged yet'
    return [
      `- ${incident.id} ${wordsLine(incident.title, 200)}`,
      `  ${state}; seen ${count === 1 ? 'once' : `${count} times`}; source: ${incident.source === 'sweep' ? 'the sweep' : `the rule ${wordsLine(incident.source, 60)}`}; subject: ${wordsLine(incident.subject, 80) || 'the board'}`,
      `  evidence: ${wordsLine(incident.evidence, 240) || 'none given'}${incident.ruleWanted ? `; rule wanted: ${wordsLine(incident.ruleWanted, 160)}` : ''}`,
    ].join('\n')
  })
  return {
    to, ask: null, step: null, title: null, version: null, verdict: null, command: 'judge', kind: 'judge', about: incidents.map(one => one.id).join(' '),
    incidents: incidents.map(one => one.id),
    text: [
      `judge: ${incidents.length === 1 ? 'one incident waits' : `${incidents.length} incidents wait`} for your judgment: a false alarm or no fault left (work drop X<n> with why), or a fault (work new "Fix of X<n>: ..." with priority fix, then work incident-fix X<n> with that step); then end your turn`,
      ...lines,
      `Judge at ${effort} effort${isSet ? '' : ' (the board could not set it before this word: say so in your first line)'}.`,
      `Your job: ${job}, "Judging incidents"`,
    ].join('\n'),
  }
}

/**
 * B775: the board's word to the partner to judge the open items of Needs your attention: how many, their ids, and where to
 * read each with its evidence (`work obsolete` without points: the word is short, the evidence is not). The partner answers
 * once with `work obsolete` and one line per item (roles/partner.md, "Find obsolete items"); nothing is closed by it.
 */
export function obsoleteWords(to, { ids, job }) {
  const shown = ids.slice(0, 60)
  return {
    to, ask: null, step: null, title: null, version: null, verdict: null, command: 'obsolete-check', about: 'obsolete',
    text: [
      `obsolete check: ${ids.length} open item${ids.length === 1 ? '' : 's'} under Needs your attention`,
      `Items: ${shown.join(', ')}${ids.length > shown.length ? `, and ${ids.length - shown.length} more` : ''}`,
      'Read each with its evidence: work obsolete (no points). Answer once: work obsolete with points, one line per item "obsolete|unsure|open: <id> · <why> · <evidence>".',
      `Your job: ${job}, "Find obsolete items"`,
    ].join('\n'),
  }
}

/**
 * B860: the person's Send of feedback on a goal demo (the recap's popup): which parts they approved and which they sent back,
 * with their comments. The partner makes the next tries and updates the demo (roles/partner.md, "Recap feedback"); the board
 * shows the next round with only the parts sent back.
 */
export function recapFeedbackWords(to, { goal, title, step, round, approved, back, done, left, looksLeft = 0, path, job }) {
  const one = value => String(value ?? '').replace(/\s+/g, ' ').trim()
  // The review of 2026-11-04: "every part approved" only when no kept look or do still waits for their verdict (`looksLeft`).
  const looks = looksLeft > 0 ? `${looksLeft} kept look${looksLeft === 1 ? '' : 's'} or do${looksLeft === 1 ? '' : 's'} still wait${looksLeft === 1 ? 's' : ''} for their verdict` : null
  const head = done ? 'every part approved' : back.length === 0 && looks !== null ? 'every row decided so far is approved' : `${back.length} part${back.length === 1 ? '' : 's'} sent back`
  return {
    to, ask: null, step: step ?? null, title: null, version: null, verdict: null, command: 'recap-feedback', about: goal,
    text: [
      `recap feedback: ${goal} ${one(title)}, round ${round}: ${head}${looks === null ? '' : `; ${looks}`}`,
      ...(step === null || step === undefined ? [] : [`Step: ${step}`]),
      `Demo: ${path}`,
      // B878: with the steps the part shows: the partner makes the fix of each (roles/partner.md, "Recap feedback").
      ...(back.length === 0 ? [] : ['Sent back:', ...back.map(part => `- ${one(part.title)}${(part.steps ?? []).length > 0 ? ` (steps ${part.steps.join(', ')}: block each on its next try)` : ''}: "${one(part.comment)}"`)]),
      ...(approved.length === 0 ? [] : [`Approved: ${approved.map(one).join('; ')}`]),
      ...(left > 0 ? [`Not decided yet: ${left}`] : []),
      `Your job: ${job}, "Recap feedback"`,
    ].join('\n'),
  }
}

/**
 * T17.1 (the coordinator's review of 6f197a4): the board's word to the partner when a next try of a recap whose round is being made turned
 * done (`step`: a step of the goal filed or reopened after the person's Send): once per step, so the partner writes the round as soon as
 * one sent-back row's try is in, `pending` for the rest, and the person can judge what is ready (roles/partner.md, "Recap feedback").
 */
export function recapRoundWords(to, { goal, round, step, path, job, isIn = false }) {
  return {
    to, ask: null, step, title: null, version: null, verdict: null, command: 'recap-round', about: goal,
    text: [
      isIn
        ? `recap: ${goal} round ${round}: ${step} is in (reported and checked; a row you were waiting on, sent back in an earlier round); write the round with its row, \`pending\` for the rest`
        : `recap: ${goal} round ${round}: ${step} is done; write the round with its row, \`pending\` for the rest`,
      `Demo: ${path}`,
      `Your job: ${job}, "Recap feedback"`,
    ].join('\n'),
  }
}

export const answerWords = wake => ({
  to: wake.to, ask: `work:${wake.id}`, step: wake.id, title: String(wake.title ?? '').slice(0, 200), version: null, verdict: null, text: String(wake.text ?? ''),
})
