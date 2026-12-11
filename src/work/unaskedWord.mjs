// B1669: the one place that says whether an "unasked" word goes, and under which key. The word asks the partner to file or name the
// ask of a step whose checkers twice left a point for the person without one (the repair `unchecked`, resultCheck.mjs `reviewWaitOf`
// kind 'unasked'). Until then the board dropped it after 30 minutes untaken (the partner's chat missing, in a long turn, the person's
// pause) and sent no other: the rule found the dropped word in the outbox, and the delivery its key. The step then stood in review
// with no check and no ask.
//
// Now the word stands as long as its step waits the same way: the same step, the same start of the wait (workLines.mjs `workLineWhy`
// closes it once that ends), and it is never late for its chat (store.mjs `keepMs`). One that ended without arriving (dropped,
// expired, failed for good) is not counted as sent: another goes under a key with its try ("unasked B7 <start> 2"), UNASKED_TRIES
// words per wait at most. While one waits, and once one arrived (taken, delivered, copied), none goes. The rule asks `nextUnasked`
// for the key, and the delivery asks it again in its turn (deliver.mjs `sendOnce`), with the outbox as it is then.
//
// B1722: when the words never arrive, or one arrives and nothing follows, the watch rule `unasked-stuck` files an incident and the repair
// `unasked-note` tells the main chat (work/unaskedStuck.mjs); `unaskedStand` below says how a wait's words stand for both.
//
// What failing would look like: a step that reads "its checker filed no ask point" (or "its checker left an answered ask for the
// person") with no word of its wait in the outbox that waits or arrived, and fewer than three in all; or two of them that arrived.
//
// It imports nothing, so store.mjs takes it without a loop. PURE.

/** The words that go for one wait, at most. */
export const UNASKED_TRIES = 3

const KEY = /^(unasked B\d+ \d{4}-\d{2}-\d{2} \d{2}:\d{2})(?: (\d+))?$/

/** The wait of step `id` that began at `since` (its stamp): the key of its first word, and the start of the others'. */
export const unaskedKey = (id, since) => `unasked ${id} ${since}`

/** The wait a sync word's key (`syncKey`) is of, or null for any other word's. */
export const unaskedWaitOf = key => KEY.exec(String(key ?? ''))?.[1] ?? null

/** The words of one wait (`unaskedKey`), in the outbox's order. */
export const unaskedWordsOf = (wait, outbox) => outbox.filter(message => unaskedWaitOf(message.syncKey) === wait)

const tryOf = message => Number(KEY.exec(message.syncKey)[2] ?? 1)

/**
 * A word that ended without arriving. One that went again by itself as a copy (`retriedAs`: failed or stopped, its chat replaced) is
 * not judged: its copy stands for it, under the same key. B1693: the repair old-hold reads its words the same way.
 */
export const hasEnded = message => message.retriedAs !== undefined || ['dropped', 'expired', 'failed'].includes(message.state)

/**
 * The word that goes now for a wait (`unaskedKey`) to the partner `to`, or null for none: `{ key, close }`. `close` are the ids of
 * the wait's earlier words that could still go or come back by themselves, to close first, so two never arrive: one that failed for
 * good (the outbox sends it again once its chat is replaced, store.mjs `revive`), and one that still waits for another chat than
 * `to` (the settings name another partner now). That closed one counts as a try: a third word that waits for another chat than `to`
 * stays, as no fourth goes. It ends with its wait, or once that chat takes it.
 */
export function nextUnasked(wait, outbox, to) {
  const words = unaskedWordsOf(wait, outbox)
  const isElsewhere = message => message.state === 'waiting' && message.to !== to
  if (!words.every(message => hasEnded(message) || isElsewhere(message))) return null
  const tries = Math.max(0, ...words.map(tryOf))
  if (tries >= UNASKED_TRIES) return null
  const close = words.filter(message => message.retriedAs === undefined && (message.state === 'failed' || isElsewhere(message))).map(message => message.id)
  return { key: tries === 0 ? wait : `${wait} ${tries + 1}`, close }
}

const ARRIVED = ['taken', 'delivered', 'copied']

/**
 * B1722: how a wait's words stand, for the watch rule `unasked-stuck` and the health summary (the delivery and `nextUnasked` read
 * the same words): null (none yet, or another one goes), `{ is: 'waits' }` (one waits for its chat), `{ is: 'arrived', at, typed }`
 * (the earliest that arrived: `at` when it was typed, `typed` true; one only taken has `at` its take and `typed` false, as its chat's
 * turn may still run) or `{ is: 'spent', at }` (the last of UNASKED_TRIES ended, none arrived; `at` when it ended). A word's copy
 * (`retriedAs`) stands for it, as everywhere here.
 */
export function unaskedStand(wait, outbox) {
  const words = unaskedWordsOf(wait, outbox)
  const standing = words.filter(message => !hasEnded(message))
  const arrived = standing.filter(message => ARRIVED.includes(message.state))
    .map(message => (message.state === 'taken' ? { at: message.takenAt ?? message.at, typed: false } : { at: message.deliveredAt ?? message.takenAt ?? message.at, typed: true }))
    .sort((a, b) => a.at - b.at)
  if (arrived.length > 0) return { is: 'arrived', ...arrived[0] }
  if (standing.length > 0) return { is: 'waits' }
  if (Math.max(0, ...words.map(tryOf)) < UNASKED_TRIES) return null
  return { is: 'spent', at: Math.max(...words.map(message => Math.max(...[message.closedAt, message.failedAt, message.at].filter(Number.isFinite)))) }
}
