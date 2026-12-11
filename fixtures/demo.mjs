// Made-up samples of every source, for `node server.mjs --demo` and for the tests: a small team building a game
// that does not exist. Every time is counted back from `now`, so the demo always looks like a morning at work.
// Each sample is text in the shape of the real file and goes through the same readers as the real data.

import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { readFolders } from '../src/folders.mjs'
import { listPictures } from '../src/pictures.mjs'
import { parseItem } from '../src/work/item.mjs'
import { storeFromText } from '../src/work/read.mjs'
import { answer, assistant, fromChat, modCompaction, step, tool, toolResult, typed, usageResult, user } from './lines.mjs'

const MIN = 60_000
const pad = value => String(value).padStart(2, '0')
/** B155: a moment as the backlog's lines write it, this machine's date and clock. */
const dayOf = at => `${new Date(at).getFullYear()}-${pad(new Date(at).getMonth() + 1)}-${pad(new Date(at).getDate())}`
const clockOf2 = at => `${pad(new Date(at).getHours())}:${pad(new Date(at).getMinutes())}`

/** B155: steps finished this morning, one of each kind of time: approved by the person, reported, only the day. */
const FINISHED = now => `
## Done this morning
- [x] B05 Footstep sounds (for Features; about 30 min)
  Approved by you on the worker board on ${dayOf(now - 20 * MIN)} at ${clockOf2(now - 20 * MIN)}.
- [x] B06 Tidy the docs (for Cleanup; about 20 min)
- [x] B07 Fog in the forest (for Levels / Environment)
  (Done on ${dayOf(now)} by Game - Levels / Environment: merged.)
`
// A real folder, so the demo's pictures are served the way the real ones are.
const PROJECT = join(dirname(fileURLToPath(import.meta.url)), 'demo-project')
const REPO = 'C:/Demo/game-builder/game'
// B193: the demo project's picture folder; the demo board shows it in place of the settings' own.
export const ROOTS = ['art-inbox']

const CHATS = [
  // Model and effort: what the app's file of each chat says it runs at (the chip beside a chat's state); Audio's file says neither.
  { name: 'Main', id: 'demo-main', model: 'claude-opus-5-5', effort: 'xhigh' },
  { name: 'Units', id: 'demo-units', model: 'claude-opus-5-5', effort: 'xhigh', summary: ['blocked', 'two pathfinding approaches compared', 'Choose an approach for enemy pathfinding: option A (NavMesh) or option B (custom grid).'] },
  { name: 'Features', id: 'demo-features', model: 'claude-sonnet-5-5', effort: 'medium' },
  // B148: done, and its card still names its task: the app's summary says nothing, its last answer says it all.
  { name: 'Cleanup', id: 'demo-cleanup', model: 'claude-sonnet-5-5', effort: 'low' },
  { name: 'Levels / Environment', id: 'demo-levels', model: 'claude-sonnet-5-5', effort: 'medium' },
  { name: 'Advisor', id: 'demo-advisor', model: 'claude-opus-5-5', effort: 'xhigh', summary: ['completed', 'advice written', ''] },
  // B424: the partner's helper: on its own card under the Advisor's, never a worker.
  { name: 'Advisor 2', id: 'demo-helper', model: 'claude-sonnet-5-5', effort: 'medium' },
  // B262: its turn ended in a tool's answer, without a closing message, and the app has no summary of it.
  { name: 'Audio', id: 'demo-audio' },
]

const BACKLOG = `# Backlog

## Movement #focus
- [x] Player input
- [ ] Integrate player movement (for Main) (branch feature/player-movement)
- [ ] B03 Verify: the jump feels right (picture in art-inbox/jump) @you
- [ ] B04 Do: quit and reopen the app once @you

## Enemies #focus
- [ ] Enemy pathfinding (for Units) (branch feature/enemy-ai)
- [ ] Add save / load system (for Features) (branch feature/save-load)
- [ ] Build first level (for Levels / Environment) (branch feature/forest)

## Next to hand out (Game - Main)
- [x] Add save / load system (for Features)
- [ ] B11 Animation blending (for Main; branch feature/animation-blending; about 40 min)
  Blend between the walk, run and jump animations, so a change of speed does not snap.
  Requirements:
  - No visible pop when the speed changes
  - Works for the player and for enemies
  - The jump keeps its own timing
  Context: the jump arc is in art-inbox/jump. Keep the blend under a tenth of a second.
  Refined (2026-10-14 18:40; ready):
  Summary: A change of speed flows from walk to run to jump, with no visible snap.
  Picture: art-inbox/jump/jump-arc.png (the jump's arc, which keeps its own timing)
  Part of: G2 M1 · A first playable build
  Size: about 40 min
  What we build:
  - Walk, run and jump blend into each other in under a tenth of a second.
  - The same blend for the player and for enemies.
  - The jump keeps its own timing; only its start and its landing blend.
  - Not in it: blending of attacks; they come with the attack patterns.
- [ ] Review the merge order (for Main; about 15 min)
- [ ] Plan the next milestone (for Main; about 30 min)
- [ ] Enemy abilities (for Units; after the pathfinding choice; about 30 min)
- [ ] Enemy attack patterns (for Units; about 1 h)
- [ ] Main menu (for Features; after save / load merges; about 1 h)
- [ ] B12 Settings screen (for Features; about 45 min)
  Refined (round 2, by Advisor, 2026-10-14 18:52):
  Summary: One screen to turn the music down and change the keys, from the menu and from the pause screen.
  Picture: art-inbox/settings/settings-screen.png (the screen with its tabs; Save keeps what you set)
  Part of: G2 M1 · A first playable build
  Size: about 45 min
  Questions:
  - Can the keys be changed, not only shown? Advised: yes, players asked for it Answer: yes
  - Saved once for the computer, not per player? Advised: yes, one player per computer so far
  - A display tab now, though it has nothing to set yet? Advised: no, it waits for the window sizes
- [ ] Controller support (for Features; about 2 h)
- [ ] Remove unused assets (for Cleanup; about 20 min)
- [ ] Lava biome (for Levels / Environment; about 1 h 30 min)
- [ ] Level streaming (for Levels / Environment; about 2 h)
- [ ] Decide the name of the game (for Writing; about 20 min)

## Advisor suggestions
- [ ] B30 Decide: Make a unit template before the second unit (Advisor) @you
  Why: the archer and the knight are built in two different ways.
  Cost: about 1 h
  Unblocks: every next unit, built the same way.
`

