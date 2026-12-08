// The fix step of a red test that did not refuse a go-live, as each case that failed also fails on main (src/compareWithMain.mjs; the
// person's rule, 2026-11-30). What was excused stands in that go-live's landings line (`excused`), so a board that restarts in a go-live
// loses nothing; src/goliveDailySteps.mjs files it.

import { OWED_MS, caseLine, goliveOf, landingsOf, liveOf, newestLanded, redCovers } from './goliveDaily.mjs'

/**
 * What the excused tests owe a fix step, as src/redStep.mjs fileRedSteps takes it: each file of a go-live that landed (a refused or rolled
 * back one changed nothing, and the next one finds the same). Which open steps already say it goes by the daily run's rule (redCovers).
 * `text` is data/landings.jsonl; a line or a file nobody can read is passed over. PURE.
 */
export function excusedOwed(text, now = Date.now()) {
  const landed = newestLanded(text)
  return landingsOf(text).filter(one => one.result === 'landed' && Array.isArray(one.excused) && now - Date.parse(one.at) < OWED_MS).flatMap(one => one.excused
    .filter(excused => typeof excused?.file === 'string').map(({ file, cases, main }) => {
      const names = (Array.isArray(cases) ? cases : []).map(caseLine)
      return {
        key: `excused ${one.at} ${file}`, files: [file], covers: redCovers(names, liveOf(landed, one)),
        step: () => ({
          title: `Also fails on main: ${file}`,
          text: [
            `Description: ${file} failed in ${goliveOf(one)}, and again when it ran alone. Each case that failed also fails on main ${String(main ?? '').slice(0, 8)}, the code before that change, so the change was not refused for it.`,
            'Failed cases:', ...names.map(name => `- ${name}`),
            `Log: ${one.gateLog}.`,
          ],
        }),
      }
    }))
}
