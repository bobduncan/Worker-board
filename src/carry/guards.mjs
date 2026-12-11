// T5 B1: the refusals and warnings of save and load, as PURE decisions over facts the commands gather (save.mjs, load.mjs). Each
// refusal names who acts. With --practice every check marked final below is a warning instead (the board's own pause rule:
// `unsaved` and `offBoard` block nothing). The held words and the board steps are read here too (pure, from texts).

import { foldWords } from '../outboxFold.mjs'
import { RESUMED } from '../work/pause.mjs'
import { valueOf } from '../work/item.mjs'
import { isNoBranch } from '../work/noBranch.mjs'

export const LOCK_FRESH_MS = 15 * 60_000
export const TEXT_MOST_BYTES = 10 * 1024 * 1024

const refusal = (code, text, who) => ({ code, text, who })

/**
 * Save's guards. `facts`:
 * - `pause` (pause.json's record or null), `boardAnswers` ([{ port, project }] of boards of this project that answer), `keepers`
 *   ([{ pid }] of this board folder), `lockAgeMs` (null for none);
 * - `dirtySteps` ([{ id, chat, folder, files }]: held steps (RESUMED) with uncommitted tracked changes), `notFastForward`
 *   ([{ branch, repo }]), `mainsDirty` ([{ repo, files, ahead }]);
 * - `originAhead` (origin's data branch is past this PC's last sync: { origin, last }), `lastLoadWasPractice`;
 * - `secrets` ([{ path, kind }]), `oversized` ([{ path, bytes }]), `remotePublic`, `remoteSsh`, `remoteMismatch` ({ checked, clone } or null), `driveShort` ({ need, free } or null);
 * - warnings: `reviewSteps` ([ids]), `noCheckpointSince` ([{ id, chat }]), `branchesGone` ([{ id, branch, why }]).
 * `options`: `{ practice, anyway: [ids], dryRun }`. Answers `{ refusals: [{ code, text, who }], warnings: [text] }`. A dry run runs with the
 * app and the board up (the switch's steps 3 and 4): a board or a keeper is a warning then, and the lists are still printed.
 */
/** F164: the one refusal of an SSH data remote (save refuses it before any git call; the guard table too, should it get that far). */
export const SSH_REMOTE_TEXT = 'carry can\'t tell whether an SSH remote is public; use its https URL as the data remote (--remote https://...)'
export const sshRemoteRefusal = () => ({ code: 'ssh-remote', text: SSH_REMOTE_TEXT, who: 'you' })