const ASKS = now => [
  {
    id: 'units-pathfinding', from: 'Units', kind: 'input', at: now - 72 * MIN,
    title: 'Choose pathfinding approach',
    text: 'Units has compared two approaches for enemy pathfinding. Which direction should we take?',
    options: [
      { label: 'Option A: NavMesh', picture: 'art-inbox/pathfinding/option-a-navmesh.png', isRecommended: true },
      { label: 'Option B: Custom grid', picture: 'art-inbox/pathfinding/option-b-grid.png' },
    ],
  },
  {
    id: 'main-player-movement', from: 'Main', kind: 'verify', at: now - 28 * MIN,
    title: 'Test player movement',
    text: 'The movement system is implemented and tests are passing. Please verify the behaviour.',
    run: { branch: 'main' },
    checks: ['Movement in all 4 directions', 'Collision with walls and obstacles', 'Smooth animation blending', 'No jitter on slopes'],
  },
  { id: 'old-question', from: 'Features', kind: 'input', title: 'An answered question', state: 'answered' },
]

// Vision (2026-10-19): the demo's product plan: six decided, one open with the partner's ask P5 (demoWork).
const PRODUCT_PLAN = `# Demo: the product plan

Pitch: Push enemies into lava. Win a fight, grow stronger, until your party falls.

## P1 · What it is

- State: decided (from game-vision.md, 2026-10-10)
- Answer: a turn-based tactics roguelite on lava, short puzzle-like battles.
- Point: **Tactics roguelite:** short, puzzle-like fights
- Point: **Like Into the Breach,** but a run of fights with random upgrades
- Point: **For:** you first, then a friend at version 1
- Point: **One world first,** more after version 1
- Point: **No story,** a map per run
- Advice: solid; nothing left to ask. Ask again after M1 is played.
- Settled: (you, 2026-10-20)

## P2 · Why it's fun

- State: decided (from game-vision.md, 2026-10-10)
- Point: **Thinking pays:** a clever push beats brute force
- Point: **Danger:** one careless turn costs a hero
- Point: **Power:** the right upgrades make turns overwhelming

## P3 · Look and sound

- State: decided (from the definitions of done, 2026-10-11)
- Picture: art-inbox/jump/jump-arc.png · a fight today
- Picture: art-inbox/settings/settings-screen.png · the menus
- Point: **4x pixel art,** warm lava against dark stone
- Point: **Short, punchy sounds;** no voices, no cinematic booms

## P5 · How people get it

- State: open
- Known: it runs in the browser on a desktop. Not said: where it is put, who may play, free or paid.
- Icon: link · a link for friends
- Icon: browser · a desktop browser
- Icon: store · a store, later

## P6 · Built on

- State: decided (from architecture.md, 2026-10-11)
- Icon: badge:TS · TypeScript
- Icon: badge:Vite · Vite
- Icon: layers · everything is data
- Point: **TypeScript and Vite,** in the browser
- Point: **Everything is data:** units, maps, upgrades
- Point: **Hard to change later:** stairs-only cliffs

## P7 · The road

- State: assumed (partner, 2026-10-18) · revisit after M1 is played
- Point: **M1 the loop is fun:** two runs played, you say "fun"
- Point: **M2 version 1, polished:** someone else plays it without help
- Point: **M3 and on:** growth, one milestone each

## P8 · Good enough means

- State: decided (from game-plan.md, 2026-10-14)
- Point: **Art scores 75+** against its reference
- Point: **Checked by someone else** than who built it

## Features

### F1 · Battles with knockback

- Mark: must (from game-vision.md, 2026-10-10)
- Complex: no
- Built: yes
- Picture: art-inbox/jump/jump-arc.png · a fight
- Point: **Push** enemies into lava and each other

### F2 · A shop that sells

- Mark: must (from game-plan.md, 2026-10-14)
- Complex: no
- Built: partly
- Picture: art-inbox/settings/settings-screen.png · the shop today
- Point: **Gold** from fights buys potions and charms

### F3 · Unlocks between runs

- Mark: ? (partner, 2026-10-19)
- Complex: yes · what a run starts with is read from a save across runs
- Built: no
- Point: **Something kept** after the party falls

### F4 · More heroes to pick

- Mark: later (package B, 2026-10-19)
- Complex: yes · a party of any heroes changes every map's start and the bot
- Built: no

## Goals preset

### M1 · The loop is fun

#### S1 · Five harder fights and a boss

- State: proposed
- Done when: a run has five fights that get harder, and the boss can cost you a hero
- Serves: P2
- Picture: art-inbox/jump/jump-arc.png · a fight today
- Sub: Three new enemies, one trouble each
- Sub: The boss on its own ground
- Goal: G2

#### S2 · Two runs and your verdict

- State: confirmed (you, 2026-10-19)
- Done when: you played two whole runs and said whether it is fun
- Serves: P7

### M2 · Version 1, polished

#### S3 · A shop that sells

- State: proposed
- Done when: every visit offers goods you can buy with the run's gold
- Serves: P2, P3
- Picture: art-inbox/settings/settings-screen.png · the shop today
- Sub: Goods for both heroes

## Standards

### K1 · Maps

- State: proposed
- Count: 5 per world · from S1, S3
- Kind: map
- Reference: art-inbox/jump/jump-arc.png · the look we aim for
- Today: art-inbox/settings/settings-screen.png · a map as built
- Bar: reads at a glance
  - where you walk: ground, lava and cliff tell apart at play size
  - where a push kills
- Bar: cliffs, stairs and lava drawn as the reference, scored 75+ by three judges
- Foundation: a way from the reference look to the game's tiles · about 8 h
- Per item: one map from its painting, with the pieces · about 2 h
- Score: 0 of 7 meet the bar · your word: clunky
- Gap: every map → goal "Maps meet the bar", after the foundation

### K2 · Units

- State: confirmed (you, 2026-10-20)
- Count: 2 heroes · 8 enemies · 2 bosses, from S1
- Kind: unit
- Done: docs/visual/unit-definition-of-done.md
- Reference: art-inbox/jump/jump-arc.png · the line-up
- Bar: 4x pixels, idle · attack · hit · death · walk, scored 75+
- Foundation: a unit is one data entry; the sprite pipeline makes the set · built
- Per item: about 3 h
- Score: 9 of 9 meet the bar

## The log

- hit P3: the Ballista's colours taken from the units' reference sheet
- gap: the plan does not say whether a run may be paused and resumed
`

const ADVICE = `# Advice

1. Decide on Units' pathfinding approach to unblock progress.
2. Main is running tests, likely done soon.
3. Consider starting the next task for Cleanup.

## Why

- **Units** waits for you since this morning; nothing else on enemies can start before the choice.
- Cleanup is free, and \`Clean up temporary files\` is queued for it.
`

const FOLDERS = [
  { name: 'game', branch: 'main', ahead: 0, changed: 0, minutesAgo: 12 },
  { name: 'game-units', branch: 'feature/enemy-ai', ahead: 5, changed: 2, minutesAgo: 43 },
  { name: 'game-features', branch: 'feature/save-load', ahead: 3, changed: 7, minutesAgo: 60 },
  { name: 'game-cleanup', branch: 'chore/tidy-docs', ahead: 0, changed: 0, minutesAgo: 120 },
  { name: 'game-levels', branch: 'feature/forest', ahead: 4, changed: 1, minutesAgo: 28 },
]

