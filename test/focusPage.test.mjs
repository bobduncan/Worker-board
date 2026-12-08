// Focus 1 (spec 2026-10-18, section 4): the Focus part of the tab, drawn read-only from goals.md for each stage: pick,
// the goal definition, the how, the run, done. The state's `focus` and the page's view models run here without the page; made-up
// names only.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

import { parseConfig } from '../src/config.mjs'
import { focusState } from '../src/state.mjs'
import { parseGoals } from '../src/goals.mjs'
import { brainstormsState } from '../src/brainstorm.mjs'
import { storeFromText } from '../src/work/read.mjs'
import { buildState } from './withStore.mjs'

const PUBLIC = join(dirname(fileURLToPath(import.meta.url)), '..', 'public')
const script = await readFile(join(PUBLIC, 'board.js'), 'utf8')
const html = await readFile(join(PUBLIC, 'index.html'), 'utf8')
const css = await readFile(join(PUBLIC, 'board.css'), 'utf8')
const made = {}
vm.runInNewContext(`${script.slice(script.indexOf('// focus:start'), script.indexOf('// focus:end'))}
${script.slice(script.indexOf('// coordinate:start'), script.indexOf('// coordinate:end'))}
${script.slice(script.indexOf('// elsewhere:start'), script.indexOf('// elsewhere:end'))}
Object.assign(this, { advisorPartsShown, coordinateList, focusAsk, focusCan, focusTalk, focusView, goalStepIds, otherGoalsAsks })`, made)
const plain = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value))
const page = Object.fromEntries(Object.entries(made).map(([name, made]) => [name, (...args) => plain(made(...args))]))

// B684: the steps of a part have their own tests below.
const withoutSteps = ({ steps, counts, opensItself, ...part }) => part
const withoutBlocks = ({ blocks, count, toggle, isOpen, steps, ...part }) => part

const NOW = new Date(2026, 9, 18, 12, 0).getTime()
const BACKLOG = [
  '## Art',
  '- [x] B10 Draw the bench (for Units)',
  '- [x] B11 Shade the bench (for Units)',
  '- [x] B12 Place the benches (for Units)',
  '- [ ] B13 Light the path (for Features) (branch feature/light)',
  '- [x] B14 Paint the lamps (for Features)',
  '- [ ] B15 Look at the garden',
  '- [ ] B16 Sweep the path',
  '',
].join('\n')
const head = 'Last id: G4\nFocus: G2\n\n'
const G2 = [
  '- [~] G1 A garden people visit',
  '  - [~] G2 Benches that feel like home',
  '    Steps: B16',
  '    Brainstorm: talks/2026-10-18-benches.md (running)',
  // Goal definition (2026-10-31): the goal's lines are named `Goal definition…` now (they were `Vibe…`); the fixture is written as the board writes it.
  '    Goal definition: you sit down without thinking',
  '    Goal definition: warm wood, never metal',
  '    Goal definition picture: pictures/bench.png',
]
// Goal definition (2026-10-31): the goal's lines are named `Goal definition…` now (they were `Vibe…`); the fixture is written as the board writes it.
const AGREED = ['    Goal definition agreed: 2026-10-18 10:00']
const HOW = [
  '    Part: Draw the bench · about 1 h · steps B10, B11',
  '    Part: Light the path · 2 h · steps B13, B14',
  '    Part: Place them · 30 min · steps B12',
  '    Part: One look at the whole garden · 1 h · steps B15',
  '    Partner decides: the wood\'s colour',
  '    You decide: how many benches',
]
const RUN = ['    How agreed: 2026-10-18 11:00']
const REST = ['    - [ ] G3 A bench by the pond', '      Steps: B12', '- [ ] G4 Lanterns', '- [x] G5 The gate', '']
const map = (...parts) => `${head}${[...G2, ...parts.flat(), ...REST].join('\n')}`
const THREAD = '# Brainstorm: Benches\nGoal: G2 Benches that feel like home\nStarted: 2026-10-18 09:00 · State: running\nOpening: I want benches people love\n\n## Q1 (09:01)\nWhen it is done, what should sitting feel like?\n\nAnswer (09:02): Other — like home, warm wood\n\n## Q2 (09:03)\nIs the lamp part of it?\n- A: yes (advised)\n- B: no\nAnswer (09:04): B — only the benches\n\n## Q3 (09:05)\nAnything else?\n'
const threads = brainstormsState([{ path: 'talks/2026-10-18-benches.md', text: THREAD, at: 1 }], 'talks').threads
const store = storeFromText(BACKLOG, { now: NOW })
// 2026-10-31 (B689): a worker is on a step only where its card shows it; Features's card shows B13, the step it builds.
const CARDS = [{ name: 'Features', isLeftover: false, task: { stepId: 'B13' } }]
const stateOf = (text, lanes = CARDS) => focusState(parseGoals(text), [...store.items.values()], threads, 'Game - ', null, null, lanes)

