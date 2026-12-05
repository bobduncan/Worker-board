// B361: the settings the board's ⚙ panel changes in its own settings file (config.json): whether a rebuild the goal
// guard calls for goes ahead without the person's yes (`approveRebuilds`). B-max (the person, 2026-10-28: "make the worker
// limit configurable in the settings default is 5."): `maxWorkers`, how many workers the board starts at most, a whole
// number from 1 to 10. Autopilot (the person, 2026-10-31, src/work/autopilot.mjs): `autopilot`, on or off. While it is on,
// "Approve rebuilds by itself" is hidden: no rebuild approves itself (the coordinator's ruling, 2026-10-31), so it acts as off;
// the partner files its "Rebuild G<n>:" ask, and since Autopilot v2 (the person's "B", 2026-11-02) the board takes its advice
// for the focus goal (a rebuild of another goal is the person's). Every reader of `approveRebuilds` reads it through
// `rebuildsApproved`. The recaps of finished work (B360) go where Autopilot says (`recapsShowOf`).

import { DEFAULTS, isTestSlots, TEST_SLOTS_RANGE } from './config.mjs'
import { ASSET_KINDS, PROVIDERS } from './providers/index.mjs'

/** B-max: the panel's range for `maxWorkers` (the page's stepper in public/board.js stops at the same ends). */
export const MAX_WORKERS_RANGE = Object.freeze([1, 10])
/** The settings that take a whole number in a range. */
const NUMBER_RANGES = { maxWorkers: MAX_WORKERS_RANGE, testSlots: TEST_SLOTS_RANGE, testSlotsAway: TEST_SLOTS_RANGE }

/** The settings the panel may change, each with the values it takes (`maxWorkers`: its range, a whole number between the ends). */
// The backup focus (2026-11-24): `handOutBeyondFocus`, whether a free worker also takes any refined backlog step once
// nothing of the focus, the backup or the person's queue is ready (src/work/handOut.mjs `readyList`). Off by default.
export const PANEL_SETTINGS = { approveRebuilds: [false, true], routingMode: ['off', 'observe'], maxWorkers: MAX_WORKERS_RANGE, autopilot: [false, true], handOutBeyondFocus: [false, true], testSlots: TEST_SLOTS_RANGE, testSlotsAway: TEST_SLOTS_RANGE }

/** Test-slots: what a change is refused with on a board that does not set the number for the PC. */
export const TEST_SLOTS_ELSEWHERE = "Test runs at once is set on the PC's first board: change it there."
/** Test-slots: the number the board runs on, its default when the setting is not right. */
export const testSlotsOf = config => (isTestSlots(config?.testSlots) ? config.testSlots : DEFAULTS.testSlots)
/** The settings the mode file's number comes from: a change of one is written into it at once. */
export const TEST_SLOTS_KEYS = Object.freeze(['testSlots', 'testSlotsAway'])
/** Away part 3: Away's own number, or null when it has none (the normal number counts then too). */
export const testSlotsAwayOf = config => (isTestSlots(config?.testSlotsAway) ? config.testSlotsAway : null)
/**
 * Away part 3: how many test runs may go at once at the moment `at` (ms), and why: `{ slots, why }`. `away` is the Away switch as the
 * mode file has it (`{ until }`, null: off). Away's own number ('away') counts while Away is on and its end has not passed, whether or
 * not the power switch has ended Away yet. Else the normal one, and 'normal' says that Away is on but has no number of its own.
 */
export function testSlotsNow(config, away, at) {
  const isAway = (away ?? null) !== null && !(Number.isFinite(away.until) && at >= away.until)
  const own = testSlotsAwayOf(config)
  if (isAway && own !== null) return { slots: own, why: 'away' }
  return { slots: testSlotsOf(config), why: isAway ? 'normal' : null }
}
/**
 * Away part 3: why the number on the page counts: `{ by: 'away', 'normal' or 'low', until }`, or null (nothing to say). From the mode file
 * as it was last written (`mode`), so it never says more than the queue reads; `counts` is the number by the queue's own rule, and
 * `now` the switch as it is (`{ level, away }`). A write may be late or fail: while the file has another switch than that, no why.
 */
export function testSlotsWhy(config, mode, counts, now) {
  const awayOf = one => [one?.away?.since ?? null, one?.away?.until ?? null, (one?.away ?? null) !== null].join()
  if (!mode || mode.level !== now?.level || awayOf(mode) !== awayOf(now)) return null
  if (mode.level === 'low') return counts === 1 ? { by: 'low', until: null } : null
  const { slots, why } = testSlotsNow(config, mode.away ?? null, mode.beat)
  return why !== null && mode.slots?.full === slots && counts === slots ? { by: why, until: mode.away.until ?? null } : null
}

/** A changed setting, in the settings the board runs on and, when the mode file's number comes from it, at once in that file (`write`). */
export async function settingNow(config, key, value, write) {
  config[key] = value
  if (TEST_SLOTS_KEYS.includes(key)) await write()
}

/**
 * Whether a rebuild the goal guard calls for goes ahead without the person's yes: the person's own "Approve rebuilds by
 * itself", which acts as off while Autopilot is on (a stuck goal's "Rebuild G<n>:" ask is filed; Autopilot v2 takes its advice).
 */
export const rebuildsApproved = config => config?.autopilot !== true && config?.approveRebuilds === true
/**
 * 2026-11-01 (the person: "so bother me is obsolete, i think"): where the recaps of finished work (B360) reach the person: with
 * Autopilot on, gathered under the partner's daily note ("daily"); with it off, each in Needs your attention as it comes ("now").
 */