function gitAnswers(now) {
  const answers = {}
  const blocks = []
  for (const folder of FOLDERS) {
    const path = folder.name === 'game' ? REPO : `${REPO}-${folder.name.slice('game-'.length)}`
    blocks.push(`worktree ${path}\nHEAD ${'0'.repeat(40)}\nbranch refs/heads/${folder.branch}\n`)
    answers[`-C ${path} status --porcelain`] = ' M src/file.ts\n'.repeat(folder.changed)
    answers[`-C ${path} log -1 --format=%ct %h %s`] = `${Math.round((now - folder.minutesAgo * MIN) / 1000)} 4f2a91c Merge player movement\n`
    answers[`-C ${REPO} rev-list --count main..${folder.branch}`] = `${folder.ahead}\n`
  }
  answers[`-C ${REPO} worktree list --porcelain`] = blocks.join('\n')
  return answers
}

function appChat({ name, id, summary, model, effort }, index, now) {
  return JSON.stringify({
    title: `Game - ${name}`,
    sessionId: `local_${id}`,
    cliSessionId: id,
    cwd: PROJECT,
    isArchived: false,
    createdAt: now - (500 - index) * MIN,
    lastActivityAt: now - MIN,
    completedTurns: 40 + index,
    lastAssistantUuid: 'a-1',
    ...(model === undefined ? {} : { model, effort }),
    ...(summary === undefined ? {} : { postTurnSummary: { status_category: summary[0], status_detail: summary[1], needs_action: summary[2], summarizes_uuid: 'a-1' } }),
  })
}

const plan = (now, task, minutesAgo) =>
  JSON.stringify({ name: 'demo', role: 'worker', state: 'working', task, at: now - minutesAgo * MIN })

/** B113: when the demo's 5-hour limit resets, to the minute, and that moment as this machine's clock shows it. */
const resetOf = now => Math.round((now + 52 * MIN) / MIN) * MIN
const clockOf = at => `${String(new Date(at).getHours()).padStart(2, '0')}:${String(new Date(at).getMinutes()).padStart(2, '0')}`
// What the board typed into a chat for the person (the Workers mod types it as their own words).
const viaBoard = (at, text) => user(at, text, { origin: { kind: 'plugin', name: 'workers', asUser: true } })

function transcripts(now) {
  const ago = minutes => now - minutes * MIN
  const tail = (lines, quietMinutes) => ({ text: lines.join('\n'), isCut: false, modifiedAt: ago(quietMinutes) })
  return {
    'demo-main': tail([
      // B155: the report that tells when B06 was finished.
      fromChat(ago(100), 'Game - Cleanup', 'Report from Game - Cleanup: B06, the docs are tidy.'),
      // The main chat looked the limits up an hour ago: that is where the board has the reset times from.
      usageResult(ago(60), { fiveHour: { used: 61, resetsAt: resetOf(now) }, week: { used: 62, resetsAt: Math.round((now + 70 * 60 * MIN) / (60 * MIN)) * 60 * MIN } }),
      typed(ago(12), "Let's focus on player movement today. Please run the tests once it's integrated."),
      step(ago(12), 'Read the movement code'),
      toolResult(ago(11.5)),
      answer(ago(11), "Got it. I've integrated the movement code and am now running the tests."),
      fromChat(ago(8), 'Game - Units', 'Report: investigating pathfinding options.\n\nTwo approaches look workable: a NavMesh, or a custom grid. I asked in my chat which one to take.'),
      answer(ago(7.5), 'Noted. Units waits for your choice between the two pathfinding approaches.'),
      fromChat(ago(4), 'Game - Features', 'Save system is implemented. Running local tests.'),
      // B161: an answer in every chat's form, with what is the person's and the closing block.
      answer(ago(3.5), 'Features has the save system in and is testing it.\n\n> **For you**\n> 1. **Answer:** Shall Features start the main menu after the save system? I advise yes.\n\n---\n\n```diff\n  Prompt: how far is the save system\n  Who:    Game - Main\n+ Done:   yes\n```'),
      // B167: a picture pasted in Talk to Main, named to the main chat by its full path.
      viaBoard(ago(2), `The Continue button is cut off on the menu, see the picture.\nPicture: ${join(PROJECT, 'art-inbox', 'talk', '2026-10-14-1144.png')}\n(typed on the worker board, ${clockOf(ago(2))})`),
      answer(ago(1.5), 'I see it: the border of Continue is cut on the right. Handed to Game - Features as a small fix.'),
      typed(ago(0.5), 'Great! Next we can look at animation blending.'),
      step(ago(0.3), 'Run the tests'),
    ], 0.3),
    'demo-units': tail([
      fromChat(ago(150), 'Game - Main', 'Task from Game - Main: choose the enemy approach. Time box: about an hour.'),
      step(ago(149), 'Read the enemy code'),
      toolResult(ago(148)),
      // B299: it asks with the app's own question form: answered in its chat only.
      assistant(ago(103), 'tool_use', [tool('AskUserQuestion', { questions: [{ question: 'Two approaches are worked out. Which one do you want?', options: [{ label: 'NavMesh' }, { label: 'Custom grid' }] }] })]),
    ], 103),
    'demo-features': tail([
      fromChat(ago(55), 'Game - Main', 'Task from Game - Main: add a save / load system.'),
      step(ago(54), 'Read the game state'),
      toolResult(ago(53)),
      step(ago(12), 'Implement code', 'Edit'),
      toolResult(ago(11)),
      // It stopped at a safe point for the limit, and said so in the fixed first line the board reads.
      assistant(ago(9), 'tool_use', [tool('SendMessage', { to: 'Game - Main', message: `Note from Game - Features: paused for the limit until ${clockOf(resetOf(now))}.` })]),
      toolResult(ago(9)),
      answer(ago(8), 'The work is committed. I go on after the reset.'),
    ], 8),
    'demo-cleanup': tail([
      fromChat(ago(130), 'Game - Main', 'Task from Game - Main: tidy the docs.'),
      step(ago(129), 'List the docs'),
      toolResult(ago(128)),
      assistant(ago(106), 'tool_use', [tool('SendMessage', { to: 'Game - Main', message: 'The docs are tidy.' })]),
      toolResult(ago(106)),
      answer(ago(105), 'The docs are tidy and the report is with Game - Main.\n\n---\n\n```diff\n  Prompt: tidy the docs\n  Who:    Game - Cleanup\n+ Done:   yes\n```'),
      // B247: the Workers mod compacted it after its report; it stays free.
      ...modCompaction(ago(100)),
    ], 100),
    'demo-levels': tail([
      fromChat(ago(40), 'Game - Main', 'Task from Game - Main: build the first level, a forest.'),
      step(ago(39), 'Look at the reference picture'),
      toolResult(ago(38)),
      step(ago(2), 'Create terrain meshes'),
    ], 2),
    'demo-helper': tail([
      fromChat(ago(6), 'Game - Advisor', 'Refine B31 for Advisor, round 1: follow roles/partner.md, "Refine a step".'),
      step(ago(5), 'Read the step'),
      toolResult(ago(4.5)),
      step(ago(1), 'Draft the summary'),
    ], 1),
    'demo-advisor': tail([
      typed(ago(46), 'What should happen next?'),
      step(ago(45), 'Read the backlog'),
      toolResult(ago(45)),
      answer(ago(44), 'Decide on the pathfinding approach first: **Units** waits for it, and nothing else on enemies can start. After that, hand Cleanup its queued task: it is free.'),
      typed(ago(20), 'Can Features start the main menu while the save system is still in review?'),
      // B301: its answer asks the person something but it filed no ask: a warning under Needs your attention leads to its chat.
      answer(ago(19), [
        'Yes, if it does not touch the save files: the main menu only reads whether a save exists.',
        '',
        '> **For you**',
        '> 1. **Answer:** Let Features start the main menu now, before the save system is merged? I advise yes: the menu only reads whether a save exists, so nothing waits on the review.',
        '',
        '---',
        '',
        '```diff',
        '  Prompt: can the main menu start while the save system is in review',
        '  Who:    Game - Advisor',
        '- Done:   partly, waiting for your answer',
        '```',
      ].join('\n')),
    ], 19),
    'demo-audio': tail([
      fromChat(ago(70), 'Game - Main', 'Task from Game - Main: add the menu sounds.'),
      step(ago(69), 'List the sound files'),
      toolResult(ago(68)),
      // B262: it reported with a tool and wrote no closing message. Nothing came after for longer than the quiet
      // limit: its turn has ended, and the task with it.
      assistant(ago(26), 'tool_use', [tool('SendMessage', { to: 'Game - Main', message: 'Report from Game - Audio: the menu sounds are in.' })]),
      toolResult(ago(26)),
    ], 26),
  }
}