test('the state\'s focus: the goal, its stage, its lines, its thread; null without one or with one that is gone', () => {
  const vibe = stateOf(map())
  assert.deepEqual([vibe.id, vibe.title, vibe.stage, vibe.vibe, vibe.vibePicture, vibe.vibeAgreed, vibe.thread], ['G2', 'Benches that feel like home', 'vibe', ['you sit down without thinking', 'warm wood, never metal'], 'pictures/bench.png', null, 'talks/2026-10-18-benches.md'])
  assert.equal(stateOf(map(AGREED)).stage, 'how')
  assert.equal(stateOf(map(AGREED, HOW, RUN)).stage, 'run')
  assert.equal(stateOf(map().replace('- [~] G2', '- [x] G2')).stage, 'done')
  // Review Focus 1: no Focus line, or one naming a goal that is gone: no focus, never an error.
  assert.equal(stateOf(map().replace('Focus: G2\n', '')), null)
  assert.equal(stateOf(map().replace('Focus: G2', 'Focus: G9')), null)
  assert.equal(focusState(null, [], [], ''), null)
})

test('each part\'s progress follows its steps in the store: done, in progress with its owner, next; the whole as parts done', () => {
  const run = stateOf(map(AGREED, HOW, RUN))
  assert.deepEqual(run.parts.map(withoutSteps), [
    { title: 'Draw the bench', size: 'about 1 h', state: 'done', owner: null, done: 2, total: 2, standards: [] },
    { title: 'Light the path', size: '2 h', state: 'now', owner: 'Features', done: 1, total: 2, standards: [] },
    { title: 'Place them', size: '30 min', state: 'done', owner: null, done: 1, total: 1, standards: [] },
    // Redesign Part 2: its step is made but not refined yet: it waits for its refine, then goes on the list.
    { title: 'One look at the whole garden', size: '1 h', state: 'refining', owner: null, done: 0, total: 1, standards: [] },
  ])
  // eta-remaining (review D): an open step with no Size counts its share of its part (Light the path: 2 h over B13 and B14, one done).
  assert.deepEqual(run.progress, { done: 2, total: 4, minutesLeft: 120 })
  assert.deepEqual([run.partnerDecides, run.youDecide], [['the wood\'s colour'], ['how many benches']])
  // A part without steps is next; sizes nobody can read leave the time out.
  const bare = stateOf(map(AGREED, ['    Part: Something · soon'], RUN))
  assert.deepEqual(bare.parts.map(withoutSteps), [{ title: 'Something', size: 'soon', state: 'next', owner: null, done: 0, total: 0, standards: [] }])
  assert.deepEqual(bare.progress, { done: 0, total: 1, minutesLeft: null })
  // 2026-10-31 (B689): with no card showing B13 nobody is on the part, whatever B13's Owner says.
  assert.equal(stateOf(map(AGREED, HOW, RUN), []).parts[1].owner, null)
})

test('Focus 2, the review\'s findings: a part whose step is in review is in progress, with the worker its card shows', () => {
  const reviewed = storeFromText(BACKLOG, { now: NOW })
  const step = reviewed.items.get('B15')
  step.head.set('State', 'review')
  step.head.set('Owner', 'Game - Checks')
  const run = lanes => focusState(parseGoals(map(AGREED, HOW, RUN)), [...reviewed.items.values()], threads, 'Game - ', null, null, lanes)
  // 2026-10-31 (B689): its builder is not on it: a step in review names a worker only while that one's card shows it.
  assert.deepEqual(withoutSteps(run([]).parts[3]), { title: 'One look at the whole garden', size: '1 h', state: 'now', owner: null, done: 0, total: 1, standards: [] })
  assert.equal(run([{ name: 'Game - Checks', isLeftover: false, task: { stepId: 'B15' } }]).parts[3].owner, 'Checks')
})

test('the buildState answer carries the focus and the setting advisorParts', () => {
  const config = { ...parseConfig('{}', {}), project: 'C:\\garden' }
  const state = buildState({ listText: '{"prefix":"Game - ","main":"Main"}', appChatTexts: [], tails: {}, planLineTexts: {}, backlogText: BACKLOG, adviceText: null, folders: null, askTexts: [], pictureLists: {}, goalsText: map(AGREED), threadTexts: [{ path: 'talks/2026-10-18-benches.md', text: THREAD, at: 1 }] }, { outbox: [], now: NOW, config: { ...config, brainstorms: 'talks' } })
  assert.equal(state.focus.id, 'G2')
  assert.equal(state.focus.stage, 'how')
  assert.equal(state.focus.thread, 'talks/2026-10-18-benches.md')
  assert.deepEqual(state.advisorParts, ['focus', 'goals', 'brainstorm'])
})

const goalsOf = text => {
  const goals = parseGoals(text)
  return { roots: goals.roots, nodes: goals.nodes }
}

