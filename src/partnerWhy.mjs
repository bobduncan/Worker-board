// B1670, remark 1: the one text for "there is no partner to take this", shared by every place that refuses or switches a button
// off for it (src/focus.mjs, src/planMoves.mjs, server.mjs; the page keeps a copy in public/board.js `noPartnerWhy`, and
// test/partnerWhy.test.mjs compares the two). Two cases, chosen by the state's `hasPartner` (B1634: whether the SETTINGS name a
// partner), never by the chat's card: a named partner whose chat is only missing from the app's list says so (it comes back by
// itself); a board whose settings name none says that, and what to set.

export const PARTNER_GONE = 'Your partner\'s chat is not in the app\'s list now.'
export const PARTNER_NONE = 'No partner chat is on the board: the setting advisor names none.'

/** The words for a missing partner card: `hasPartner` true (the settings name one) is the missing chat; else (also unknown) the old words. */
export const partnerWhy = hasPartner => (hasPartner === true ? PARTNER_GONE : PARTNER_NONE)

/**
 * Remark 2: the tick of a goal is refused while the named partner's chat is missing; a board that wants no partner says so in its
 * settings (`"advisor": ""`, config.mjs `namesPartner`), which the board reads once, when it starts.
 */
export const GOAL_DONE_WAITS = 'Not marked done: your partner re-checks a goal first, and its chat is not in the app\'s list now. Mark it done again once the chat is back. A board without a partner can set "advisor": "" in its settings (then restart the board) and mark goals done without one.'