function history(now) {
  const line = (minutesAgo, chat, state, task = null, extra = {}) => ({
    at: now - minutesAgo * MIN, chat, state, task, step: null, steps: null, leftMs: null, startedAt: null,
    source: task === null ? null : 'plan', ...extra,
  })
  const movement = 'Integrate player movement'
  const lines = [
    line(262, 'Main', 'working', 'Plan the day'),
    line(205, 'Main', 'free'),
    line(196, 'Main', 'working', 'Review the merges'),
    line(158, 'Main', 'free'),
    line(150, 'Main', 'working', 'Hand out the morning tasks'),
    line(112, 'Main', 'free'),
    line(110, 'Main', 'working', movement, { step: 1, steps: 5, leftMs: 90 * MIN }),
    line(80, 'Main', 'working', movement, { step: 2, steps: 5, leftMs: 70 * MIN }),
    line(50, 'Main', 'working', movement, { step: 3, steps: 5, leftMs: 45 * MIN }),
    line(13, 'Main', 'free', movement, { step: 3, steps: 5, leftMs: 45 * MIN }),
    line(12, 'Main', 'working', movement, { step: 4, steps: 5, leftMs: 15 * MIN }),

    line(262, 'Units', 'free'),
    line(225, 'Units', 'working', 'Enemy sketches'),
    line(180, 'Units', 'waiting', 'Enemy sketches'),
    line(152, 'Units', 'free'),
    line(150, 'Units', 'working', 'Choose enemy approach', { step: 1, steps: 4, leftMs: 60 * MIN }),
    line(124, 'Units', 'waiting', 'Choose enemy approach', { step: 1, steps: 4, leftMs: 50 * MIN }),
    line(118, 'Units', 'working', 'Choose enemy approach', { step: 2, steps: 4, leftMs: 45 * MIN }),
    line(103, 'Units', 'waiting', 'Choose enemy approach', { step: 2, steps: 4, leftMs: 30 * MIN }),

    line(262, 'Features', 'working', 'Inventory screen'),
    line(98, 'Features', 'free'),
    line(92, 'Features', 'working', 'Inventory screen'),
    line(57, 'Features', 'free'),
    line(55, 'Features', 'working', 'Add save / load system', { step: 1, steps: 5, leftMs: 80 * MIN }),
    line(30, 'Features', 'working', 'Add save / load system', { step: 2, steps: 5, leftMs: 60 * MIN }),
    line(14, 'Features', 'working', 'Add save / load system', { step: 3, steps: 5, leftMs: 35 * MIN }),
    line(8, 'Features', 'suspended', 'Add save / load system', { step: 3, steps: 5, leftMs: 35 * MIN }),

    line(262, 'Cleanup', 'free'),
    line(255, 'Cleanup', 'working', 'Remove old assets'),
    line(205, 'Cleanup', 'free'),
    line(130, 'Cleanup', 'working', 'Tidy the docs'),
    line(105, 'Cleanup', 'free'),

    line(262, 'Levels / Environment', 'working', 'Level tools'),
    line(200, 'Levels / Environment', 'free'),
    line(192, 'Levels / Environment', 'working', 'Level tools'),
    line(112, 'Levels / Environment', 'working', 'Lighting pass'),
    line(86, 'Levels / Environment', 'free'),
    line(40, 'Levels / Environment', 'working', 'Build first level (forest)', { step: 1, steps: 6, leftMs: 150 * MIN }),
    line(22, 'Levels / Environment', 'working', 'Build first level (forest)', { step: 2, steps: 6, leftMs: 120 * MIN }),

    // B262: its turn ended 26 minutes ago without a closing message; the board saw it once the quiet limit passed.
    line(262, 'Audio', 'free'),
    line(70, 'Audio', 'working'),
    line(16, 'Audio', 'free'),
  ]
  return lines.sort((a, b) => a.at - b.at)
}