test('the head and the stage strip for each stage, as the mockups draw them', () => {
  const vibe = page.focusView(stateOf(map()), goalsOf(map()))
  assert.equal(vibe.stage, 'vibe')
  assert.deepEqual(vibe.head, { label: 'Your focus', id: 'G2', title: 'Benches that feel like home', vibeLine: null })
  // Work blocks (2026-10-31): the strip reads "The goal", "Work blocks", "The run".
  assert.deepEqual(vibe.strip, [{ n: 1, label: 'The goal', state: 'now' }, { n: 2, label: 'Work blocks', state: 'next' }, { n: 3, label: 'The run', state: 'next' }])
  assert.equal(vibe.progress, null)
  // Goal definition (2026-10-31): the words people and chats read say "goal definition" where they said "vibe".
  assert.deepEqual(vibe.vibe, { title: 'The goal definition so far', sub: 'draft, written by your partner', lines: ['you sit down without thinking', 'warm wood, never metal'], picture: 'pictures/bench.png', empty: null })
  // Read-only (no partner, or a board that only shows): drawn, off, with why.
  assert.deepEqual(vibe.buttons.map(one => [one.label, one.isEnabled]), [['This is the goal definition', false], ['Not yet', false]])
  assert.ok(vibe.buttons.every(one => one.title === 'This board only shows.'))
  const how = page.focusView(stateOf(map(AGREED, HOW)), goalsOf(map()))
  assert.equal(how.stage, 'how')
  assert.equal(how.head.vibeLine, 'you sit down without thinking · warm wood, never metal')
  assert.deepEqual(how.strip.map(one => one.state), ['done', 'now', 'next'])
  assert.deepEqual(how.how.parts, [{ title: 'Draw the bench', size: 'about 1 h' }, { title: 'Light the path', size: '2 h' }, { title: 'Place them', size: '30 min' }, { title: 'One look at the whole garden', size: '1 h' }])
  assert.deepEqual([how.how.partnerDecides, how.how.youDecide], [['the wood\'s colour'], ['how many benches']])
  assert.deepEqual(how.buttons.map(one => [one.label, one.isEnabled]), [['Go', false], ['Not yet', false]])
  // Review Focus 2: agreed by hand without its words.
  // Goal definition (2026-10-31): the goal's lines are named `Goal definition…` now (they were `Vibe…`); the fixture is written as the board writes it.
  const bare = page.focusView(stateOf(map(AGREED).replace(/ {4}Goal definition: .*\n/g, '')), goalsOf(map()))
  assert.equal(bare.stage, 'how')
  assert.equal(bare.head.vibeLine, '(no words kept)')
  // Work blocks (2026-10-31): the how's parts are its work blocks.
  assert.equal(bare.how.empty, 'Your partner proposes the work blocks here once you talk about how to reach the goal.')
  const run = page.focusView(stateOf(map(AGREED, HOW, RUN)), goalsOf(map()))
  assert.deepEqual(run.strip.map(one => one.state), ['done', 'done', 'now'])
  // Work blocks (2026-10-31): the progress counts work blocks.
  assert.deepEqual(run.progress, { text: '2 of 4 work blocks done · about 2 h left', percent: 50 })
})

test('the run shows the parts with progress and who is on each, step ids only inside the steps; the note card waits for the partner\'s note', () => {
  const run = page.focusView(stateOf(map(AGREED, HOW, RUN)), goalsOf(map()))
  assert.deepEqual(run.run.parts.map(withoutBlocks), [
    { title: 'Draw the bench', chip: 'Done', tone: 'done', percent: 100, owner: null, standards: [] },
    { title: 'Light the path', chip: 'In progress', tone: 'now', percent: 50, owner: 'Features is on it', standards: [] },
    { title: 'Place them', chip: 'Done', tone: 'done', percent: 100, owner: null, standards: [] },
    // P7: a block being refined says its step's one status (the state's `chip`); this fixture has none: the plain word.
    { title: 'One look at the whole garden', chip: 'Refining', tone: 'refining', percent: 0, owner: null, standards: [] },
  ])
  assert.equal(run.run.stepsOf, 'G2')
  assert.doesNotMatch(JSON.stringify(run.run.parts.map(withoutBlocks)), /\bB\d+\b/)
  assert.doesNotMatch(JSON.stringify(run.head), /\bB\d+\b/)
  // Focus 3: the note card, empty until the partner writes its daily note.
  assert.equal(run.note.empty, 'No note yet: your partner writes one each morning, with what it decided for you and what needs you.')
})

test('pick: no focus lists the open goals of the map to choose from; done asks for the next one', () => {
  const pick = page.focusView(null, goalsOf(map()))
  assert.equal(pick.stage, 'pick')
  assert.equal(pick.head, null)
  assert.deepEqual(pick.pick.rows, [
    { id: 'G1', title: 'A garden people visit', depth: 0, isNow: true, hasDoneWhen: false },
    { id: 'G2', title: 'Benches that feel like home', depth: 1, isNow: true, hasDoneWhen: false },
    { id: 'G3', title: 'A bench by the pond', depth: 2, isNow: false, hasDoneWhen: false },
    { id: 'G4', title: 'Lanterns', depth: 0, isNow: false, hasDoneWhen: false },
  ])
  assert.equal(pick.pick.question, 'What do you want to work on?')
  assert.equal(pick.pick.isEnabled, false)
  assert.equal(page.focusView(null, goalsOf(map()), { canWrite: true, whyNot: null }).pick.isEnabled, true)
  const done = page.focusView(stateOf(map().replace('- [~] G2', '- [x] G2')), goalsOf(map().replace('- [~] G2', '- [x] G2')))
  assert.equal(done.stage, 'done')
  assert.deepEqual(done.strip.map(one => one.state), ['done', 'done', 'done'])
  assert.equal(done.pick.question, 'G2 is done. What do you want to work on next?')
  assert.deepEqual(done.pick.rows.map(row => row.id), ['G1', 'G3', 'G4'])
})

test('the talk on the left is the focus goal\'s brainstorm thread: your opening and answers, the partner\'s questions', () => {
  assert.deepEqual(page.focusTalk(threads[0]), [
    { who: 'you', text: 'I want benches people love' },
    { who: 'partner', text: 'When it is done, what should sitting feel like?' },
    { who: 'you', text: 'like home, warm wood' },
    { who: 'partner', text: 'Is the lamp part of it?' },
    { who: 'you', text: 'B, no: only the benches' },
    { who: 'partner', text: 'Anything else?' },
  ])
  assert.deepEqual(page.focusTalk(null), [])
})

