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
  const words = outbox.filter(message => unaskedWaitOf(message.syncKey) === wait)
  const isElsewhere = message => message.state === 'waiting' && message.to !== to
  if (!words.every(message => hasEnded(message) || isElsewhere(message))) return null
  const tries = Math.max(0, ...words.map(tryOf))
  if (tries >= UNASKED_TRIES) return null
  const close = words.filter(message => message.retriedAs === undefined && (message.state === 'failed' || isElsewhere(message))).map(message => message.id)
  return { key: tries === 0 ? wait : `${wait} ${tries + 1}`, close }
}
