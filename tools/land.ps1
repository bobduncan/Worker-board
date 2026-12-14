# land.ps1 <branch> [-Cold] [-NoTrial] [-By "<chat>"] [-Head <full sha>]   (2026-11-04: the one safe, logged way a change of the worker board goes live)
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File "<the main checkout>/tools/land.ps1" <branch> [-Cold] [-By "<chat>"] [-Head <full sha>]
#   -Head (2026-12-01): the exact commit that lands, in place of the main checkout's refs/heads/<branch>, in both readiness checks
#     (before and after the gate). It must be the full 40-character hash of a commit the main checkout has (given but empty or
#     blank is refused too), or the run is refused before anything changes. A chat passes the exact head chat 1 gave its go for, so
#     only that head lands: the local branch then decides nothing (a builder's folder may move it meanwhile, and an unpushed
#     commit on it never lands), and the clean-up after the landing keeps a local branch that is not fully on main or is open in
#     a folder, as always. Without -Head everything is as before.
#
# RUN IT IN THE BACKGROUND (the Bash or PowerShell tool's run_in_background) and wait for its notice: the gate takes about ten
# minutes, and a foreground call of a chat dies after two to ten. A call that dies in the middle runs no `finally`: the next run of
# this script sweeps what it left (a gate worktree with a live junction, and what it left running there), and a lock left behind
# is broken at once once its land.ps1 process is gone (F39), else after 15 minutes.
#
# What it does, in order (DESIGN.md, "Going live: tools/land.ps1"):
#  0. Sweeps the gate worktrees (land-gate-*) a cut landing left: the junction first with `cmd /c rmdir` (never a recursive
#     delete), then `git worktree remove` without force, then prune. One that belongs to a landing still running is left.
#     Then the branches: every branch data/landings.jsonl lists as landed that is still on the remote is deleted there, when every
#     commit of it is on the remote's main (never main, never one not fully merged, never with force); the rest is said and kept.
#  1. Refuses, with one line "refused: <why>" and a line in data/landings.jsonl, before anything changes: the main checkout is
#     not clean, the branch does not contain main, there is nothing to land, the trial copy cannot fast-forward, a board was
#     started without its keeper (warm mode needs -Cold), the gate fails on the branch's exact head, a debugger is attached to a
#     board, the PC's list of boards cannot be read or names no trial copy (-NoTrial lands the main board alone).
#  2. The gate: `npm test` (and, when the branch touches mods/workers/, the app's `claude.exe plugin test .`) on the exact head in
#     a temporary worktree with a junction to the main checkout's node_modules, with NO_COLOR=1; the run's own summary line must
#     say fail 0, and not tests 0. No test file may have failed as a whole (F117): an error after its tests (late), its process ended
#     by a signal or with another code (end), or before its tests did (early), or it sent no test of its own (none); the log says which,
#     after the summary. The output goes to data/landings/<time>-<branch>.log; a refusal names the failing test files. A full run that
#     fails gets each failing test file run again alone, one at a time (the live-board tests flake under load). One that fails again
#     alone runs on main's current code too, in a worktree of its own: when each case that failed also fails there, it is not this
#     change's fault; else it gets one last try on the change (src/compareWithMain.mjs decides, and says what is never compared). The
#     files go on while every one that was refused failed for the PC; the first refused for its own tests ends them (own-gate), a refusal after
#     the last file is pc-fault. When none is refused, the gate counts as passed, and the log and the landings line say why. Never
#     a second full run. The gate runs under the lock (F39: taken before it, beaten every minute while it runs).
#     Limits (one check, 2026-11-30), Full's, in minutes the PC is awake and from a run's own slot (on Low each is LOW_FACTOR_MAX, src/landing.mjs,
#     times longer: DESIGN.md, "Longer on Low"): 20 for the main run, 20 for all reruns
#     together, 10 for the daily run, 20 for the mod check, and 120 for a wait for the slot. A run that hangs or runs out of time refuses as could-not-check
#     (never "the change failed"), or as own-gate when it hung in the change's own test files only (src/runStop.mjs).
#     The first go-live of each day that gets that far also runs test/landScriptFull.test.mjs, the test of this script, by itself: after the
#     main run and the reruns passed, before the mod check (src/goliveDaily.mjs). It never refuses; the landings line has its result.
#     Every run of the gate goes through the PC's test queue, the mod check too, at the gate's place.
#  3. One landing at a time: data/landing.lock, taken BEFORE the gate (F39) with phase "gate", then "land" once main is about to
#     move; refreshed every minute during the gate and at every phase after (a heartbeat). A lock whose land.ps1 is gone, or older
#     than 15 minutes, is a crashed landing's and is broken. A second landing is refused at once: "<by> lands <branch> since HH:MM".
#  4. Under the lock, once more: the branch still contains main and its head is the gated one, the checkout is clean, no
#     debugger, no board without its keeper. Then main is fast-forwarded to the gated head and pushed (never forced); a push that
#     fails or times out is checked against the remote (git ls-remote) before main is put back. The trial copy is then
#     fast-forwarded from its `local` remote.
#  5. The boards restart, the trial board FIRST (a canary): warm (the default: POST /api/restart, the keeper starts the new code
#     with the same page token) or -Cold (a new keeper first, then each old keeper before its child). A board that does not
#     answer is started with `node start-board.mjs`. Success = every board answers /api/version (GET, no state build; /api/state for an older board, then one full /api/state read in every case) with version.commit equal to its
#     folder's head within 90 s. A canary that does not come back rolls the landing back before the live board is touched.
#  6. Otherwise it rolls back: ONE revert commit on main whose tree is the old head's (never a reset: the remote keeps its
#     history), the trial copy and both boards restarted on the LOCAL revert first, whatever the remote says, and the revert pushed
#     last. Exit 2 "rolled back: <why>"; exit 3 when something failed, with the state of main, the remote and each board.
#  7. After a landing the landed branch is cleaned up (2026-11-09, the person: workers clean up after themselves; a chat may not
#     delete a remote branch itself): deleted on the remote and in the main checkout, each only when fully merged and the local one
#     only when no worktree has it checked out; what is kept is said with why. The landings line's `branches` holds all of it.
#  An unexpected error or a cut after main moved is a rollback too, or exit 3 with the state; it is never silent.
#  Exit 0 only for `landed`. Exit 1 refused, 2 rolled back, 3 rollback failed. Every run adds one line to data/landings.jsonl.
#
# -Config <json file> is for tests only: { main, boards: [{ dir, port }], remote, trialRemote, gateBoard, gateMod, gateFile and gateDaily ({file}
# in them is the test file run alone), claudeExe, dataDir, tempRoot, nodeModules, nodeModulesMarker, comeBackSeconds, pollMs, stateReadLate, gateMinutes, rerunMinutes, dailyMinutes, modMinutes, lowFactor, gateQueueMinutes, gateGuards, guardSeconds, pushTimeoutSeconds, lockStaleMinutes, lockBeatSeconds,
# processesFile, connectionsFile, claudeProcesses, printBoards, printClaude, failAfter }. Without it the defaults are the PC's real boards: the
# main checkout (the repository's first working tree) with the port the PC's list of boards gives it, and each trial copy (a board
# of that list that is a clone of the main checkout: its remote `local`). The boards chosen are said on every run. tempRoot (where the
# gate worktrees go) is by default the project's .heavy folder beside the main checkout when it exists, else the system temp (S12,
# Get-HeavyRoot; src/heavyRoot.mjs holds the same rule).
#
# This file is plain ASCII: Windows PowerShell 5.1 reads a script without a byte-order mark in the console's code page.
param(
  [Parameter(Mandatory = $true, Position = 0)][string]$Branch,
  [switch]$Cold,
  [switch]$NoTrial,
  [string]$By = 'unknown',
  [string]$Head = '',
  [string]$Config = ''
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2.0
# F125: before any git: no variable that names another repository (the list of src/gitEnv.mjs, which says why), here or in what this starts.
Get-ChildItem Env: | Where-Object { $_.Name -match '^(?:GIT_DIR|GIT_WORK_TREE|GIT_IMPLICIT_WORK_TREE|GIT_COMMON_DIR|GIT_INDEX_FILE|GIT_PREFIX|GIT_NAMESPACE|GIT_OBJECT_DIRECTORY|GIT_ALTERNATE_OBJECT_DIRECTORIES|GIT_SHALLOW_FILE|GIT_GRAFT_FILE|GIT_NO_REPLACE_OBJECTS|GIT_REPLACE_REF_BASE|GIT_CONFIG|GIT_CONFIG_PARAMETERS|GIT_CONFIG_COUNT|GIT_CONFIG_(?:KEY|VALUE)_\d+)$' } | ForEach-Object { Remove-Item -LiteralPath "Env:\$($_.Name)" }

# ---- running programs (a .NET process: stdout, stderr and the exit code each on their own, whatever PowerShell 5.1 does) ----
function ConvertTo-Arg([string]$Arg) {
  if ($Arg -eq '') { return '""' }
  if ($Arg -notmatch '[\s"]') { return $Arg }
  $quoted = $Arg -replace '(\\*)"', '$1$1\"'
  $quoted = $quoted -replace '(\\+)$', '$1$1'
  return '"' + $quoted + '"'
}

# Ends a process and what it started. Under `$ErrorActionPreference = 'Stop'` a native command's complaint must never end the
# script, so a push that timed out still gets its rollback.
function Stop-Tree([int]$ProcId) {
  try { & taskkill /PID $ProcId /T /F 2>$null | Out-Null } catch { $null = $_ }
  Stop-Process -Id $ProcId -Force -ErrorAction SilentlyContinue
}

function Invoke-Native([string]$File, [string[]]$ArgList, [string]$WorkDir = '', [int]$TimeoutSec = 600, [string]$RawArgs = '', [string]$Events = '') {
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $File
  # B1752: $Events is the file where tools/test.mjs keeps its reporter's lines (GOLIVE_EVENTS), for the guard stage's look at why a file failed.
  if ($Events -ne '') { $psi.EnvironmentVariables['GOLIVE_EVENTS'] = $Events }
  if ($RawArgs -ne '') { $psi.Arguments = $RawArgs } else { $psi.Arguments = (@($ArgList | ForEach-Object { ConvertTo-Arg $_ })) -join ' ' }
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  $psi.RedirectStandardInput = $true
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $psi.StandardOutputEncoding = [System.Text.Encoding]::UTF8
  $psi.StandardErrorEncoding = [System.Text.Encoding]::UTF8
  if ($WorkDir -ne '') { $psi.WorkingDirectory = $WorkDir }
  $process = [System.Diagnostics.Process]::Start($psi)
  $process.StandardInput.Close()
  $out = $process.StandardOutput.ReadToEndAsync()
  $err = $process.StandardError.ReadToEndAsync()
  if (-not $process.WaitForExit($TimeoutSec * 1000)) {
    Stop-Tree $process.Id
    return @{ code = -1; out = ''; err = "timed out after $TimeoutSec s" }
  }
  $process.WaitForExit()
  return @{ code = $process.ExitCode; out = ([string]$out.Result).TrimEnd(); err = ([string]$err.Result).TrimEnd() }
}

function Invoke-Git([string]$Dir, [string[]]$GitArgs, [int]$TimeoutSec = 300) { return (Invoke-Native 'git' (@('-C', $Dir) + $GitArgs) '' $TimeoutSec) }
function Git-Line($Result) { if ($Result.err -ne '') { return (($Result.err -split "`n")[0]).Trim() } else { return (($Result.out -split "`n")[0]).Trim() } }

# ---- state of this run (everything starts empty, so no name is read before it is set) ---------------------------------------
$script:refused = $false
$script:result = 'refused'
$script:why = $null
# P3: where a refusal came from (src/landing.mjs landingKind makes the line's `kind` of it); none: a fault of the PC or the checkout.
$script:stage = $null
$script:exitCode = 1
$script:headFull = $null
# -Head as given, trimmed and in lower case (git prints hashes in lower case); $null when it was not given at all. Given but empty or
# blank is refused (Test-Ready): an empty value from a fault in a caller must never land the local branch, which -Head is there to prevent.
$script:wantHead = $null
if ($PSBoundParameters.ContainsKey('Head')) { $script:wantHead = ([string]$Head).Trim().ToLowerInvariant() }
$script:beforeFull = $null
$script:afterFull = $null
$script:trialFull = $null
$script:boardsAfter = @()
$script:gateLog = $null
$script:lockToken = $null
$script:work = $null
$script:snapshot = @()
$script:landed = $false
$script:pushed = $false
$script:printOnly = $false
$script:check = $null
# One check: the landings line's `stop` and `daily`, each a JSON file that landing.mjs wrote (PowerShell would flatten their lists).
$script:stopFile = ''
$script:dailyFile = ''
# A test that also fails on main (src/compareWithMain.mjs): what landing.mjs rerun-step keeps for the landings line, the gate's worktrees
# (its own first), and main's with why it could not be made.
$script:rerunNotes = ''
$script:gateCheckouts = @()
$script:mainCheckout = $null
$script:mainNotMade = $null
$script:changedFile = ''
$cfg = $null
$node = $null
$remote = 'origin'
$trialRemote = 'local'
$mainDir = $null
$boards = @()
# One check (2026-11-30): the gate runs every test file (tools/test.mjs --gate); it leaves out only test/landScriptFull.test.mjs, when
# the go-live code did not change, but for its daily run (src/goliveFiles.mjs).
$gateBoardCommand = 'npm test -- --gate'
$gateModCommand = ''
# F39, review 8: the rerun alone goes through tools/test.mjs too (its per-test timeout and stall watchdog).
# F68 (chat 1, 2026-11-25): through the one-at-a-time queue, first-class as the gate (HEAVY_RUN_FIRST), so a rerun never runs beside
# another heavy run; at below normal priority, asked by name (the PC plan: no lag in Full until the core fence, S5, which may raise it).
$gateFileCommand = 'node tools/one-at-a-time.mjs rerun -- node tools/test.mjs --priority=below-normal {file}'
# One check: the daily run of this script's own test, as a rerun goes but with a label of its own.
$gateDailyCommand = 'node tools/one-at-a-time.mjs daily -- node tools/test.mjs --priority=below-normal {file}'
$claudeExeSetting = ''
$dataDir = $null
$tempRoot = $null
$nodeModules = $null
$nodeModulesMarker = 'happy-dom'
$script:teardownWhy = $null
# The branches: what the sweep at the start did and what became of the landed branch (the landings line's `branches`).
$script:branches = [ordered]@{ swept = @(); kept = @(); landed = $null }
$comeBackSeconds = 90
$pollMs = 2000
# One check (2026-11-30), in minutes awake: the main run, all reruns alone together, the daily run and the mod check. A normal main run
# takes about 6. Each number stands here only: Initialize-Settings takes it from here unless a test's -Config says another.
$gateMinutes = [double]20
$rerunMinutes = [double]20
$dailyMinutes = [double]10
$modMinutes = [double]20
# B1791 (Q992, 2026-12-06): once the PC was on Low in this go-live (2 cores at Idle beside the person's game), the limits of the runs
# that can refuse it (the main run, the reruns, the mod check) are that many times longer: src/landing.mjs LOW_FACTOR_MAX, unless a
# test's -Config sets lowFactor (never above it). The daily run refuses nothing and keeps its own. These numbers stand in
# src/landing.mjs GATE_LIMITS too (the go-live line's cap is made from them; a test holds the two the same). $script:gateLevels are
# the levels this go-live has seen; $script:gateFactor what they give; $script:lowFactorOf what Low would give, from the start
# (Initialize-GateFactor), for the caps that stand for the whole gate; $script:levelGapMs the test queue holder's sleep threshold.
# $lowFactorMax is src/landing.mjs LOW_FACTOR_MAX (a test holds the two the same), so the caps are Low's from the start, also when
# landing.mjs answers nothing (Set-LowFactorStart); gate-limit's answers then only confirm it. $script:levelBeatMs is the queue
# holder's beat: what a level run's clock counts of a sleep, as the holder does.
$lowFactor = $null
$lowFactorMax = [double]6
$script:gateLevels = @()
$script:gateFactor = [double]1
$script:lowFactorOf = $lowFactorMax
$script:levelGapMs = $null
$script:levelBeatMs = $null
$script:levelWhy = $null
$script:levelWhySaid = $false
# How much longer than the four together the hand-off place may stand: the gaps and the waits for the slot between the runs.
$handOffSpareMinutes = [double]30
# F14: how long a gate may wait for its one-at-a-time slot before it is stopped (the clock above counts only once it holds the slot).
$gateQueueMinutes = [double]120
# F89: the guard tests' command (test/guard-files.json) and how long they may take before the gate goes on without them.
$gateGuardsCommand = 'node tools/test.mjs --guards'
$guardSeconds = 180
$pushTimeoutSeconds = 300
$lockStaleMinutes = 15
# F39: how often the gate beats the landing lock (taken before the gate).
$lockBeatSeconds = 60
$processesFile = ''
$connectionsFile = ''
$failAfter = ''
$lockFile = $null
$landingsLog = $null
$landingsDir = $null

function Say([string]$Text) { [Console]::Out.WriteLine($Text) }
function Short([string]$Sha) { if ($null -eq $Sha -or $Sha.Length -le 7) { return $Sha } else { return $Sha.Substring(0, 7) } }
function Refuse([string]$Why, [string]$Stage = 'pc-fault') {
  $script:refused = $true
  $script:why = $Why
  $script:stage = $Stage
  throw 'land-refused'
}

# What a board's own keeper hands its child must not reach a board this script starts (src/keeper.mjs startEnv).
Remove-Item Env:\WORKER_BOARD_CHILD -ErrorAction SilentlyContinue
Remove-Item Env:\WORKER_BOARD_KEY -ErrorAction SilentlyContinue
Remove-Item Env:\WORKER_BOARD_TOKEN -ErrorAction SilentlyContinue

# ---- settings ---------------------------------------------------------------------------------------------------------
function Get-Setting([string]$Name, $Default) {
  if ($null -ne $cfg) {
    $found = $cfg.PSObject.Properties[$Name]
    if ($null -ne $found -and $null -ne $found.Value -and "$($found.Value)" -ne '') { return $found.Value }
  }
  return $Default
}
function Get-Full([string]$Path) { return [System.IO.Path]::GetFullPath($Path).TrimEnd('\') }

# The repository names no folder of the PC it was built on (the tests of B323 and B191 keep it so): the main checkout is the
# repository's first working tree, which git lists first, wherever this script runs from (a worktree of a branch too).
function Get-MainCheckout {
  $listed = Invoke-Native 'git' @('-C', $PSScriptRoot, 'worktree', 'list', '--porcelain') '' 60
  $first = @($listed.out -split "`n" | Where-Object { $_ -like 'worktree *' }) | Select-Object -First 1
  if ($listed.code -ne 0 -or $null -eq $first) { return (Get-Full (Join-Path $PSScriptRoot '..')) }
  return (Get-Full ($first.Substring(9).Trim().Replace('/', '\')))
}

# S12 (2026-12-06: Defender took 2.5 cores mean during a go-live check): the default tempRoot is the project's own .heavy folder beside
# the main checkout, when it exists (the person excludes that one folder from the virus scan), else the system's temp as before.
# tools/test.mjs heavyRoot holds the same rule for its runs (test/heavyRoot.test.mjs holds them equal).
function Get-HeavyRoot([string]$Main) {
  $heavy = Join-Path (Split-Path -Parent $Main) '.heavy'
  if (Test-Path -LiteralPath $heavy -PathType Container) { return $heavy }
  return $env:TEMP
}

# The boards of this PC, without a -Config: the main checkout's board, then each trial copy. The ports are the ones the PC's own
# list of boards holds (boards.json in ~\.worker-board, or in WORKER_BOARD_HOME; src/ports.mjs), else the main board's config.json
# or 4310. A trial copy is a board of that list, in another folder, that is a clone of the main checkout: its remote `local`
# is the main checkout (a board of another project has none). A list that exists and cannot be read, or that names no trial copy
# (unless -NoTrial), is a refusal: a landing that quietly skips the trial copy is the one thing it must not do.
function Get-DefaultBoards([string]$Main, [string]$TrialRemote) {
  $listHome = $env:WORKER_BOARD_HOME
  if (-not $listHome) { $listHome = Join-Path $env:USERPROFILE '.worker-board' }
  $entries = @()
  $listFile = Join-Path $listHome 'boards.json'
  if (Test-Path -LiteralPath $listFile) {
    try {
      $parsed = Get-Content -Raw -LiteralPath $listFile | ConvertFrom-Json
      $entries = @($parsed.boards)
    } catch { Refuse "the PC's list of boards $listFile cannot be read ($($_.Exception.Message)): fix it, or say the boards with -Config" }
  }
  $port = 4310
  $configFile = Join-Path $Main 'config.json'
  if (Test-Path -LiteralPath $configFile) {
    try {
      $read = Get-Content -Raw -LiteralPath $configFile | ConvertFrom-Json
      if ($null -ne $read.PSObject.Properties['port']) { $port = [int]$read.PSObject.Properties['port'].Value }
    } catch { $port = 4310 }
  }
  $found = @()
  foreach ($entry in $entries) {
    if ($null -eq $entry.PSObject.Properties['folder'] -or $null -eq $entry.PSObject.Properties['port']) { continue }
    if ((Get-Full ([string]$entry.folder)) -eq $Main) { $port = [int]$entry.port }
  }
  $found += @{ dir = $Main; port = $port }
  foreach ($entry in $entries) {
    if ($null -eq $entry.PSObject.Properties['folder'] -or $null -eq $entry.PSObject.Properties['port']) { continue }
    $dir = Get-Full ([string]$entry.folder)
    if ($dir -eq $Main -or -not (Test-Path -LiteralPath $dir)) { continue }
    $url = Invoke-Git $dir @('remote', 'get-url', $TrialRemote)
    if ($url.code -eq 0 -and $url.out -ne '' -and (Get-Full $url.out.Replace('/', '\')) -eq $Main) { $found += @{ dir = $dir; port = [int]$entry.port } }
  }
  if ($found.Count -lt 2 -and -not $NoTrial) {
    Refuse "no trial copy of the main checkout was found in the PC's list of boards ($listFile): a board of that list whose remote '$TrialRemote' is the main checkout. Say the boards with -Config, or pass -NoTrial to land the main board alone"
  }
  return $found
}

# Reads the settings. Inside the run's try, so a refusal here (a list of boards nobody can read) writes its line too.
function Initialize-Settings {
  if ($Config -ne '') { $script:cfg = (Get-Content -Raw -LiteralPath $Config) | ConvertFrom-Json }
  $nodeCommand = Get-Command node -ErrorAction SilentlyContinue
  if ($null -ne $nodeCommand) { $script:node = $nodeCommand.Source }
  if ($null -eq $script:node) { Refuse 'node is not on the PATH' }
  # The main checkout first: the default tempRoot sits beside it (Get-HeavyRoot).
  $configuredMain = [string](Get-Setting 'main' '')
  if ($configuredMain -ne '') { $script:mainDir = Get-Full $configuredMain } else { $script:mainDir = Get-MainCheckout }
  $script:tempRoot = Get-Full (Get-Setting 'tempRoot' (Get-HeavyRoot $script:mainDir))
  # The helpers are copied aside: this run fast-forwards the checkout they came from.
  $script:work = Join-Path $script:tempRoot ('land-run-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
  New-Item -ItemType Directory -Force -Path (Join-Path $script:work 'tools'), (Join-Path $script:work 'src'), (Join-Path $script:work 'src\work') | Out-Null
  Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'landing.mjs') -Destination (Join-Path $script:work 'tools\landing.mjs')
  Copy-Item -LiteralPath (Join-Path $PSScriptRoot '..\src\landing.mjs') -Destination (Join-Path $script:work 'src\landing.mjs')
  # One check: what landing.mjs reads a stop and the daily run with (src/runStop.mjs, src/goliveDaily.mjs, and what those two load: goliveFiles, testEvents and, B1670, branchKey).
  Copy-Item -LiteralPath (Join-Path $PSScriptRoot '..\src\runStop.mjs') -Destination (Join-Path $script:work 'src\runStop.mjs')
  Copy-Item -LiteralPath (Join-Path $PSScriptRoot '..\src\goliveDaily.mjs') -Destination (Join-Path $script:work 'src\goliveDaily.mjs')
  Copy-Item -LiteralPath (Join-Path $PSScriptRoot '..\src\goliveFiles.mjs') -Destination (Join-Path $script:work 'src\goliveFiles.mjs')
  Copy-Item -LiteralPath (Join-Path $PSScriptRoot '..\src\testEvents.mjs') -Destination (Join-Path $script:work 'src\testEvents.mjs')
  # B1670: goliveDaily.mjs matches a Branch with the shared key.
  Copy-Item -LiteralPath (Join-Path $PSScriptRoot '..\src\branchKey.mjs') -Destination (Join-Path $script:work 'src\branchKey.mjs')
  # B1833: branchKey asks the one no-branch rule; that file imports nothing.
  Copy-Item -LiteralPath (Join-Path $PSScriptRoot '..\src\work\noBranch.mjs') -Destination (Join-Path $script:work 'src\work\noBranch.mjs')
  # A test that also fails on main: the decision, and the list of guard tests it asks for.
  Copy-Item -LiteralPath (Join-Path $PSScriptRoot '..\src\compareWithMain.mjs') -Destination (Join-Path $script:work 'src\compareWithMain.mjs')
  Copy-Item -LiteralPath (Join-Path $PSScriptRoot '..\src\guardFiles.mjs') -Destination (Join-Path $script:work 'src\guardFiles.mjs')
  # F95: landing.mjs reads the test queue's sleep threshold from it (awake-gap); it imports node's own modules only.
  Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'one-at-a-time.mjs') -Destination (Join-Path $script:work 'tools\one-at-a-time.mjs')
  # B1791: landing.mjs reads the PC's level with src/cpu.mjs (gate-limit), which loads the four after it; beyond them node's own modules.
  Copy-Item -LiteralPath (Join-Path $PSScriptRoot '..\src\cpu.mjs') -Destination (Join-Path $script:work 'src\cpu.mjs')
  Copy-Item -LiteralPath (Join-Path $PSScriptRoot '..\src\spawnThread.mjs') -Destination (Join-Path $script:work 'src\spawnThread.mjs')
  Copy-Item -LiteralPath (Join-Path $PSScriptRoot '..\src\psText.mjs') -Destination (Join-Path $script:work 'src\psText.mjs')
  Copy-Item -LiteralPath (Join-Path $PSScriptRoot '..\src\write.mjs') -Destination (Join-Path $script:work 'src\write.mjs')
  Copy-Item -LiteralPath (Join-Path $PSScriptRoot '..\src\callTrace.mjs') -Destination (Join-Path $script:work 'src\callTrace.mjs')
  # B1689: landing.mjs asks the one started-directly rule (src/startedDirectly.mjs, node's own modules only); without this copy the
  # copied landing.mjs would not load, and every go-live after this one would be refused at its lock.
  Copy-Item -LiteralPath (Join-Path $PSScriptRoot '..\src\startedDirectly.mjs') -Destination (Join-Path $script:work 'src\startedDirectly.mjs')
  $script:remote = [string](Get-Setting 'remote' 'origin')
  $script:trialRemote = [string](Get-Setting 'trialRemote' 'local')
  $script:dataDir = Get-Full (Get-Setting 'dataDir' (Join-Path $script:mainDir 'data'))
  $script:lockFile = Join-Path $script:dataDir 'landing.lock'
  $script:landingsLog = Join-Path $script:dataDir 'landings.jsonl'
  $script:landingsDir = Join-Path $script:dataDir 'landings'
  $script:boards = @()
  if ($null -ne $cfg -and $null -ne $cfg.PSObject.Properties['boards']) {
    foreach ($one in @($cfg.boards)) { $script:boards += @{ dir = (Get-Full $one.dir); port = [int]$one.port } }
  } else {
    $script:boards = @(Get-DefaultBoards $script:mainDir $script:trialRemote)
  }
  $script:gateBoardCommand = [string](Get-Setting 'gateBoard' 'npm test -- --gate')
  $script:gateModCommand = [string](Get-Setting 'gateMod' '')
  $script:gateFileCommand = [string](Get-Setting 'gateFile' 'node tools/one-at-a-time.mjs rerun -- node tools/test.mjs --priority=below-normal {file}')
  $script:gateDailyCommand = [string](Get-Setting 'gateDaily' $script:gateDailyCommand)
  $script:claudeExeSetting = [string](Get-Setting 'claudeExe' '')
  $script:nodeModules = Get-Full (Get-Setting 'nodeModules' (Join-Path $script:mainDir 'node_modules'))
  $script:nodeModulesMarker = [string](Get-Setting 'nodeModulesMarker' 'happy-dom')
  $script:comeBackSeconds = [int](Get-Setting 'comeBackSeconds' 90)
  $script:pollMs = [int](Get-Setting 'pollMs' 2000)
  # F171, for the tests only: the come-back deadline passes between the poll's guard and its full state read (a PC under load).
  $script:stateReadLate = [bool](Get-Setting 'stateReadLate' $false)
  $script:gateMinutes = [double](Get-Setting 'gateMinutes' $script:gateMinutes)
  $script:rerunMinutes = [double](Get-Setting 'rerunMinutes' $script:rerunMinutes)
  $script:dailyMinutes = [double](Get-Setting 'dailyMinutes' $script:dailyMinutes)
  $script:modMinutes = [double](Get-Setting 'modMinutes' $script:modMinutes)
  $script:lowFactor = Get-Setting 'lowFactor' $script:lowFactor
  Set-LowFactorStart
  $script:gateQueueMinutes = [double](Get-Setting 'gateQueueMinutes' $script:gateQueueMinutes)
  $script:gateGuardsCommand = [string](Get-Setting 'gateGuards' 'node tools/test.mjs --guards')
  $script:guardSeconds = [int](Get-Setting 'guardSeconds' 180)
  $script:pushTimeoutSeconds = [int](Get-Setting 'pushTimeoutSeconds' 300)
  $script:lockStaleMinutes = [int](Get-Setting 'lockStaleMinutes' 15)
  $script:lockBeatSeconds = [double](Get-Setting 'lockBeatSeconds' 60)
  $script:processesFile = [string](Get-Setting 'processesFile' '')
  $script:connectionsFile = [string](Get-Setting 'connectionsFile' '')
  # For the tests: where a fault is made on purpose ('ff', 'push', 'rollback', comma-separated), and what is only printed.
  $script:failAfter = [string](Get-Setting 'failAfter' '')
  if ([bool](Get-Setting 'printBoards' $false)) {
    Say ('boards: ' + (ConvertTo-Json -InputObject @($script:boards | ForEach-Object { [pscustomobject]@{ dir = $_.dir; port = $_.port } }) -Compress))
    $script:printOnly = $true
  }
}

# ---- the helpers (src/landing.mjs through tools/landing.mjs) -----------------------------------------------------------
function Write-Utf8([string]$Path, [string]$Text) { [System.IO.File]::WriteAllText($Path, $Text, (New-Object System.Text.UTF8Encoding $false)) }

function Invoke-Landing([string[]]$LandingArgs) {
  $run = Invoke-Native $node (@((Join-Path $script:work 'tools\landing.mjs')) + $LandingArgs) '' 120
  $json = $null
  if ($run.out -ne '') { try { $json = $run.out | ConvertFrom-Json } catch { $json = $null } }
  return @{ code = $run.code; json = $json; err = $run.err; out = $run.out }
}

function Write-BoardsLine {
  $parts = @($boards | ForEach-Object { if ($_.dir -eq $mainDir) { "the main board on $($_.port) ($($_.dir))" } else { "the trial board on $($_.port) ($($_.dir))" } })
  Say "boards: $($parts -join ', ')"
}

# ---- boards -----------------------------------------------------------------------------------------------------------
# B1771: the files a board could not read at its start, each `{ file, code, since }`, as "file, code" lines ($null when the board does not say).
# The comma keeps a list of one file a list: a function's output of one item is unrolled to the item, and `.Count` of a string throws under StrictMode.
function Get-UnreadList($Unread) {
  if ($null -eq $Unread) { return , @() }
  return , @(@($Unread) | ForEach-Object { "$($_.file), $($_.code)" })
}

# B1771: the one parser of a board's version answer, the light read's and the state's: `$Version` is `{ commit, since, canRestart }`, `$Unread`
# the files it could not read, `$HasUnread` whether the answer says so ($null `unread` from a board that does not, one before B1721).
function ConvertTo-BoardVersion([string]$Token, $Version, $Unread, [bool]$HasUnread, [string]$Via) {
  $canRestart = $null
  $said = $Version.PSObject.Properties['canRestart']
  if ($null -ne $said) { $canRestart = $said.Value }
  $list = $null
  if ($HasUnread) { $list = Get-UnreadList $Unread }
  return @{ token = $Token; commit = [string]$Version.commit; since = $Version.since; canRestart = $canRestart; unread = $list; via = $Via }
}

# B1771: the come-back check read the page and the WHOLE /api/state with 10 s. A fresh main board under load serves calls but can't build
# its first state that fast, so no poll answered within the come-back time and a board that was fine was rolled back (2026-11-14, 11-20,
# 12-05: three of ~240 landings). The board's commit, since, canRestart and unread are what the process knows of itself: GET /api/version
# reads them with no state build. `via` says which read answered: 'version', or 'state' for an older board without that route (a 404;
# before the restart the boards run the old code, and a rollback may restart older code), read as before. One reader for every caller.
function Get-BoardVersion([int]$Port) {
  try {
    $page = (Invoke-WebRequest -UseBasicParsing "http://127.0.0.1:$Port/" -TimeoutSec 5).Content
    $token = [regex]::Match($page, 'name="board-token" content="([^"]+)"').Groups[1].Value
    $headers = @{ 'X-Board-Token' = $token }
    $light = $null
    try {
      $light = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/version" -Headers $headers -TimeoutSec 10
    } catch {
      $status = $null
      if ($null -ne $_.Exception.Response) { $status = [int]$_.Exception.Response.StatusCode }
      if ($status -ne 404) { return $null }
    }
    if ($null -ne $light) { return ConvertTo-BoardVersion $token $light.version $light.unread ($null -ne $light.PSObject.Properties['unread']) 'version' }
    $state = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/state" -Headers $headers -TimeoutSec 10
    # B1721: the files the board could not read at its start (`board.unread`, each `{ file, code, since }`): a board that can't read its
    # messages sends and writes nothing, so it is no board that came back.
    $hasUnread = ($null -ne $state.board -and $null -ne $state.board.PSObject.Properties['unread'])
    $unread = $null
    if ($hasUnread) { $unread = $state.board.unread }
    return ConvertTo-BoardVersion $token $state.version $unread $hasUnread 'state'
  } catch { return $null }
}

# B1771: the whole state, once, for a board whose commit the light read proved: a board that answers its version but never builds its state
# is no board that came back. A per-call limit long enough for a slow first build ($stateReadSeconds); a read that starts before the come-back
# deadline runs its own limit, at least 10 s as a poll did before (a read at 88 s ends at 98 s at the latest), and none starts after it.
# Gives back the state, or $null when it did not answer in time. F171: $Left is the time the caller's guard read, its one clock read per
# poll: a second clock read here could fall past the deadline under load and turn the real reason into "built no state".
$stateReadSeconds = 60
function Read-BoardState([int]$Port, [string]$Token, [int]$Left) {
  try {
    return Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/state" -Headers @{ 'X-Board-Token' = $Token } -TimeoutSec ([math]::Min($stateReadSeconds, [math]::Max(10, $Left)))
  } catch { return $null }
}

# Short or full, compared by prefix; a commit of fewer than 7 characters is no answer.
function Test-Commit([string]$Reported, [string]$Full) {
  if ([string]::IsNullOrEmpty($Reported) -or [string]::IsNullOrEmpty($Full) -or $Reported.Length -lt 7) { return $false }
  return ($Full.StartsWith($Reported) -or $Reported.StartsWith($Full))
}

# B1721: a board counts as back only once it runs the commit AND has read its messages (`unread` empty): one that can't read them sends
# and writes nothing, so a go-live on it is no good one, and its rollback is waited for the same way. Within the same come-back time.
# $script:unreadWhy says why the last wait failed on the read, for the line that names the board ($null when it was the commit).
$script:unreadWhy = $null
$script:stateWhy = $false
function Wait-BoardCommit($Board, [string]$Want) {
  $deadline = (Get-Date).AddSeconds($comeBackSeconds)
  $script:unreadWhy = $null
  $script:stateWhy = $false
  $oldSaid = $false
  while ($true) {
    $version = Get-BoardVersion $Board.port
    if ($null -ne $version -and (Test-Commit $version.commit $Want)) {
      if ($version.via -eq 'state' -and -not $oldSaid) {
        $oldSaid = $true
        Say "note: the board on $($Board.port) has no light version read (an older board): its commit is read from /api/state as before"
      }
      # Each poll that reads the commit sets its own reason: a later clean read clears an earlier one (a poll past the deadline keeps the last).
      if ($null -ne $version.unread -and $version.unread.Count -gt 0) {
        $script:stateWhy = $false
        $script:unreadWhy = "it can't read its messages ($($version.unread -join '; '))"
      } elseif ($version.via -ne 'version') {
        $script:unreadWhy = $null
        $script:stateWhy = $false
        return $version
      } elseif (($left = [int][math]::Floor(($deadline - (Get-Date)).TotalSeconds)) -ge 1) {
        $script:unreadWhy = $null
        $script:stateWhy = $false
        if ($script:stateReadLate) { $deadline = (Get-Date).AddSeconds(-1) }
        # The commit is proven by the light read; one full state read proves the board works (B1771), and its own `board.unread` counts too.
        $state = Read-BoardState $Board.port $version.token $left
        if ($null -eq $state -or -not (Test-Commit ([string]$state.version.commit) $Want)) {
          $script:stateWhy = $true
        } else {
          $said = $null
          if ($null -ne $state.board -and $null -ne $state.board.PSObject.Properties['unread']) { $said = Get-UnreadList $state.board.unread }
          if ($null -ne $said -and $said.Count -gt 0) { $script:unreadWhy = "it can't read its messages ($($said -join '; '))" } else { return $version }
        }
      }
    }
    if ((Get-Date) -ge $deadline) { return $null }
    Start-Sleep -Milliseconds $pollMs
  }
}

# B1721: the line for a board that did not come back: with the commit, or, when it came with it, why it still was no good one.
function Get-NotBackWhy($Board, [string]$Want) {
  if ($null -ne $script:unreadWhy) { return "$($Board.port) came back with $(Short $Want) but $($script:unreadWhy) within $comeBackSeconds s" }
  if ($script:stateWhy) { return "$($Board.port) came back with $(Short $Want) but built no state within $comeBackSeconds s" }
  return "$($Board.port) did not come back with $(Short $Want) within $comeBackSeconds s"
}

# The commit a board's own folder is on: what its restart must show.
function Get-FolderHead($Board) {
  $run = Invoke-Git $Board.dir @('rev-parse', 'HEAD')
  if ($run.code -ne 0) { return $null }
  return $run.out
}

# The main checkout's node_modules must hold its marker package (happy-dom: the page tests need it) at the start of every landing,
# after the sweep of a cut landing and again after the gate's junction is removed. On 2026-11-07 10:04 it was emptied right at the end
# of a landing and nothing said so: the next gates would have failed with 48 "Cannot find package 'happy-dom'" and no reason.
# Gives back $null when it is whole, else the refusal in one line.
function Get-NodeModulesWhy([string]$When) {
  if (Test-Path -LiteralPath (Join-Path $nodeModules $nodeModulesMarker)) { return $null }
  return "$nodeModules has no $nodeModulesMarker $When (it was emptied): run npm ci in $mainDir, then land again"
}

# The trial copies first (a canary: a restart that does not take shows there before the live board is touched), then the main board.
function Get-RestartOrder { return @(@($boards | Where-Object { $_.dir -ne $mainDir }) + @($boards | Where-Object { $_.dir -eq $mainDir })) }

# Warm: the board is asked to restart itself (its keeper starts the new code with the same page token). Gives back $null when
# the board answers with its folder's head within the time, else why not.
function Restart-BoardWarm($Board, [string]$Want) {
  $was = Get-BoardVersion $Board.port
  if ($null -eq $was) {
    # Right after the fast-forward a board may be between the stop and the start of its own self-update (2026-11-05 22:03: 4310
    # was found "not answering" and started while it was coming back by itself). It gets the come-back time to answer first.
    Say "note: the board on $($Board.port) does not answer: waiting up to $comeBackSeconds s for it to come back by itself"
    $deadline = (Get-Date).AddSeconds($comeBackSeconds)
    while ($null -eq $was -and (Get-Date) -lt $deadline) {
      Start-Sleep -Milliseconds $pollMs
      $was = Get-BoardVersion $Board.port
    }
  }
  if ($null -eq $was) {
    # The lead's rule: a board is started with start-board.mjs, never with a bare `node server.mjs`.
    Say "note: the board on $($Board.port) still does not answer: starting it with node start-board.mjs"
    # F10 round 4: start-board.mjs may take 15 s (the page probe) + 2 x 20 s (the listing, twice) + 30 s (the WMI start) + 30 s (its late
    # look after a WMI timeout) + 20 s (the wait for the page): about 135 s at worst, so its bound is 150 s, not 90.
    $started = Invoke-Native $node @('start-board.mjs', '--quiet') $Board.dir 150
    if ($started.code -ne 0) { return "$($Board.port) did not start: $(Git-Line $started)" }
  } elseif (Test-Commit $was.commit $Want) {
    Say "note: the board on $($Board.port) runs $(Short $Want) already (it restarted itself)"
  } else {
    try {
      Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:$($Board.port)/api/restart" -Headers @{ 'X-Board-Token' = $was.token; 'Origin' = "http://127.0.0.1:$($Board.port)" } -ContentType 'application/json' -Body '{}' -TimeoutSec 15 | Out-Null
    } catch {
      $said = $_.Exception.Message
      if ($null -ne $_.ErrorDetails -and $_.ErrorDetails.Message) { $said = $_.ErrorDetails.Message }
      # A board that was started without its keeper cannot restart itself, and will not tomorrow either.
      if ($said -match 'without its keeper') { return "$($Board.port) did not come back with $(Short $Want): restart refused ($said); a board without its keeper needs -Cold" }
      Say "note: the restart of the board on $($Board.port) was refused ($said): waiting for it to come back anyway"
    }
  }
  if ($null -eq (Wait-BoardCommit $Board $Want)) { return (Get-NotBackWhy $Board $Want) }
  return $null
}

# Cold: the new keeper first (the landed holdPort retries the bind), then the old keeper BEFORE its child (a keeper starts a crashed
# child again). start-board.mjs --anew starts the new keeper although the old board still answers (F10: through WMI, outside any job).
function Restart-BoardCold($Board, [object[]]$Old) {
  $logDir = Join-Path $Board.dir 'data'
  if (-not (Test-Path -LiteralPath $logDir)) { New-Item -ItemType Directory -Path $logDir | Out-Null }
  # F10 (2026-11-14): through start-board.mjs --anew: the keeper is made by WMI, outside this process's job (an app update ends every
  # process in the Claude app's job, and a landing run from a chat sits in it), quiet, and never as a bare `node server.mjs`.
  $anew = Invoke-Native $node @('start-board.mjs', '--anew', '--quiet') $Board.dir 150
  if ($anew.code -ne 0) { Say "note: start-board.mjs --anew on $($Board.port) ended with $($anew.code): $(Git-Line $anew)" }
  Start-Sleep -Milliseconds 1500
  $mine = @($Old | Where-Object { $_.port -eq $Board.port })
  foreach ($one in @($mine | Where-Object { $_.role -eq 'keeper' })) { Stop-Process -Id $one.pid -Force -ErrorAction SilentlyContinue }
  Start-Sleep -Milliseconds 300
  foreach ($one in @($mine | Where-Object { $_.role -eq 'child' })) { Stop-Process -Id $one.pid -Force -ErrorAction SilentlyContinue }
}

# ---- git, the debugger check, the trial copy --------------------------------------------------------------------------
function Test-Clean([string]$Dir, [string]$What) {
  $status = Invoke-Git $Dir @('status', '--short')
  if ($status.code -ne 0) { Refuse "$What is not a git checkout: $(Git-Line $status)" }
  $dirty = @($status.out -split "`n" | Where-Object { $_.Trim() -ne '' -and $_ -notmatch '^\?\? \.claude/' })
  if ($dirty.Count -gt 0) { Refuse "$What is not clean: $((($dirty | Select-Object -First 3) -join '; ').Trim())" }
}

function Get-TrialBoards { return @($boards | Where-Object { $_.dir -ne $mainDir }) }

# The trial copies must be able to fast-forward, checked before anything changes (the push cannot be taken back).
function Test-Trials([string]$Head) {
  foreach ($trial in Get-TrialBoards) {
    $dir = $trial.dir
    $branch = Invoke-Git $dir @('branch', '--show-current')
    if ($branch.code -ne 0) { Refuse "the trial copy $dir is not a git checkout: $(Git-Line $branch)" }
    if ($branch.out -ne 'main') { Refuse "the trial copy $dir is on '$($branch.out)', not main" }
    Test-Clean $dir "the trial copy $dir"
    $url = Invoke-Git $dir @('remote', 'get-url', $trialRemote)
    if ($url.code -ne 0) { Refuse "the trial copy $dir has no remote '$trialRemote'" }
    $there = Invoke-Git $dir @('rev-parse', 'HEAD')
    $known = Invoke-Git $mainDir @('merge-base', '--is-ancestor', $there.out, $Head)
    if ($known.code -ne 0) { Refuse "the trial copy $dir is at $(Short $there.out), which main with this branch does not contain: it cannot fast-forward" }
  }
}

function Save-Snapshot {
  $boardsFile = Join-Path $script:work 'boards.json'
  $list = @($boards | ForEach-Object { [pscustomobject]@{ dir = $_.dir; port = $_.port } })
  Write-Utf8 $boardsFile (ConvertTo-Json -InputObject $list -Compress)
  $processes = $processesFile
  $connections = $connectionsFile
  if ($processes -eq '') {
    $processes = Join-Path $script:work 'processes.json'
    $rows = @(Get-CimInstance Win32_Process | ForEach-Object { [pscustomobject]@{ pid = [int]$_.ProcessId; ppid = [int]$_.ParentProcessId; name = [string]$_.Name; commandLine = [string]$_.CommandLine } })
    Write-Utf8 $processes (ConvertTo-Json -InputObject $rows -Compress -Depth 3)
  }
  if ($connections -eq '') {
    $connections = Join-Path $script:work 'connections.json'
    $rows = @(Get-NetTCPConnection -ErrorAction Stop | Where-Object { "$($_.State)" -eq 'Listen' -or "$($_.State)" -eq 'Established' } | ForEach-Object {
      [pscustomobject]@{ state = "$($_.State)"; localAddress = [string]$_.LocalAddress; localPort = [int]$_.LocalPort; remoteAddress = [string]$_.RemoteAddress; remotePort = [int]$_.RemotePort; pid = [int]$_.OwningProcess }
    })
    Write-Utf8 $connections (ConvertTo-Json -InputObject $rows -Compress -Depth 3)
  }
  return @('--boards', $boardsFile, '--processes', $processes, '--connections', $connections)
}

# What src/landing.mjs makes of the PC's processes and connections: the boards' processes, a debugger's verdict.
function Get-Inspection {
  try {
    $arguments = @('inspect') + (Save-Snapshot)
  } catch { Refuse "the check for a debugger could not run: $($_.Exception.Message)" }
  $run = Invoke-Landing $arguments
  if ($null -eq $run.json) { Refuse "the check for a debugger gave no answer: $($run.err) $($run.out)" }
  return $run.json
}

# Refuses while a debugger is attached to a board's keeper or child (a held process makes the restart hang), notes a listening
# inspector nobody is connected to. Keeps the board processes it found (the cold restart stops them).
function Test-Debugger {
  $inspection = Get-Inspection
  foreach ($note in @($inspection.notes)) { Say "note: $note" }
  if ($inspection.verdict -eq 'refuse') { Refuse $inspection.refusal }
  $script:snapshot = @($inspection.processes)
}

# Warm mode asks each board to restart itself, which only a board its keeper runs can do (version.canRestart). A board that says it
# cannot is a refusal before anything changes: "needs -Cold". A board that does not answer is started by start-board.mjs; one that
# does not say is left to the restart route's own answer.
function Test-CanRestart {
  if ($Cold) { return }
  foreach ($board in $boards) {
    $version = Get-BoardVersion $board.port
    if ($null -eq $version) { continue }
    if ($null -ne $version.canRestart -and $version.canRestart -eq $false) {
      Refuse "the board on $($board.port) was started without its keeper and cannot restart itself: it needs -Cold"
    }
  }
}

# B1721: a board that already can't read its messages (`board.unread`) would never count as back: refused before anything changes,
# never landed and rolled back. One that does not answer or does not say is left to the restart's own wait. Round 3 (chat 1's check):
# a hold of a second or two is no reason: a board is read again for up to 10 s before the refusal. Once it said it can't read, only an
# answer that names none passes: one that gives no answer then is no proof that it can (chat 1's last check).
function Test-CanRead {
  foreach ($board in $boards) {
    $deadline = (Get-Date).AddSeconds(10)
    $unread = $null
    while ($true) {
      $version = Get-BoardVersion $board.port
      if ($null -ne $version -and ($null -eq $version.unread -or $version.unread.Count -eq 0)) { break }
      if ($null -ne $version) { $unread = $version.unread }
      elseif ($null -eq $unread) { break }
      if ((Get-Date) -ge $deadline) { Refuse "the board on $($board.port) can't read its messages ($($unread -join '; ')): it would not come back as good; land once it can" }
      Start-Sleep -Milliseconds $pollMs
    }
  }
}

# The preconditions that hold before the gate and again under the lock (`$AfterGate`: the words for what moved meanwhile).
function Test-Ready([bool]$AfterGate) {
  $current = Invoke-Git $mainDir @('branch', '--show-current')
  if ($current.code -ne 0) { Refuse "the main checkout $mainDir is not a git checkout: $(Git-Line $current)" }
  if ($current.out -ne 'main') { Refuse "the main checkout is on '$($current.out)', not main" }
  Test-Clean $mainDir 'the main checkout'
  if ($null -ne $script:wantHead) {
    # -Head: the commit that lands, in both calls; the local branch is not read (a builder's folder may move it meanwhile).
    if ($script:wantHead -notmatch '^[0-9a-f]{40}$') { Refuse "-Head must be the full commit hash (40 hex characters) of a commit in the main checkout: got '$Head'" }
    $known = Invoke-Git $mainDir @('rev-parse', '--verify', '--quiet', "$($script:wantHead)^{commit}")
    if ($known.code -ne 0 -or $known.out -ne $script:wantHead) { Refuse "-Head $(Short $script:wantHead) is not a commit in the main checkout: fetch $Branch first" }
    $script:headFull = $script:wantHead
  } else {
    $head = Invoke-Git $mainDir @('rev-parse', '--verify', '--quiet', "refs/heads/$Branch^{commit}")
    if ($head.code -ne 0) { Refuse "there is no branch $Branch in the main checkout" }
    if ($AfterGate -and $head.out -ne $script:headFull) { Refuse "$Branch moved during the gate (from $(Short $script:headFull) to $(Short $head.out)): land again" }
    $script:headFull = $head.out
  }
  $before = Invoke-Git $mainDir @('rev-parse', '--verify', 'refs/heads/main')
  $script:beforeFull = $before.out
  $contains = Invoke-Git $mainDir @('merge-base', '--is-ancestor', 'refs/heads/main', $script:headFull)
  if ($contains.code -eq 1) {
    if ($AfterGate) { Refuse 'main moved during the gate: merge and land again' 'own-merge' }
    Refuse "merge main into $Branch first" 'own-merge'
  }
  if ($contains.code -ne 0) { Refuse "main could not be compared with ${Branch}: $(Git-Line $contains)" }
  if ($script:headFull -eq $script:beforeFull) { Refuse "nothing to land: $Branch is at main's head ($(Short $script:headFull)) already" }
  Test-Trials $script:headFull
}

# The lock's heartbeat: a new time at each phase, so a landing that is alive never looks stale. `$MustHold`: before main moves, a lock
# that another landing took over is a refusal; after, it is only said.
function Update-LockBeat([bool]$MustHold = $false, [string]$Phase = '') {
  if ($null -eq $script:lockToken) { return }
  $beatArgs = @('lock-refresh', '--file', $lockFile, '--pid', "$($script:lockToken.pid)", '--at', "$($script:lockToken.at)")
  # F39, review 7: 'land' once main is about to move: the board watcher and the closers count only that phase.
  if ($Phase -ne '') { $beatArgs += @('--phase', $Phase) }
  $beat = Invoke-Landing $beatArgs
  if ($null -ne $beat.json -and $beat.json.ok) {
    $script:lockToken = @{ pid = $script:lockToken.pid; at = $beat.json.at }
    return
  }
  $why = 'the heartbeat of the landing lock could not be written'
  if ($null -ne $beat.json -and $null -ne $beat.json.PSObject.Properties['why']) { $why = $beat.json.why }
  if ($MustHold) { Refuse "the landing lock is not ours any more: $why" }
  Say "note: $why"
}

# ---- what a cut landing left -------------------------------------------------------------------------------------------
# A foreground call of a chat dies after two to ten minutes and the gate takes about ten: nothing runs after that, so a gate
# worktree stays with its junction to node_modules. The junction goes first, with rmdir (never a recursive delete through it),
# then git removes the worktree without force, then prune. A gate worktree whose owner (the file beside it, with the process id of
# its landing) still runs belongs to a landing in progress and is left.
# S12: while tempRoot is not the system temp (the .heavy folder), the system temp is swept too, the same way: a gate cut before the
# switch left its worktree there.
function Remove-LeftoverGates {
  $found = @{}
  $roots = @($tempRoot)
  if ("$env:TEMP" -ne '') {
    $systemTemp = Get-Full $env:TEMP
    if ($systemTemp -ne $tempRoot) { $roots += $systemTemp }
  }
  $listed = Invoke-Git $mainDir @('worktree', 'list', '--porcelain')
  if ($listed.code -eq 0) {
    foreach ($line in ($listed.out -split "`n")) {
      if ($line -notlike 'worktree *') { continue }
      $path = Get-Full ($line.Substring(9).Trim().Replace('/', '\'))
      if ((Split-Path -Leaf $path) -like 'land-gate-*' -and $roots -contains (Split-Path -Parent $path)) { $found[$path] = $true }
    }
  }
  foreach ($root in $roots) {
    foreach ($folder in @(Get-ChildItem -LiteralPath $root -Directory -Filter 'land-gate-*' -ErrorAction SilentlyContinue)) {
      if (-not $found.ContainsKey($folder.FullName)) { $found[$folder.FullName] = $false }
    }
  }
  foreach ($dir in @($found.Keys)) {
    $ownerFile = "$dir.owner"
    if (Test-Path -LiteralPath $ownerFile) {
      $owner = 0
      try { $owner = [int](Get-Content -Raw -LiteralPath $ownerFile) } catch { $owner = 0 }
      $alive = $null
      if ($owner -gt 0) { $alive = Get-Process -Id $owner -ErrorAction SilentlyContinue }
      if ($null -ne $alive -and $alive.ProcessName -match 'powershell|pwsh') {
        Say "note: the gate worktree $dir belongs to a landing that is still running (process $owner): left"
        continue
      }
    }
    # F39, review: what the cut landing's gate left running there (its test tree holds the folder and the heavy slot).
    $left = @(Stop-FolderProcesses $dir)
    if ($left.Count -gt 0) { Say "note: ended $($left.Count) process(es) a cut landing's gate left in $($dir): $($left -join ', ')" }
    $junction = Join-Path $dir 'node_modules'
    $item = Get-Item -LiteralPath $junction -Force -ErrorAction SilentlyContinue
    if ($null -ne $item -and ($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint)) {
      $gone = Invoke-Native 'cmd.exe' @() '' 60 "/c rmdir `"$junction`""
      if (Test-Path -LiteralPath $junction) { Say "note: the junction $junction of a cut landing could not be removed ($($gone.err)): remove it with cmd /c rmdir, never a recursive delete"; continue }
      $missing = Get-NodeModulesWhy 'after the sweep of a cut landing'
      if ($null -ne $missing) { Refuse "$missing (the gate worktree $dir was left for a look)" }
    }
    if ($found[$dir]) {
      $removed = Invoke-Git $mainDir @('worktree', 'remove', $dir)
      if ($removed.code -ne 0) { Say "note: the gate worktree $dir of a cut landing was left ($(Git-Line $removed)): remove it by hand once you looked, never with the force flag"; continue }
    } elseif (@(Get-ChildItem -LiteralPath $dir -Force -ErrorAction SilentlyContinue).Count -eq 0) {
      Remove-Item -LiteralPath $dir -ErrorAction SilentlyContinue
    } else {
      Say "note: the folder $dir of a cut landing is no worktree and holds files: left"
      continue
    }
    Remove-Item -LiteralPath $ownerFile -ErrorAction SilentlyContinue
    Say "note: removed the gate worktree $dir that a cut landing left"
  }
  Invoke-Git $mainDir @('worktree', 'prune') | Out-Null
}

# ---- the branches (2026-11-09, the person: "i want workers to be able to clean up after them selves") -------------------
# A chat may not delete a branch on the remote itself (auto mode refuses `git push --delete`), and the board's report check (B1079: a branch merged into main and left on the remote is only a
# warning; unmerged work sends the step back) did not like a branch left behind. So the landing does it, and only for a branch every commit of which is on main: a fully merged branch holds
# nothing that is not on main already. Never main, never one that is not fully merged, and never with force. Nothing here stops a
# landing: what could not be removed is said and written in the landings line as kept, with why.

# Whether every commit of $Sha is on $Main (both refs or shas known in the main checkout). $null when so, else why not.
function Get-NotOnMainWhy([string]$Sha, [string]$Main) {
  $contains = Invoke-Git $mainDir @('merge-base', '--is-ancestor', $Sha, $Main)
  if ($contains.code -eq 0) { return $null }
  if ($contains.code -eq 1) { return 'not fully merged into main' }
  return "could not be compared with main ($(Git-Line $contains))"
}

# The remote's branches as it has them now: name -> sha. $null when the remote could not be read.
function Get-RemoteHeads {
  $ls = Invoke-Git $mainDir @('ls-remote', '--heads', $remote) 60
  if ($ls.code -ne 0) { return $null }
  $heads = @{}
  foreach ($line in ($ls.out -split "`n")) {
    $parts = $line.Trim() -split '\s+'
    if ($parts.Count -eq 2 -and $parts[1] -like 'refs/heads/*') { $heads[$parts[1].Substring(11)] = $parts[0] }
  }
  return $heads
}

# Deletes $Name on the remote (never main) once its commit there is on main's commit there; $null, or why it was kept.
function Remove-RemoteBranch([string]$Name, [hashtable]$Heads) {
  if ($Name -eq 'main') { return 'main is never removed' }
  if (-not $Heads.ContainsKey($Name)) { return 'not on the remote' }
  if (-not $Heads.ContainsKey('main')) { return "the remote has no main" }
  # A commit pushed from another clone is not here yet: fetch that branch, so it can be compared.
  foreach ($sha in @($Heads[$Name], $Heads['main'])) {
    $known = Invoke-Git $mainDir @('cat-file', '-e', "$sha^{commit}")
    if ($known.code -ne 0) { Invoke-Git $mainDir @('fetch', '-q', $remote, $Name, 'main') $pushTimeoutSeconds | Out-Null }
  }
  $why = Get-NotOnMainWhy $Heads[$Name] $Heads['main']
  if ($null -ne $why) { return $why }
  $deleted = Invoke-Git $mainDir @('push', $remote, '--delete', $Name) $pushTimeoutSeconds
  if ($deleted.code -ne 0) { return "the remote refused the delete ($(Git-Line $deleted))" }
  return $null
}

# Deletes the local branch $Name (never main) when it is fully merged and checked out nowhere; $null, or why it was kept.
function Remove-LocalBranch([string]$Name) {
  if ($Name -eq 'main') { return 'main is never removed' }
  $exists = Invoke-Git $mainDir @('rev-parse', '--verify', '--quiet', "refs/heads/$Name^{commit}")
  if ($exists.code -ne 0) { return 'no local branch' }
  $listed = Invoke-Git $mainDir @('worktree', 'list', '--porcelain')
  if ($listed.code -eq 0) {
    $where = $null
    foreach ($line in ($listed.out -split "`n")) {
      if ($line -like 'worktree *') { $where = $line.Substring(9).Trim() }
      if ($line.Trim() -eq "branch refs/heads/$Name") { return "checked out in $where (remove that worktree with tools/remove-task-folder.mjs, then the branch)" }
    }
  }
  $why = Get-NotOnMainWhy "refs/heads/$Name" 'refs/heads/main'
  if ($null -ne $why) { return $why }
  $deleted = Invoke-Git $mainDir @('branch', '-d', $Name)
  if ($deleted.code -ne 0) { return "git branch -d refused ($(Git-Line $deleted))" }
  return $null
}

# The sweep at the start: every branch data/landings.jsonl lists as landed (but main and the one landing now) that is still on the
# remote goes, when every commit of it is on the remote's main. One fetch first, so the remote's commits can be compared here.
function Invoke-BranchSweep {
  if ($null -eq $landingsLog -or -not (Test-Path -LiteralPath $landingsLog)) { return }
  $landedNames = @{}
  foreach ($line in (Get-Content -LiteralPath $landingsLog)) {
    if ($line.Trim() -eq '') { continue }
    try { $entry = $line | ConvertFrom-Json } catch { continue }
    if ($null -eq $entry.PSObject.Properties['result'] -or $entry.result -ne 'landed') { continue }
    $name = [string]$entry.branch
    if ($name -eq '' -or $name -eq 'main' -or $name -eq $Branch) { continue }
    $landedNames[$name] = $true
  }
  if ($landedNames.Count -eq 0) { return }
  $heads = Get-RemoteHeads
  if ($null -eq $heads) { Say "note: the branches landed before could not be swept: $remote could not be read"; return }
  $leftovers = @($landedNames.Keys | Where-Object { $heads.ContainsKey($_) } | Sort-Object)
  if ($leftovers.Count -eq 0) { return }
  $fetched = Invoke-Git $mainDir @('fetch', '-q', $remote) $pushTimeoutSeconds
  if ($fetched.code -ne 0) { Say "note: the branches landed before could not be swept: fetch from $remote failed ($(Git-Line $fetched))"; return }
  foreach ($name in $leftovers) {
    $why = Remove-RemoteBranch $name $heads
    if ($null -eq $why) {
      $script:branches.swept += $name
      Say "note: swept the landed branch $name from ${remote}: every commit of it is on main"
    } else {
      $script:branches.kept += "$name ($why)"
      Say "note: the landed branch $name is kept on ${remote}: $why"
    }
  }
}

# After a landing: the landed branch goes from the remote and from the main checkout, each only when fully merged (it is: main was
# fast-forwarded to its head) and the local one only when no worktree has it checked out.
function Remove-LandedBranch {
  $heads = Get-RemoteHeads
  if ($null -eq $heads) { $remoteWhy = "$remote could not be read" } else { $remoteWhy = Remove-RemoteBranch $Branch $heads }
  $localWhy = Remove-LocalBranch $Branch
  $said = @()
  if ($null -eq $remoteWhy) { $said += "removed from $remote" } else { $said += "kept on ${remote}: $remoteWhy" }
  if ($null -eq $localWhy) { $said += 'removed locally' } else { $said += "kept locally: $localWhy" }
  $script:branches.landed = [ordered]@{ remote = $(if ($null -eq $remoteWhy) { 'removed' } else { "kept: $remoteWhy" }); local = $(if ($null -eq $localWhy) { 'removed' } else { "kept: $localWhy" }) }
  Say "branch ${Branch}: $($said -join '; ')"
}

# ---- the gate ---------------------------------------------------------------------------------------------------------
# A path is the app's command-line program only under its own data folder (Claude-Data\<id>\claude-code\<version>\<hash>), never the
# desktop app's claude.exe (under WindowsApps or anywhere else), which would open a window instead of testing.
function Test-ClaudeCli([string]$Path) {
  return ($Path -match '\\claude-code\\' -and $Path -notmatch 'WindowsApps' -and (Test-Path -LiteralPath $Path))
}

function Find-ClaudeExe {
  if ($claudeExeSetting -ne '') { return $claudeExeSetting }
  # One folder per version: a running chat's is the one in use, else the newest one there.
  if ($null -ne $cfg -and $null -ne $cfg.PSObject.Properties['claudeProcesses']) { $paths = @($cfg.claudeProcesses) }
  else { $paths = @(Get-CimInstance Win32_Process | Where-Object { $_.Name -like 'claude*' -and $_.ExecutablePath } | ForEach-Object { $_.ExecutablePath }) }
  foreach ($path in $paths) { if (Test-ClaudeCli ([string]$path)) { return [string]$path } }
  $kept = @(Get-ChildItem -Path (Join-Path $env:LOCALAPPDATA 'Claude-Data\*\claude-code\*\*\claude.exe') -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending)
  foreach ($one in $kept) { if (Test-ClaudeCli $one.FullName) { return $one.FullName } }
  return $null
}

# A span of minutes in words: whole minutes as minutes, else seconds (the tests run with a short clock).
function Span-Words([double]$Minutes) {
  if ($Minutes -ge 1 -and $Minutes -eq [math]::Floor($Minutes)) { return "$([int]$Minutes) minutes" }
  return "$([int][math]::Round($Minutes * 60)) seconds"
}

# The last part of a file another process appends to (shared for writing), as text; '' when it cannot be read yet.
# F14: what a growing log got since the last look, from byte $From (moved to the end), as text; '' when nothing came or the file
# cannot be read yet. Every look scans all that is new, never a tail alone (chat 1's check: a run that writes more than a tail
# between two looks would hide its "runs now" line, and the clock would never start).
function Read-NewText([string]$File, [ref]$From) {
  try {
    $stream = [System.IO.File]::Open($File, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::ReadWrite)
    try {
      if ($stream.Length -le $From.Value) { return '' }
      $stream.Position = $From.Value
      $reader = New-Object System.IO.StreamReader($stream, [System.Text.Encoding]::UTF8)
      $text = $reader.ReadToEnd()
      # The reader's own position, not the length: bytes that came between the read and a length query would be skipped.
      $From.Value = $stream.Position
      return $text
    } finally { $stream.Dispose() }
  } catch { return '' }
}

# F39 (2026-11-21, chat 3's find): ends every process whose command line or program lies inside `$Folder` (the gate worktree): a
# test that starts a board through WMI (src/keeperStart.mjs) leaves a keeper and a child that are no children of the gate, so the
# tree kill misses them and they hold the folder. Gives back what it ended, "name (pid)" each. Never this script itself.
function Stop-FolderProcesses([string]$Folder) {
  $ended = @()
  if ([string]::IsNullOrEmpty($Folder)) { return $ended }
  $needle = $Folder.Replace('/', '\').TrimEnd('\').ToLowerInvariant()
  try {
    foreach ($one in @(Get-CimInstance Win32_Process -ErrorAction Stop)) {
      if ([int]$one.ProcessId -eq $PID) { continue }
      $line = ([string]$one.CommandLine).Replace('/', '\').ToLowerInvariant()
      $exe = ([string]$one.ExecutablePath).ToLowerInvariant()
      if ($line.Contains($needle) -or $exe.StartsWith("$needle\")) {
        Stop-Process -Id $one.ProcessId -Force -ErrorAction SilentlyContinue
        $ended += "$($one.Name) ($($one.ProcessId))"
      }
    }
  } catch { $null = $_ }
  return $ended
}

# F14: ends a gate's process with its whole tree: taskkill /T first, then every process whose parent chain leads to it (a child
# cmd or node started while taskkill walked the tree), then the root; waits for the root to be gone.
function Stop-GateTree([System.Diagnostics.Process]$Root) {
  Stop-Tree $Root.Id
  try {
    $all = @(Get-CimInstance Win32_Process -ErrorAction Stop | Select-Object ProcessId, ParentProcessId)
    $wanted = New-Object System.Collections.Generic.HashSet[int]
    [void]$wanted.Add([int]$Root.Id)
    $grew = $true
    while ($grew) {
      $grew = $false
      foreach ($one in $all) { if ($wanted.Contains([int]$one.ParentProcessId) -and $wanted.Add([int]$one.ProcessId)) { $grew = $true } }
    }
    foreach ($id in $wanted) { if ($id -ne $Root.Id) { Stop-Process -Id $id -Force -ErrorAction SilentlyContinue } }
  } catch { $null = $_ }
  Stop-Process -Id $Root.Id -Force -ErrorAction SilentlyContinue
  [void]$Root.WaitForExit(5000)
  # F39: and what the gate started outside its tree, inside its worktrees.
  foreach ($one in $script:gateCheckouts) { $null = Stop-FolderProcesses $one.path }
}

# Runs a gate command through cmd with its words appended to a file as they are (a UTF-8 summary line must not pass through the
# console's code page), within the time, without colour (a coloured summary line starts with a code); gives back the exit code.
# F14 (2026-11-14): the command runs first-class in the PC's one-at-a-time queue (HEAVY_RUN_FIRST), and the gate's clock
# ($gateMinutes) starts only once its run holds the slot (the helper's line "one-at-a-time: ... runs now" in the log), not while it
# queues ("waiting for ..." lines; a command that never queues counts from its launch, judged after a short grace); the wait for the
# slot has its own bound ($gateQueueMinutes). Past either, the whole tree is killed BEFORE the log line that names what was stopped,
# which the gate's verdict reads (src/landing.mjs gatePassed).
# P4 follow-up (B1579, 2026-11-28): $CameAt (ms since 1970) is the place in the queue a run keeps: a rerun alone gives the moment its
# gate was launched (HEAVY_RUN_CAME_AT), so whatever waited behind the gate waits behind its reruns too, in every copy of the queue
# code (the place is in the ticket's name). B1579's rerun came 30 minutes after the gate and ranked behind five runs that came
# 14:04-14:26: a full run (since removed) took the slot for its whole run while the landing held its lock.
# F89 (2026-11-28, chat 1): the repo-wide guard tests first (test/guard-files.json, the one list: tools/test.mjs --guards runs it,
# roles/worker.md names the command), in the gate's worktree, before the gate queues for the test slot. Four go-lives of that day
# (the retro tab, B1579, B1586, F74) each lost about an hour of the line on what this set finds in about 10 s. A guard file that
# fails refuses at once (own-gate), except one that failed only as a whole with every case green (its process ended badly, B1752): it runs
# once more alone first, with this command and its file; green passes with a gate-log line, a second failure refuses (src/testEvents.mjs
# wholeOnly is the one rule, asked through tools/landing.mjs guard-rerun). A run that says nothing readable (past $Seconds, a cut) is a note: the gate runs them with the
# rest. Chat 1's core review: their output goes to a file of its own next to the gate log, and the gate log gets one pointer line,
# so the gate's verdict and its priority are read from the full run alone (a guard summary hid a full run that wrote none).
function Invoke-GuardStage([string]$WorkDir, [string]$GateLog, [string]$Command, [int]$Seconds, [string]$Head) {
  if (-not (Test-Path -LiteralPath (Join-Path $WorkDir 'test\guard-files.json'))) { return }
  $guardLog = "$GateLog.guards.log"
  $events = "$GateLog.guards.events"
  $from = Get-Date
  try {
    $guards = Invoke-Native 'cmd.exe' @() $WorkDir $Seconds "/s /c `"$Command`"" $events
    $span = [int]((Get-Date) - $from).TotalSeconds
    [System.IO.File]::WriteAllText($guardLog, "$($guards.out)`r`n$($guards.err)`r`n")
    $checked = Invoke-Landing @('gate-check', '--kind', 'board', '--file', $guardLog, '--exit', "$($guards.code)")
    $failed = @()
    if ($null -ne $checked.json -and $null -ne $checked.json.PSObject.Properties['files']) { $failed = @($checked.json.files) }
    $notes = @()
    if ($null -ne $checked.json -and -not $checked.json.ok -and $failed.Count -gt 0) {
      # B1752: a guard file that failed only as a whole (its process ended badly, every case green) runs once more alone, right after. Which
      # files may is decided once, by `landing.mjs guard-rerun` (src/testEvents.mjs wholeOnly); a failing case anywhere refuses at once.
      $again = @()
      if (Test-Path -LiteralPath $events) {
        $kept = Invoke-Landing @('guard-rerun', '--file', $guardLog, '--events', $events, '--exit', "$($guards.code)")
        if ($null -ne $kept.json -and $null -ne $kept.json.PSObject.Properties['files']) { $again = @($kept.json.files) }
      }
      $red = @()
      foreach ($one in $again) {
        $file = [string]$one.file
        $rerun = Invoke-Native 'cmd.exe' @() $WorkDir $Seconds "/s /c `"$Command `"$file`"`""
        $said = "$($rerun.out)`r`n$($rerun.err)`r`n"
        [System.IO.File]::AppendAllText($guardLog, "`r`n=== $file again alone (code $($rerun.code)) ===`r`n$said")
        $own = [System.IO.Path]::GetTempFileName()
        try {
          [System.IO.File]::WriteAllText($own, $said)
          $second = Invoke-Landing @('gate-check', '--kind', 'board', '--file', $own, '--exit', "$($rerun.code)")
        } finally { Remove-Item -LiteralPath $own -ErrorAction SilentlyContinue }
        if ($null -ne $second.json -and $second.json.ok) {
          $notes += "guards: $file failed as a whole in the first run ($($one.why)), ran again alone and passed (their output: $guardLog)"
        } elseif ($null -ne $second.json -and $null -ne $second.json.PSObject.Properties['files'] -and @($second.json.files).Count -gt 0) {
          $red += $file
          $notes += "guards: $file failed as a whole in the first run ($($one.why)), ran again alone and failed again (their output: $guardLog)"
        } else {
          $notes += "guards: $file failed as a whole in the first run ($($one.why)), ran again alone and gave no verdict (their output: $guardLog): the gate runs it with the rest"
        }
      }
      if ($again.Count -eq 0 -or $red.Count -gt 0) {
        if ($again.Count -eq 0) { $red = $failed }
        foreach ($note in $notes) { [System.IO.File]::AppendAllText($GateLog, "$note`r`n") }
        [System.IO.File]::AppendAllText($GateLog, "guards: $($red.Count) file(s) red in $span s: $($red -join ', ') (their output: $guardLog)`r`n")
        Refuse "the guard tests failed on $Head in $span s, before the test slot: $($red -join ', ') (run $Command; their output: $guardLog)" 'own-gate'
      }
      foreach ($note in $notes) { [System.IO.File]::AppendAllText($GateLog, "$note`r`n") }
      if ($notes -match 'gave no verdict') { Say "note: the guard tests gave no verdict for a file that ran again alone: the gate runs it with the rest" }
      return
    }
    if ($null -ne $checked.json -and $checked.json.ok) {
      [System.IO.File]::AppendAllText($GateLog, "guards: green in $span s (their output: $guardLog)`r`n")
      return
    }
    # F117: the verdict's own reason (a run of 0 tests has a summary, and names no file), then the first line of the command's errors.
    $why = if ($null -ne $checked.json) { [string]$checked.json.why } else { 'no summary' }
    if ($guards.err -ne '') { $why = "$why; its errors begin with: $((($guards.err -split "`n")[0]).Trim())" }
    [System.IO.File]::AppendAllText($GateLog, "guards: no verdict in $span s: $why (their output: $guardLog)`r`n")
    Say "note: the guard tests gave no verdict in $span s ($why): the gate runs them with the rest"
  } finally {
    foreach ($left in $events, "$events.quiet") { Remove-Item -LiteralPath $left -ErrorAction SilentlyContinue }
  }
}
# Chat 1's follow-up (the hand-off gap, 2026-11-28): between the end of the gate's run and its rerun's ticket (0.4-4 s) a waiting
# run took the free slot about one rerun in ten (13:28:05 a game check; 15:39:07 b1568-after3, 7.5 minutes). -HoldPlace starts,
# at the gate's "runs now", a first-class ticket at the gate's launch + 1 ms (tools/one-at-a-time.mjs --hold-place): right behind
# the reruns, before everything the gate was before. It watches this script and lets go when Stop-HandOffPlace writes its stop file:
# after the mod check (one check: that one goes through the queue at the gate's place too), and in the gate's finally.
$script:handOff = $null
$script:handOffStop = $null
function Start-HandOffPlace([long]$At, [string]$WorkDir) {
  if ($null -ne $script:handOff -or $At -le 1) { return }
  $script:handOffStop = "$($script:gateLog).handoff-stop"
  Remove-Item -LiteralPath $script:handOffStop -ErrorAction SilentlyContinue
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $script:node
  # Chat 1's review (the net): it also lets go once the landing lock no longer names this script, and at its cap: the limits of the
  # main run, the reruns, the daily run and the mod check together (one check: it stands until the last of them ends), and time to spare.
  # B1791: the main run's, the reruns' and the mod check's as Low makes them, always: a switch to Low after this start lengthens them, never the cap.
  $capMs = [long](((($gateMinutes + $rerunMinutes + $modMinutes) * $script:lowFactorOf) + $dailyMinutes + $handOffSpareMinutes) * 60000)
  $psi.Arguments = "tools/one-at-a-time.mjs --hold-place $At --watch $PID --until `"$($script:handOffStop)`" --lock `"$lockFile`" --max-ms $capMs"
  $psi.WorkingDirectory = $WorkDir
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  try { $script:handOff = [System.Diagnostics.Process]::Start($psi) } catch {
    $script:handOff = $null
    [System.IO.File]::AppendAllText($script:gateLog, "`r`nnote: the landing's place in the queue could not be held: $($_.Exception.Message)`r`n")
  }
}
function Stop-HandOffPlace {
  if ($null -eq $script:handOff) { return }
  try { [System.IO.File]::WriteAllText($script:handOffStop, 'stop') } catch { $null = $_ }
  if (-not $script:handOff.WaitForExit(5000)) { Stop-Tree $script:handOff.Id }
  Remove-Item -LiteralPath $script:handOffStop -ErrorAction SilentlyContinue
  $script:handOff = $null
}
# F95 (chat 1's review): the holder's cap counts the time asleep (holdPlace in tools/one-at-a-time.mjs reads the wall clock), so a
# gate that now survives a long sleep would lose its place at the wake, and its reruns their cover. Once a sleep was left out, a
# holder that has ended is started again at the same place, at most once for each stretch left out (one that ends for another
# reason is not started over and over). It may end a moment after the look that saw the sleep, so every later look asks again,
# and so does the start of each rerun. Goes once holdPlace itself leaves sleep out (after Away part 3).
$script:sleptCount = 0
$script:handOffAgain = 0
function Restore-HandOffPlace([string]$WorkDir) {
  if ($null -eq $script:handOff -or $script:handOffAgain -ge $script:sleptCount -or -not $script:handOff.HasExited) { return }
  $script:handOffAgain += 1
  $script:handOff = $null
  Start-HandOffPlace ($script:gateCameAt + 1) $WorkDir
}
# F95 (2026-11-30): both bounds count only the time the PC is awake (three go-lives of 11-23 to 11-29 were stopped within 10 s of a
# wake). PowerShell cannot import the test queue's threshold (tools/one-at-a-time.mjs sleepGapOf, as src/awakeClock.mjs uses it), so
# it is asked for once; without an answer the bounds count every minute, as before.
$script:sleepGapMs = $null
function Get-SleepGapMs {
  if ($null -eq $script:sleepGapMs) {
    $asked = Invoke-Landing @('awake-gap', '--beat', "$pollMs")
    if ($null -ne $asked.json -and $null -ne $asked.json.PSObject.Properties['gapMs'] -and [double]$asked.json.gapMs -gt 0) { $script:sleepGapMs = [double]$asked.json.gapMs }
    else {
      $script:sleepGapMs = [double]::MaxValue
      Say "note: the gate's clock also counts the time the PC sleeps (no threshold: $($asked.err))"
    }
  }
  return $script:sleepGapMs
}
# F95 (chat 1): every stretch the clocks leave out is said at once, with its length, so a look that hung (it counts as a sleep too)
# cannot go unseen. At the command's end the gate log gets them all, with the go-live's total so far; a rerun's own log goes away.
$script:sleptTotalMs = [double]0
function Get-SleptMinutes([double]$Ms) { return (Span-Words ([math]::Max(1, [math]::Round($Ms / 60000)))) }
function Get-SleptStretch([datetime]$From, [double]$Ms) {
  $script:sleptCount += 1
  $text = "$(Get-SleptMinutes $Ms) from $($From.ToString('HH:mm:ss'))"
  Say "note: the clocks of this run leave out $text (the PC slept, or a look hung)"
  return $text
}
# A log's words after its command. What the command left running, or what was just stopped, may hold the log a moment longer: up to 50
# tries in about 10 s, then it throws.
function Add-Words([string]$Path, [string]$Text) {
  for ($try = 1; $true; $try += 1) {
    try { [System.IO.File]::AppendAllText($Path, $Text); return } catch { if ($try -ge 50) { throw } }
    Start-Sleep -Milliseconds 200
  }
}
function Write-SleptNote([string[]]$Stretches, [double]$SleptMs) {
  if ($null -eq $Stretches -or $Stretches.Count -eq 0) { return }
  $script:sleptTotalMs += $SleptMs
  $text = "note: the clocks of this run left out $($Stretches -join ', '); in this go-live so far: $(Get-SleptMinutes $script:sleptTotalMs)"
  # The script's words stand without it.
  try { Add-Words $script:gateLog "`r`n$text`r`n" } catch { $null = $_ }
}
# B1791: what Low would give, from the settings alone: the -Config lowFactor (1 at least), never above $lowFactorMax.
function Set-LowFactorStart {
  $script:lowFactorOf = if ($null -ne $script:lowFactor) { [math]::Max(1, [math]::Min([double]$script:lowFactor, $lowFactorMax)) } else { $lowFactorMax }
}
# B1791: the factors before any level is read (gate-limit without a file): what Low would give, and the queue's sleep threshold, so
# the caps that stand for the whole gate are Low's from the start, also when every later read fails.
function Initialize-GateFactor {
  $ask = @('gate-limit')
  if ($null -ne $script:lowFactor) { $ask += @('--factor', "$($script:lowFactor)") }
  $said = Invoke-Landing $ask
  if ($null -eq $said.json -or $null -eq $said.json.PSObject.Properties['low']) { Save-LevelWhy "landing.mjs gate-limit gave no answer: $($said.err)"; return }
  $script:lowFactorOf = [double]$said.json.low
  $script:levelGapMs = [double]$said.json.gapMs
  $script:levelBeatMs = [double]$said.json.beatMs
}
# B1791: the PC's level (data/cpu.json, as the board keeps the person's Full or Low; config.json's cpuLimit when it keeps none) for the
# limits of the level runs: asked at such a run's launch and then once a minute, with the lock's beat, never at every look. The levels
# this go-live has seen only grow (src/landing.mjs levelsSeen), so a switch back to Full never cuts a limit and a switch to Low
# lengthens it at the next minute; the factor is gateFactor's. An answer that cannot be read changes nothing, and its why goes into
# the gate log once (Write-LevelWhy, after the run: the main run's command holds that log while it runs).
function Update-GateLevel {
  $ask = @('gate-limit', '--file', (Join-Path $script:dataDir 'cpu.json'), '--config', (Join-Path $script:mainDir 'config.json'))
  if ($script:gateLevels.Count -gt 0) { $ask += @('--seen', ($script:gateLevels -join ',')) }
  if ($null -ne $script:lowFactor) { $ask += @('--factor', "$($script:lowFactor)") }
  $said = Invoke-Landing $ask
  if ($null -eq $said.json -or $null -eq $said.json.PSObject.Properties['factor']) { Save-LevelWhy "landing.mjs gate-limit gave no answer: $($said.err)"; return }
  if ($null -ne $said.json.why) { Save-LevelWhy ([string]$said.json.why) }
  $script:gateLevels = @($said.json.levels)
  $script:gateFactor = [double]$said.json.factor
  $script:lowFactorOf = [double]$said.json.low
  $script:levelGapMs = [double]$said.json.gapMs
  $script:levelBeatMs = [double]$said.json.beatMs
}
function Save-LevelWhy([string]$Why) { if ($null -eq $script:levelWhy) { $script:levelWhy = $Why.Trim() } }
function Write-LevelWhy {
  if ($null -eq $script:levelWhy -or $script:levelWhySaid) { return }
  $script:levelWhySaid = $true
  try { Add-Words $script:gateLog "`r`nnote: $($script:levelWhy); the limits kept the factor they had ($($script:gateFactor))`r`n" } catch { $null = $_ }
}
# B1791: a level run's limit in words: its minutes as the levels seen make them, with the level when Low made them longer.
function Get-LimitWords([double]$Minutes, [string]$Note = '') {
  return "$(Span-Words ($Minutes * $script:gateFactor))$(if ($script:gateFactor -gt 1) { ' (CPU level low)' })$Note"
}
# B1791: after the main run, the limit it had and the level it went by, for the landing line (src/landing.mjs checkOf reads it).
# The level it says is one that was read: unknown when none was.
function Write-LimitLine([double]$Minutes) {
  $level = if ($script:gateLevels -contains 'low') { 'low' } elseif ($script:gateLevels -contains 'full') { 'full' } else { 'unknown' }
  $shown = ([math]::Round($Minutes * $script:gateFactor, 2)).ToString([System.Globalization.CultureInfo]::InvariantCulture)
  Add-Words $script:gateLog "main run limit: $shown min, CPU level $level`r`n"
}
# One check (2026-11-30): $Minutes is this run's limit, awake, from its slot, and $Limit its words (the reruns share theirs, so one gets what
# is left); $script:gateUsed is how much of it the run took. B1791: -LevelLimit makes $Minutes a Full limit, times the factor of the levels
# seen (Update-GateLevel, at the launch and once a minute), less $Spent (what the reruns before it took), with words of its own and $Note; -LevelAsked: the caller has just asked the level. $Events is the file where tools/test.mjs keeps its reporter's lines
# (GOLIVE_EVENTS; Save-Stopped has them read after a stop). $HoldDir is the folder the hand-off place starts in: the gate worktree, also when the command runs below it. -BelowNormal starts the command below normal when
# this script is above that: a program inherits it, and the test queue's fence still sets its own level.
$script:gateUsed = [double]0
# B1768: the time a run is stopped (the PC's clock, ms), beside its reporter's lines: tools/test.mjs --stopped measures the age of its last look
# up to this, not up to when it reads (a slow teardown or a sleep of the PC would make a fresh look old).
function Write-StopTime([string]$Events) {
  if ($Events -ne '') { try { [System.IO.File]::WriteAllText("$Events.stopat", [string][DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()) } catch { $null = $_ } }
}

function Invoke-GateCommand([string]$Command, [string]$WorkDir, [string]$Output, [long]$CameAt = 0, [switch]$HoldPlace, [double]$Minutes = $gateMinutes, [string]$Limit = '', [string]$Events = '', [string]$HoldDir = $WorkDir, [switch]$BelowNormal, [switch]$LevelLimit, [double]$Spent = 0, [string]$Note = '', [switch]$LevelAsked) {
  $script:gateUsed = [double]0
  if ($LevelLimit -and -not $LevelAsked) { Update-GateLevel }
  if ($Limit -eq '') { $Limit = Span-Words $Minutes }
  $sleepGap = Get-SleepGapMs
  # B1791: a level run's stretch is a sleep only as the test queue's holder counts one (its beat's threshold), so the queue's cap of the
  # run (its Low limit and 5 minutes) never counts time this clock leaves out.
  if ($LevelLimit -and $null -ne $script:levelGapMs) { $sleepGap = [math]::Max($sleepGap, $script:levelGapMs) }
  # And of a sleep it counts one beat of the holder's (chat 1's review: one look of this script's would count about 58 s less a sleep,
  # and after a few sleeps the queue's cap would come first).
  $awakeMs = if ($LevelLimit -and $null -ne $script:levelBeatMs) { $script:levelBeatMs } else { $pollMs }
  $line = "/s /c `"$Command >> `"$Output`" 2>&1`""
  if ($Events -ne '') { Remove-Item -LiteralPath "$Events.stopat" -ErrorAction SilentlyContinue }
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = 'cmd.exe'
  $psi.Arguments = $line
  $psi.WorkingDirectory = $WorkDir
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  $psi.RedirectStandardInput = $true
  $psi.EnvironmentVariables['NO_COLOR'] = '1'
  $psi.EnvironmentVariables['HEAVY_RUN_FIRST'] = '1'
  if ($CameAt -gt 0) { $psi.EnvironmentVariables['HEAVY_RUN_CAME_AT'] = [string]$CameAt }
  foreach ($name in 'FORCE_COLOR', 'GOLIVE_EVENTS') { if ($psi.EnvironmentVariables.ContainsKey($name)) { $psi.EnvironmentVariables.Remove($name) } }
  if ($Events -ne '') { $psi.EnvironmentVariables['GOLIVE_EVENTS'] = $Events }
  # B1791: the test queue stops a run that holds its slot past 120 minutes (tools/one-at-a-time.mjs HOLD_MAX_MS), Low's main run limit.
  # A level run's cap is its limit as Low makes it and 5 minutes more, so this clock stops it first, with its own words; a waiter frees
  # the slot only 10 minutes past 120 (HOLD_MARGIN_MS).
  if ($LevelLimit) { $psi.EnvironmentVariables['HEAVY_RUN_MAX_MS'] = [string][long](($Minutes * $script:lowFactorOf + 5) * 60000) }
  $self =[System.Diagnostics.Process]::GetCurrentProcess()
  $had = $self.PriorityClass
  $lower = $BelowNormal -and ("$had" -in 'Normal', 'AboveNormal', 'High')
  if ($lower) { $self.PriorityClass = 'BelowNormal' }
  try { $process = [System.Diagnostics.Process]::Start($psi) } finally { if ($lower) { $self.PriorityClass = $had } }
  $process.StandardInput.Close()
  $launched = Get-Date
  $clockFrom = $null
  $queued = $false
  $graceSeconds = 30
  $readFrom = [long]0
  $carry = ''
  $beatAt = Get-Date
  # F95: the time asleep since the launch, and how much of it came before the clock started. From look to look, so a sleep that
  # falls in a look's own work (the lock's beat) is left out too.
  $lookAt = $launched
  $sleptMs = [double]0
  $sleptBefore = [double]0
  $stretches = @()
  while (-not $process.WaitForExit($pollMs)) {
    $now = Get-Date
    $gap = ($now - $lookAt).TotalMilliseconds
    if ($gap -gt $sleepGap) {
      $sleptMs += $gap - $awakeMs
      $stretches += Get-SleptStretch $lookAt ($gap - $awakeMs)
    }
    $lookAt = $now
    # F39: the landing lock's beat while the gate runs (it is taken before the gate), once a minute.
    # A lock lost during the gate (another landing broke it) ends the gate: never gate on without the lock (F39, review).
    if (($now - $beatAt).TotalSeconds -ge $lockBeatSeconds) {
      # One retry first (a busy file, a slow node): only a second failure ends the gate.
      try { Update-LockBeat $true } catch {
        $script:refused = $false
        $script:why = $null
        $script:stage = $null
        Start-Sleep -Milliseconds 1000
        try { Update-LockBeat $true } catch { Stop-GateTree $process; throw }
      }
      $beatAt = $now
      if ($LevelLimit) { Update-GateLevel }
    }
    if ($null -eq $clockFrom) {
      # All that is new since the last look, with the unfinished last line of the look before (a line may arrive in two parts).
      $fresh = $carry + (Read-NewText $Output ([ref]$readFrom))
      $break = $fresh.LastIndexOf("`n")
      $carry = if ($break -ge 0) { $fresh.Substring($break + 1) } else { $fresh }
      if ($fresh -match 'one-at-a-time: .* runs now') {
        $clockFrom = $now
        if ($HoldPlace) { Start-HandOffPlace ($script:gateCameAt + 1) $HoldDir }
        $sleptBefore = $sleptMs
      }
      elseif ($fresh -match '(?m)^waiting for ') { $queued = $true }
      # F95: awake too, or a sleep right after the launch would end the grace before the first "waiting for" line.
      elseif (-not $queued -and (($now - $launched).TotalMilliseconds - $sleptMs) / 1000 -ge $graceSeconds) { $clockFrom = $launched }
    }
    Restore-HandOffPlace $HoldDir
    if ($null -ne $clockFrom) { $script:gateUsed = (($now - $clockFrom).TotalMilliseconds - $sleptMs + $sleptBefore) / 60000 }
    $limitNow = if ($LevelLimit) { $Minutes * $script:gateFactor - $Spent } else { $Minutes }
    if ($script:gateUsed -gt $limitNow) {
      Write-StopTime $Events
      Stop-GateTree $process
      Write-SleptNote $stretches $sleptMs
      if ($LevelLimit) { Write-LevelWhy; $Limit = Get-LimitWords $Minutes $Note }
      Add-Words $Output "`r`nthe gate ran longer than $Limit after it got its slot and was stopped`r`n"
      return -1
    }
    if ($null -eq $clockFrom -and (($now - $launched).TotalMilliseconds - $sleptMs) / 60000 -gt $gateQueueMinutes) {
      Write-StopTime $Events
      Stop-GateTree $process
      Write-SleptNote $stretches $sleptMs
      Add-Words $Output "`r`nthe gate waited longer than $(Span-Words $gateQueueMinutes) for the one-at-a-time slot and was stopped`r`n"
      return -1
    }
  }
  $process.WaitForExit()
  # A sleep right before the end shows only now.
  $endedAt = Get-Date
  $gap = ($endedAt - $lookAt).TotalMilliseconds
  if ($gap -gt $sleepGap) {
    $sleptMs += $gap - $awakeMs
    $stretches += Get-SleptStretch $lookAt ($gap - $awakeMs)
  }
  if ($null -ne $clockFrom) { $script:gateUsed = (($endedAt - $clockFrom).TotalMilliseconds - $sleptMs + $sleptBefore) / 60000 }
  Write-SleptNote $stretches $sleptMs
  if ($LevelLimit) { Write-LevelWhy }
  Restore-HandOffPlace $HoldDir
  return $process.ExitCode
}

# One check: runs one failed test file again alone, with its output in $Log, and gives back its exit code. All reruns share one limit
# ($rerunMinutes), so each gets what the ones before it left; with nothing left it does not start, and $Log says so as for a stop.
$script:rerunUsed = [double]0
# B1791: on Low their limit is longer too (-LevelLimit; a stall still ends a hung one after 15 quiet minutes): two files as slow as the
# two-PC test on Low (12 minutes) would pass the shared 20 and refuse a go-live with nothing red.
function Invoke-RerunAlone([string]$File, [string]$WorkDir, [string]$Log, [string]$Events) {
  Update-GateLevel
  $left = $rerunMinutes * $script:gateFactor - $script:rerunUsed
  if ($left -le 0) {
    [System.IO.File]::WriteAllText($Log, "the gate ran longer than $(Get-LimitWords $rerunMinutes ' (all reruns together)') before this rerun could start and was stopped`r`n")
    return -1
  }
  Restore-HandOffPlace $script:gateTemp
  $code = Invoke-GateCommand ($gateFileCommand.Replace('{file}', $File)) $WorkDir $Log $script:gateCameAt -Minutes $rerunMinutes -Spent $script:rerunUsed -Note ' (all reruns together)' -LevelLimit -LevelAsked -Events $Events -HoldDir $script:gateTemp
  $script:rerunUsed += $script:gateUsed
  return $code
}

# One check: a property of what landing.mjs said, or $null when it said none.
function Get-Said($Json, [string]$Name) {
  if ($null -eq $Json -or $null -eq $Json.PSObject.Properties[$Name]) { return $null }
  return $Json.PSObject.Properties[$Name].Value
}

# One check: what a run that was stopped left to read (its open files, how long nothing had ended), in a file for landing.mjs. The gate
# worktree's own tools/test.mjs wrote those lines, so it reads them; when it cannot, no file is named. $Folder is the worktree the run was in (a comparison also
# runs in main's): the open files are its own whole paths, and they are told as paths in that worktree.
function Save-Stopped([string]$Events, [string]$Folder = $script:gateTemp) {
  $file = Join-Path $script:work 'stopped.json'
  $text = '{}'
  $reader = Join-Path $Folder 'tools\test.mjs'
  if ($Events -ne '' -and (Test-Path -LiteralPath $reader)) {
    $read = Invoke-Native $node @($reader, "--stopped=$Events") $Folder 60
    if ($read.code -eq 0 -and $read.out -ne '') { $text = $read.out }
  }
  Write-Utf8 $file $text
  return $file
}

# One check: the daily run (src/goliveDaily.mjs): test/landScriptFull.test.mjs, the test of this script, by itself at the gate's place,
# once the main run and the reruns passed. A change that touches what it tests had it in its main run: then only that is noted. Its
# result goes on the landings line, and it never refuses. Its output has a file of its own beside the gate log ("<gate log>.daily": no
# reader takes that name for a gate's log), so a file that fails in it is never read as a failure of the change.
function Invoke-DailyRun([string]$WorkDir) {
  $due = Invoke-Landing @('daily-due', '--log', $landingsLog, '--changed', $script:changedFile)
  if ($null -eq $due.json) { Say "note: whether the daily run is due could not be read, so it is left out: $($due.err)"; return }
  if ($due.json.due -ne $true) { return }
  $out = Join-Path $script:work 'daily.json'
  $file = [string]$due.json.file
  if ($due.json.own -eq $true) {
    $said = Invoke-Landing @('daily-own', '--day', [string]$due.json.day, '--file', $script:gateLog, '--reruns', $script:rerunNotes, '--out', $out)
  } elseif (Test-Path -LiteralPath (Join-Path $WorkDir $file)) {
    $log = "$($script:gateLog).daily"
    $events = Join-Path $script:work 'events-daily.jsonl'
    [System.IO.File]::AppendAllText($script:gateLog, "`r`ndaily run: $file by itself (its output: $log)`r`n")
    Restore-HandOffPlace $WorkDir
    $code = Invoke-GateCommand ($gateDailyCommand.Replace('{file}', $file)) $WorkDir $log $script:gateCameAt -Minutes $dailyMinutes -Events $events
    $said = Invoke-Landing @('daily-run', '--day', [string]$due.json.day, '--file', $log, '--exit', "$code", '--events', $events, '--stopped', (Save-Stopped $events), '--out', $out)
  } else { return }
  if ($null -eq $said.json) {
    if ($said.code -ne 0) { Say "note: the daily run's result could not be read: $($said.err)" }
    return
  }
  $script:dailyFile = $out
  $says = "the daily run of $file is $($said.json.result)$(if ($null -ne $said.json.why) { ": $($said.json.why)" })"
  [System.IO.File]::AppendAllText($script:gateLog, "daily run: $says`r`n")
  if ($said.json.result -ne 'green') { Say "note: $says (it refuses nothing)" }
}

# F169 (c): the sleep pool's daily measurement (tools/sleepDaily.mjs), once a day after a landing. The main checkout's copy (main is at the
# landed head now) has WMI make it, hidden, so it holds none of this script's handles (chat 1's review: a chat piping this output got no end),
# and says what it took; the job waits in the queue for a quiet PC holding nothing and measures alone in a worktree its turn makes. This
# go-live waits for nothing and is refused nothing. On for the PC's own run (no -Config), or with "sleepDaily": true.
function Start-SleepDaily {
  if (-not [bool](Get-Setting 'sleepDaily' ($null -eq $cfg))) { return }
  $tool = Join-Path $script:mainDir 'tools\sleepDaily.mjs'
  if (-not (Test-Path -LiteralPath $tool)) { return }
  $run = Invoke-Native $node @($tool, 'start', '--board', $script:mainDir, '--data', $script:dataDir, '--temp', $script:tempRoot) $script:mainDir 60
  $json = $null
  if ($run.out -ne '') { try { $json = (@($run.out -split "`n") | Select-Object -Last 1) | ConvertFrom-Json } catch { $json = $null } }
  if ($null -eq $json) { $says = "sleep pool: the daily measurement did not start: $($run.err)" }
  elseif ($json.started -eq $true) { $says = "sleep pool: measuring $(@($json.files) -join ', ') after this go-live, alone on a quiet PC (its log: $($json.log))" }
  else { $says = "sleep pool: no daily measurement started ($($json.why))" }
  Say $says
  if ($null -ne $script:gateLog -and (Test-Path -LiteralPath $script:gateLog)) { [System.IO.File]::AppendAllText($script:gateLog, "$says`r`n") }
}

# One check: refuses a go-live because a run of its gate was stopped: could-not-check, or own-gate when it hung in the change's own
# files only (src/runStop.mjs stopKind). The landings line gets its `stop`. $Run is main, rerun (with its file, $Test, the worktree it
# was in, $Folder, and rerun-step's answer, $Next: its own words and kind stand when the run's verdict did not reach this script) or mod.
function Deny-Stopped([string]$What, [string]$Run, $Checked, [string]$Events = '', [string]$Test = '', [string]$Folder = $script:gateTemp, $Next = $null) {
  if ($null -eq $Checked.json) { Refuse "${What}: $($Next.why) (see $($script:gateLog))" ([string]$Next.kind) }
  $stopped = Save-Stopped $Events $Folder
  $out = Join-Path $script:work 'stop.json'
  $ask = @('stop-kind', '--run', $Run, '--by', [string]$Checked.json.stop, '--changed', $script:changedFile, '--stopped', $stopped, '--out', $out)
  if ($Test -ne '') { $ask += @('--test', $Test) }
  $said = Invoke-Landing $ask
  if ($null -eq $said.json) { Refuse "${What}: $($Checked.json.why); its open files could not be read: $($said.err) (see $($script:gateLog))" 'could-not-check' }
  $script:stopFile = $out
  Refuse "${What}: $($Checked.json.why); $($said.json.why) (see $($script:gateLog))" ([string]$said.json.kind)
}

function Add-FileBytes([string]$To, [string]$From) {
  $bytes = [System.IO.File]::ReadAllBytes($From)
  $stream = [System.IO.File]::Open($To, [System.IO.FileMode]::Append)
  try { $stream.Write($bytes, 0, $bytes.Length) } finally { $stream.Dispose() }
}

# The words of a refused gate: why, and the test files that failed (a known flake is rerun alone by the chat, never by this script).
function Get-GateWhy($Checked) {
  $why = [string]$Checked.json.why
  if ($null -ne $Checked.json.PSObject.Properties['files']) { $why = "$why; failing test files: $((@($Checked.json.files) | Select-Object -First 8) -join ', ')" }
  return $why
}

# F68: the priority a run had, in the words of a refusal ("at below normal priority"), from the line tools/test.mjs writes first
# ("test run: priority <word>"); a run that wrote none says so.
function Get-RunPriority([string]$Path) {
  $text = ''
  try { $text = [System.IO.File]::ReadAllText($Path) } catch { }
  $found = [regex]::Match($text, '(?m)^test run: priority ([a-z][a-z ]*?)\s*$')
  if ($found.Success) { return "at $($found.Groups[1].Value) priority" }
  return 'at a priority it did not report'
}

# A worktree the gate runs tests in (the gate's own, and main's for a comparison). Each is named land-gate-*, with who it belongs to
# beside it: a later run sweeps it only when that process is gone. $Name is what the words call it.
function New-GateCheckout([string]$Name) {
  $path = Join-Path $tempRoot ('land-gate-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
  $checkout = @{ name = $Name; path = $path; owner = "$path.owner"; added = $false; linked = $false }
  $script:gateCheckouts += $checkout
  return $checkout
}

# Makes it at $Commit, with the junction to the shared node_modules. Gives back why it could not, else $null.
function Add-GateCheckout($Checkout, [string]$Commit) {
  Write-Utf8 $Checkout.owner "$PID"
  # Tests only: git and cmd then fail for real, so it is their words that come back.
  $isMain = $Checkout.name -eq "main's worktree"
  $at = if ($isMain -and $failAfter -match 'main-add') { 'no-such-commit' } else { $Commit }
  $under = if ($isMain -and $failAfter -match 'main-link') { "$($Checkout.path)\no-such-folder" } else { $Checkout.path }
  $add = Invoke-Git $mainDir @('worktree', 'add', '--detach', $Checkout.path, $at)
  if ($add.code -ne 0) {
    Add-Words $script:gateLog "git worktree add failed: $($add.err)`r`n"
    return "git worktree add failed: $(Git-Line $add)"
  }
  $Checkout.added = $true
  # Before it is made: one that times out may still make it, and git would delete through it.
  $Checkout.linked = $true
  $link = Invoke-Native 'cmd.exe' @() '' 60 "/c mklink /J `"$under\node_modules`" `"$nodeModules`""
  if ($link.code -ne 0) {
    Add-Words $script:gateLog "mklink failed: $($link.out) $($link.err)`r`n"
    return "the node_modules junction failed: $(Git-Line $link)"
  }
  return $null
}

# Takes it away, and gives back why it was left, else $null. The junction FIRST, with rmdir: never a recursive delete through it (it
# points at the main checkout's node_modules). Then, BEFORE git removes the worktree, two checks: the junction is gone, and its target
# still holds its marker. Either one failing stops the landing: the worktree is left for a look, the gate log and the landing line say
# why (2026-11-07: node_modules was emptied at the end of a landing and nothing said so).
function Remove-GateCheckout($Checkout) {
  $path = $Checkout.path
  $why = $null
  if ($failAfter -match 'main-teardown' -and $Checkout.name -eq "main's worktree") { throw "a fault made on purpose at main's teardown" }
  # F39: first what the gate left running inside it (a WMI-started board of a test): it would hold the folder.
  $left = @(Stop-FolderProcesses $path)
  if ($left.Count -gt 0) { Add-Words $script:gateLog "`r`nteardown: ended $($left.Count) process(es) the gate left in $($Checkout.name): $($left -join ', ')`r`n" }
  if ($Checkout.linked) {
    $gone = Invoke-Native 'cmd.exe' @() '' 60 "/c rmdir `"$path\node_modules`""
    if (Test-Path -LiteralPath "$path\node_modules") { $why = "the gate's junction $path\node_modules could not be removed ($(Git-Line $gone)); $($Checkout.name) was left: remove the junction with cmd /c rmdir (never a recursive delete), then the worktree, and land again" }
  }
  if ($null -eq $why -and $Checkout.added) {
    $missing = Get-NodeModulesWhy 'after the gate'
    if ($null -ne $missing) { $why = "$missing ($($Checkout.name) $path was left for a look)" }
  }
  if ($null -ne $why) {
    Add-Words $script:gateLog "`r`nteardown: $why`r`n"
    Say "note: $why"
  } elseif ($Checkout.added) {
    Add-Words $script:gateLog "`r`nteardown: the junction is gone and $nodeModules holds $nodeModulesMarker; $($Checkout.name) is removed`r`n"
    $removed = Invoke-Git $mainDir @('worktree', 'remove', $path)
    if ($removed.code -ne 0) { Say "note: $($Checkout.name) $path was left ($(Git-Line $removed)): remove it by hand once you looked, never with the force flag" }
    Invoke-Git $mainDir @('worktree', 'prune') | Out-Null
  }
  if (-not (Test-Path -LiteralPath $path)) { Remove-Item -LiteralPath $Checkout.owner -ErrorAction SilentlyContinue }
  return $why
}

# A test that also fails on main (2026-11-30, src/compareWithMain.mjs): runs $File alone in $WorkDir, with a heading of its own in the gate
# log, and has the run written down from its own log and its reporter's lines alone: $Stem names both, so a log that cannot be removed
# never gets another run's words. Gives back that file (`out`), gate-check's verdict of the run as run-result says it (`checked`, so the
# run is judged once), its priority, its reporter's lines and its worktree. A run that failed may have been stopped with files open.
function Invoke-FileRun([string]$Heading, [string]$File, [string]$WorkDir, [string]$Stem) {
  $log = "$($script:gateLog).$Stem"
  $events = Join-Path $script:work "events-$Stem.jsonl"
  $out = Join-Path $script:work "run-$Stem.json"
  Add-Words $script:gateLog "`r`n===== $Heading =====`r`n"
  $code = Invoke-RerunAlone $File $WorkDir $log $events
  if (Test-Path -LiteralPath $log) { Add-FileBytes $script:gateLog $log }
  $at = Get-RunPriority $log
  $stopped = if ($code -ne 0) { Save-Stopped $events $WorkDir } else { Join-Path $script:work 'not-stopped.json' }
  $wrote = Invoke-Landing @('run-result', '--test', $File, '--file', $log, '--exit', "$code", '--events', $events, '--stopped', $stopped, '--changed', $script:changedFile, '--out', $out)
  if ($wrote.code -ne 0) { Say "note: the result of '$Heading' could not be written down: $($wrote.err)" }
  Remove-Item -LiteralPath $log -ErrorAction SilentlyContinue
  return @{ checked = @{ json = (Get-Said $wrote.json 'verdict'); err = $wrote.err }; at = $at; events = $events; out = $out; folder = $WorkDir }
}

# The same on main's current code ($script:beforeFull): in a worktree of its own, made for the first file that needs it and used again for
# the next. One that cannot be made is written down as such ("could not be compared"), and never ends the landing.
function Invoke-MainRun([string]$File, [string]$Stem) {
  $heading = "on main $(Short $script:beforeFull): $File"
  if ($null -eq $script:mainCheckout) {
    $script:mainCheckout = New-GateCheckout "main's worktree"
    try {
      if ($failAfter -match 'main-worktree') { throw "a fault made on purpose at main's worktree" }
      $script:mainNotMade = Add-GateCheckout $script:mainCheckout $script:beforeFull
    } catch { $script:mainNotMade = $_.Exception.Message }
  }
  if ($null -eq $script:mainNotMade) { return (Invoke-FileRun $heading $File $script:mainCheckout.path $Stem) }
  $out = Join-Path $script:work "run-$Stem.json"
  $why = "main's worktree could not be made: $($script:mainNotMade)"
  Add-Words $script:gateLog "`r`n===== $heading =====`r`n$why`r`n"
  $null = Invoke-Landing @('run-result', '--error', $why, '--out', $out)
  return @{ checked = @{ json = $null; err = $why }; at = $null; events = ''; out = $out; folder = $script:gateTemp }
}

# What becomes of a red test file: its rerun alone, and then what landing.mjs rerun-step says after each run (at most one on main and one
# last try on the change). Gives back the runs made (alone, main, last) and the last answer.
function Get-FileStep([string]$File, [string]$WorkDir, [int]$Number) {
  $runs = @{ alone = (Invoke-FileRun "rerun alone: $File" $File $WorkDir "$Number-alone") }
  while ($true) {
    $ask = @('rerun-step', '--test', $File, '--changed', $script:changedFile, '--root', $WorkDir, '--commit', $script:beforeFull, '--notes', $script:rerunNotes)
    foreach ($name in 'alone', 'main', 'last') { if ($runs.ContainsKey($name)) { $ask += @("--$name", $runs[$name].out) } }
    $next = Invoke-Landing $ask
    $step = Get-Said $next.json 'step'
    if ($step -eq 'run-main' -and -not $runs.ContainsKey('main')) { $runs['main'] = Invoke-MainRun $File "$Number-main" }
    elseif ($step -eq 'last-try' -and -not $runs.ContainsKey('last')) { $runs['last'] = Invoke-FileRun "last try: $File" $File $WorkDir "$Number-last" }
    else { return @{ runs = $runs; next = $next; step = $step } }
  }
}

function Invoke-Gate {
  New-Item -ItemType Directory -Force -Path $landingsDir | Out-Null
  $stamp = (Get-Date).ToString('yyyyMMdd-HHmmss')
  $safe = $Branch -replace '[^A-Za-z0-9._-]', '-'
  $script:gateLog = Join-Path $landingsDir "$stamp-$safe.log"
  $gate = New-GateCheckout 'the gate worktree'
  $temp = $gate.path
  $script:gateTemp = $temp
  $script:rerunNotes = Join-Path $script:work 'reruns.json'
  Write-Utf8 $script:gateLog "landing of $Branch ($($script:headFull)) by $By at $((Get-Date).ToString('s'))`r`ngate worktree: $temp`r`n"
  try {
    if (-not (Test-Path -LiteralPath $nodeModules)) { Refuse "the gate cannot start: $nodeModules is not there to link (see $($script:gateLog))" }
    $notMade = Add-GateCheckout $gate $script:headFull
    if ($null -ne $notMade) { Refuse "the gate cannot start: $notMade (see $($script:gateLog))" }
    # One check: every path the change touches (a moved file's old path too), for what a stop means, the daily run and the mod check.
    $changed = Invoke-Git $mainDir @('-c', 'core.quotepath=off', 'diff', '--name-only', '--no-renames', $script:beforeFull, $script:headFull)
    if ($changed.code -ne 0) { Refuse "the gate cannot start: git cannot tell what the branch changes: $(Git-Line $changed) (see $($script:gateLog))" }
    $script:changedFile = Join-Path $script:work 'changed.txt'
    Write-Utf8 $script:changedFile $changed.out
    # F89 (2026-11-28, chat 1): the repo-wide guard tests first, before the gate queues for the test slot (Invoke-GuardStage).
    Invoke-GuardStage $temp $script:gateLog $gateGuardsCommand $guardSeconds (Short $script:headFull)
    # The board's own tests.
    [System.IO.File]::AppendAllText($script:gateLog, "gate: $gateBoardCommand`r`n")
    $mainEvents = Join-Path $script:work 'events-main.jsonl'
    Initialize-GateFactor
    $script:gateCameAt = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $code = Invoke-GateCommand $gateBoardCommand $temp $script:gateLog -HoldPlace -Minutes $gateMinutes -Events $mainEvents -LevelLimit
    Write-LimitLine $gateMinutes
    # One check (2026-11-30): how fast the PC was right before the tests, and how long they took (src/pcSpeed.mjs), for the landing
    # line. A measure and a warning: never a refusal, also when they cannot be read.
    $measured = Invoke-Landing @('check-of', '--file', $script:gateLog)
    if ($measured.code -eq 0 -and $null -ne $measured.json) {
      $script:check = $measured.json
      if ($script:check.slow -eq $true) { Say "note: the PC was slow: the main run took $($script:check.mainMin) min awake (see the 'main run' line in $($script:gateLog))" }
    } else { Say "note: the PC's speed could not be read: $($measured.err)" }
    # P4 (keep the tests fast): the branch's new or changed test files over 5 s, from the gate's line. A report, not a gate:
    # the landing goes on; the step's report gives one line of reason for each.
    # P4 (nit of the core review): the threshold as the gate says it (tools/test.mjs SLOW_NEW_S), not a second copy here.
    $slowNew = Select-String -LiteralPath $script:gateLog -Pattern '^slow new or changed test files \(over ([\d.]+) s\): (.+)$' -Encoding UTF8 | Select-Object -Last 1
    if ($null -ne $slowNew -and $slowNew.Matches[0].Groups[2].Value.Trim() -ne 'none') {
      Say "note: slow new or changed test files (over $($slowNew.Matches[0].Groups[1].Value) s): $($slowNew.Matches[0].Groups[2].Value.Trim()); give one line of reason for each in the step's report"
    }
    $checked = Invoke-Landing @('gate-check', '--kind', 'board', '--file', $script:gateLog, '--exit', "$code")
    if ($null -eq $checked.json) { Refuse "the gate's result could not be read: $($checked.err) (see $($script:gateLog))" }
    if ((Get-Said $checked.json 'stop') -in 'stall', 'limit') { Deny-Stopped "the gate was stopped on $(Short $script:headFull)" 'main' $checked $mainEvents }
    if (-not $checked.json.ok) {
      # The live-board tests flake under load (two gates at once: EBUSY on a board folder, a board that is slow to stop). A run that
      # names its failing files gets each of them run again ALONE, one at a time, once. P3: the reruns go on while every one that failed
      # again failed for the PC (cause pc: a timeout, a stall); the first that fails its own tests ends them (own-gate is then certain).
      # Never a second full run (chat 1's rule, 2026-11-07). One that fails again alone may be compared with main first (Get-FileStep).
      $why = Get-GateWhy $checked
      # F68: which priority each run had, so a refusal says whether the file also failed alone at normal priority.
      $fullAt = Get-RunPriority $script:gateLog
      $failedOn = "$(Short $script:headFull) (full run $fullAt)"
      $aloneSeen = @()
      $files = @()
      if ($null -ne $checked.json.PSObject.Properties['files']) { $files = @($checked.json.files) }
      if ($files.Count -eq 0) { Refuse "the gate failed on ${failedOn}: $why (see $($script:gateLog))" }
      Say "note: the gate failed with $($files.Count) failing test file(s): each is run again alone, once"
      # F39, review 8: first what the full run left running in the worktree, so it cannot hold the reruns up.
      $left = @(Stop-FolderProcesses $temp)
      if ($left.Count -gt 0) { [System.IO.File]::AppendAllText($script:gateLog, "`r`nbefore the reruns: ended $($left.Count) process(es) the full run left in the worktree: $($left -join ', ')`r`n") }
      $againAlone = @()
      $ownAlone = $false
      $aloneCount = 0
      $lastCount = 0
      $excused = @()
      foreach ($file in $files) {
        $aloneCount += 1
        $found = Get-FileStep $file $temp $aloneCount
        $next = $found.next
        # One check: a run that was stopped ends them at once, as rerun-step says (a stall on main only means that it cannot be compared).
        $stoppedRun = Get-Said $next.json 'stopped'
        $stoppedAs = @{ alone = "the rerun alone of $file was stopped on $(Short $script:headFull)"; main = "the run of $file on main $(Short $script:beforeFull) was stopped"; last = "the last try of $file was stopped on $(Short $script:headFull)" }
        if ($null -ne $stoppedRun) { Deny-Stopped $stoppedAs[$stoppedRun] 'rerun' $found.runs[$stoppedRun].checked $found.runs[$stoppedRun].events $file $found.runs[$stoppedRun].folder $next.json }
        $aloneAt = $found.runs['alone'].at
        # P3: the refusal comes after the reruns: own-gate at the first file refused for its tests, else pc-fault after the last.
        $note = ''
        if ($found.step -eq 'excused') { $excused += $file; $note = "note: $($next.json.note)" }
        elseif ($found.step -eq 'pass' -and $found.runs.ContainsKey('last')) { $lastCount += 1; $note = "note: ${file}: $($next.json.why)" }
        elseif ($found.step -eq 'pass') { $aloneSeen += $aloneAt }
        elseif ($found.step -eq 'refused') {
          $failed = if ($found.runs.ContainsKey('last')) { $found.runs['last'].checked } else { $found.runs['alone'].checked }
          $againAlone += "rerun alone ${aloneAt}: $file failed again ($(Get-Said $failed.json 'why')): $($next.json.why)$(if ($next.json.names -ne '') { "; failing: $($next.json.names)" })"
          if ($next.json.kind -eq 'own-gate') { $ownAlone = $true; break }
        } else { $againAlone += "what comes after the rerun alone $aloneAt of $file could not be read: $($next.err)" }
        # In the log too: the go-live line starts this script without a window, and a refusal of another file must not look like this one's.
        if ($note -ne '') { Say $note; Add-Words $script:gateLog "`r`n$note`r`n" }
      }
      if ($againAlone.Count -gt 0) { Refuse "the gate failed on ${failedOn}: $why; $($againAlone -join '; ') (see $($script:gateLog))" $(if ($ownAlone) { 'own-gate' } else { 'pc-fault' }) }
      $aloneWords = (@($aloneSeen) | Select-Object -Unique) -join '; '
      $passedAlone = if ($aloneSeen.Count -eq $files.Count) { "$($files.Count) test file(s) failed under load (full run $fullAt), all passed alone ($aloneWords): the gate counts as passed" } else {
        "$($files.Count) test file(s) failed (full run $fullAt): $($aloneSeen.Count) passed alone$(if ($aloneWords -ne '') { " ($aloneWords)" }), $lastCount passed in the last try, $($excused.Count) also failed on main: the gate counts as passed"
      }
      [System.IO.File]::AppendAllText($script:gateLog, "`r`nrerun: $passedAlone`r`n")
      Say "note: $passedAlone"
    }
    # One check: the daily run never refuses. Only a landing lock that is lost while it runs still ends the go-live.
    try { Invoke-DailyRun $temp } catch {
      if ($script:refused) { throw }
      Say "note: the daily run could not be made: $($_.Exception.Message)"
    }
    # The mod's, only when the branch changes it. One check: through the test queue at the gate's place, as the reruns, so nothing goes
    # beside it; its limit counts from its slot. The gate worktree's own queue tool, as theirs.
    if (@($changed.out -split "`n" | Where-Object { $_ -match '^mods/workers/' }).Count -gt 0) {
      $command = $gateModCommand
      if ($command -eq '') {
        $claude = Find-ClaudeExe
        if ($null -eq $claude) { Refuse "the mod gate cannot run: claude CLI not found (the app's own claude.exe is never used) (see $($script:gateLog))" }
        $command = "`"$claude`" plugin test ."
      }
      $modLog = "$($script:gateLog).mod"
      [System.IO.File]::AppendAllText($script:gateLog, "`r`n===== mod gate: $command =====`r`n")
      $queueTool = Join-Path $temp 'tools\one-at-a-time.mjs'
      Restore-HandOffPlace $temp
      $modCode = Invoke-GateCommand "`"$node`" `"$queueTool`" mod-check -- $command" (Join-Path $temp 'mods\workers') $modLog $script:gateCameAt -Minutes $modMinutes -HoldDir $temp -BelowNormal -LevelLimit
      if (Test-Path -LiteralPath $modLog) { Add-FileBytes $script:gateLog $modLog }
      $modChecked = Invoke-Landing @('gate-check', '--kind', 'mod', '--file', $modLog, '--exit', "$modCode")
      Remove-Item -LiteralPath $modLog -ErrorAction SilentlyContinue
      if ($null -eq $modChecked.json) { Refuse "the mod gate's result could not be read: $($modChecked.err) (see $($script:gateLog))" }
      if ((Get-Said $modChecked.json 'stop') -eq 'limit') { Deny-Stopped "the mod gate was stopped on $(Short $script:headFull)" 'mod' $modChecked }
      if (-not $modChecked.json.ok) { Refuse "the mod gate failed on $(Short $script:headFull): $(Get-GateWhy $modChecked) (see $($script:gateLog))" $(if ($modChecked.json.cause -eq 'tests') { 'own-gate' } else { 'pc-fault' }) }
    }
    # The hand-off is over: the last run of the gate has ended.
    Stop-HandOffPlace
  } finally {
    # A refusal or a cut gate lets go of the landing's place in the queue first.
    Stop-HandOffPlace
    # Each worktree with its own checks, main's before the gate's own.
    $whys = @()
    foreach ($one in @($script:mainCheckout, $gate)) {
      if ($null -eq $one) { continue }
      # One that ends early must not keep the other from going.
      try { $teardown = Remove-GateCheckout $one } catch { $teardown = "the teardown of $($one.name) $($one.path) ended early: $($_.Exception.Message)" }
      if ($null -ne $teardown) { $whys += $teardown }
    }
    if ($whys.Count -gt 0) {
      $teardown = $whys -join '; and '
      if ($script:refused) { $script:why = "$($script:why); and $teardown" } else { $script:teardownWhy = $teardown }
    }
  }
  if ($null -ne $script:teardownWhy) { Refuse $script:teardownWhy }
}

# ---- landing, restarting, rolling back --------------------------------------------------------------------------------
function Update-Trial($Trial) {
  $fetch = Invoke-Git $Trial.dir @('fetch', '-q', $trialRemote, 'main')
  if ($fetch.code -ne 0) { return "fetch from '$trialRemote' failed in $($Trial.dir): $(Git-Line $fetch)" }
  $merge = Invoke-Git $Trial.dir @('merge', '--ff-only', 'FETCH_HEAD')
  if ($merge.code -ne 0) { return "fast-forward refused in $($Trial.dir): $(Git-Line $merge)" }
  return $null
}

# Restarts every board, the trial copy first, and checks each answers with its own folder's head; $null when all do, else the first
# why. The lock is refreshed after each board.
function Restart-AllBoards([object[]]$Old) {
  foreach ($board in (Get-RestartOrder)) {
    $want = Get-FolderHead $board
    if ($null -eq $want) { return "$($board.port): the folder $($board.dir) has no head" }
    if ($board.dir -ne $mainDir) { Say "note: restarting the trial board on $($board.port) first, as the canary" }
    if ($Cold) {
      Restart-BoardCold $board $Old
      if ($null -eq (Wait-BoardCommit $board $want)) { return (Get-NotBackWhy $board $want) }
    } else {
      $failed = Restart-BoardWarm $board $want
      if ($null -ne $failed) { return $failed }
    }
    Update-LockBeat
  }
  return $null
}

function Read-Boards {
  $found = @()
  foreach ($board in $boards) {
    $version = Get-BoardVersion $board.port
    if ($null -eq $version) { $found += @{ port = $board.port; commit = $null; since = $null } } else { $found += @{ port = $board.port; commit = $version.commit; since = $version.since } }
  }
  return $found
}

# Pushes main. A push that fails or times out may still have landed (a timeout does not say), so the remote is asked
# (git ls-remote) before main is taken back. `ok`: the remote has the head; `failed`: it does not; `unknown`: the push timed out
# and the remote cannot be read either.
function Publish-Main {
  $pushed = Invoke-Git $mainDir @('push', $remote, 'main') $pushTimeoutSeconds
  if ($pushed.code -eq 0) { return @{ state = 'ok'; why = $null } }
  $ls = Invoke-Git $mainDir @('ls-remote', $remote, 'refs/heads/main') 60
  if ($ls.code -eq 0 -and $ls.out -ne '') {
    if ((($ls.out -split '\s+')[0]) -eq $script:headFull) {
      Say "note: the push to $remote said it failed ($(Git-Line $pushed)), but $remote/main has $(Short $script:headFull): going on"
      return @{ state = 'ok'; why = $null }
    }
    return @{ state = 'failed'; why = "the push to $remote failed ($(Git-Line $pushed)); $remote/main does not have the landing" }
  }
  if ($pushed.code -eq -1) { return @{ state = 'unknown'; why = "the push to $remote timed out and $remote/main could not be read: it may have landed" } }
  return @{ state = 'failed'; why = "the push to $remote failed ($(Git-Line $pushed))" }
}

# One revert commit on main whose tree is the old head's: the remote keeps its history (no force, no reset). The trial copy and the
# boards restart on the LOCAL revert first, whatever the remote says, and the revert is pushed last: a push that fails leaves the
# boards up. Gives back $null when all of it worked, else what failed, in one line.
function Invoke-Rollback([string]$Why) {
  Say "rolling back: $Why"
  if ($failAfter -match 'rollback') { throw 'a fault made on purpose at the rollback' }
  $problems = @()
  $label = 'revert commit'
  try {
    $message = "Revert the landing of $Branch ($(Short $script:beforeFull)..$(Short $script:afterFull)): $Why"
    $made = Invoke-Git $mainDir @('commit-tree', "$($script:beforeFull)^{tree}", '-p', $script:afterFull, '-m', $message)
    if ($made.code -ne 0) { return "the revert commit could not be made: $(Git-Line $made)" }
    $revert = $made.out
    $label = 'fast-forward of main to the revert'
    $moved = Invoke-Git $mainDir @('merge', '--ff-only', $revert)
    if ($moved.code -ne 0) { return "main could not move to the revert $(Short $revert): $(Git-Line $moved)" }
    Update-LockBeat
    $label = 'trial copy'
    foreach ($trial in Get-TrialBoards) {
      $failed = Update-Trial $trial
      if ($null -ne $failed) { $problems += "the trial copy could not take the revert: $failed" }
    }
    $label = 'restart on the revert'
    # A cold restart stops the processes that run now, not the ones from before the landing.
    if ($Cold) { $script:snapshot = @((Get-Inspection).processes) }
    $failed = Restart-AllBoards @($script:snapshot)
    if ($null -ne $failed) { $problems += "the boards did not come back on the revert $(Short $revert): $failed" }
    $label = 'push of the revert'
    $pushed = Invoke-Git $mainDir @('push', $remote, 'main') $pushTimeoutSeconds
    if ($pushed.code -ne 0) {
      $up = 'the boards run it'
      if ($null -ne $failed) { $up = 'the boards were restarted on it' }
      $problems += "the revert $(Short $revert) is on main here and $up, but the push to $remote failed ($(Git-Line $pushed)): $remote/main still has $(Short $script:afterFull), the landing; push the revert by hand once the remote takes it"
    }
    if ($problems.Count -eq 0) { return $null }
    return ($problems -join '; ')
  } catch {
    return "the rollback stopped at the $label`: $($_.Exception.Message)"
  }
}

function Get-State-Lines {
  $lines = @()
  $head = Invoke-Git $mainDir @('rev-parse', 'HEAD')
  $lines += "state: main (local) is at $(Short $head.out); it held $(Short $script:beforeFull) before and $(Short $script:afterFull) after the landing"
  $ls = Invoke-Git $mainDir @('ls-remote', $remote, 'refs/heads/main') 60
  if ($ls.code -eq 0 -and $ls.out -ne '') { $lines += "state: $remote/main is at $(Short (($ls.out -split '\s+')[0]))" } else { $lines += "state: $remote/main could not be read" }
  foreach ($trial in Get-TrialBoards) { $t = Invoke-Git $trial.dir @('rev-parse', 'HEAD'); $lines += "state: the trial copy $($trial.dir) is at $(Short $t.out)" }
  foreach ($one in (Read-Boards)) { if ($null -eq $one.commit) { $lines += "state: the board on $($one.port) does not answer" } else { $lines += "state: the board on $($one.port) runs $($one.commit)" } }
  return $lines
}

function Write-State { try { foreach ($line in (Get-State-Lines)) { Say $line } } catch { Say 'state: could not be read' } }

# The rollback and what it makes of the result: rolled-back (exit 2), or rollback-failed (exit 3) with the state. A rollback that
# throws leaves the result for the net in the final block.
function Complete-Rollback([string]$Why) {
  $script:why = $Why
  $failed = Invoke-Rollback $Why
  $script:boardsAfter = @(Read-Boards)
  $script:trialFull = $null
  foreach ($trial in Get-TrialBoards) { if ($null -eq $script:trialFull) { $script:trialFull = Get-FolderHead $trial } }
  if ($null -eq $failed) {
    $script:result = 'rolled-back'
    $script:exitCode = 2
    Say "rolled back: $Why"
  } else {
    $script:result = 'rollback-failed'
    $script:exitCode = 3
    $script:why = "$Why; the rollback failed: $failed"
    Say "ROLLBACK FAILED: $($script:why)"
    Write-State
  }
}

# Main moved here and nothing was pushed: put it back. `--keep` refuses to touch anything but what the landing changed (the checkout
# was clean). Gives back $null, or why it could not.
function Undo-LocalLanding {
  $undone = Invoke-Git $mainDir @('reset', '--keep', $script:beforeFull)
  if ($undone.code -ne 0) { return Git-Line $undone }
  $script:landed = $false
  $script:afterFull = $null
  return $null
}

function Write-LandingLine {
  if ($script:printOnly -or $null -eq $script:work -or $null -eq $landingsLog) { return }
  try {
    New-Item -ItemType Directory -Force -Path $dataDir | Out-Null
    $fields = [ordered]@{
      at = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss.fffZ'); by = $By; branch = $Branch; head = $script:headFull; before = $script:beforeFull
      after = $script:afterFull; trial = $script:trialFull; result = $script:result; stage = $script:stage; why = $script:why; boards = @($script:boardsAfter); cold = [bool]$Cold; gateLog = $script:gateLog
      branches = [ordered]@{ swept = @($script:branches.swept); kept = @($script:branches.kept); landed = $script:branches.landed }
      check = $script:check
    }
    $file = Join-Path $script:work 'fields.json'
    Write-Utf8 $file (ConvertTo-Json -InputObject $fields -Compress -Depth 5)
    $ask = @('log-line', '--file', $landingsLog, '--fields', $file)
    if ($script:stopFile -ne '') { $ask += @('--stop', $script:stopFile) }
    if ($script:dailyFile -ne '') { $ask += @('--daily', $script:dailyFile) }
    if ($script:rerunNotes -ne '') { $ask += @('--reruns', $script:rerunNotes) }
    $wrote = Invoke-Landing $ask
    if ($wrote.code -ne 0) { Say "note: the landings line could not be written: $($wrote.err)" }
  } catch { Say "note: the landings line could not be written: $($_.Exception.Message)" }
}

# ---- the run ----------------------------------------------------------------------------------------------------------
function Invoke-Run {
  Initialize-Settings
  if ($script:printOnly) { return }
  Write-BoardsLine
  if ([bool](Get-Setting 'printClaude' $false)) {
    $found = Find-ClaudeExe
    if ($null -eq $found) { Say 'claude: none' } else { Say "claude: $found" }
    $script:printOnly = $true
    return
  }
  # 0. The main checkout's node_modules is whole: every gate links to it, and one emptied by mistake must be seen here, not as 48
  # failing page tests ten minutes later.
  $missing = Get-NodeModulesWhy 'at the start of the landing'
  if ($null -ne $missing) { Refuse $missing }
  Remove-LeftoverGates
  # 0b. Branches landed before and still on the remote go, when fully merged (a worker may not delete them itself). Never a refusal.
  try { Invoke-BranchSweep } catch { Say "note: the branches landed before could not be swept: $($_.Exception.Message)" }

  # 1. Refusals before anything changes.
  Test-Ready $false
  Test-Debugger
  Test-CanRestart
  Test-CanRead
  # 2. One landing at a time, whole (F39, 2026-11-21: two land.ps1 runs a minute apart each ran a gate, and one gate was wasted):
  # the lock is taken BEFORE the gate, so a second landing refuses at once, naming who lands what; the gate beats it every minute.
  New-Item -ItemType Directory -Force -Path $dataDir | Out-Null
  $took = Invoke-Landing @('lock-take', '--file', $lockFile, '--by', $By, '--branch', $Branch, '--pid', "$PID", '--stale-minutes', "$lockStaleMinutes", '--check-pid', 'yes')
  if ($null -eq $took.json) { Refuse "the landing lock could not be taken: $($took.err) $($took.out)" }
  if (-not $took.json.ok) { Refuse $took.json.why 'slot-busy' }
  $script:lockToken = @{ pid = $PID; at = $took.json.at }
  if ($took.json.broke) { Say $took.json.broke }
  # 3. The gate on the exact head, under the lock.
  Invoke-Gate
  # Under the lock, once more: main may have moved during the gate (about ten minutes), and a debugger may have come.
  Test-Ready $true
  Test-Debugger
  Test-CanRestart
  Test-CanRead
  Update-LockBeat $true 'land'

  # 4. Land: fast-forward main to the gated head, push (never forced), bring the trial copy up.
  $moved = Invoke-Git $mainDir @('merge', '--ff-only', $script:headFull)
  if ($moved.code -ne 0) { Refuse "fast-forward refused: $(Git-Line $moved)" }
  $script:afterFull = $script:headFull
  $script:landed = $true
  Update-LockBeat
  if ($failAfter -match 'ff') { throw 'a fault made on purpose after the fast-forward' }
  $published = Publish-Main
  if ($published.state -eq 'unknown') {
    $script:why = "$($published.why); main (local) is at $(Short $script:afterFull), boards not restarted: look with git ls-remote, then land again or revert by hand"
    $script:result = 'rollback-failed'
    $script:exitCode = 3
    Say "ROLLBACK FAILED: $($script:why)"
    Write-State
    return
  }
  if ($published.state -eq 'failed') {
    $undone = Undo-LocalLanding
    if ($null -ne $undone) {
      $script:result = 'rollback-failed'
      $script:why = "$($published.why) and main could not be moved back: $undone"
      $script:exitCode = 3
      Say "ROLLBACK FAILED: $($script:why)"
      Write-State
      return
    }
    Refuse "$($published.why); main is back at $(Short $script:beforeFull)"
  }
  $script:pushed = $true
  Update-LockBeat
  if ($failAfter -match 'push') { throw 'a fault made on purpose after the push' }
  $trialFailed = $null
  foreach ($trial in Get-TrialBoards) {
    if ($null -eq $trialFailed) { $trialFailed = Update-Trial $trial }
    if ($null -eq $script:trialFull) { $script:trialFull = Get-FolderHead $trial }
  }
  Update-LockBeat

  # 5. Restart and verify, the trial board first.
  if ($null -eq $trialFailed) { $failure = Restart-AllBoards @($script:snapshot) } else { $failure = "the trial copy: $trialFailed" }
  if ($null -eq $failure) {
    $script:result = 'landed'
    $script:exitCode = 0
    $script:boardsAfter = @(Read-Boards)
    Say "before $(Short $script:beforeFull) -> after $(Short $script:afterFull) (trial $(Short $script:trialFull))"
    foreach ($one in $script:boardsAfter) {
      if ($null -eq $one.commit) { Say "$($one.port): not up" } else { Say "$($one.port): commit $($one.commit) since $([DateTimeOffset]::FromUnixTimeMilliseconds([long]$one.since).ToLocalTime().ToString('HH:mm:ss'))" }
    }
    $logFile = Join-Path $dataDir 'board.log'
    if (Test-Path -LiteralPath $logFile) { Get-Content -LiteralPath $logFile -Tail 3 | ForEach-Object { Say $_.Substring(0, [Math]::Min(140, $_.Length)) } }
    # 7. The landed branch is cleaned up: gone from the remote and the main checkout (fully merged: main is at its head).
    try { Remove-LandedBranch } catch { Say "note: the branch $Branch could not be cleaned up: $($_.Exception.Message)" }
    Say "landed: $Branch by $By"
    try { Start-SleepDaily } catch { Say "note: the sleep pool's daily measurement could not start: $($_.Exception.Message)" }
  } else {
    # 6. Roll back with a revert commit.
    Complete-Rollback $failure
  }
}

try {
  Invoke-Run
} catch {
  if ($script:refused) {
    $script:result = 'refused'
    $script:exitCode = 1
    Say "refused: $($script:why)"
  } else {
    $problem = $_.Exception.Message
    if ($script:landed -and $script:pushed) {
      # Past the push: the rollback, not only an exit code. One that throws too is caught by the net below.
      try { Complete-Rollback "an unexpected error after the push: $problem" } catch { $script:why = "an unexpected error after the push ($problem), and the rollback stopped: $($_.Exception.Message)" }
    } elseif ($script:landed) {
      # Main moved here and the push is not known to have happened: take it back, and say if that did not work.
      $script:why = "an unexpected error after main moved ($problem)"
      try {
        $undone = Undo-LocalLanding
        if ($null -eq $undone) {
          $script:result = 'refused'
          $script:exitCode = 1
          Say "refused: $($script:why); main is back at $(Short $script:beforeFull)"
        } else {
          $script:why = "$($script:why) and main could not be moved back: $undone"
        }
      } catch { $script:why = "$($script:why) and main could not be moved back: $($_.Exception.Message)" }
    } else {
      $script:result = 'refused'
      $script:exitCode = 1
      $script:why = "an unexpected error before anything changed: $problem"
      Say "refused: $($script:why)"
    }
  }
} finally {
  # The net: a landing that got past the fast-forward and was cut (Ctrl-C, a tool call that died, an error nobody handled) is never
  # logged as a refusal and never silent.
  if ($script:landed -and $script:result -eq 'refused') {
    $script:result = 'rollback-failed'
    $script:exitCode = 3
    if ($null -eq $script:why) { $script:why = 'the run was cut' }
    $script:why = "the run ended after main moved, before it finished: $($script:why)"
    Say "ROLLBACK FAILED: $($script:why)"
    Write-State
  }
  if ($null -ne $script:lockToken -and $null -ne $script:work) {
    $released = Invoke-Landing @('lock-release', '--file', $lockFile, '--pid', "$($script:lockToken.pid)", '--at', "$($script:lockToken.at)")
    if ($null -eq $released.json -or -not $released.json.released) { Say 'note: the landing lock was not ours any more when it was given back' }
  }
  Write-LandingLine
  if ($null -ne $script:work -and (Split-Path -Leaf $script:work) -like 'land-run-*' -and (Test-Path -LiteralPath $script:work)) { Remove-Item -LiteralPath $script:work -Recurse -Force -ErrorAction SilentlyContinue }
}
if ($script:printOnly) { $script:exitCode = 0 }
exit $script:exitCode