test('"See the steps behind this" opens the Backlog on the goal\'s steps: its own, its parts\' and its goals\' inside', () => {
  const goals = goalsOf(map(AGREED, HOW, RUN))
  assert.deepEqual(page.goalStepIds(goals, 'G2'), ['B10', 'B11', 'B12', 'B13', 'B14', 'B15', 'B16'])
  assert.deepEqual(page.goalStepIds(goals, 'G4'), [])
  const activities = [{ name: 'Art', isFocus: false, steps: [
    { id: 'B10', title: 'Draw', status: 'done', worker: 'Units' },
    { id: 'B13', title: 'Light', status: 'progress', worker: 'Features' },
    { id: 'B20', title: 'Elsewhere', status: 'open', worker: null },
  ] }]
  const list = page.coordinateList(activities, { goal: ['B10', 'B13'] })
  // B325: its finished steps only with "Show finished", as without a goal.
  assert.deepEqual(list.groups.flatMap(group => group.steps.map(step => step.id)), ['B13'])
  assert.deepEqual(page.coordinateList(activities, { goal: ['B10', 'B13'], showDone: true }).groups.flatMap(group => group.steps.map(step => step.id)), ['B10', 'B13'])
  assert.equal(list.counts.all, 1)
  assert.deepEqual(page.coordinateList(activities, {}).groups.flatMap(group => group.steps.map(step => step.id)), ['B13', 'B20'])
  assert.match(script, /data-focus-steps/)
  assert.match(script, /coordinateGoal = /)
})

test('B325: with a goal in the filter, "Show finished" hides and shows the finished steps as without one', () => {
  // the user, 2026-10-18 15:30: "the show finished checkbox doesnt work if you have a goal in the filter"
  const activities = [
    { name: 'Art', isFocus: false, steps: [
      { id: 'B10', title: 'Draw', status: 'done', worker: 'Units' },
      { id: 'B11', title: 'Paint', status: 'open', worker: null },
      { id: 'B30', title: 'Elsewhere', status: 'done', worker: 'Units' },
    ] },
    { name: 'Sound', isFocus: false, steps: [
      { id: 'B12', title: 'Hum', status: 'done', worker: 'Units' },
      { id: 'B14', title: 'Sing', status: 'queued', worker: 'Units' },
    ] },
  ]
  const goal = ['B10', 'B11', 'B12', 'B14']
  const ids = list => list.groups.flatMap(group => group.steps.map(step => step.id))
  const hidden = page.coordinateList(activities, { goal })
  const shown = page.coordinateList(activities, { goal, showDone: true })
  // without the goal, the same box does the same to the same steps
  const plainHidden = ids(page.coordinateList(activities, {})).filter(id => goal.includes(id))
  const plainShown = ids(page.coordinateList(activities, { showDone: true })).filter(id => goal.includes(id))
  assert.deepEqual(ids(hidden), ['B11', 'B14'])
  assert.deepEqual(ids(shown), ['B10', 'B11', 'B12', 'B14'])
  assert.deepEqual(ids(hidden), plainHidden)
  assert.deepEqual(ids(shown), plainShown)
  // nothing outside the goal comes in, finished or not
  assert.ok(!ids(shown).includes('B30'))
})