export const recapsShowOf = config => (config?.autopilot === true ? 'daily' : 'now')
/** What a POST naming the removed setting "Bother me" is refused with. */
export const BOTHER_ME_REMOVED = 'Bother me was removed: questions come at once; Autopilot keeps them few'

/**
 * The panel's settings as the page shows them, and whether this board may change them (`canSet`, `whyNot`). `approveRebuilds`
 * as the person set it (the panel hides it while `autopilot` is on). `testSlots` and `testSlotsAway` (null: not set) only on the board
 * that sets them for the PC (`slotsHere`, the mode writer); on any other board they would do nothing.
 */
export function panelSettings(config, { canSet = true, whyNot = null, slotsHere = false } = {}) {
  const maxWorkers = Number.isInteger(config.maxWorkers) && config.maxWorkers >= 1 ? config.maxWorkers : DEFAULTS.maxWorkers
  return { approveRebuilds: config.approveRebuilds === true, maxWorkers, autopilot: config.autopilot === true, handOutBeyondFocus: config.handOutBeyondFocus === true, ...(slotsHere ? { testSlots: testSlotsOf(config), testSlotsAway: testSlotsAwayOf(config) } : {}), canSet, whyNot: canSet ? null : whyNot }
}

const refused = (status, why) => ({ ok: false, status, why })

/**
 * Asset providers (spec 2026-11-01, part A): the value of the setting "providers" is `{ kind, provider }`, one kind switched
 * to a provider that serves it. { ok, key: 'providers', value } or { ok: false, status, why }.
 */
function checkProvider(value) {
  const kind = value?.kind
  const name = value?.provider
  if (typeof kind !== 'string' || !ASSET_KINDS.includes(kind)) return refused(400, `providers takes a kind: ${ASSET_KINDS.join(', ')}.`)
  if (typeof name !== 'string' || PROVIDERS[name] === undefined) return refused(400, 'providers takes a provider the board knows.')
  if (!PROVIDERS[name].kinds.includes(kind)) return refused(400, `${name} does not serve ${kind}.`)
  return { ok: true, key: 'providers', value: { kind, provider: name } }
}

/** A setting the panel sends checked: { ok, key, value } or { ok: false, status, why }. */
export function checkSetting(body) {
  const key = body?.key
  if (key === 'botherMe') return refused(400, BOTHER_ME_REMOVED)
  if (key === 'providers') return checkProvider(body?.value)
  if (typeof key !== 'string' || !Object.hasOwn(PANEL_SETTINGS, key)) return refused(400, 'Send key "approveRebuilds", "routingMode", "maxWorkers", "autopilot", "handOutBeyondFocus", "testSlots" or "testSlotsAway".')
  const value = body?.value
  // Away part 3: null takes Away's own number away again.
  if (key === 'testSlotsAway' && value === null) return { ok: true, key, value }
  if (Object.hasOwn(NUMBER_RANGES, key)) {
    const [least, most] = NUMBER_RANGES[key]
    return Number.isInteger(value) && value >= least && value <= most ? { ok: true, key, value } : refused(400, `${key} takes a whole number from ${least} to ${most}.`)
  }
  if (!PANEL_SETTINGS[key].includes(value)) return refused(400, `${key} takes ${PANEL_SETTINGS[key].map(one => JSON.stringify(one)).join(' or ')}.`)
  return { ok: true, key, value }
}

/**
 * The settings file's text with one setting changed and every other setting kept: { ok, text } or { ok: false,
 * status, why }. It keeps the file's indent and line ends; a file that is no JSON object is left alone.
 */
export function settingChanged(text, key, value) {
  const checked = checkSetting({ key, value })
  if (!checked.ok) return checked
  const body = String(text ?? '').replace(/^\uFEFF/, '')
  let raw
  try {
    raw = JSON.parse(body)
  } catch {
    return refused(409, 'The settings file config.json is broken: fix it first.')
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return refused(409, 'The settings file config.json holds no settings object: fix it first.')
  if (key === 'providers') {
    if (raw.providers !== undefined && (raw.providers === null || typeof raw.providers !== 'object' || Array.isArray(raw.providers))) return refused(409, 'The "providers" setting is unreadable; correct it before switching a provider.')
    const before = raw.providers?.[value.kind]
    const was = typeof before === 'string' ? { provider: before } : before
    // The folder of the kind stays when the provider stays and has one (the sound library's); a new provider starts at its own default.
    const folder = was?.provider === value.provider && typeof was.folder === 'string' && PROVIDERS[value.provider].folder !== undefined ? was.folder : undefined
    raw.providers = { ...raw.providers, [value.kind]: folder === undefined ? value.provider : { provider: value.provider, folder } }
  } else if (key === 'routingMode') {
    if (raw.routing !== undefined && (raw.routing === null || typeof raw.routing !== 'object' || Array.isArray(raw.routing))) return refused(409, 'Routing policy is unreadable; correct it before changing mode.')
    raw.routing = { ...raw.routing, mode: value }
  } else if (value === null) delete raw[key]
  else raw[key] = value
  const indent = /\n([ \t]+)"/.exec(body)?.[1] ?? '  '
  const eol = body.includes('\r\n') ? '\r\n' : '\n'
  return { ok: true, text: `${JSON.stringify(raw, null, indent).replace(/\n/g, eol)}${eol}` }
}