export function saveGuards(facts, { practice = false, anyway = [], dryRun = false } = {}) {
  const refusals = []
  const warnings = []
  const final = (code, text, who) => (practice ? warnings.push(`${text} (a practice save goes on)`) : refusals.push(refusal(code, text, who)))
  const unlessDry = (code, text, who) => (dryRun ? warnings.push(`${text} (a dry run goes on)`) : final(code, text, who))
  if (facts.pause?.state !== 'pausing') final('not-paused', 'the board is not paused: press Pause all first, so every chat commits and stops', 'you')
  for (const board of facts.boardAnswers ?? []) unlessDry('board-runs', `a board of this project answers on port ${board.port}: quit the Claude app from the tray, then \`node start-board.mjs --stop\``, 'you')
  for (const keeper of facts.keepers ?? []) unlessDry('keeper-runs', `a keeper of this board folder runs (process ${keeper.pid}): \`node start-board.mjs --stop\``, 'you')
  if (Number.isFinite(facts.lockAgeMs) && facts.lockAgeMs < LOCK_FRESH_MS) refusals.push(refusal('landing', `a landing runs (data/landing.lock, ${Math.round(facts.lockAgeMs / 60_000)} min old): wait for it`, 'the landing'))
  for (const step of facts.dirtySteps ?? []) {
    if (anyway.includes(step.id)) warnings.push(`${step.id}: uncommitted work in ${step.folder} stays on this PC (--anyway)`)
    else final('dirty-step', `${step.id} has uncommitted changes in ${step.folder} (${step.files.slice(0, 3).join(', ')}${step.files.length > 3 ? ', ...' : ''}): ${step.chat} commits ${step.id}, or say --anyway ${step.id}`, step.chat)
  }
  for (const one of facts.notFastForward ?? []) final('not-ff', `the push of ${one.branch} (${one.repo}) would not be a fast-forward: origin's copy is ahead or diverged; merge or rebase it first`, 'the branch\'s owner')
  for (const one of facts.mainsDirty ?? []) {
    if (one.files.length > 0) final('main-dirty', `${one.repo} has tracked changes (${one.files.slice(0, 3).join(', ')}${one.files.length > 3 ? ', ...' : ''}): commit or put them back`, 'you')
    if (one.ahead > 0) final('main-ahead', `${one.repo} has ${one.ahead} commit(s) not on origin: push them`, 'you')
  }
  if (facts.originAhead) {
    // Known stale (this PC synced this branch at another commit): always refused. Never synced here (no record, or the other kind's):
    // refused too, a warning only for a practice save (its own practice branch from before a final load, mostly).
    const { branch, origin, last } = facts.originAhead
    if (last !== null) refusals.push(refusal('load-first', `origin's ${branch} is past this PC's last sync (${origin.slice(0, 7)} vs ${String(last).slice(0, 7)}): load first, or you overwrite another PC's save`, 'you'))
    else final('load-first', `origin's ${branch} holds data this PC never loaded (${origin.slice(0, 7)}): load first, or you overwrite another PC's save`, 'you')
  }
  if (facts.lastLoadWasPractice) final('practice-loaded', 'this PC\'s last load was a practice load: a final save would send practice data as the real thing; load the final data first', 'you')
  for (const one of facts.secrets ?? []) refusals.push(refusal('secret', `${one.path} holds the ${one.kind} by value: it never travels; take it out`, 'you'))
  for (const one of facts.oversized ?? []) refusals.push(refusal('too-big', `${one.path} is ${Math.round(one.bytes / 1048576)} MB: over 10 MB, it does not travel in git`, 'you'))
  if (facts.remotePublic) refusals.push(refusal('public-remote', 'the data remote answers an anonymous read: it must be private', 'you'))
  // F164: an SSH remote cannot be checked (key-less logins are refused for public repositories too): refused, with the way out.
  if (facts.remoteSsh) refusals.push(sshRemoteRefusal())
  // F164 (R1): the push goes to the data folder's origin, which must be the remote that was checked.
  if (facts.remoteMismatch) refusals.push(refusal('remote-mismatch', `the data folder's origin is ${facts.remoteMismatch.clone}, not the checked data remote ${facts.remoteMismatch.checked}: the push would go unchecked; use --remote ${facts.remoteMismatch.clone}, or move the data folder away`, 'you'))
  if (facts.driveShort) refusals.push(refusal('drive-full', `the Drive folder lacks the space: ${Math.ceil(facts.driveShort.need / 1048576)} MB needed, ${Math.floor(facts.driveShort.free / 1048576)} MB free`, 'you'))
  // B1704: a typed word whose instruction is not filed yet cannot travel (the outbox does not); the chat has its id.
  for (const one of facts.pendingInstructions ?? []) warnings.push(`${one.id} (typed to ${one.chat}) is not filed yet: the outbox does not travel, so on the other PC \`work close ${one.id}\` finds nothing; start the board for a minute so its look files it, then save again`)
  for (const id of facts.reviewSteps ?? []) warnings.push(`${id} is in review: it travels as it is (its check goes on here or there)`)
  for (const one of facts.noCheckpointSince ?? []) warnings.push(`${one.id} (${one.chat}) has no checkpoint since the pause began: it goes on from its branch and History`)
  for (const one of facts.branchesGone ?? []) warnings.push(`${one.id}: its branch ${one.branch} is ${one.why}; nothing to push`)
  return { refusals, warnings }
}

/**
 * Load's guards. `facts`: `boardAnswers` (boards of the TARGET project that answer), `keepers` (of this board folder), `lockAgeMs`,
 * `changed` ([{ path, target }] this PC changed since its last sync), `fromPractice` (the state here came from a practice load and this
 * is a final load), `practiceData` (the data loaded is a practice save while no --practice was given), `noLoadYet` (--pictures-only on a PC
 * that never loaded). `options`: `{ park }`.
 */
export function loadGuards(facts, { park = false } = {}) {
  const refusals = []
  const warnings = []
  if (facts.noLoadYet) refusals.push(refusal('load-first', 'this PC has not loaded yet: a full `npm run load` first; --pictures-only runs the pictures step again after it', 'you'))
  for (const board of facts.boardAnswers ?? []) refusals.push(refusal('board-runs', `a board of the target project answers on port ${board.port}: quit the Claude app from the tray, then \`node start-board.mjs --stop\``, 'you'))
  for (const keeper of facts.keepers ?? []) refusals.push(refusal('keeper-runs', `a keeper of this board folder runs (process ${keeper.pid}): \`node start-board.mjs --stop\``, 'you'))
  if (Number.isFinite(facts.lockAgeMs) && facts.lockAgeMs < LOCK_FRESH_MS) refusals.push(refusal('landing', `a landing runs (data/landing.lock, ${Math.round(facts.lockAgeMs / 60_000)} min old): wait for it`, 'the landing'))
  if (facts.practiceData) refusals.push(refusal('practice-data', 'the data is a practice save: say --practice to load it, or load the final data', 'you'))
  const changed = facts.changed ?? []
  if (changed.length > 0) {
    if (park || facts.fromPractice) warnings.push(`${changed.length} file(s) this PC changed since its last sync are backed up and replaced (${facts.fromPractice && !park ? 'a final load over a practice state parks it by itself' : '--park'}): ${changed.slice(0, 5).map(one => one.path).join(', ')}${changed.length > 5 ? ', ...' : ''}`)
    else refusals.push(refusal('changed-here', `${changed.length} file(s) changed on this PC since its last sync: ${changed.slice(0, 5).map(one => one.path).join(', ')}${changed.length > 5 ? ', ...' : ''}; save them first, or say --park to back them up and go on`, 'you'))
  }
  return { refusals, warnings }
}