test('the part has its place in the page: a section, its styles, and the tab named Focus', () => {
  assert.ok(html.includes('id="advisor-focus"'))
  assert.match(html, /<button class="subtab" type="button" data-tab="advice" data-advisor-pane="focus" aria-pressed="true">Focus<\/button>/)
  assert.match(css, /#view-advice\[data-pane="focus"\] > \.advisor-focus/)
  assert.match(script, /once\('focus', /)
})

const CAN = { canWrite: true, whyNot: null }

test('Focus 2: the moves work on a board that writes, with a partner; each button says what it does or why not', () => {
  assert.deepEqual(page.focusCan({ advisor: null, goalsEdit: { canWrite: true } }), { canWrite: false, whyNot: 'No partner chat is on the board: the setting advisor names none.' })
  // B1670: a partner the settings name, whose chat is only missing from the list, says so; one the settings do not name says that.
  assert.equal(page.focusCan({ advisor: null, hasPartner: true, goalsEdit: { canWrite: true } }).whyNot, 'Your partner\'s chat is not in the app\'s list now.')
  assert.equal(page.focusCan({ advisor: null, hasPartner: false, goalsEdit: { canWrite: true } }).whyNot, 'No partner chat is on the board: the setting advisor names none.')
  assert.deepEqual(page.focusCan({ advisor: { name: 'Partner' }, goalsEdit: { canWrite: false, whyNot: 'This board only shows. Change the map there.' } }), { canWrite: false, whyNot: 'This board only shows. Change the map there.' })
  assert.deepEqual(page.focusCan({ advisor: { name: 'Partner' }, goalsEdit: { canWrite: true, whyNot: null } }), CAN)
  const vibe = page.focusView(stateOf(map()), goalsOf(map()), CAN)
  assert.deepEqual(vibe.buttons, [
    { label: 'This is the goal definition', act: 'vibe-agree', isEnabled: true, title: 'Agreed: your partner proposes the how next' },
    { label: 'Not yet', act: 'vibe-not-yet', isEnabled: true, title: 'Say what is missing: your partner goes on talking' },
  ])
  // No goal definition written yet: nothing to agree to.
  const bare = page.focusView(stateOf(map().replace(/ {4}Goal definition.*\n/g, '')), goalsOf(map()), CAN)
  assert.deepEqual(bare.buttons.map(one => [one.act, one.isEnabled, one.title]), [['vibe-agree', false, 'Your partner writes the goal definition here first, while you talk'], ['vibe-not-yet', true, 'Say what is missing: your partner goes on talking']])
  // A how whose blocks have tasks went past Go once: Go is never held for its done-when lines.
  const how = page.focusView(stateOf(map(AGREED, HOW)), goalsOf(map()), CAN)
  assert.deepEqual(how.buttons.map(one => [one.label, one.act, one.isEnabled]), [['Go', 'how-go', true], ['Not yet', 'how-not-yet', true]])
  // Work blocks (2026-10-31): a new how waits until every block has its done-when line, and says so.
  const fresh = ['    Part: Draw the bench · about 1 h', '    Part: Place them · 30 min · done when: they stand by the path']
  const waits = page.focusView(stateOf(map(AGREED, fresh)), goalsOf(map()), CAN)
  assert.deepEqual(waits.buttons.map(one => [one.label, one.act, one.isEnabled, one.title]), [['Go', 'how-go', false, 'Every work block needs its done-when line'], ['Not yet', 'how-not-yet', true, 'Say what does not fit: your partner changes the how']])
  assert.deepEqual(waits.how.parts, [{ title: 'Draw the bench', size: 'about 1 h' }, { title: 'Place them', size: '30 min', doneWhen: 'they stand by the path' }])
  const ready = page.focusView(stateOf(map(AGREED, [`${fresh[0]} · done when: it stands`, fresh[1]])), goalsOf(map()), CAN)
  assert.deepEqual(ready.buttons.map(one => [one.label, one.act, one.isEnabled]), [['Go', 'how-go', true], ['Not yet', 'how-not-yet', true]])
  assert.deepEqual(page.focusView(stateOf(map(AGREED)), goalsOf(map()), CAN).buttons.map(one => one.isEnabled), [false, true])
  assert.deepEqual(page.focusView(stateOf(map(AGREED, HOW, RUN)), goalsOf(map()), CAN).buttons, [])
  const pick = page.focusView(null, goalsOf(map()), CAN)
  // Goal definition (2026-10-31): the words people and chats read say "goal definition" where they said "vibe".
  assert.deepEqual([pick.pick.isEnabled, pick.pick.title], [true, 'Make it your focus: you and your partner agree its goal definition first'])
})

test('Focus 2: the talk answers the partner\'s open question here, as the Brainstorm part does; else it says who has the turn', () => {
  assert.deepEqual(page.focusAsk(threads[0], { name: 'Partner', isRunning: true }), { question: { n: 3, why: null, picture: null, options: [] }, waiting: null, restart: false })
  const answered = brainstormsState([{ path: 'talks/b.md', text: THREAD + 'Answer (09:06): Other — no\n', at: 1 }], 'talks').threads[0]
  assert.deepEqual(page.focusAsk(answered, { name: 'Partner', isRunning: true }), { question: null, waiting: null, restart: false })
  assert.equal(page.focusAsk(answered, { name: 'Partner', isRunning: false }).waiting, 'Your partner\'s chat is not running: the board wakes it.')
  assert.equal(page.focusAsk(answered, { name: 'Partner', isRunning: false }, { name: 'Main', isRunning: true }).waiting, 'Your partner\'s chat is not running: the board wakes it.')
  // Nobody can start it while the main chat does not run either: the person opens one of the two (2026-10-21).
  assert.equal(page.focusAsk(answered, { name: 'Partner', isRunning: false }, { name: 'Main', isRunning: false }).waiting,
    'Your partner\'s chat is not running, and neither is Main, which could start it: open one of the two chats.')
  assert.equal(page.focusAsk(answered, null).waiting, 'No partner chat is on the board.')
  const withOptions = brainstormsState([{ path: 'talks/c.md', text: THREAD.replace('## Q3 (09:05)\nAnything else?\n', '## Q3 (09:05)\nHow heavy?\nWhy: it sets the sound.\n- A: a thud (advised)\n- B: a crack\nPicture: pictures/hits.png\n'), at: 1 }], 'talks').threads[0]
  assert.deepEqual(page.focusAsk(withOptions, { name: 'Partner' }).question, { n: 3, why: 'it sets the sound.', picture: 'pictures/hits.png', options: [{ key: 'A', text: 'a thud', isAdvised: true }, { key: 'B', text: 'a crack', isAdvised: false }] })
  const over = brainstormsState([{ path: 'talks/d.md', text: THREAD.replace('State: running', 'State: done'), at: 1 }], 'talks').threads[0]
  // The review's findings: a talk that is over (wrapped up, discarded or created on the Brainstorm part), or none, is
  // started anew from here.
  assert.deepEqual(page.focusAsk(over, { name: 'Partner' }), { question: null, waiting: 'This talk is over: start a new one about this goal.', restart: true })
  assert.deepEqual(page.focusAsk(null, { name: 'Partner' }), { question: null, waiting: 'No talk about this goal runs: start one.', restart: true })
  const wrapping = brainstormsState([{ path: 'talks/e.md', text: THREAD.replace('State: running', 'State: wrapping up'), at: 1 }], 'talks').threads[0]
  assert.equal(page.focusAsk(wrapping, { name: 'Partner' }).restart, true)
})

test('Focus 2: the page sends its moves to /api/goals and the talk\'s answers as the Brainstorm part does', () => {
  assert.match(script, /fetch\('\/api\/goals', \{ method: 'POST'/)
  assert.match(script, /command: 'focus', id: goal/)
  assert.match(script, /command: 'focus', text: words\('new'\)/)
  // Reactive board, brief P4a: the talk's answer is ONE call (the board writes it and queues its word): the page types no word itself.
  assert.doesNotMatch(script.slice(script.indexOf('async function focusAnswer('), script.indexOf("$('advisor-focus').addEventListener", script.indexOf('async function focusAnswer('))), /command: 'brainstorm-answer'|\/api\/say/)
  assert.match(script, /clickCall\('\/api\/brainstorm', \{ command: 'answer', path, n, \.\.\.answer, via: 'talk-send' \}/)
  assert.doesNotMatch(script.slice(script.indexOf('function focusView'), script.indexOf('// focus:end')), /comes in the next part'\)/)
  assert.match(css, /\.focus-option\b/)
  assert.match(css, /\.focus-note\b/)
})

test('Focus 2, the review\'s findings: "Change focus" in every stage opens the pick list; the talk is started anew from the page', () => {
  for (const stage of [map(), map(AGREED, HOW), map(AGREED, HOW, RUN)]) {
    const view = page.focusView(stateOf(stage), goalsOf(stage), CAN)
    assert.deepEqual(view.change, { label: 'Change focus', isEnabled: true, title: 'Pick another goal as your focus' })
    assert.equal(view.pick, undefined)
  }
  const picking = page.focusView(stateOf(map()), goalsOf(map()), CAN, { picking: true })
  assert.equal(picking.stage, 'vibe')
  assert.equal(picking.pick.question, 'What do you want to work on instead?')
  assert.deepEqual(picking.pick.rows.map(row => row.id), ['G1', 'G3', 'G4'])
  assert.deepEqual(picking.back, { label: 'Back to G2', act: 'keep-focus' })
  assert.equal(page.focusView(stateOf(map()), goalsOf(map()), null).change.isEnabled, false)
  assert.equal(page.focusView(null, goalsOf(map()), CAN).change, null)
  assert.match(script, /act === 'restart-talk' && focus !== null\) await sendFocus\(\{ command: 'focus', id: focus\.id \}/)
  assert.match(script, /'Start the talk'/)
  assert.match(script, /focusUi\.picking = true/)
})

// B684: a part shows its steps: a block per step on its bar, a line of words, and the list behind a toggle.
const STEPS_BACKLOG = [
  '## Art',
  '- [x] B10 Draw the bench (for Units)',
  '- [x] B11 Shade the bench (for Units)',
  '- [ ] B13 Light the path (for Features)',
  '- [ ] B15 Look at the garden',
  '',
].join('\n')
const stepsStore = edit => {
  const made = storeFromText(STEPS_BACKLOG, { now: NOW })
  edit(made.items)
  return made
}
const stepsOf = (made, partLines, ui = {}, lanes = []) => {
  const text = map(AGREED, partLines, RUN)
  const state = focusState(parseGoals(text), [...made.items.values()], threads, 'Game - ', null, null, lanes)
  return { state, view: page.focusView(state, goalsOf(text), null, ui).run.parts }
}
const BENCH = ['    Part: Draw the bench · about 1 h · steps B10, B11, B13, B15']

test('B684: the state gives each part its steps in order, with colour, words, check, fix and what it waits for', () => {
  const made = stepsStore(items => {
    items.get('B10').head.set('State', 'done')
    items.get('B11').head.set('State', 'dropped')
    items.get('B13').head.set('State', 'review')
    items.get('B13').head.set('Owner', 'Game - Features')
    items.get('B15').head.set('State', 'queued')
    items.get('B15').head.set('Blocked by', 'B13')
  })
  const [part] = stepsOf(made, BENCH).state.parts
  assert.deepEqual(part.steps.map(one => [one.id, one.tone, one.state]), [['B10', 'done', 'Finished'], ['B11', 'stop', 'Stopped'], ['B13', 'now', 'Being checked'], ['B15', 'wait', 'Waiting']])
  assert.deepEqual([part.steps[2].owner, part.steps[3].owner], ['Features', null])
  assert.deepEqual(plain(part.steps[3].waitsFor), [{ id: 'B13', title: 'Light the path' }])
  assert.deepEqual(plain(part.steps[0].waitsFor), [])
  // a step blocked by one that is finished waits for nothing
  made.items.get('B13').head.set('State', 'done')
  assert.deepEqual(plain(stepsOf(made, BENCH).state.parts[0].steps[3].waitsFor), [])
  const being = stepsStore(items => items.get('B10').head.set('State', 'in progress'))
  assert.equal(stepsOf(being, BENCH).state.parts[0].steps[0].state, 'Being built')
})

test('B684: the bar has a block per step coloured by its state, and one line says how many are where', () => {
  const made = stepsStore(items => {
    items.get('B10').head.set('State', 'done')
    items.get('B11').head.set('State', 'done')
    items.get('B13').head.set('State', 'review')
    items.get('B13').head.set('Owner', 'Game - Features')
  })
  const [part] = stepsOf(made, BENCH).view
  assert.deepEqual(part.blocks, ['done', 'done', 'now', 'wait'])
  // 2026-10-31 (B689): B13's builder is not on it while no card shows B13; once Features's card does, the line names it.
  // Work blocks (2026-10-31): on the Focus page a block's steps are its tasks.
  assert.equal(part.count, '2 of 4 tasks finished · 1 being checked · 1 waiting')
  assert.equal(stepsOf(made, BENCH, {}, [{ name: 'Features', isLeftover: false, task: { stepId: 'B13' } }]).view[0].count, '2 of 4 tasks finished · 1 being checked · 1 waiting · Features is on it')
  assert.equal(part.toggle, 'Show the 4 tasks')
  assert.equal(part.isOpen, false)
  assert.deepEqual(part.steps.map(one => [one.id, one.title, one.state, one.tone]), [['B10', 'Draw the bench', 'Finished', 'done'], ['B11', 'Shade the bench', 'Finished', 'done'], ['B13', 'Light the path', 'Being checked', 'now'], ['B15', 'Look at the garden', 'Waiting', 'wait']])
  // a stopped step is counted and drawn as an outline block
  const stopped = stepsStore(items => items.get('B10').head.set('State', 'dropped'))
  const [out] = stepsOf(stopped, BENCH).view
  assert.equal(out.blocks[0], 'stop')
  assert.match(out.count, /^1 of 4 tasks finished · 1 stopped · 2 waiting$/)
  // a part without steps has no toggle and no line
  const none = page.focusView(stateOf(map(AGREED, ['    Part: Something · soon'], RUN)), goalsOf(map())).run.parts[0]
  assert.deepEqual([none.blocks, none.count, none.toggle, none.isOpen, none.steps], [[], null, null, false, []])
})

test('B684: a step line holds its check, what it waits for and its worker; a failed check follows its fix', () => {
  const checked = (passed, total) => ['Evidence: art-inbox/B13/evidence.png', ...Array.from({ length: total }, (_, index) => `- ${index < passed ? 'pass' : 'fail'}: point ${index + 1}`)]
  const made = stepsStore(items => {
    items.get('B10').head.set('State', 'done')
    items.get('B10').sections.set('Checked', checked(4, 4))
    items.get('B11').head.set('State', 'done')
    items.get('B11').sections.set('Checked', checked(2, 5))
    items.get('B13').head.set('State', 'queued')
    items.get('B13').head.set('Owner', 'Game - Features')
    items.get('B13').head.set('Blocked by', 'B15')
  })
  const [part] = stepsOf(made, BENCH).view
  // 2026-10-31 (B689): a finished step names its builder as history ("built by"); a step queued for a worker whose card does
  // not show it names nobody, only what it waits for.
  assert.equal(part.steps[0].line, 'Check passed: 4 of 4 · built by Units')
  assert.equal(part.steps[1].line, 'Check failed: 2 of 5 · built by Units')
  assert.equal(part.steps[2].line, 'Waits for B15 (Look at the garden)')
  assert.equal(part.steps[1].picture.path, 'art-inbox/B13/evidence.png')
  assert.equal(part.steps[3].line, '')
  // the old lines are gone from the page
  assert.equal(part.checked, undefined)
  assert.doesNotMatch(script, /Checked against|Checked by a helper:/)
})

test('B684: a part with a stopped step or a failed check not yet fixed opens by itself; the person\'s own word stays', () => {
  const failed = stepsStore(items => {
    items.get('B10').head.set('State', 'done')
    items.get('B10').sections.set('Checked', ['Evidence: none', '- pass: a', '- fail: b'])
  })
  assert.equal(stepsOf(failed, BENCH).view[0].isOpen, true)
  const fine = stepsStore(items => {
    items.get('B10').head.set('State', 'done')
    items.get('B10').sections.set('Checked', ['Evidence: none', '- pass: a', '- pass: b'])
  })
  assert.equal(stepsOf(fine, BENCH).view[0].isOpen, false)
  // the person opens a calm part, and closes one that opened by itself; the word stays
  const opened = stepsOf(fine, BENCH, { partsOpen: { 'Draw the bench': true } }).view[0]
  // Work blocks (2026-10-31): tasks, on the Focus page.
  assert.deepEqual([opened.isOpen, opened.toggle], [true, 'Hide the 4 tasks'])
  assert.equal(stepsOf(failed, BENCH, { partsOpen: { 'Draw the bench': false } }).view[0].isOpen, false)
  const stopped = stepsStore(items => items.get('B11').head.set('State', 'dropped'))
  assert.equal(stepsOf(stopped, BENCH).view[0].isOpen, true)
})

test('B684: the page draws the blocks, the line, the toggle and the steps', () => {
  for (const word of ['focus-block', 'focus-count', 'focus-toggle', 'focus-step-state', 'focusPart']) assert.ok(script.includes(word), word)
  // the page's own draw hands the person's open or close to the view
  assert.match(script, /focusView\(state\.focus[^\n]*partsOpen: focusUi\.partsOpen/)
  for (const word of ['.focus-block.is-done', '.focus-block.is-stop', '.focus-step.is-now']) assert.ok(css.includes(word), word)
})

// B690: the fixes of the result check of B684.
const fixStore = (fixState, edit = () => {}) => {
  const made = storeFromText(`${STEPS_BACKLOG}- [ ] B20 Fix: Light the path again\n`, { now: NOW })
  made.items.get('B13').head.set('State', 'review')
  made.items.get('B13').sections.set('Checked', ['Evidence: none', '- pass: a', '- fail: b'])
  made.items.get('B20').head.set('Fix of', 'B13')
  made.items.get('B20').head.set('State', fixState)
  edit(made.items)
  return made
}
const BENCH_FIX = ['    Part: Draw the bench · about 1 h · steps B10, B11, B13, B15, B20']

test('B690: a failed check whose fix was dropped says the fix stopped', () => {
  const [part] = stepsOf(fixStore('dropped'), BENCH_FIX).view
  const step = part.steps.find(one => one.id === 'B13')
  assert.match(step.line, /^Check failed: 1 of 2, its fix B20 stopped/)
  assert.equal(step.isFailed, true)
})

test('B690: a step in review whose check failed and whose fix is open is being fixed, and the state counts it', () => {
  // 2026-10-31 (B689): a fix in review counts as being fixed only while a QA task checks it (here B21, in progress).
  const qa = items => items.set('B21', storeFromText('## Art\n- [ ] B21 Quality Assurance: B20\n', { now: NOW }).items.get('B21'))
  const checking = items => {
    qa(items)
    for (const [key, value] of [['State', 'in progress'], ['Owner', 'Game - Tester'], ['Checks', 'B20']]) items.get('B21').head.set(key, value)
  }
  for (const [open, edit] of [['queued'], ['in progress'], ['review', checking]]) {
    const { state, view } = stepsOf(fixStore(open, edit), BENCH_FIX)
    const step = state.parts[0].steps.find(one => one.id === 'B13')
    assert.equal(step.state, 'Being fixed', open)
    assert.equal(state.parts[0].counts.fixing, 1)
    assert.match(view[0].count, /1 being fixed/)
    if (open !== 'review') assert.doesNotMatch(view[0].count, /being checked/)
  }
})

test('B695: a step in review whose failed check has only a dropped fix reads Fix stopped and counts as stopped', () => {
  const view = stepsOf(fixStore('dropped'), BENCH_FIX)
  const part = view.state.parts[0]
  const step = part.steps.find(one => one.id === 'B13')
  assert.equal(step.state, 'Fix stopped')
  assert.equal(step.tone, 'stop')
  assert.deepEqual([part.counts.checking, part.counts.fixing, part.counts.stopped, part.opensItself], [0, 0, 2, true])
  assert.match(view.view[0].count, /2 stopped/)
  assert.doesNotMatch(view.view[0].count, /being checked/)
  assert.ok(view.view[0].blocks.includes('stop'))
})

test('B690: board.js only words the counts and the open flag the state gives', () => {
  const view = script.slice(script.indexOf('function focusStepsView'), script.indexOf('function focusView('))
  assert.doesNotMatch(view, /state === 'Being (?:checked|built)'/)
  assert.match(view, /part\.counts/)
  assert.match(view, /part\.opensItself/)
})

test('B690: the step rows follow option B: dot at the first line, waiting dot as the waiting block, grey failed line, 18 px under the bar', async () => {
  const { readFile } = await import('node:fs/promises')
  const css = await readFile(new URL('../public/board.css', import.meta.url), 'utf8')
  const rule = selector => css.split('\n').find(line => line.startsWith(`${selector} {`)) ?? ''
  assert.match(rule('.focus-step-dot'), /align-self: start/)
  assert.match(rule('.focus-step-dot'), /background: var\(--unknown\)/)
  assert.match(rule('.focus-bar .focus-block.is-wait'), /background: var\(--unknown\)/)
  assert.equal(rule('.focus-step-what small.is-fail'), '')
  assert.match(rule('.focus-count'), /margin-top: 18px/)
  // B695: the margins stand alone (no flex gap that adds to them) and the sizes are option B's own
  assert.match(rule('.focus-part'), /gap: 0/)
  assert.match(rule('.focus-step'), /grid-template-columns: 22px 54px/)
  assert.match(rule('.focus-bar .focus-block.is-stop'), /box-sizing: content-box/)
})

test('F61: under the focus head, the asks of OTHER goals that stand with the person are counted by goal with a way to the goal\'s page; the focus goal\'s own, closed cards, step cards and asks of no goal are not', () => {
  const nodes = [{ id: 'G106', title: 'Rebuild the older levels', steps: ['B1500'] }, { id: 'G40', title: 'Four more heroes', steps: ['B1369', 'B1392'] }, { id: 'G7', title: 'Music', steps: ['B700'] }]
  const need = (workId, of, more = {}) => ({ id: `work:${workId}`, workId, of, question: workId, isClosed: false, ...more })
  const state = { focus: { id: 'G106' }, goals: { nodes }, forYou: [need('Q889', 'B1369'), need('Q900', 'B1392'), need('Q950', 'B1500'), need('Q960', 'B700'), need('Q970', 'B9999'), need('Q980', 'B1369', { isClosed: true }), { id: 'wake:1', workId: 'B1369', of: 'B1369' }] }
  assert.deepEqual(page.otherGoalsAsks(state), [{ goal: 'G40', title: 'Four more heroes', count: 2, ids: ['Q889', 'Q900'] }, { goal: 'G7', title: 'Music', count: 1, ids: ['Q960'] }])
  assert.deepEqual(page.otherGoalsAsks({ ...state, focus: null }).map(one => one.goal), ['G40', 'G7', 'G106'], 'without a focus every goal\'s count stands (most asks first, then by id)')
  assert.deepEqual(page.otherGoalsAsks({ focus: { id: 'G106' }, goals: { nodes }, forYou: [] }), [])
  assert.deepEqual(page.otherGoalsAsks({}), [])
})