/** B255: the demo's goal map, in the form of goals.md, its steps on the demo's backlog. */
/** B259: the demo's brainstorms: one waiting on a question, one with a proposal to tick, one done the day before. */
const THREADS = now => {
  const day = dayOf(now)
  const before = dayOf(now - 24 * 60 * MIN)
  return [
    { path: `.claude/brainstorms/${day}-how-the-enemies-chase.md`, at: now - 5 * MIN, text: `# Brainstorm: How the enemies chase
Goal: G5 Enemies that chase
Started: ${day} 09:30 · State: running
Opening: The enemies should feel clever, not unfair. How do they find the player?
Context: G5 has no steps yet; its Missing line asks for the enemies' pathfinding. M1 wants moving to feel good first.

## Q1 (09:32)
Which enemies chase first?
Why: it decides which enemy the first step builds.
- A: the wolves, the forest's main enemy (advised)
- B: the bats, which fly over everything
Answer (09:35): A

## Q2 (09:37)
How far does an enemy see you?
Why: it decides how often a chase starts.
- A: five tiles (advised)
- B: the whole screen
Answer (09:40): A — but less in the fog

## Q3 (09:42)
How should a wolf find its way to you?
Why: it decides the pathfinding step and what it costs.
- A: a navigation mesh: smooth paths round the trees (advised)
- B: a grid, tile by tile: simpler, a little stiff
- C: straight at you, no pathfinding: wolves get stuck on trees
Picture: art-inbox/pathfinding/option-a-navmesh.png
` },
    { path: `.claude/brainstorms/${day}-the-forest-level-s-map.md`, at: now - 40 * MIN, text: `# Brainstorm: The forest level's map
Goal: G8 The forest level
Started: ${day} 08:10 · State: running
Opening: I want the forest level to have one moment players remember.

## Q1 (08:12)
What should the moment be?
Why: it decides what the map is built around.
- A: a clearing where the fog lifts (advised)
- B: a chase across a bridge
Answer (08:14): A

## Q2 (08:16)
When does the player reach it?
Why: it decides where the clearing stands on the map.
- A: halfway (advised)
- B: at the very end
Answer (08:19): B — the clearing at dusk, as the reward

## Proposal (08:30)
Decided:
- one clearing at the end is the moment: the fog lifts there at dusk
- the map first, the light after
Goals:
- [ ] The forest map, drawn — under G8 — Done when: a friend walks from the start to the clearing without a guide
- [ ] The clearing at dusk — under G8 — Done when: the fog lifts as you enter it
Steps:
- [ ] Draw the forest level's map — Levels — about 2 h
- [ ] The fog that lifts in the clearing — Main decides — about 1 h
- [ ] A test walk with a friend — Advisor — about 30 min
Note: one moment to remember is enough for the first level; the light makes it, so it comes after the map.
` },
    { path: `.claude/brainstorms/${before}-footsteps-that-sound-right.md`, at: now - 20 * 60 * MIN, text: `# Brainstorm: Footsteps that sound right
Goal: G3 Footsteps and fog
Started: ${before} 16:00 · State: done
Opening: The footsteps sound the same on every ground.

## Q1 (16:02)
Which grounds get their own sound?
Why: it decides how many sounds are made.
- A: grass, stone and wood (advised)
- B: every ground of the game
Answer (16:05): A

## Proposal (16:12)
Decided:
- three grounds, three sounds
Goals:
Steps:
- [ ] Record grass, stone and wood steps — Main decides — about 1 h
- [ ] Play the step sound by the ground — Units — about 30 min
Note: three sounds cover nine of ten steps a player takes.
Created (16:20): no goals; 2 steps asked of the main chat; left out: nothing
` },
  ]
}

const GOALS = now => `# Goals

Rules: a goal is one line "- [ ] G<n> <title>"; two spaces of indentation per level is "part of".

- [~] G1 The forest game
  Done when: a friend plays the first level from start to end
  From the game plan: the goal
  - [~] G2 M1 · Moving feels good
    Done when: running and jumping feel right on the first level
    From the game plan: M1
    Recommendation (R1): Tune the jump before the enemies · the jump is the first thing a player feels · about 1 h · B03
    - [x] G3 Footsteps and fog
      Steps: B05, B07
    - [~] G4 The jump
      Steps: B03, B11
      Missing: a test level with gaps of every width
      Ask (A2, ${dayOf(now)} 08:40): how does our jump compare with the arc in the picture?
      Answer (${dayOf(now)} 09:05, Advisor): It rises as in the picture but falls too slowly: the picture falls twice as fast as it rises. Fix the fall first, about 30 min; the height is right (art-inbox/jump/jump-arc.png).
      More: .claude/goal-asks/${dayOf(now)}-jump-compared.md
    - [ ] G5 Enemies that chase
      Missing: the enemies' pathfinding as a step
      Brainstorm: .claude/brainstorms/${dayOf(now)}-how-the-enemies-chase.md (running)
  - [ ] G6 M2 · A level to finish
    From the game plan: M2
    - [ ] G7 The menus
      Steps: B12
      Ask (A1, ${dayOf(now)} 09:10): which menu does a player open first?
    - [ ] G8 The forest level
      Missing: the level's map
      Brainstorm: .claude/brainstorms/${dayOf(now)}-the-forest-level-s-map.md (running)
  - [ ] G9 M3+ · More levels
    From the game plan: M3+
- [~] G10 The team's tools
  Enables: G1
  Why: less time lost on the work around the game
  - [x] G11 Tidy docs
    Steps: B06
  - [ ] G12 A unit template
    Also part of: G6
    Steps: B30
`