/**
 * The held words: the outbox lines the pause holds back, folded by id as the board does (B1717: its one fold, src/outboxFold.mjs;
 * the newest line alone missed a word a hand gave back, or one with a toldAt line, as those lines hold no `to`); held means state
 * `waiting` and command not `resume` (B442). `[{ id, chat, step, words, at }]`, oldest first.
 */
export function heldWordsOf(outboxText) {
  return foldWords(outboxText).filter(one => one.state === 'waiting' && one.command !== 'resume' && typeof one.to === 'string')
    .sort((a, b) => (a.at ?? 0) - (b.at ?? 0))
    .map(one => ({ id: one.id, chat: one.to, step: typeof one.step === 'string' ? one.step : null, words: String(one.text ?? ''), at: Number.isFinite(one.at) ? one.at : null }))
}

/**
 * B1704: the typed words of the last `withinMs` whose instruction has no item in the store yet (`items`, by id): the look files
 * them, but the outbox does not travel. `[{ id, chat }]`, oldest first.
 */
export function pendingInstructionsOf(outboxText, items, now, withinMs) {
  // B1717: the board's one fold (src/outboxFold.mjs).
  return foldWords(outboxText).filter(one => typeof one.instruction === 'string' && !items.has(one.instruction) && now - one.at < withinMs)
    .sort((a, b) => a.at - b.at).map(one => ({ id: one.instruction, chat: String(one.to) }))
}

/**
 * The board steps: every step not done or dropped with `Priority: fix`, or whose branch is a branch of the board repository
 * (`boardBranches`): they cannot land on the other PC. `[{ id, title, state, branch, why }]`.
 */
export function boardStepsOf(items, boardBranches = []) {
  const out = []
  for (const item of items.values()) {
    if (valueOf(item, 'Kind') !== 'step') continue
    const state = valueOf(item, 'State')
    if (state === null || ['done', 'dropped'].includes(state)) continue
    const branch = valueOf(item, 'Branch')
    const isFix = valueOf(item, 'Priority') === 'fix'
    // B1833: the one no-branch rule (None and '-' too).
    const onBoard = !isNoBranch(branch) && boardBranches.includes(branch)
    if (!isFix && !onBoard) continue
    out.push({ id: valueOf(item, 'Id'), title: valueOf(item, 'Title') ?? '', state, branch: isNoBranch(branch) ? 'none' : branch, why: isFix ? 'Priority: fix' : 'its branch is in the board repository' })
  }
  return out.sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }))
}

/** The held steps (RESUMED: taken, in progress, waiting on you) with their chat and branch, for the dirty-worktree check. */
export function heldStepsOf(items) {
  const out = []
  for (const item of items.values()) {
    if (valueOf(item, 'Kind') !== 'step' || !RESUMED.includes(valueOf(item, 'State'))) continue
    out.push({ id: valueOf(item, 'Id'), chat: valueOf(item, 'Owner') ?? 'its chat', branch: valueOf(item, 'Branch'), state: valueOf(item, 'State') })
  }
  return out
}

/** The steps in review, by id. */
export const REVIEW_STATES = ['review', 'in review']
export const reviewStepsOf = items => [...items.values()].filter(item => valueOf(item, 'Kind') === 'step' && REVIEW_STATES.includes(valueOf(item, 'State'))).map(item => valueOf(item, 'Id'))

/** The secret values that must never travel: every string of 16+ characters in the texts given (`.claude/board.json`, Codex's auth.json) and the keys given. */
export function secretValuesOf({ texts = [], keys = [] }) {
  const values = new Set()
  for (const text of texts) {
    try {
      walk(JSON.parse(String(text ?? '')), value => { if (typeof value === 'string' && value.length >= 16 && !/\s/.test(value) && !/^https?:\/\//.test(value)) values.add(value) })
    } catch {
      // not JSON: nothing to take
    }
  }
  for (const key of keys) if (typeof key === 'string' && key.trim().length >= 8) values.add(key.trim())
  return [...values]
}

function walk(value, see) {
  if (Array.isArray(value)) for (const one of value) walk(one, see)
  else if (value !== null && typeof value === 'object') for (const one of Object.values(value)) walk(one, see)
  else see(value)
}

/** The staged texts that hold a secret by value: `[{ path, kind }]`; the value itself is never in the answer. */
export function secretsIn(files, secrets) {
  const found = []
  for (const file of files) {
    const text = typeof file.text === 'string' ? file.text : null
    if (text === null) continue
    for (const secret of secrets) {
      if (text.includes(secret.value)) { found.push({ path: file.to, kind: secret.kind }); break }
    }
  }
  return found
}
