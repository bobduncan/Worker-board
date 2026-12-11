# The worker board, described

B184, 2026-10-14. Everything the board does and how it looks, in general words, good enough to build it again
roughly the same from this page alone. `DESIGN.md` keeps the history of why; this page says what. The words the board
shares with the chats are in `roles/protocol.md` and are not repeated here. The screenshots are from the demo
(`npm run demo`), in the project's picture folder under `worker-board/b184/`.

## What it is

One page on the person's own PC for a project in which several Claude chats work together: one main chat hands out
the tasks, worker chats do them, an Advisor chat advises. The page shows who works on what, what waits for the
person, and lets the person answer, talk to the main chat, and plan. Every answer is typed into the chat it is for
by the Workers mod; without it the words wait, and one grey line says to run setup and restart the app (B1274).

## How it is built

- **The server** (`server.mjs`, Node 24, no dependencies) reads files on this PC and serves one page on
  `127.0.0.1` only. It reads: the project's list of chats, each chat's card, the app's list of chats and their
  transcripts, the backlog, the asks, the game's working folders through git, the app's usage file, the game plan
  (see the README, "What it reads"). It writes only its own `data/` and, on the person's click, a tick in the backlog.
- **Its routes:** `GET /` (the page), `GET /api/state` (everything the page shows, read anew every `refreshSeconds`;
  a finished step comes as a light row), `GET /api/step?id=B12` (one step's full row, for the window of a finished
  step), `GET /api/picture` (a picture of the project's picture folders), `POST /api/say` (an answer or a line for a chat; a click of the page that writes an input first, such as a brainstorm answer, a goal ask or a refine answer, is ONE call to its own route with a click id: the board stores the input and queues the word itself),
  `POST /api/game` (start or stop a game), `POST /api/design` and `/api/design/reference` (the Design tab), `POST /api/bugs` and `/api/bugs/picture` (the Bugs tab, B856),
  `POST /api/talk/picture` (a pasted picture), `POST /api/restart` (a new version), `POST /api/work` (the store;
  also `pause-all` and `resume-all`, which write `pause.json`), and for the Workers mod `POST /api/bridge/take`,
  `/api/bridge/typed`, `/api/bridge/report`, `/api/bridge/whoami` (a chat's name, role and card by its session id),
  and
  `/api/bridge/work` (the work tool; `pause-state` reads the pause). Every POST of the page
  needs its token and its own origin; the mod's need the bridge's key.
- **The page** is `public/index.html`, `public/board.css` and `public/board.js` (no framework). It draws the state
  it is given and redraws only what changed, so typing is never lost.
- **A keeper** starts the server and starts it anew when the person clicks the yellow "new version" note.

## The look

A dark dashboard: dark blue panels with thin borders on an almost black page, white text, colour only for state.

| Token | Colour | Used for |
|---|---|---|
| `--bg` | `#0a0f18` | the page |
| `--panel` | `#101826` | panels, windows, the side |
| `--inset` | `#152032` | fields, bars, sunken boxes |
| `--line` | `#202d40` | every border and rule |
| `--text` / `--muted` | `#e8eef7` / `#8d9aae` | text / quieter text |
| `--working` | `#3fd27f` green | working, good, done |
| `--waiting` | `#f6b93b` yellow | waiting for the person, warnings, the new-version note |
| `--free` | `#3b82f6` blue | free, the main buttons, the chosen tab |
| `--suspended` | `#a78bfa` purple | paused for the limit |
| `--unknown` | `#5b6779` grey | not seen, cannot tell |
| `--warn` | `#ff7a59` red-orange | problems, cut off, over the estimate |

- **Type:** 15 px "Segoe UI", system-ui, sans-serif, line height 1.4; headings 17 to 30 px bold; small notes 12.5 to
  13.5 px muted; code and branches in a monospace font.
- **Shapes:** panels with a 1 px `--line` border and 10 px corners; pills (a status on its colour, 999 px
  round); count pills (a coloured dot and a number in an outlined box); buttons 7 px round, the main one filled
  `--free`, the others outlined; windows as centred dialogs over a dimmed page, with a × at the top right.
- **Spacing:** 14 to 18 px inside panels, 8 to 12 px between items; lanes as table rows with a 1 px rule.
- **Layouts:** two columns on a wide screen (the work on the left, a resizable side on the right). Below about
  1250, 1100, 900 and 820 px the columns stack and less important columns of a table drop out; at phone width
  (about 375 to 400 px) the tabs shorten ("Today" for Overview), lanes become cards, and the side comes under the
  work (`08-phone.png`). Motion is switched off for people who ask their system for less.

## The top bar

The tabs **Overview**, **Advisor**, **Backlog**, **Design**, **Bugs**; on the right **Pause all** (2026-10-18, in place of
Prepare restart, which is gone with restart.md and the "Safe point:" lines: after a Yes it writes the work store's
`pause.json`, and each chat's Workers mod (0.13.9) tells its chat at the first tool batch of each turn to write its
checkpoint, stop or wait for its background agents and end its turn; until Resume all (2026-10-19: no longer until
running) the board hands out nothing that starts a turn, and what the person sends waits, "held until resume", and goes
out at Resume all, not late for the time it waited; the restart banner says "Pausing since HH:MM: still
working: ...; waiting for you (question form): ...; a line is being typed into: ...", then "Safe to restart" (B1612: a
background helper, background work the board cannot tell apart and a running go-live, named, hold it too; a background
command alone is named and holds nothing), with a muted line for each step held with no checkpoint ("B313 (Board) has no checkpoint; it resumes from its branch and
History."), and **Resume all**; after Resume all it names who has not started a
turn yet, each chat once with the steps it holds ("not started yet: Worker 1 (B188, B190)"), and when the board goes
on without waiting ("at 12:44", 20 minutes after Resume all), and when the main chat does not run a link **Open <its
title>** that opens it in the app (its mod then gives it the list of whom to wake by session id, and each holder's mod
its checkpoint; once its process runs and it
has done nothing, the board types `resume` into it, once); while resuming everything goes out as when running (the
person's answers too); it goes once every chat holding a step has started a turn (one the board cannot read has not,
B1611), or 20 minutes after Resume all, and
then says for an hour, in grey, who did not start ("Worker 6 did not start after the resume: B364."); see DESIGN.md,
"Pause and resume from the store" and "Resuming holds nothing"; B315: a word to
the main chat that was only copied, because its chat did not run yet, stays on the restart banner, "Main's chat is not
running yet: open Game - Main in the app (or click it in the sidebar) and paste with Ctrl+V", with **Copy again**
and **Dismiss**, until the main chat has it or it no longer matters: "resume" once the main chat got "resume" another
way, and any word after two hours), **CPU for
Claude** (B311, B735: Full or Low, one click each; the line beside it says "full power", or under Low how many
processes it applies to, "15 processes on 2 cores, lowest priority: tests and builds run slower"; "not available here" off Windows; a listing that failed is one red line on top), **Approve rebuilds by itself** (B361: Off, On; saved in the board's settings
file), **Autopilot** (2026-10-31: Off, On, with one line under it; while On, Approve rebuilds by itself is
hidden: it covers it, and the recaps of finished work gather under your partner's daily note; see "Autopilot" below) and **What the board does by itself on this PC** (B767: each routine job of the main chat's, waking chats, model and effort,
restarts and new workers, "by code" or still the main chat's and why, as the running chats' Workers mod reports it; T14:
waking chats "needs your OK" while only chats in Auto mode run, until the project allows the send-message tool;
**Allow them for this project** adds the missing tool rules to the project's own `.claude\settings.local.json`, named
in its tooltip; **Copy the line that makes the routines** gives the line to paste into any chat for the stored
routine of each worker (T12: "My Project - Worker 3", one per worker up to "Workers at most", which, set below the workers on
the board, opens a box that takes the ticked extra ones off: a free one at once, a busy one after its last step, B1619; the row says "needs
routines for Worker 4, 5" while some are missing); while one of them could help, a blue note on top says so), the board's
version and since when, and a refresh button. The line at the top says Running, Slow, Off since or Restarting from the board's own clock (DESIGN.md, "The board's own banner"). When the board's folder holds a newer version, a
yellow note on top says so; a click starts the new version. When a data file of the board was torn (by a restart or a
power cut) and could not be read at its start, a red note on top names it and the copy it was kept aside as
(`<name>.broken-<time>`, B406): the board started without it. Without the Workers mod one grey line under the lanes
says "The Workers mod isn't running here: run setup (npm.cmd run setup) and restart the app." At the far right a round **?** opens the help tour (below).

## The help tour (B348)

Six cards over the page, one painting each (`public/help/`, B347) with its number, title and one or two lines: 1 set
up a project, 2 pick a goal as your focus, 3 agree its goal definition and how with your partner, 4 the work divides itself, 5
answer what needs you, 6 check the result. **Back** (not on the first card), **Next** (**Done** on the last), a dot per
card to jump to it, the arrow keys, and **×** or Escape to close at any time. It opens by itself the first time a
browser opens the board, on a plain address only: never over a link from a chat (`#picture=`, `#play=`, a step, a
tab) and never on the demo; once closed, the browser keeps that it was seen (`help-seen`), and it opens only from the
**?**. On a phone the card fills the screen, its buttons at the bottom.

## Overview (`01-overview.png`)

- **The head:** the project's name (the setting `name`) with a refresh button; **Run game** (only for a project
  with a game: starts the base branch's game and opens it, with its commit and last change under it); the plan's
  limits (the 5-hour and the weekly bar, green, yellow from the warning percentage, red when full, with when they
  reset and how old the reading is; the week is full from the stop line `weekStopAt`, 98 by default, and the 5-hour limit from `fiveHourStopAt`, 95, while
  its reset is over `fiveHourStopMinutes`, 10, away: nothing is handed out or started then and each working worker is
  told once to stop at a safe point).
- **Count pills:** how many workers are working, waiting for the person, free, suspended, cut off, not running or
  unknown.
- **The Workers panel:** one row per chat of the list, the main chat first. Columns: **Worker** (its icon, name and
  state pill: Working, Waiting for you, Free, Suspended, Interrupted, Unknown, and "not running" when the mod says
  so; redesign Part 1: a chat whose Workers mod reports its turn state shows its last report, Unknown when none
  came for `unknownAfterSeconds` (30 s; it gets no task), and Not running once its session ended or it stayed silent
  for `offAfterMinutes` (5 min); B315: "Not running" in place of Working for a chat whose card was left working by a quit app, its process not
  running, with its step kept and no "may wait for you" hint; and, beside the pill, the **model chip**: "Opus · extra
  high", "Sonnet · medium", "Fable · max" in one quiet grey outline with a small dot (blue, grey, violet), what the app's file of the chat says it runs at, with
  the change while the main chat is asked to switch it for its step, "Sonnet · medium → Opus · high", and in its tooltip
  "Runs on Claude Opus 5.5 at extra high effort (the app's setting for this chat)"; the Simple view's rows have it too), **Current task** (signals change 7: for a worker, the step the work store says it holds, its id and title, with since,
  its last checkpoint and its own plan words on hover; "Last task: ..., finished" is the step it reported last; the main chat's
  and the partner's rows keep their card's topic), **Progress** (for a worker, a thin bar of its step's size worked, no
  words), **Est. time** (for a worker "1 h 56 of its 2 h", or "12 min over its 2 h"; ETA and
  the clock time, "Goes on at ..." when suspended, "Blocked" when it waits), **Queue** (redesign Part 2: the task the
  board gave it and the tasks the person pinned to it, and why the next has not started: "given to <worker>; it takes
  it now", "pinned to <worker>; the board gives it once nothing holds it"). A worker the board gave a task that it did
  not take within two minutes (`takeWithinMinutes`) while it sat idle shows the red line **Stuck: did not take B<n>
  within 2 min; it went back on the list**, until it runs a turn; the task went to the next free worker. Under a worker's name, when the Workers mod cleared it after its reported
  step (clear after each step): "cleared after B482 · log", "log" opening the kept conversation in a window of the
  board (a log larger than 1 MB shows its last 2 MB, under the line that names the whole file); a compaction's line
  says in its tooltip why the worker was not cleared. A ⋯ menu per row holds **Remove**, which asks the main chat to close that
  worker (with a warning when it is not free). Under the rows: what is missing (no list of chats, no chat, no
  backlog), "No main chat yet" with the steps to make one, "No workers yet" with **Ask for three workers**, the line
  about the missing mod, and **+ Add worker**. The supervisor (2026-10-24; `art-inbox/worker-board/supervisor/`):
  under the panel's head, after **Check now** (a wrench and the words, in the quiet button's own grey; "Out of sync?"
  before) or when something is new, the section "Supervisor · checked itself at HH:MM" with **Check now** and **×**:
  its **Incidents** (a state chip, open, fix B<n>, fixed, closed, gone by itself ("not seen since HH:MM", folded with the
  fixed ones; signals change 6), came back or with the Supervisor (it judges every incident since change 6), the id, what was found, and
  "seen 5 times, since 10:27, last 10:42"), **Last check** (B465: a row per stuck state it found, each with **Fixed**,
  **Woke**, **Sent** or **For Main**, and a **Fine** row for the checks that found nothing; it stands for an hour;
  worktree clean-up: **Cleaned**, or a quiet **Left** with why, "held by B12", "not merged into main"), **Rules** (those
  that tripped now or today with a dot and "2× today", a failed one with why, and "owns its health lines" beside a rule
  whose odd lines start no sweep; "Show the 16 other rules"), and the
  last sweep of the supervisor's chat (part 2): "Last sweep at 10:30 (by the clock): 2 findings, 31,200 tokens.",
  "Sweep at 10:41 (asked, about Worker 2): running.", or why none ran ("No sweep at 10:41: no chat ... is open in the
  app."), with the day's sweeps and tokens ("Today 7 sweeps, 201,300 tokens."); "No sweep yet." before the first.
  **Check now** runs the rules and a sweep at once; it no longer asks the main chat. From the press until the sweep has
  ended it reads **Checking…** (disabled) and the section's head says "checking…" after the counts; then, for 10 minutes,
  "checked 15:26: nothing new" or "checked 15:26: 2 new" (amber only for new ones); and when the supervisor's chat did not
  start, "the supervisor's chat did not start: the code rules ran, the sweep did not". Otherwise only cool colours: nothing
  in it asks the person to act. × closes it until something newer; while it shows, the panel's head has no second Check now.
  **Ready for a worker** (redesign Part 2, 2026-10-25), under the rows: the board's one list of the tasks that are
  refined and held by nothing, in its order (fixes first, then the focus goal's, then the backup focus's, then by id), each with its id (a link
  to its window), its title and whom it is for ("pinned to Worker 3"; "to Worker 2 first when it is free": a
  follow-up of what that worker built; "not given to Worker 1: <why>" when the board's give was refused, for 15
  minutes); and, folded, **Refined, but held (n)** with why each waits ("blocked by B3 (in
  progress)", "waits for the answer to Q4", its standard). The board gives the first suitable one to a worker the
  moment its chat reports idle; the person does not hand out work, and neither does the main chat.
- **The Advisor's card** (under the workers; a click opens its chat): its task line names the item it is on (B774, Q423, X76)
  as a link, and that item stands nowhere else on the card. Under its task, the person's words of 2026-10-28, "it's not
  clear what else will be picked up from the refinement ... i cant click on the 5 waiting for it and get an expand of what
  those 5 are": the count is a button, **Next for it (N)**, closed at first; a click lists under the task line the whole
  queue in the order the Advisor picks it up, one row each with a link where it has one: what was sent to it and waits (the
  questions it answers for you, the refines, incidents, goal evaluations, other words), oldest first, with where each stands,
  then the steps the board will ask it to refine next ("next to refine"). What is out of date (an incident fixed, a step done)
  is left out; rounds of the board's clock only count (tooltip). Nothing waits: no button.
- **The timeline:** from a few hours back to some hours ahead, one row per chat: what it did (green working,
  yellow waiting, blue free, purple suspended, grey not seen), what it expects (hatched) and its queue (striped),
  task changes as marks, and "Now" as a line.
- **The side, "Needs your attention":** every request of a chat and every step of the backlog that is the person's,
  newest first (or by kind), each a card with who asks, the kind (Input needed, Verification needed, Do, Decide),
  the words, pictures to look at, choices with the recommended one marked, how to play the change, and the answer:
  a text field and **Send**, or **Approve** / **Reject** with a reason, or **Done**. An answered card leaves the list at once
  (B307); **Show closed** shows it again, dashed, with where its answer is (waiting for its chat, handed over, typed
  in, copied to paste), beside the closed ones; an ask the backlog held (migrated with its B id) is a card like every
  other, and a ticked one shows only with **Show closed**. Focus 4: your partner's questions (its asks of the focus goal and its
  steps first, then its others) stand first, under **From your partner**. The work store's asks are the cards (B298, B299: Decide, Look,
  Provide or Do, "blocks B1 · Board waits", a **Play it** link), answered into the store. At the very bottom one quiet
  line, **Log: 44 reports · 3 instructions** (the unread notes and the open instructions; "nothing new" for none; never
  in the count on the tab): a click unfolds the log, **Open instructions** (the person's words per chat: missed ones
  red, closed ones grey with what came of them) and **Information** (notes and reports, each with **Read**, and **Mark
  all read**); folded or open is kept in the browser. An instruction a chat missed also stands among the asks as one
  red line, "Main missed your words of 14:02: open the log", which opens the log at it (and counts). The supervisor
  (2026-10-24): each incident that opened or came back is one quiet blue line with a wrench, "Supervisor: Worker 2
  unknown for 15 min, B482 waits" (never counted), which opens the supervisor's section and is then read. B360: after the questions, a **recap** of every step that passed its
  result check and every goal that passed its re-check: a card marked Information (a green edge; it asks nothing and
  blocks nothing) with the step or goal, what the person gets, its evidence picture and when it approves itself, and
  two buttons (B390): **Overturn** in red opens a box for the person's words (the partner makes a fix step from them; a
  goal opens again; Cancel closes the box) and **OK, seen** in blue approves it at once, with no words ("Seen by you");
  left alone it approves itself 24 hours after it came and moves to the closed items (with Autopilot on, a recap is
  gathered under the daily note on the Focus page instead, 2026-11-01). B301: no card comes from a chat's words; a chat that wrote questions in
  its chat without filing an ask is a warning card, "<chat> wrote questions in its chat but filed no ask", with a
  button to its chat (Talk to Main, the Advisor's chat, or a worker's answer in the card's window). B308: a worker
  that holds a step, has ended its turn with nothing running and filed no ask, for more than 5 minutes, is a hint
  card of the same kind, "<chat> holds B269 but is not working and asked you nothing: it may wait for you", one per
  chat, with the button to its answer; it goes when the chat works again, files an ask or reports.
- **On top:** a line when the work store is not there or cannot be read (B301: naming its folder and the command that
  makes it; the board then shows no work), or a file in it is broken (naming the file).
- **The side, "Talk to Main"** (`02-talk-to-main.png`): the person's talk with the main chat: what they typed (also
  in the chat itself) and its answers with times, the main chat's "For you" block and closing block drawn as such;
  lines on their way marked so. A box with **Send to Main**; Ctrl+V adds a picture, shown small until it is sent.
  Under the box, the one line of the newest message sent from it (Sent, Picked up, Done by the chat's turn, Late), from the
  records only; the same under the Advisor's Send, beside a hint's nudge button and under "Ask for pictures" on an ask.

## The windows

- **A worker's task** (`03-task-window.png`, a click on a lane or `#task=<name>`): the step the work store holds for
  it (else what the person typed), the person's feedback it is on, its plan with the steps done and to come, and the
  details.
- **A worker's answer:** its "Task" and "What I did" lines and the rest of its answer, as its words; its "For you"
  items are no questions to answer here (B301).
- **A step of the backlog:** its words, its notes in sections, its branch, its pictures, and (redesign Part 2) for a
  new or refined one **Pin to** with the workers beside it, or, pinned, "Pinned to <worker>" with **Unpin** and **Move
  to**: the board then gives it to that worker only. A task in a worker's queue says it was given (it takes it now) or,
  pinned, has **Move to** and **Unpin**. Its
  **Model and effort** (B468, model per step): Sonnet or Opus and the five effort levels, the step's lit, each with its
  reason, and who runs at it ("Units runs at Sonnet · low until the step ends, then at its usual setting (Sonnet ·
  medium)", or that the main chat was asked and it is not set yet). A worker's task window shows the same as a chip,
  "Sonnet · low".
- **Your words** (2026-10-30, the person: "I like it to retain the feedback i gave it so when i tries to suggest new
  ways to accomplish what i want it can verify what i originally asked so it can determine if it was actually done or
  not"; and "ensure my answer/rejection/note has context of what i answered it to. so a simple 'yes' is not meaningless
  because it needs context"): a step's window shows the person's answers, rejections and notes on it, newest last, each
  with what it answered (who asked what, the options, the advice, what was shown): first on a taken step's Summary,
  after the Summary on a new or refined one. **Add a note** under them puts the person's own words on the step.
- **The question first** (2026-10-31, the person, on the window of B893: "i have no clue what this is about the UI sucks. too
  cluttered"; on the agreed mock: "yes this mockup is much better", "i always want pictures in the main focus its the
  easiest for me to decide"): while a task's question waits for the person (a refine question, or an ask under the task) the
  window opens on it: the question large, one line of why, and every option a card (two to a row) with its letter and
  words, its time, its pictures large (about 250 px high, a caption on each, a click opens one), **advised** on the advised
  card, and **Choose A** (**Chosen** once picked). An option without a picture says "No picture yet", and **Ask for pictures**
  asks the chat that asked for one per option; a question that says `no picture: <why>` shows neither. Under the cards: "Something
  else? Say it in your own words…" and **Send**. Several questions stand one under the other, "1 of 2", and the head's
  count is exactly how many are shown. Everything else (the three lines, your words, what we build, model and effort, flow,
  history, other details) is under one **Details**, closed. The chats write the questions for it: roles/partner.md.
- **A picture** (`04-picture-popup.png`, a click on any picture or `#picture=<path>`): the picture large with its
  path; a click closes it.
- **A game** (`#play=<branch>&<settings>`): the branch's game started and this tab turned into it.

## Focus (`05-advisor.png`; Focus 1: `art-inbox/focus-mockups/inc1-*.png`; Focus 2: `inc2-vibe.png`, `inc2-how.png`; Focus 3: `inc3-run.png`, `inc3-vibe-there.png`)

The tab was named Advisor until Focus 1 (spec 2026-10-18). Its bar shows three parts: **Focus**, **Goals** and
**Brainstorm**; the others (Next milestone, Game plan, Suggestions, Refine, Chat) are hidden, not deleted, and the
setting `advisorParts` brings any back. The Advisor's chat still opens from its card and its links.

**Focus** shows one goal of the map, the focus (`Focus: G<n>` in goals.md's head), read from the file: "Your focus",
the goal's id and title, its goal definition in one line once agreed, and the strip 1 The goal definition → 2 The how → 3 The run (a step
done is green with ✓, the one now blue). The goal definition: the talk with your partner on the left (the goal's brainstorm
thread as bubbles: your words, its questions) and "The goal definition so far" on the right (its lines ticked, its picture),
with "This is the goal definition" and "Not yet". The how: the talk on the left, "Work blocks so far" on the right (the work blocks
with their sizes and each its done-when line, "Decided by your partner", "Brought to you"), with "Go" and "Not yet". The run:
"All work blocks" on the left, each block with Done, In progress (and who is on it) or Next and a bar, its done-when line,
its tasks counted ("3 of 3 tasks finished"), no step ids, and "See the tasks behind this →", which opens the Backlog on the
goal's steps ("Steps behind G6 ✕" clears it); "Today's note from your partner" on the right; a slim talk bar under it. No
focus (or one that is gone): "What do you want to work on?" with the open goals of the map and a free line; a focus that
is done asks for the next one.

**Work blocks** (2026-10-31, the person: "a goal has X workblocks. each workblock has X tasks"; the agreed picture
`art-inbox/focus-mocks/work-blocks/mock.png`). On the Focus page a goal's parts are work blocks and their steps tasks;
the strip reads 1 The goal → 2 Work blocks → 3 The run, and the progress counts work blocks ("10 of 13 work blocks done").
Each block has one done-when line: what is true once the block is done, checkable alone; Go stays off ("Every work block
needs its done-when line") while a block of a goal that never went past Go lacks one. Under the head of the run a switch:
**All work blocks** `<done>/<all>` (the whole plan, always all of it) and **Open now** `<done>/<open>` (only what the last
evaluation opened), remembered across a reload. Open now is one card: "Round n · opened by <what> of <day> · k of m done ·
the next evaluation starts round n+1", then one line per open block, ticked once done, "Rework: <its line>" for a block
that was there before the round or "New: <its line>" for one made in it, and its chip while not done. Round 1 starts at
Go and lists every block; each evaluation starts the next round, and the count never goes back: a change of the goal, a
re-check that failed or waits for you, a round you sent in the goal's recap, your No to "Did we reach the goal?", the end of
your partner's evaluation of the approach, a Go that agrees a new plan. A block is open in a round when it had a task not finished at its start, got
a new task in it, or has no task; it keeps its tick until the next evaluation. A block made in this round carries a small
"new" in All work blocks. The objective stays in the head, "Not in it" a quiet line under it; the old Done-when card is
gone.

Since Focus 2 the moves work, on the board that delivers (and on a copy with a goal map of its own), with a partner on
it (the chat the setting `advisor` names; without one, or on a board that only shows, the buttons are off and say
why). **Pick** makes a goal your focus; the free line ("Start") makes something new a goal at the top and your focus.
The board writes `Focus:`, starts the goal's talk (or goes on with the one that runs) and types `focus: G<n>` to your
partner. **The talk** answers your partner's open question as the Brainstorm part does: its options as chips (the
advised one marked), your words in the box, Send (Enter; Shift+Enter a new line); while your partner has the turn the
box is off and a line says it thinks, or that its chat is not running. **This is the goal definition** (once your partner wrote
one) and **Go** (once it proposed parts) write their line once and tell your partner; **Not yet** opens a box for what
is missing and sends your words. A line under the head says what each move did, or why not.

B352: under the talk, **High effort mode** with a switch: off is the usual partner (Opus 5.5, extra high effort), on
is Opus 5.5 at max effort (never Fable without your yes, since 2026-10-24), for the goal definition and the how of a hard goal; it
reads "on: Fable 5.1, max" only while an evaluation you said yes to runs, and flipping it then goes back to the usual partner. Flipping it makes a `partner effort` word:
a running chat's Workers mod sets your partner's chat by code (B755, where the app allows it; else the main chat does, a
minute later); until your partner's next answer runs on that model and effort (its transcript
names both) the line is dashed and says "Switching…", then solid. Go on the how and another goal as your focus switch
it back to off by themselves; a word the main chat never took says so and changes nothing. The switch stands as the
last word asked (kept however long your partner is idle), else as what your partner runs on, so it
survives a reload.

Since Focus 4 the run's **talk bar** sends your words to your partner, in the talk about the goal (Enter sends): with
its question open they are your answer; while it has the turn they are typed to it as your word; with no talk running
a new one starts with them. A part whose steps are made but not handed out yet says **Waiting for the main chat to
hand it out** instead of Next; when they wait longer than the grace time, a hint under Needs your attention opens the
talk with the main chat.

Since Focus 3 the run follows the work: each part is Done when all its steps are finished and one at least is done, In progress (with who is on it) while
one is taken, in progress, waiting on you or in review, else Next; a part whose steps were all dropped is **Stopped, nothing reached**
(grey, out of the count): **Drop this part** under it asks you why in one line and counts it out of the whole, **Undo** takes that
drop back (in any order, also after a restart), and your partner may instead try it another way; the head counts the parts done and the time the
others still name. **Today's note from your partner** (its daily note, written in its morning round) lists what it
**decided for you**, each line with **Undo**: a click asks your partner to undo it (it is typed into its chat as your
word, once) and the line then says "undo asked". **Needs you** shows your partner's open questions on the goal or its
steps, three at most ("and n more"), each with its options as buttons (the advised one marked; a click answers it)
and its pictures. Once every part is done, **Did we reach the goal?** stands above the note with the goal definition: **Yes** ticks
the goal and clears the focus (the page then asks for the next one); **No** opens a box for what is missing, and the
goal goes back to the how.

Partner answers (2026-10-19; picture `art-inbox/worker-board/partner-answers/note.png`): under today's note (else at the foot of the page) a switch
**Your partner answers detail questions** (on unless you switch it off; "on: detail questions go to your partner
first", "off: every question comes to you"). While it is on, a worker's or the main chat's question with its options
or advice goes to your partner first and does not stand under Needs your attention; your partner answers it (normally
with the worker's advice) and the answer stands in today's note under "Decided for you" as `Q<n> (<worker>, B<n>):
<question> → <answer> (<why>)`, with **Undo**. Undo takes the answer back: the question comes to you under Needs your
attention, with "Your partner had answered: ...; you took it back", its chat waits for your answer, and the line says
"taken back". With **Show closed**, the answered question's card says "Your partner answered: ..." with its why and the
same **Undo**, for 7 days; an answer the Focus page's note does not show (no focus, or an earlier day's) stands under
Needs your attention in **Decided for you by your partner**, with its Undo, for 7 days. Your partner's own note of the
day and its answers share one note. While a question is with your partner, Needs your attention shows **With your
partner: <n> questions** (a click lists them) and the asking worker's lane says "Waiting for your partner (Q<n>)". A
question your partner hands on, or has not answered 30 minutes after it was asked, comes to you with a line on its card
that says why ("Your partner hands this to you: ...", "Your partner did not answer in 30 min: it is yours"). Questions only you can answer (provide, do, without options or advice) come to you as before.
B392: a step whose open blocking questions are all with your partner says **Waits for your partner** in pink, never
"Needs you": in its window's flow strip ("waits for your partner (Q<n>)"), in the goal's steps on the Goals page, in your
focus's steps and the workers on the Overview, and on the worker's card. It is yours only once your partner hands the
question on. A question still with your partner ten minutes after it was asked wakes your partner once more.

B354: a goal becomes your focus, and gets its tick, only with a **Done when** that says how you check it. In the pick
list a goal without one says "No Done when yet" with **Ask your partner to write it** in place of Pick (then the line of that word where the button was, drawn from the records: Sent, picked up, Done or Late, with **Ask
again** only when it is Late; the page keeps no memory of "asked" and shows no "Sent…" note or toast: P4b); something new is put into the map at once and your partner is asked for its Done
when: you pick it once the line stands. On the Goals part such a goal has **Ask your partner for a Done when** beside
"Done when…", and its tick is refused with why. "Did we reach the goal?" shows the Done when under the goal definition; without one
Yes is off and the button asks your partner for it. In the run each part shows what its results are checked against,
"Checked against: <kind> · <reference picture> · target <score>", the picture opened with a click: the Standard line
of its steps (below, "Kinds of work").

B356: a step with agreed points is done only after a helper that did not build it checked it. Under each part of the
run, "Checked by a helper: n of m points pass (B<id>)" in green or red, with **the evidence** to open (the result
beside its reference, the points ticked). A step's window shows **Checked by a helper**: the score, every point ticked
✓ (green), ✗ (red) or ? (amber, for you to judge), and the evidence picture; a fix step the board made from a failed
point says which step it fixes.

B358: a goal is ticked only after your partner re-checked it against its Done when and its goal definition. Ticking it on the
Goals part, or Yes to "Did we reach the goal?", asks for that re-check ("Your partner re-checks it…"); a passed one ticks
it and leaves you a recap, a failed one names the gap and the attempt under the goal while your partner adds the steps
that close it. While the re-check runs, a click on the dot asks your partner again, and a second click ticks it
without the re-check: that overturn is written under the goal. **Take the re-check back** leaves the goal open.

B359, B752 (since 2026-10-28): two rounds, then another way. When a part of a goal fails its check twice without real
progress (its score not up by 5, or not fewer of its points failing), or three times in all (your no to a look of one
of its steps counts as a failed check), your partner evaluates the approach at once, on Opus at max: no model question
to you. It gets what each try was (the step, its check, its evidence) and brings you 2 or 3 other ways, with its advice
and a picture per way where they differ in look, as one question under Needs your attention ("Rebuild G<n>: ...").
Your pick counts as Go, and the count starts anew. The evaluation's end, Go, or the goal ticked switches your partner
back to usual. Nothing on the board sets a chat to Fable (an ask "evaluate the strategy with Fable?" from before
2026-10-28 that still stands is taken back).

B383: beside the map (under it on a narrower screen), **Steps for this goal** shows the goal you zoomed into: its
**Associated steps** (All, Open or Done; each numbered with its title, one line, its state and its chat, a menu to open
it or its chat; done ones folded under "Show N completed steps") and its **Missing steps**, each with **+ Add step** (a
new step under the goal, which your partner refines) and **Dismiss**, and **Add all**.

The other parts: **Next milestone** (the way to the next milestone, drawn from the goal map: the first
milestone of the game plan in it that is not done, its sub-goals as the row, the milestone's own Done when as the
last box; "No milestone to go to yet" until there is one, "not mapped yet" while it has no sub-goals), **Goals** (the project's goal map, `goals.md`, one level at
a time: the goals with their counters of goals inside, steps done and missing lines; a click zooms into a goal, ‹, Esc
or the crumb zooms out, ▸ folds one more level open; the focus is in the address, `#advice/goals/G2`; every change
is written to the file at once: the frame's buttons add, rename, set Done when, Why, notes and links, dissolve or
delete; a row's dot changes its state; drag a row, or Alt+↑/↓, Tab and Shift+Tab, to move it; Ctrl-click several and
group them under a new goal; Ctrl+Z undoes; the tree beside the outline shows the same level as boxes under the goal
zoomed into, "Diagram" and "Outline" hide either side, "Hide done" leaves out the goals done with all inside them done (kept in the browser; "+n done hidden" where they stood shows them again; on a phone behind the bar's "…"), a click on a box zooms in, dragging a box moves it; on a phone
the outline alone and a "…" menu on every row; "Ask the Advisor…" in the frame or a row's menu asks the Advisor a
question about that goal, with pictures pasted or picked: the ask stands under the goal, violet, until the Advisor's
answer comes there, with its pictures and "More ↗" for its whole page; "Make a step from this" (the board files the step itself, once per answer: the button reads "Making…", then "Step B<n> made" with a link to the step; no word goes to a chat), "Ask again" and
"Done" (read) under it; an answer not read is also a line under Needs your attention), **Brainstorm** (think something
through with your partner, one question at a time: "+ New brainstorm…" or "Brainstorm this" on a goal starts one with
your opening words; the list at the left is a slim row per brainstorm in three groups, the newest first in each:
**Active** (running, its last move within 3 days, or waiting on you), **Older, still open** (running, its last move over 3
days ago) and **Closed** (done, created, discarded, or closed by you); each row its title and one small word with its age:
"your turn · 2 h ago", "with your partner · 6 days ago" (whose turn it is, never how the partner does: no "thinking", no
"stopped"), or "no answer from your partner" where the records say the word got none (its line is Late), "done", "closed", "created" or "discarded" (the
dates and counts are in the row's tooltip); with a Product owner listed (the list of chats' `"owner"`, 2026-10-31) the words
say "your Product owner", and every talk goes to it, its card under the Advisor's; at the right the open one has a head
(its title, the same word on your turn or at the end, a small "…" menu: the thread file, "Type it to your partner again" only where the records say so (its line is Late or ended, or, past a day or two, the thread's own "No answer from <chat> since HH:MM"), "Close it" on an old open
one (done, with nothing created, and the board's line `Closed (HH:MM): by the person`), Discard, and on a question also
Skip, Back and "Enough, wrap up") and one calm card (every click here is one call, and a word the board could not queue shows "Not sent: <why>, HH:MM" with a Retry): while your partner
has the turn the card's one status is the line of the word you sent ("waits for <chat> to pick it up", "<chat> is on it since HH:MM",
"answered HH:MM", Late), drawn from the records only: nothing guesses "thinking", and with no record nothing shows; on your turn one question large, its context as one muted line ("Why I ask" folds out a
longer one), the options as big buttons that answer at once with the advised one marked, a line for your own words, and
your earlier answers as small chips above (a click shows the question and the whole answer); what your partner understood
comes as a card with a thin green border, "Yes, that's it" and "Not quite…"; your opening words are one collapsed line
with "show all"; at the end a proposal: what was decided, new goals for the map and steps for the backlog, each with a
tick, and a note; "Create what's ticked" puts the goals into the map and makes each ticked step itself as a new task (a created proposal then shows
a Result card: what was written, the new tasks with where each stands now, what was dropped, what happens next); "Change…" asks
your partner for another proposal; a question or a proposal waiting is also a line under Needs your attention),
**Game plan** (the game plan from the game's repository, with when it was written; being reworked in B218 at the time
of this page), **Suggestions** (the Advisor's open suggestions with their Why, Cost and Unblocks, and when its rounds
come), **Refine** (the steps by where their refine stands) and **Chat** (a chat with the Advisor, as "Talk to Main").


**Backup focus** (the person, 2026-11-24: "too often at the end when the goal is almost finished I have workers who do
nothing"). Under the focus, a card names the goal that comes next: pick an open goal with a Done when and **Set as backup**
(the head line `Backup: G<n>`). Your partner drafts its goal definition and work blocks while the focus runs; you agree
them on the card (**This is the goal definition**, **Go**, or **Not yet** with your words). Its tasks go to free workers
after every fix and the focus's, before what you queued; once the focus is ticked the backup becomes the focus by itself.
**Remove** takes it away. In the settings, **Any backlog task when idle** (off by default) lets a free worker take any
refined task when none of those is ready.
## Vision (2026-10-19)

**Where a word to the partner stands (P4c, 2026-11-11).** Every Vision button that sends a word (Start, Go deeper, Get options, Change, Propose standards, Measure, Check the plan, Propose the next focus, Lay the plan, a feature, the preset, the goals into the goal map, the tradeoffs, the strategy, and the follow-up word of a decision) has the one line of the other places where its button was: the tab's list, the card, the open slide, the start card. Sent, Picked up, Done when the partner wrote the plan page after it was PICKED UP (the turn on that word began: a word waiting in a busy partner's queue is not answered by the page the partner writes for the word before; the board's own write of a decision never counts; with no record of the pick-up (the word's `pickedUpAt`, or a turn report that names the word) the line says quietly "plan written HH:MM; not confirmed for this word", also when its turn ended: never the amber Late, and its button is free), Late (also a line that ended after a day, which frees the button as in Focus), all from the records; nothing the page guesses (no "is preparing", no 30-minute "no answer"), and no record, no line. A button waits while its line is Sent or Picked up. A Late or ended line offers Send again with the words the person typed (kept on the word, so an emptied box does not matter, also after a reload; Start again refills from the start word's kept own words, apart from the kind, and picks the kind again). A word about the whole plan names itself in the list ("On the plan check", from the plan module's own label table); the open slide's plan-ask line is not repeated in the list. The way card's "No, because..." has its line under "You said no" until the Advisor's new recommendation card replaces that block: that card is the result the person sees.

The product plan (`productPlan`, the game's `docs/product-plan.md`, written by the partner, except the person's own decisions: the board writes those into it at once): the answers every goal and
step falls back to. Five steps, broad to narrow, **1 · Vision → 2 · Features → 3 · Standards → 4 · Plan → 5 · Focus**
(the new order of 2026-10-21; a ✓ on a step that is settled), and an **Interview**, the guided path: the partner's
questions and every decision that waits on the person across the five steps, one per slide, each decision with the
buttons of its step (Yes, mine; Prepare now or Wait; Confirm; Change; Make it my focus) and a box for the person's
own words about that one (Send my words: a change of it, or a new focus proposal; a decision is written into the plan at once and leaves the slide because the plan says so, and its word goes to the partner, who commits the page);
while decisions wait, every step shows a bar "n decisions wait for you" with **Start**, and once none waits the
Interview says **All decided**. The vision: the page's pitch in large type, then a
card per answer: its title, its state (decided green, assumed blue, open amber; **settled ✓** in teal once a deeper
round is answered or the person pressed **Good enough**), its first four points with bold lead words and the rest
under **Details · n more**, up to three pictures with captions (Look and sound always; every other card gets one
scene made in its look, 2026-10-21; a card still without pictures shows two or three line icons with captions
instead, or lettered badges for tools), the partner's one line of
advice, where it came from, **Go deeper** (or "2 deeper questions →", or **Deepen again** once settled), **Good
enough**, **Yes, mine** / **Confirm** and **Change**; an open card has **Answer it →**. Standards (2026-10-20): the
guard on top (since 2026-10-21 the board holds it: a step whose Standard line names a kind with a standard goes on the
board's list only once that standard is confirmed and its `Foundation built: yes`; a step that builds the foundation ends
its Standard line in " · foundation" and goes first; each card says what it holds back), then a row per
kind of thing the goals need: its pictures as a gallery (one big: the bar, today, or any other; the rest as thumbnails
under it, a click showing one big; a vision card with two or more pictures has the same), what the goals need as a muted line, then two parts set apart: **the bar** (three to eight points, each with sub-points where the page indents them under it, and a "see" where a point has a picture) and **today** (the score and a gap chip); how the things get built (the foundation, the hours) stays on the page for the gap goal, since a standard says what each thing must meet, not how it gets built; **Confirm** (waits in the bar),
**Change**, **Measure today**; a box for words on all of them (the gaps become goals at the plan's check). Empty, the step has
**Propose standards**. Features: the architecture check on top
(a complex feature later or not sure: the structure is checked at every milestone), then a card per feature: its
picture, name, complex and built tags (the why of a complex one in plain grey under them), points, the four marks
**Must · Later · No · ?** and the milestone the plan check placed it in ("The plan puts it in M1 · The loop is fun");
above the cards, a bar names the features still not sure, with Show them, since the step's ✓ waits for them; a
pressed **?** is dashed (not sure is an answer); above the overview, **Tradeoffs to decide before the plan**: each
complex feature later or not sure with its picture, the partner's advice (prepare now: what, the cost now, what a
late add touches; or wait: why) and **Prepare now** · **Wait**, written into the plan at once; the step's ✓ and the plan's **Check
the plan** wait for every choice, and the Interview asks them first among the features' decisions; the person's marks wait in a
blue bar ("2 marks not sent yet") until **Send to your partner**; a box for a feature they miss. Plan: **Check the
plan** on top (the partner lays every goal per milestone and proposes each missing one with its why: a feature
without a goal, a standard's gap with its foundation first, an architecture check, a milestone's done when; its last
check's line), then the preset per milestone, a row per goal with its picture, Done when, sub-goals, what it serves and whether it is a goal
of the map, **Confirm** (waits in the bar) and **Change**; a box for words on the whole preset, and **Put the goals in
my goal map**. Focus: your focus now with its done when (its steps are made on the Focus tab: goal definition, how, Go), and the
next focus the partner proposes on **Propose the next focus** (its why, when and up to two others), with **Make it
my focus**: only the person's click sets it. The interview: one slide per question, in the page's order (deeper ones under their card, then the
features', then the goals'), as the help tour's cards: the options as picture cards (the advised one marked), the
person's own words as the last card, the question, why it is asked, a dot per slide, **Back**, **Don't know**,
**Answer: A**, **Next**; Change adds a slide with the part as it is and a box for the person's words. The board writes only the person's own decisions (a Confirm, a mark, Prepare now or Wait, Not now, Good enough) into the plan, at once and with no partner chat needed; every other move goes to the partner (`roles/protocol.md`).

## Backlog (`06-backlog.png`)

The whole backlog: filters **All**, **In progress**, **Queued**, **Needs your attention**, **Without a worker**, with
counts; a search; **Show finished**. "Recently finished" folds open to the last 20 finished steps with when and how the
board knows. Under it the tasks stand in blocks, each folding with a click on its head (2026-10-25): **In progress**
(with the worker and its state), **Queue** (numbered in the order a free worker takes them; chips fix, focus, "added by
you"; "any free worker" or "for <worker> only"; **Remove** on your own), **Refined** (each with **Add to queue**, or
why it waits), **Not refined yet** (being refined, or waiting for your answer). A row's goal opens it on the Goals
part; a click on the row opens its window. "Add to queue" and "Remove" change the work store at once; pinning to one
worker is in the task's window.

## Design (`07-design.png`)

An idea becomes a picture that Codex makes. **New idea:** the words, what it is about (the project's kinds of
idea), reference pictures (picked or pasted), **Make a picture**. **The picture:** the version looked at, every
version to choose from, "What should change?" with **Make it again**, **I agree**. Then the step: title,
requirements and time, **Put on the backlog** or **Put on the list** (redesign Part 2: no worker is picked; the board
gives it to the first free worker once it is refined and in the queue, and the person may pin it in its window; the rule: `readyList` in `src/work/handOut.mjs`), which the main
chat writes. "Ideas so
far" along the bottom.

## States without data

A project without a list of chats, without chats or without a backlog says under the lanes what the board looks
for and where (`09-empty-project.png`); without a game there is no Run game; without the Workers mod the board says
what it cannot tell; the demo has made-up data of every state.

## Autopilot

The person, 2026-10-31: "i kind of want to have an option to autoapprove and only get bothered by real issues and the
product owner". The ⚙ panel's **Autopilot** (Off, On; config `autopilot`): On, "The work runs until a goal is ready. You
are asked when a goal starts, when it is ready, and for what no chat can do. Everything else is decided for you, with
Undo."; Off, "Questions come to you as before."

- **Needs your attention** shows only the asks routed to you and the board's own lines (limits, setup, the wake lines "No
  chat is running ...", "Nobody could wake ...", the opener's "Opened ..."), with one quiet line on top: "Autopilot decided
  <n> today →" (Autopilot v2, 2026-11-02: it takes the place of the list "Decided for you" and of "With your partner"), which
  opens the partner's daily note. What only your hands can do is no card but one quiet line under the cards, "Needs your
  hands: <title> · <title> →" (each opens its ask; the attention colour only when one holds up a step). The Supervisor's
  findings line is not there (it stays in the Supervisor's part), except for an alarm it hands to you: "Supervisor: one alarm
  needs you". The header's "<n> wait for you" counts exactly what waits there: each card, the hands line and that alarm line
  as one each. The Refine questions part shows none while the board answers them.
- **Decided for you**: the board's taken advice and the main chat's actions stand in the partner's daily note beside the
  partner's answers, each with its Undo; a card says "Decided for you: A ..." or "The main chat did it: ...".
- **One count for the recap** (T20.1, 2026-11-04: "I'm confused. what do you mean 5 verdicts wait while of the 5 open now, only 1 is
  done? And when we open the demo i see only 3 items"; the review of the same day): **N to judge** = the rows of the recap you can
  judge now + the kept looks and dos of the goal, and nothing else. The same N stands on the Product owner's card in Needs your
  attention, the Focus page's card ("Your recap is ready · N to judge", or the words it has before the recap is built; at most 3 tiles, then "+K more in the recap"), the progress
  line, the recap popup's head ("Round 3 · N to judge") and, with the cards it draws besides, the Needs count (an ask the recap card
  counts is never a card of its own as well). An Accept card, a look or question that stands with you and the goal's own "open the
  recap / play it" ask are cards of their own in Needs your attention (or, routed to the recap, one line under the card): never a
  tile or a count of the recap card. An Accept card the person answered in a chat instead ("Q817 A") leaves the page as one
  answered here does: its step done, or its next try made (B1272). Whenever N > 0 the card shows, also when only kept looks remain mid-goal; N = 0: no card.
  A row is ready only when nothing more is done on it: a row whose steps, or any fix in their chains, are under way (new,
  refined, queued, taken, in progress, waiting on you, or in review with its check still to run) is **being reworked**: the popup
  says "Being reworked: B981 · <its one status>", naming the step a worker holds first (else the newest under way) and its one status
  (P7, `src/stepStatus.mjs`: "being checked", "waiting for a worker" only when the hand-out's ready list has it, "held: <the
  hand-out's why>", "given to Worker 4", "Worker 4 is on it", "waits on you", "waits for your partner: Q712", "waits for the Advisor"
  only while a word to it is in flight, "refine open: no word in flight (last sent 4 Nov 23:20)"); it asks nothing and counts nowhere; so
  does a row you sent back whose new try is not in. A kept look or do (a look the partner handed to you, a worker's look with
  pictures, or an own-senses do the main chat or the partner handed on; Autopilot keeps them for the recap) is a row of the popup, in
  its section "Looks kept for your recap": its title and words (their links are links), pictures, **Play** link (the ask's own `## Play`,
  else that of the ask its words link: Q616 "reopen the Q600 play link" carries Q600's map) and Approve ("Done" for a do) / Send back
  with a note, part of the same Send; the Send answers it as its window's form would and wakes the chat that asked. Its own window
  (where the card leads while no recap is made yet; G95's Q740, 2026-11-12) shows the same: its pictures large, Play, and its options
  as choices: Looks right needs a pick, which goes with the verdict, and Send back takes the pick and the note. The recap is done
  ("Every part is approved") only when no kept look or do still waits; else the page and the partner's word say how many wait. An ask
  the recap closes (a row's verdict named in its words, or waiting under a step) is written `Answered by: recap` and is never your slim
  "Answered" card. In Open now and All work blocks a block with a row ready or a kept look of its steps reads "Waits for your verdict in
  the recap →" (opening the recap at that row), whatever its own state; one that had work before the round with a step under way reads
  "Being reworked: <the same words>"; and the line under Open now counts "1 of 5 done · 4 wait for your verdict · 3 being reworked",
  the 4 being the card's N.
- **Your recap is ready** (2026-11-01) at the top of the Focus page, under the head: while something is left to judge, a card with its
  title ("Your recap is ready · 3 to judge" once everything is built; "Your recap so far · 3 to judge" while parts are still being
  built; before any recap is made, G95 2026-11-12, what it is: "1 picture to judge · <the look's title>", or "N to judge"), its line
  ("Everything is built. Judge each part: approve it, or send it back with a note.", or "Judge what is ready: ..." while parts are
  still being built), one big button **Open the recap** (**Open it** for an ask's window before any recap) (the attention colour: it
  is your action) and ONE row of at most 3 tiles: each its picture (the row's, else the look's
  first), title and "64 of 75 · approve or send back" ("approve or send back" without a score; "a look · advised: yes" for a look).
  Six waiting look the same as three, only the title says 6; a narrow page shows fewer tiles, never a second row. What counts is
  "One count for the recap" above: the rows ready to judge (its recap file: the goal's Demo line, else the newest demo.json of the
  goal; ONE file), then the kept looks and dos. A row or step still being checked (a Quality Assurance task open) is no verdict yet. A
  tile opens the recap at its row, or the look's window; the button opens the recap file, else the first tile's window. The card is
  gone once nothing is left to judge. A block that waits for you in another form (an Accept card, a question in its window) reads
  **Waits for your verdict →** (the arrow opens the step's window, never nowhere); "Waiting, nobody on it now" stays for work that
  waits for another task, and a block whose refined step the hand-out holds reads "Held: B1096 · <the hand-out's why>" (P7), never
  "On the list for a worker"; a block on the hand-out's list reads "On the list for a worker: B1096", one being refined "Refining:
  B1098 · <its one status>". While the card shows, "Did we reach the goal?" is not drawn: the recap comes first, and the question comes
  back once nothing is left to judge.
- **Round 2 of your recap is being made** (T17.1, 2026-11-02): after a Send that sent rows back and until your partner wrote the recap
  again, the recap card and the Product owner's card read "G60 · <title>: round 2 of your recap is being made" with one quiet line ("2 of
  5 next tries done": the goal's steps filed or reopened after your Send, without Quality Assurance tasks, done or dropped), a link to the
  recap and no attention colour; it asks nothing and is not counted, and it stands in place of the verdict card whatever else waits. The recap's popup says the same on top, shows each part you sent back with your words and "Being
  reworked" (no old pictures) and has nothing to send. Once it is written, each part you sent back shows "Your words", "What
  changed", the new pictures and, for a map, "Play it ↗" (the game on that map), then Approve / Send back; a part whose try is not in
  yet, or whose row says nothing of what changed, stays "Being reworked" (with the partner's reason) and is no part of your Send.
- **For your recap (n)**, the asks routed to the recap whose step no part and no block of the card covers, stand in one line under the card
  (without a card, where they stood: under the goal, or in "Did we reach the goal?"): the looks below their target and the "Accept or send back"
  cards, one line each (its question, its picture, its step). Their steps read "Recap verdict: waits (Q<n>)" and count as
  done for asking the goal demo, whose words ask a row of their own for them; "Did we reach the goal?" then shows, lists
  them first, and its Yes waits until the recap's approve or send back of those rows answered them. With Autopilot off
  they stand in Needs your attention again. You need not wait for the recap (B1270, your words of 2026-11-19: "i need a agree or
  disagree button"): each line has its buttons (Accept, Looks right or Done at once; a decide's own options; Send back opens its
  window for your note), and its window has the same form. Answered there, it closes as the recap's answer would and the recap does
  not ask it again. A work block whose verdicts are only such asks reads calm, "2 for your recap · opens when 6 blocks are done, 4
  now · or answer now →", and turns the attention colour once the recap is open.
- **Always yours** (Autopilot v2, the person's "B", 2026-11-02: "everything except the goal recap/verdict"): the goal's recap
  and its verdicts (a recap row's verdict and the focus goal's own re-check too), a goal's start (its goal definition, work
  blocks and Go; anything of a goal that is not the focus) and a switch of focus, under a step too, a goal's rebuild (your
  decision of 2026-11-04), what only your hands can do (the Claude app, a click, a sign-in, an account, money: buying, a
  price, credits, extra usage, a subscription; an install, a permission or allow rule, anything deleted or removed for good,
  a cache too: a chat, a file or folder, a launch.json entry, a branch, archiving stays the main chat's; anything published
  or made public: a repository, a release, a post, a licence, an upload, itch.io or Steam, sharing outside the PC), a
  question about Fable, and what the partner or the main chat hands to you. Everything else is decided for you, with Undo: a
  question with advice takes it when it is filed or at the switch-on (never an accept, a look with pictures or a Play link, or what you
  meant or said), the rest your partner decides (a look without advice, a "look at it" do, an Accept card or a mark done
  that no recap of the focus goal takes); the board judges anew at every pass what it had routed to you itself, but never
  answers such an ask with its advice then. A worker's or the main chat's look with pictures or a Play link of a step of the focus goal (an
  art or map look) is never decided: it is kept for the goal's recap, with or without advice. The Undo of your partner's
  Accept puts its step back in review and the card back with you (a project's own flow.json needs the move done → review by
  the person for it; without it the Undo says so and changes nothing).
- **The task window** of an ask with the main chat or waiting for the recap names its route ("With the main chat
  (Autopilot)", "For your recap (Autopilot)") and where it stands; one waiting for the recap under a step adds "you can answer it
  here now" and its answer buttons (B1270).
- The Focus page's switch "Your partner answers detail questions" reads "covered by Autopilot" while it is on.