/** B301: the demo's work store, in memory: its backlog as items, B06 closed through the work API at the time of its report. */
function demoWork(now) {
  const work = storeFromText(BACKLOG + FINISHED(now), { now })
  const stamp = at => `${dayOf(at)} ${clockOf2(at)}`
  work.items.get('B06')?.sections.set('History', [`- ${stamp(now - 101 * MIN)} Cleanup: in progress → review`, `- ${stamp(now - 100 * MIN)} server: review → done`])
  // B360: two recaps of finished work, one open with its evidence picture, one the person overturned.
  const recap = (id, at, state, about, text, evidence, answer = null) => ({
    head: new Map([['Id', id], ['Kind', 'note'], ['From', 'Advisor'], ['To', 'you'], ['State', state === 'open' ? 'unread' : 'read'], ['Since', stamp(at)], ['Recap', state], ['Evidence', evidence], ['Text', text.join(': ')]]),
    sections: new Map([['Text', text], ['About', [about]], ...(answer === null ? [] : [['Answer', [answer]]])]),
    problem: null,
  })
  work.items.set('N90', recap('N90', now - 180 * MIN, 'open', 'B05', ['B05 Footstep sounds is done', 'Every surface has its own footstep: stone, wood and grass.'], 'art-inbox/jump/jump-arc.png'))
  work.items.set('N91', recap('N91', now - 40 * MIN, 'overturned', 'B07', ['B07 Fog in the forest is done', 'The forest has a low fog that moves with the wind.'], 'none (nothing to see)', 'The fog hides the paths: make it thinner near them.'))
  // Vision (2026-10-19): the partner's open ask on the product plan's open answer P5, a slide of the Vision tab's interview.
  work.items.set('Q95', {
    head: new Map([['Id', 'Q95'], ['Kind', 'ask'], ['Title', 'P5: how does the game reach people?'], ['State', 'open'], ['Owner', 'Advisor'], ['Since', stamp(now - 20 * MIN)],
      ['Filed', String(now - 20 * MIN)], ['Asks', 'decide'], ['Blocking', 'no'], ['Of', 'G1'],
      ['Pictures', 'art-inbox/settings/settings-screen.png, art-inbox/pathfinding/option-a-navmesh.png, art-inbox/pathfinding/option-b-grid.png'],
      ['Options', 'A A link for friends: free and unlisted; ask again after M2 | B Public on itch.io: free, anyone finds it; needs a page and pictures | C Steam, paid: a desktop build; much later'], ['Advice', 'A, revisit after M2']]),
    sections: new Map([['Text', ['Known: it runs in the browser on a desktop. Not said: where it is put, who may play, free or paid.']]]),
    problem: null,
  })
  // B713: a step in review whose Summary window holds two pictures of different shapes (a wide target, a tall latest try), a failed check with its plain lines and an open ask with an advised card: the page tests open it in a real browser.
  work.items.set('B40', parseItem(`Id: B40
Kind: step
Title: Make the jump fall as fast as it rises, so the landing arrives sooner and the whole arc matches the picture we were given
State: review
Owner: Worker 5
Goal: G4
Since: ${stamp(now - 120 * MIN)}

## Summary
The jump falls as fast as it rises, like the arc in the picture. You feel the landing arrive sooner.

## Picture
art-inbox/summary/target.png

## Checked
Evidence: art-inbox/summary/now.png
Tried: made the fall twice as fast as the rise
Why: the fall is right, but the landing still floats for a moment
- pass: the rise keeps its height
- fail: the landing floats for a moment
`))
  work.activities[0].steps.push('B40')
  work.items.set('Q96', {
    head: new Map([['Id', 'Q96'], ['Kind', 'ask'], ['Title', 'How should the landing feel?'], ['State', 'open'], ['Owner', 'Worker 5'], ['Since', stamp(now - 300 * MIN)],
      ['Filed', String(now - 300 * MIN)], ['Asks', 'decide'], ['Blocking', 'no'], ['Of', 'B40'],
      ['Options', 'A Short and firm: it lands at once | B Soft: a small bounce before it settles | C Leave it as it is'], ['Advice', 'A']]),
    sections: new Map([['Text', ['The fall is right; only the last moment before the landing differs.']]]),
    problem: null,
  })
  // The supervisor (spec 2026-10-24): the board's line to the person about its newest incident (demoSupervisor below).
  work.items.set('N92', {
    head: new Map([['Id', 'N92'], ['Kind', 'note'], ['From', 'server'], ['To', 'you'], ['Via', 'supervisor'], ['State', 'unread'], ['Since', stamp(now - 14 * MIN)], ['Text', `Supervisor: ${DEMO_INCIDENTS.at(-1).title}`]]),
    sections: new Map([['Text', [`Supervisor: ${DEMO_INCIDENTS.at(-1).title}`]], ['About', ['X10']]]),
    problem: null,
  })
  // B573: two more of its notes, so Needs your attention shows them as one line ("Supervisor: 3 new findings").
  for (const [id, about, ago] of [['N93', 'X9', 60], ['N94', 'X8', 71]]) {
    const text = `Supervisor: ${DEMO_INCIDENTS.find(one => one.id === about).title}`
    work.items.set(id, {
      head: new Map([['Id', id], ['Kind', 'note'], ['From', 'server'], ['To', 'you'], ['Via', 'supervisor'], ['State', 'unread'], ['Since', stamp(now - ago * MIN)], ['Text', text]]),
      sections: new Map([['Text', [text]], ['About', [about]]]),
      problem: null,
    })
  }
  // B1619 (DEMO ONLY): Levels / Environment marked "Finish its step, then remove": its row shows "Last step" with Undo.
  const forest = [...work.items.values()].find(item => item.head.get('Kind') !== 'note' && item.head.get('Owner') === 'Levels / Environment' && ['taken', 'in progress', 'queued'].includes(item.head.get('State')))
  work.leaving = { marks: forest === undefined ? [] : [{ chat: 'Levels / Environment', lastStep: forest.head.get('Id'), at: now - 12 * MIN, by: 'person', origin: 'button', appSession: null, filed: null }], broken: null }
  return work
}

/**
 * The supervisor's made-up incidents on the demo, shaped like the day its cards were drawn on: undelivered words (the
 * outbox fix under way), a mod too old, steps that pile up in review, and a new one nobody has taken up yet. `seen` is
 * [first, last] in minutes ago, `since` when it got its state; the newest incident last.
 */
const DEMO_INCIDENTS = [
  { id: 'X1', title: '21 words to Advisor not delivered, the oldest for 12980 min', state: 'fix', fix: 'B532', source: 'undelivered', subject: 'Advisor', count: 18, seen: [191, 3], since: 150, evidence: '18:13 round (waiting); 12:26 refine B387 (waiting); 12:29 result-check B377 (waiting)' },
  { id: 'X2', title: '11 words to Main not delivered, the oldest for 7568 min', state: 'fix', fix: 'B532', source: 'undelivered', subject: 'Main', count: 18, seen: [191, 3], since: 150, evidence: '12:26 start Advisor (waiting); 12:37 start Advisor (waiting); 12:49 start Advisor (waiting)' },
  { id: 'X3', title: '1 word to Worker 5 not delivered, the oldest for 4640 min', state: 'fix', fix: 'B532', source: 'undelivered', subject: 'Worker 5', count: 18, seen: [191, 3], since: 150, evidence: '13:13 answer (waiting)' },
  { id: 'X4', title: 'Worker 1 runs the Workers mod older than 0.16.0; 0.16.0 is installed', state: 'fix', fix: 'B541', source: 'old-mod', subject: 'Worker 1', count: 1, seen: [74, 74], since: 12, evidence: "installed 0.16.0, the chat's older than 0.16.0" },
  { id: 'X5', title: 'Worker 2 runs the Workers mod older than 0.16.0; 0.16.0 is installed', state: 'fix', fix: 'B541', source: 'old-mod', subject: 'Worker 2', count: 2, seen: [74, 71], since: 12, evidence: "installed 0.16.0, the chat's older than 0.16.0" },
  { id: 'X6', title: 'Worker 5 runs the Workers mod older than 0.16.0; 0.16.0 is installed', state: 'fix', fix: 'B541', source: 'old-mod', subject: 'Worker 5', count: 5, seen: [74, 3], since: 12, evidence: "installed 0.16.0, the chat's older than 0.16.0" },
  { id: 'X7', title: 'Queued steps wait 2 h 48 min on steps that sit in review while workers are free', state: 'fix', fix: 'B542', source: 'sweep', subject: 'board', count: 1, seen: [71, 71], since: 12, evidence: '18:26: B500, B510 wait for B502 (review 19 min); B522 for B509; B527 for B526; all queued 2 h 48 min. Worker 1 free since 18:23.', ruleWanted: 'a step queued over 60 min whose owner is free and whose blocker is in review or done' },
  { id: 'X8', title: 'Steps pile up in review for hours, one for 3 days', state: 'fix', fix: 'B543', source: 'sweep', subject: 'board', count: 1, seen: [71, 71], since: 12, evidence: '18:26: 6 steps in review; the oldest, B384, for 3 days with no result check filed.', ruleWanted: 'a step in review for more than 60 min with no result check filed' },
  { id: 'X9', title: 'Effort shows "[object Object]" on a step in review', state: 'fix', fix: 'B544', source: 'sweep', subject: 'B510', count: 1, seen: [60, 60], since: 12, evidence: '18:37 health: B510 in review, effort "[object Object]"' },
  { id: 'X10', title: 'Steps in progress still show "waits for" another step', state: 'open', fix: null, source: 'sweep', subject: 'board', count: 1, seen: [2, 2], since: 2, evidence: '18:36 health: B526 in progress 12 min (waits for B529), B506 in progress 20 min (waits for B503, which Worker 2 reported done at 15:59).', ruleWanted: 'a step in progress whose Waits-for names a done or in-review step: clear the wait on take' },
]

/** The demo's fix steps: B532 is being built by Worker 5, the others wait to be handed out by the main chat. */
function demoFixSteps(now) {
  const stampOf = at => {
    const date = new Date(at)
    const pad2 = value => String(value).padStart(2, '0')
    return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`
  }
  const make = (id, state, title, more, history) => ({
    head: new Map([['Id', id], ['Kind', 'step'], ['Title', title], ['State', state], ['Since', stampOf(now - 40 * MIN)], ['Priority', 'fix'], ...Object.entries(more)]),
    sections: new Map([['History', history.map(([ago, who, what]) => `- ${stampOf(now - ago * MIN)} ${who}: ${what}`)]]),
  })
  return new Map([
    make('B532', 'in progress', 'Board outbox: words stay "waiting" for days and never reach their chat', { Owner: 'Worker 5' }, [[110, 'Worker 5', 'taken → in progress'], [5, 'Worker 5', 'checkpoint 12d497e · core done and green']]),
    make('B541', 'refined', 'Fix of X4: one clear way to update an old mod', {}, [[30, 'Advisor', 'new → refined']]),
    make('B542', 'refined', 'Fix of X7: a block clears when its blocker is done', {}, [[30, 'Advisor', 'new → refined']]),
    make('B543', 'refined', 'Fix of X8: a step in review says what it waits for', {}, [[30, 'Advisor', 'new → refined']]),
    make('B544', 'refined', 'Fix of X9: effort shows as its level', {}, [[30, 'Advisor', 'new → refined']]),
  ].map(one => [one.head.get('Id'), one]))
}

/**
 * Stability numbers (task 4): made-up days for the Overview row. Rough days, then two clean ones in a row and a clean day so
 * far: the row shows "2 of 3 days".
 */
export function demoStability(now) {
  const date = new Date(now)
  const dayOf = back => {
    const one = new Date(date.getFullYear(), date.getMonth(), date.getDate() - back)
    return `${one.getFullYear()}-${String(one.getMonth() + 1).padStart(2, '0')}-${String(one.getDate()).padStart(2, '0')}`
  }
  const idle = [96, 41, 22, 12, 30, 8, 14, 5, 9, 0, 4, 26, 3, 2]
  const talks = [5, 3, 2, 1, 2, 0, 1, 0, 0, 1, 0, 2, 0, 0]
  const line = (back, minutes, count) => ({
    day: dayOf(back), idleWithWorkMinutes: minutes, idleEstimated: false,
    interventions: Array.from({ length: count }, (_, index) => ({ at: now - back * 86_400_000 - index * 3_600_000, kind: 'woke-outside', what: `Worker ${index + 1} was woken from outside the board` })),
    unsure: [], alarms: { real: count, false: 0, ids: Array.from({ length: count }, (_, index) => `X${100 + back * 3 + index}`) }, writtenAt: now, closed: true,
  })
  const days = idle.map((minutes, index) => line(14 - index, minutes, talks[index]))
  return { today: { ...line(0, 4, 0), closed: false }, days }
}

/**
 * The supervisor's section on the demo (the server's `supervisor` in the state): a check asked a moment ago with a fix
 * and a wake, every rule (`rules`, the supervisor's own list) with three tripped today, the incidents above with their
 * cards (made by `makeCards`, the supervisor's own `incidentCards`, from the demo's fix steps and its word to the Advisor
 * about the newest incident, on its way), and (Part 2) a sweep by the clock 6 minutes ago that found one thing, with its
 * tokens and the day's.
 */
export function demoSupervisor(now, rules = [], makeCards = () => []) {
  const tripped = { blocked: 2, 'limit-back': 1, 'stale-suspended': 5 }
  const incidents = DEMO_INCIDENTS.map(({ seen: [first, last], since, ...one }) => ({ ...one, firstSeen: now - first * MIN, lastSeen: now - last * MIN, since: now - since * MIN, ruleWanted: one.ruleWanted ?? null, evidence: one.evidence ?? null, foundAt: now - first * MIN }))
    .sort((a, b) => b.lastSeen - a.lastSeen || b.id.localeCompare(a.id, 'en', { numeric: true }))
  return {
    run: {
      at: now - 2 * MIN, asked: true, subject: null, fine: 7, newAt: now - 2 * MIN, findings: [],
      rows: [
        { check: 'blocked', status: 'Fixed', text: 'B21 waited on B20, which is in review: unblocked' },
        { check: 'limit-back', status: 'Woke', text: 'Audio: paused for the limit until 11:00, the limit is back' },
      ],
    },
    checkedAt: now - 2 * MIN,
    rules: rules.map(rule => ({ ...rule, state: rule.id in tripped ? 'tripped' : 'fine', why: null, trips: tripped[rule.id] ?? 0 })),
    incidents,
    cards: makeCards({ incidents, items: demoFixSteps(now), lanes: [{ name: 'Worker 5', state: 'working', isLeftover: false }], words: new Map([['X10', 'on its way']]), hasPartner: true }),
    lastSweep: { at: now - 6 * MIN, asked: false, subject: null, ended: now - 5 * MIN, how: 'told', found: 1, read: true, tokens: 28400, tokenParts: { input: 300, cacheWrite: 2100, cacheRead: 25200, output: 800 }, note: null },
    sweepNote: null,
    sweepEvery: 10,
    sweepsToday: { count: 7, tokens: 201300 },
  }
}

/** The demo's sources as they stand at `now`, in the shape `readSources` gives for the real files. */
/** When the demo's requests were filed: fixed at the first look, as a real request is filed once. */
let filedFrom = null

export async function demoSources(now) {
  filedFrom ??= now
  const answers = gitAnswers(now)
  return {
    project: PROJECT,
    listText: '{ "prefix": "Game - ", "main": "Main", "helper": "Advisor 2" }',
    appChatTexts: [
      ...CHATS.map((chat, index) => appChat(chat, index, now)),
      appChat({ name: 'Old experiments', id: 'demo-old' }, 9, now).replace('"isArchived":false', '"isArchived":true'),
      JSON.stringify({ title: 'Game - Somewhere else', cliSessionId: 'demo-else', cwd: 'C:\\Demo', isArchived: false }),
    ],
    planLineTexts: {
      'demo-main': plan(now, { text: 'Integrate player movement', step: 4, steps: 5, left: 25 * MIN, isReported: false }, 3),
      // B248: an older Workers mod could not compact Units: the app has to start anew.
      // B299: its card says it asks with the app's question form; the mod renews it while it waits.
      'demo-units': JSON.stringify({ ...JSON.parse(plan(now, { text: 'Choose enemy approach', step: 2, steps: 4, left: 30 * MIN, isReported: false }, 103)), compactNote: { at: now - 110 * MIN, why: 'a-mod: $.session.compact: not available in a headless session yet' }, state: 'asking', at: now - 0.2 * MIN }),
      'demo-features': plan(now, { text: 'Add save / load system', step: 3, steps: 5, left: 114 * MIN, isReported: false }, 9),
      'demo-helper': plan(now, { text: 'Refine B31 for the Advisor', step: 2, steps: 3, left: 12 * MIN, isReported: false }, 3),
      // B235: the Workers mod compacted Cleanup after its report; B247: the size after is not known yet (0).
      'demo-cleanup': JSON.stringify({ ...JSON.parse(plan(now, { text: 'Tidy the docs', step: 2, steps: 2, left: 0, isReported: false }, 105)), compacted: { at: now - 100 * MIN, before: 612000, after: 0 } }),
      // ... and why it did not compact Levels / Environment: nothing wrong.
      'demo-levels': JSON.stringify({ ...JSON.parse(plan(now, { text: 'Build first level (forest)', step: 2, steps: 6, left: 40 * MIN, isReported: false }, 6)), compactNote: { at: now - 30 * MIN, why: 'it is small enough' } }),
    },
    tails: transcripts(now),
    // B301: the demo's work store, made in memory from its backlog (it has no project folder).
    work: demoWork(now),
    goalsText: GOALS(now),
    // B259: the demo's brainstorms, newest first.
    threadTexts: THREADS(now),
    // B113: the app's usage file, three minutes old.
    usageText: `{"version":2,"samples":[{"t":${now - 3 * MIN},"org":"demo","u":{"fh":86,"sd":64}}]}`,
    adviceText: ADVICE,
    productPlanText: PRODUCT_PLAN,
    folders: await readFolders(REPO, async args => answers[args.join(' ')] ?? null),
    askTexts: ASKS(filedFrom).map(ask => JSON.stringify(ask)),
    pictureLists: { 'art-inbox/jump': await listPictures(PROJECT, ROOTS, 'art-inbox/jump') },
    historyLines: history(now),
  }
}

/**
 * DEMO ONLY. Away part 6: the made-up summary of the last Away (as src/awaySummary.mjs makes one), from the demo's own made-up data: its
 * open asks Q95 and Q96 (of B40), its done steps B05, B06 and B07, one line not known (the go-lives), and a sleep. A keeper of its own for
 * the two routes (src/awayBack.mjs's view and seen): Seen answers 200 and writes nothing; it is kept in memory until the demo stops.
 */
export function demoAwayBack(now) {
  const to = now() - 25 * MIN
  const summary = {
    from: to - 8 * 60 * MIN - 44 * MIN, to, how: 'off', by: 'the person', who: 'the person', until: null, builtAt: to + 2_000, seen: null,
    needsYou: { known: true, asks: [{ id: 'Q95', title: 'P5: how does the game reach people?', of: null }, { id: 'Q96', title: 'How should the landing feel?', of: 'B40' }] },
    done: { known: true, tasks: 3, steps: [
      { id: 'B05', title: 'Footstep sounds', goal: null, at: to - 300 * MIN }, { id: 'B06', title: 'Tidy the docs', goal: null, at: to - 101 * MIN },
      { id: 'B07', title: 'Fog in the forest', goal: null, at: to - 60 * MIN }], checks: 2 },
    goLives: { known: false, why: 'the go-live record has a line from that time that cannot be read' },
    workers: { known: true, freeMinutes: 8, waitingMinutes: 386, recordedMinutes: 469, windowMinutes: 524, basis: 'only the minutes the board ran' },
    pc: { lines: [{ kind: 'sleep', from: to - 190 * MIN, to: to - 135 * MIN }], noSleepSeen: false, notKnown: null, readAt: to + 20_000 },
  }
  let seen = null
  return {
    view: async () => ({ ...summary, seen }),
    seen: async (body = {}) => {
      if (!Number.isFinite(body?.to)) return { ok: false, status: 400, why: 'Say which summary was seen: its end time (to).' }
      if (body.to !== summary.to) return { ok: false, status: 409, why: 'A newer summary came: look at it first.' }
      seen = now()
      return { ok: true, result: { ...summary, seen } }
    },
  }
}

/** The demo's ideas for the Design tab: one being looked at, one agreed, one that failed. Made-up, as all of it. */
export function demoIdeas(now) {
  const version = (n, minutesAgo, picture, more = {}) => ({ n, at: now - minutesAgo * MIN, change: null, from: null, state: 'done', picture, why: null, seconds: 52, ...more })
  const idea = (id, name, kind, text, minutesAgo, versions, more = {}) => ({
    id, name, kind, text, createdAt: now - minutesAgo * MIN, folder: `art-inbox/ideas/${name}`, references: [], versions, agreed: null, sent: null, droppedAt: null, ...more,
  })
  return [
    idea('i-jump', 'jump-arc', 'screen', 'A jump that follows an arc, with the landing tile lit up before you let go', 40, [
      version(1, 38, 'art-inbox/jump/jump-arc.png'),
      version(2, 12, 'art-inbox/jump/jump-arc.png', { change: 'Make the landing tile brighter', from: 1 }),
    ]),
    idea('i-path', 'enemy-paths', 'level', 'Show the path each enemy will walk next turn as a thin line on the tiles', 95, [
      version(1, 93, 'art-inbox/pathfinding/option-a-navmesh.png'),
    ], { agreed: 1 }),
    idea('i-grid', 'grid-overlay', 'board', 'A grid overlay toggle for the map', 150, [
      version(1, 149, null, { state: 'failed', why: 'Codex took longer than 240 seconds and was stopped.', seconds: 240 }),
    ]),
  ]
}
