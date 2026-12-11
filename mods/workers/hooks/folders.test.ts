import { describe, expect, mock, test } from 'claude-code/testing'
import type { FsEntry, On } from 'claude-code'

import type { FolderRow } from '../types'
import { SELF, UNKNOWN, branchAt, branchList, branchName, byName, folderName, headBranch, inFolder, isListed, ordered, summary } from './folders'

describe('the parts that need no engine', () => {
  test('paths keep the separator of the folder they are in', () => {
    expect(inFolder('D:\\Work\\project', 'game')).toBe('D:\\Work\\project\\game')
    expect(inFolder('D:\\Work\\project\\', '.git')).toBe('D:\\Work\\project\\.git')
    expect(inFolder('/home/me/app/', 'src')).toBe('/home/me/app/src')
    expect(folderName('D:\\Work\\project\\')).toBe('project')
    expect(folderName('/home/me/app')).toBe('app')
    expect(folderName('/')).toBe('/')
  })

  test('reads what git prints', () => {
    expect(branchName('look/shape\n')).toBe('look/shape')
    expect(branchName('\n')).toBeNull()
    expect(branchList('feature/pillar\r\nlook/shape\nmain\n\n')).toEqual(['feature/pillar', 'look/shape', 'main'])
    expect(branchList('')).toEqual([])
  })

  test('F99: a HEAD file names its branch, a detached one its short commit; anything else is not known', () => {
    expect(headBranch('ref: refs/heads/look/shape\n')).toBe('look/shape')
    expect(headBranch('ref:refs/heads/main\r\n')).toBe('main')
    expect(headBranch('5117c95f6a6e30e96521ae9c80c76cf9de7e1856\n')).toBe('(none, at commit 5117c95f)')
    expect(headBranch(`${'0'.repeat(63)}a\n`)).toBe('(none, at commit 00000000)')
    for (const head of [null, '', 'ref: refs/heads/.invalid', 'ref: refs/remotes/origin/main', '5117c95f', 'x'.repeat(40)]) expect(headBranch(head), String(head)).toBe(UNKNOWN)
  })

  test('F99: the branch comes from a main checkout\'s .git folder, and from where a worktree\'s .git file says', async () => {
    const files: Record<string, string> = {
      'D:\\p\\main\\.git\\HEAD': 'ref: refs/heads/main\n',
      'D:\\p\\wt\\.git': 'gitdir: D:/p/main/.git/worktrees/wt\n',
      'D:/p/main/.git/worktrees/wt/HEAD': '5117c95f6a6e30e96521ae9c80c76cf9de7e1856\n',
      // A worktree with relative paths (worktree.useRelativePaths), and a submodule: from the folder itself.
      '/p/rel/.git': 'gitdir: ../main/.git/worktrees/my tree\r\n',
      '/p/rel/../main/.git/worktrees/my tree/HEAD': 'ref: refs/heads/step/b12\n',
      // Its git folder is gone (a worktree whose main checkout was moved or that was pruned).
      '/p/gone/.git': 'gitdir: /p/main/.git/worktrees/gone\n',
      '/p/odd/.git': 'no gitdir here\n',
    }
    const read = async (path: string): Promise<string> => {
      const text = files[path]
      if (text === undefined) throw new Error(`EISDIR or ENOENT: ${path}`)
      return text
    }
    expect(await branchAt('D:\\p\\main', read)).toBe('main')
    expect(await branchAt('D:\\p\\wt', read)).toBe('(none, at commit 5117c95f)')
    expect(await branchAt('/p/rel', read)).toBe('step/b12')
    expect(await branchAt('/p/gone', read)).toBe(UNKNOWN)
    expect(await branchAt('/p/odd', read)).toBe(UNKNOWN)
    expect(await branchAt('/p/nothing', read)).toBe(UNKNOWN)
  })

  test('lists the folder itself first, then the folders in git, then the others, each by name', () => {
    const row = (id: string, branch: string | null): FolderRow => ({ id, name: id === SELF ? 'app (this folder)' : id, branch, branches: [] })
    const rows = [row('zeta', null), row('Beta', 'main'), row('alpha', null), row(SELF, 'main'), row('art', 'look/x')]
    expect(ordered(rows).map(r => r.id)).toEqual([SELF, 'art', 'Beta', 'alpha', 'zeta'])
    expect(['b', 'A', 'a', 'C'].sort(byName)).toEqual(['A', 'a', 'b', 'C'])
    expect(isListed('.claude')).toBe(false)
    expect(isListed('art-inbox')).toBe(true)
    expect(summary(ordered(rows))).toBe('app (this folder): main\nart: look/x\nBeta: main\nalpha: no git\nzeta: no git')
    expect(summary([])).toBe('This folder holds no folders.')
  })
})

/** A path as a hook is handed it, with forward slashes: on Windows it arrives with backslashes. */
const slashed = (path: string): string => path.replaceAll('\\', '/')

const dir = (name: string): FsEntry => ({ name, kind: 'dir', size: 0, mtimeMs: 0, isLink: false })
const file = (name: string): FsEntry => ({ name, kind: 'file', size: 10, mtimeMs: 1, isLink: false })
const link = (name: string): FsEntry => ({ name, kind: 'other', size: 0, mtimeMs: 0, isLink: true })

/**
 * A git checkout as the test's hooks answer for it: null as the branch is a detached HEAD. `at`: a worktree, with where its
 * `.git` file says its git folder is (absolute, or from the worktree); else the main checkout. `head`: its HEAD file, when it
 * is not just its branch's (null: it cannot be read). `isBroken`: neither its files nor git answer.
 */
type Repo = { branch: string | null; branches: string[]; isBroken?: boolean; at?: string; head?: string | null }

/** What the test's hooks answer from: the folder the session is in, its entries, and the checkouts by folder. */
type World = {
  root: string
  entries: FsEntry[]
  repos: Record<string, Repo>
  /** The git questions asked, each as its folder and arguments: every program the mod started. */
  asked: string[]
  /** The panes opened, each as `id:title`. */
  opened: string[]
  listError?: string
  /** The files read and the folders listed, in order. */
  reads: string[]
  /** F99: the Git pane as the engine lists it; null: it is closed, or the chat has no window (`hasNoWindow`); how often it was asked. */
  pane: { isShown: boolean; isPlaced: boolean } | null
  panesAsked: number
  hasNoWindow?: boolean
  panesFail?: boolean
  /** Holds git's answers. */
  gitHold?: Promise<void>
  /** B1640: holds the reads of the files whose path ends so. */
  readHold?: { ends: string; hold: Promise<void> }
}
const COMMIT = 'abc12345deadbeefabc12345deadbeefabc12345'
/** Where a checkout's HEAD is: beside its git folder's other files. */
const gitDir = (folder: string, repo: Repo): string => (repo.at === undefined ? `${folder}/.git` : /^(?:[A-Za-z]:)?\//.test(repo.at) ? repo.at : `${folder}/${repo.at}`)
/** What a read of a checkout's own files answers: undefined for a file there is none of. */
function gitFile(world: World, path: string): string | undefined {
  for (const [folder, repo] of Object.entries(world.repos)) {
    if (repo.isBroken === true) continue
    if (path.endsWith(`${folder}/.git`)) return repo.at === undefined ? undefined : `gitdir: ${repo.at}\n`
    if (path.endsWith(`${gitDir(folder, repo)}/HEAD`)) return repo.head === undefined ? (repo.branch === null ? `${COMMIT}\n` : `ref: refs/heads/${repo.branch}\n`) : repo.head ?? undefined
  }
  return undefined
}

/** The checkout whose own folder a path names; a POSIX path arrives on Windows with a drive before it. */
function repoAt(world: World, folder: string): Repo | undefined {
  const key = Object.keys(world.repos).find(known => slashed(folder).endsWith(known))
  return key === undefined ? undefined : world.repos[key]
}

/** The engine beneath the mod: a folder tree and git, answered from `world`. */
function stand(on: On, world: World): void {
  on('session.root', () => ({ value: world.root }))
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('turn.complete', (_$, e) => ({ text: e.answer }))
  on('command.register', (_$, e) => ({ value: { command: e.name } }))
  on('ui.open', (_$, e) => {
    world.opened.push(`${e.id}:${e.title}`)
    if (e.id === 'git') world.pane = { isShown: true, isPlaced: true }

    return { value: { isPlaced: true } }
  })
  on('ui.panes', () => {
    world.panesAsked += 1
    if (world.panesFail === true) return { deny: 'no panes here' }
    return { value: world.pane === null ? [] : [{ id: 'git', title: 'Git', isFocused: false, ...world.pane }] }
  })
  on('session.surfaces', () => ({ value: world.hasNoWindow === true ? [] : ['desktop' as const] }))
  on('fs.read', async (_$, e) => {
    world.reads.push(slashed(e.path))
    if (world.readHold !== undefined && slashed(e.path).endsWith(world.readHold.ends)) await world.readHold.hold
    const text = gitFile(world, slashed(e.path))

    return text === undefined ? { deny: 'ENOENT or EISDIR' } : { value: text }
  })
  on('fs.list', (_$, e) => {
    world.reads.push(slashed(e.path))
    if (world.listError !== undefined) return { deny: world.listError }

    return slashed(e.path).endsWith(slashed(world.root)) ? { value: world.entries } : { deny: 'no such folder' }
  })
  on('fs.exists', (_$, e) => {
    const path = slashed(e.path)

    return { value: path.endsWith('/.git') && repoAt(world, path.slice(0, -'/.git'.length)) !== undefined }
  })
  // A link leads to a folder, but for the one named "dangling".
  on('fs.stat', (_$, e) => (
    e.path.endsWith('dangling') ? { deny: 'ENOENT' } : { value: { kind: 'dir', size: 0, mtimeMs: 0, isLink: true } }
  ))
  on('process.run', async (_$, e) => {
    const done = (exitCode: number, stdout: string) => (
      { value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
    )
    const repo = repoAt(world, e.argv[2] ?? '')
    world.asked.push(e.argv.slice(2).map(slashed).join(' '))
    if (world.gitHold !== undefined) await world.gitHold
    if (e.argv[0] !== 'git' || e.argv[1] !== '-C' || repo === undefined || repo.isBroken === true) return done(128, '')
    if (e.argv[3] === 'branch') return done(0, `${repo.branch ?? ''}\n`)
    if (e.argv[3] === 'rev-parse') return done(0, 'abc12345\n')
    if (e.argv[3] === 'for-each-ref') return done(0, repo.branches.map(b => `${b}\n`).join(''))

    return done(1, '')
  })
}

/** The side pane as a surface draws it. */
const PANE = {
  component: 'Pane',
  requestId: 'git',
  props: { title: 'Git', isFocused: false, bodyColumns: 40, placement: 'dock', scroll: { offset: 0, bodyRows: 30 }, view: {} },
} as const

const BRANCHES = ['feature/pillar', 'feature/sound-board', 'look/shape', 'main']

/** A project folder that holds two checkouts of one repository and folders that are not in git. */
function project(): World {
  return {
    root: 'D:\\Work\\project',
    entries: [
      dir('sound-library'), dir('.claude'), file('board.md'), dir('game-sound'), link('linked'), link('dangling'),
      dir('art-inbox'), dir('game'),
    ],
    repos: {
      'D:/Work/project/game': { branch: 'look/shape', branches: BRANCHES },
      'D:/Work/project/game-sound': { branch: 'feature/sound-board', branches: BRANCHES },
    },
    asked: [],
    opened: [],
    reads: [],
    pane: null,
    panesAsked: 0,
  }
}
/** Lets what a press, a look or a turn's end left running come to its end. */
async function rest(): Promise<void> {
  for (let i = 0; i < 2; i++) await new Promise<void>(resolve => { (globalThis as unknown as { setTimeout: (done: () => void, ms: number) => void }).setTimeout(resolve, 8) })
}
/** The project on the PC of 2026-11-30: 26 folders in git, a main checkout, worktrees, and five with a detached HEAD. */
function pc(): World {
  const world = project()
  const names = Array.from({ length: 26 }, (_, i) => `wt-${String(i)}`)
  world.entries = names.map(dir)
  world.repos = Object.fromEntries(names.map((name, i) => [`D:/Work/project/${name}`, {
    branch: i % 5 === 4 ? null : `step-${String(i)}`, branches: BRANCHES, ...(i === 0 ? {} : { at: `D:/Work/project/wt-0/.git/worktrees/${name}` }),
  } satisfies Repo]))
  return world
}

const START = { surface: 'desktop', isInteractive: true } as const
const ASKED = { origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 100 } } as const

describe('the Git pane', () => {
  test('lists each folder with its branch or "no git", and unfolds a folder to its local branches', async ($, on) => {
    mock.clock(on)
    const world = project()
    stand(on, world)
    await $.session.start({ cwd: world.root, ...START })

    for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
      const ui = await $.ui.mount({ plugin: 'workers', surface, ...PANE })
      // The folders in git, folded; the others say "no git"; a file, a dot folder and a dead link are not listed.
      expect((await ui.findAll({ type: 'Button' })).map(b => b.text)).toEqual([
        '▸ game · look/shape', '▸ game-sound · feature/sound-board',
      ])
      for (const name of ['art-inbox', 'linked', 'sound-library']) {
        expect(await ui.find({ type: 'Text', text: `${name} · no git` })).toBeDefined()
      }
      for (const name of ['.claude', 'board.md', 'dangling']) {
        expect(await ui.find({ type: 'Text', text: new RegExp(name.replace('.', '\\.')) })).toBeUndefined()
      }
      expect(await ui.find({ type: 'Text', text: /main/ })).toBeUndefined()
      await ui.unmount()
    }

    const ui = await $.ui.mount({ plugin: 'workers', surface: 'desktop', ...PANE })
    // F99: nothing has asked git anything yet; the press does, for that row alone.
    expect(world.asked).toEqual([])
    await ui.press({ key: 'folder:game' })
    expect(world.asked).toEqual(['D:/Work/project/game for-each-ref --format=%(refname:short) refs/heads'])
    expect((await ui.find({ key: 'folder:game' }))?.text).toBe('▾ game · look/shape')
    // Every local branch, the one checked out marked.
    for (const shown of ['○ feature/pillar', '○ feature/sound-board', '● look/shape', '○ main']) {
      expect(await ui.find({ type: 'Text', text: shown })).toBeDefined()
    }
    // The other checkout stays folded: its own branch is not marked anywhere.
    expect(await ui.find({ type: 'Text', text: '● feature/sound-board' })).toBeUndefined()
    await ui.press({ key: 'folder:game-sound' })
    expect(await ui.find({ type: 'Text', text: '● feature/sound-board' })).toBeDefined()
    await ui.press({ key: 'folder:game' })
    expect((await ui.find({ key: 'folder:game' }))?.text).toBe('▸ game · look/shape')
    expect(await ui.find({ type: 'Text', text: '● look/shape' })).toBeUndefined()
    await ui.unmount()
  })

  test('follows a branch switched during a turn, and one switched in a terminal within half a minute', async ($, on) => {
    const clock = mock.clock(on)
    const world = project()
    stand(on, world)
    await $.session.start({ cwd: world.root, ...START })
    const ui = await $.ui.mount({ plugin: 'workers', surface: 'desktop', ...PANE })
    await ui.press({ key: 'folder:game' })

    world.repos['D:/Work/project/game'] = { branch: 'main', branches: BRANCHES }
    await $.turn.complete({ answer: 'switched', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    expect((await ui.find({ key: 'folder:game' }))?.text).toBe('▾ game · main')
    expect(await ui.find({ type: 'Text', text: '● main' })).toBeDefined()

    // A new branch, a new checkout and a folder gone: all show after the next reading.
    world.repos['D:/Work/project/game'] = { branch: 'feature/x', branches: [...BRANCHES, 'feature/x'] }
    world.repos['D:/Work/project/art-inbox'] = { branch: 'main', branches: ['main'] }
    world.entries = world.entries.filter(entry => entry.name !== 'sound-library')
    await clock.advance(30000)
    for (let i = 0; i < 50 && (await ui.find({ key: 'folder:art-inbox' })) === undefined; i++) await Promise.resolve()
    expect((await ui.findAll({ type: 'Button' })).map(b => b.text)).toEqual([
      '▸ art-inbox · main', '▾ game · feature/x', '▸ game-sound · feature/sound-board',
    ])
    expect(await ui.find({ type: 'Text', text: '● feature/x' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /sound-library/ })).toBeUndefined()
    await ui.unmount()
  })

  test('says what is checked out when no branch is, and when git gives no answer', async ($, on) => {
    mock.clock(on)
    const world = project()
    world.repos['D:/Work/project/game'] = { branch: null, branches: ['main'] }
    world.repos['D:/Work/project/game-sound'] = { branch: 'main', branches: [], isBroken: true }
    stand(on, world)
    await $.session.start({ cwd: world.root, ...START })
    const ui = await $.ui.mount({ plugin: 'workers', surface: 'terminal', ...PANE })
    expect((await ui.find({ key: 'folder:game' }))?.text).toBe('▸ game · (none, at commit abc12345)')
    expect((await ui.find({ key: 'folder:game-sound' }))?.text).toBe('▸ game-sound · (unknown)')
    await ui.press({ key: 'folder:game' })
    expect(await ui.find({ type: 'Text', text: '○ main' })).toBeDefined()
    await ui.press({ key: 'folder:game-sound' })
    expect(await ui.find({ type: 'Text', text: 'No local branches.' })).toBeDefined()
    // Only the opened rows were asked of git, and the one whose files do not say its branch once more.
    expect(world.asked).toEqual([
      'D:/Work/project/game for-each-ref --format=%(refname:short) refs/heads',
      'D:/Work/project/game-sound for-each-ref --format=%(refname:short) refs/heads',
      'D:/Work/project/game-sound branch --show-current',
    ])
    await ui.unmount()
  })

  test('a session opened in a checkout shows that folder first and leaves out the folders that are part of it', async ($, on) => {
    mock.clock(on)
    const world: World = {
      root: '/home/me/game',
      entries: [dir('src'), dir('docs'), dir('.git'), dir('vendor-lib'), file('package.json')],
      repos: {
        '/home/me/game': { branch: 'feature/sound-board', branches: ['feature/sound-board', 'main'] },
        '/home/me/game/vendor-lib': { branch: 'v2', branches: ['v2'] },
      },
      asked: [],
      opened: [],
      reads: [],
      pane: null,
      panesAsked: 0,
    }
    stand(on, world)
    await $.session.start({ cwd: world.root, surface: 'terminal', isInteractive: true })
    const ui = await $.ui.mount({ plugin: 'workers', surface: 'terminal', ...PANE })
    expect((await ui.findAll({ type: 'Button' })).map(b => b.text)).toEqual([
      '▸ game (this folder) · feature/sound-board', '▸ vendor-lib · v2',
    ])
    expect(await ui.find({ type: 'Text', text: /no git/ })).toBeUndefined()
    await ui.press({ key: 'folder:.' })
    expect(await ui.find({ type: 'Text', text: '● feature/sound-board' })).toBeDefined()
    await ui.unmount()
  })

  test('/git answers the same list as text and opens the pane', async ($, on) => {
    mock.clock(on)
    const world = project()
    stand(on, world)
    await $.session.start({ cwd: world.root, ...START })
    // There are branches to show: the pane opens by itself.
    expect(world.opened).toEqual(['git:Git'])
    const answer = await $.command.run({ command: 'git', args: '', ...ASKED })
    expect(answer.text).toBe([
      'game: look/shape', 'game-sound: feature/sound-board', 'art-inbox: no git', 'linked: no git',
      'sound-library: no git', 'The Git pane is open.',
    ].join('\n'))
    expect(world.opened).toHaveLength(2)
  })

  test('stays closed where nothing is in git, and says so when the folder is empty or cannot be read', async ($, on) => {
    mock.clock(on)
    const world: World = {
      root: '/home/me/notes', entries: [dir('drafts'), file('todo.md')], repos: {}, asked: [], opened: [], reads: [], pane: null, panesAsked: 0,
    }
    stand(on, world)
    await $.session.start({ cwd: world.root, surface: 'terminal', isInteractive: true })
    expect(world.opened).toEqual([])
    expect(world.asked).toEqual([])
    const ui = await $.ui.mount({ plugin: 'workers', surface: 'terminal', ...PANE })
    expect(await ui.find({ type: 'Text', text: 'drafts · no git' })).toBeDefined()

    world.entries = [file('todo.md')]
    const empty = await $.command.run({ command: 'git', args: '', ...ASKED })
    expect(empty.text).toBe('This folder holds no folders.\nThe Git pane is open.')
    expect(await ui.find({ type: 'Text', text: 'This folder holds no folders.' })).toBeDefined()

    world.listError = 'EACCES: permission denied'
    const gone = await $.command.run({ command: 'git', args: '', ...ASKED })
    expect(gone.text).toContain('This folder could not be read (')
    expect(await ui.find({ type: 'Text', text: 'This folder could not be read.' })).toBeDefined()
    await ui.unmount()
  })
})

describe('F99: the folder look starts no program (2026-11-30: git in 26 folders every 30 s was 51-63% of all program starts on the PC)', () => {
  const END = { answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' } as const
  /** Many half minutes over 26 folders: a busy PC takes several times as long, and the kit's own 5 s would fail a right one. */
  const SLOW = { timeoutMs: 30_000 } as const

  test('with the pane closed: no program, no file read and no timer, over ten half minutes and a turn\'s end', SLOW, async ($, on) => {
    const clock = mock.clock(on)
    const world = pc()
    stand(on, world)
    await $.session.start({ cwd: world.root, ...START })
    await rest()
    expect(world.opened).toContain('git:Git')
    world.pane = null
    // The first look finds it closed; from then on nothing asks anything.
    await clock.advance(30_000)
    await rest()
    world.reads = []
    const asked = world.panesAsked
    await clock.advance(300_000)
    await rest()
    expect(world.panesAsked).toBe(asked)
    await $.turn.complete(END)
    await rest()
    expect(world.asked).toEqual([])
    expect(world.reads).toEqual([])
  })

  test('with the pane open: no program over ten looks and a turn\'s end, and a switched branch shows', SLOW, async ($, on) => {
    const clock = mock.clock(on)
    const world = pc()
    stand(on, world)
    await $.session.start({ cwd: world.root, ...START })
    const ui = await $.ui.mount({ plugin: 'workers', surface: 'desktop', ...PANE })
    await clock.advance(300_000)
    await rest()
    const wt7 = world.repos['D:/Work/project/wt-7']
    if (wt7 !== undefined) wt7.branch = 'step-new'
    await clock.advance(30_000)
    await rest()
    expect((await ui.find({ key: 'folder:wt-7' }))?.text).toBe('▸ wt-7 · step-new')
    if (wt7 !== undefined) wt7.branch = 'step-newer'
    await $.turn.complete(END)
    await rest()
    expect((await ui.find({ key: 'folder:wt-7' }))?.text).toBe('▸ wt-7 · step-newer')
    // A detached HEAD, switched to a branch and back.
    expect((await ui.find({ key: 'folder:wt-4' }))?.text).toBe('▸ wt-4 · (none, at commit abc12345)')
    expect(world.asked).toEqual([])
    await ui.unmount()
  })

  test('an open row: one program when it opens, one when another branch is checked out in it, one per ten minutes while the pane is shown', SLOW, async ($, on) => {
    const clock = mock.clock(on)
    const world = pc()
    stand(on, world)
    await $.session.start({ cwd: world.root, ...START })
    const ui = await $.ui.mount({ plugin: 'workers', surface: 'desktop', ...PANE })
    await ui.press({ key: 'folder:wt-3' })
    expect(world.asked.length).toBe(1)
    await clock.advance(9 * 60_000)
    await rest()
    expect(world.asked.length).toBe(1)
    await clock.advance(60_000)
    await rest()
    expect(world.asked.length).toBe(2)
    const wt3 = world.repos['D:/Work/project/wt-3']
    if (wt3 !== undefined) Object.assign(wt3, { branch: 'feature/x', branches: [...BRANCHES, 'feature/x'] })
    await clock.advance(30_000)
    await rest()
    expect(world.asked.length).toBe(3)
    expect(await ui.find({ type: 'Text', text: '● feature/x' })).toBeDefined()
    // Behind another tab its branch is still read, with no program; with no window nothing is read at all.
    world.pane = { isShown: false, isPlaced: true }
    if (wt3 !== undefined) wt3.branch = 'main'
    await clock.advance(30 * 60_000)
    await rest()
    expect((await ui.find({ key: 'folder:wt-3' }))?.text).toBe('▾ wt-3 · main')
    world.pane = { isShown: false, isPlaced: false }
    world.reads = []
    if (wt3 !== undefined) wt3.branch = 'look/shape'
    await clock.advance(30 * 60_000)
    await rest()
    expect(world.reads).toEqual([])
    expect(world.asked.length).toBe(3)
    // Shown again: caught up with the next look.
    world.pane = { isShown: true, isPlaced: true }
    await clock.advance(30_000)
    await rest()
    expect((await ui.find({ key: 'folder:wt-3' }))?.text).toBe('▾ wt-3 · look/shape')
    expect(world.asked.length).toBe(4)
    // Closed and opened again, the row asks once more; closing a row asks nothing.
    await ui.press({ key: 'folder:wt-3' })
    expect(world.asked.length).toBe(4)
    await ui.press({ key: 'folder:wt-3' })
    expect(world.asked.length).toBe(5)
    await ui.unmount()
  })

  test('a row says that its branches are being read until git has answered', async ($, on) => {
    mock.clock(on)
    const world = pc()
    let answer = (): void => {}
    world.gitHold = new Promise<void>(resolve => { answer = resolve })
    stand(on, world)
    await $.session.start({ cwd: world.root, ...START })
    const ui = await $.ui.mount({ plugin: 'workers', surface: 'desktop', ...PANE })
    const pressed = ui.press({ key: 'folder:wt-3' })
    await rest()
    expect(await ui.find({ type: 'Text', text: 'Reading its branches…' })).toBeDefined()
    answer()
    await pressed
    expect(await ui.find({ type: 'Text', text: 'Reading its branches…' })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: '○ main' })).toBeDefined()
    await ui.unmount()
  })

  test('B1640 (remark 3): a row opened while the half-minute look reads the folders keeps the branches git told it when that look ends', async ($, on) => {
    const clock = mock.clock(on)
    const world = pc()
    stand(on, world)
    await $.session.start({ cwd: world.root, ...START })
    const ui = await $.ui.mount({ plugin: 'workers', surface: 'desktop', ...PANE })
    await rest()
    // The look holds at a later folder's files, with wt-3's row already read (no branches then).
    let free = (): void => {}
    world.readHold = { ends: '/worktrees/wt-20/HEAD', hold: new Promise<void>(resolve => { free = resolve }) }
    await clock.advance(30_000)
    await rest()
    await ui.press({ key: 'folder:wt-3' })
    expect(await ui.find({ type: 'Text', text: '○ main' })).toBeDefined()
    // wt-20, whose files the look is holding at, is checked out on another branch meanwhile: the look has something to
    // write (B1851: else it only compares, and a write of the list it began with would go unseen).
    ;(world.repos['D:/Work/project/wt-20'] as Repo).head = 'ref: refs/heads/moved-on\n'
    // The look ends and writes its rows: the branches git told stay.
    world.readHold = undefined
    free()
    await rest()
    await rest()
    expect((await ui.find({ key: 'folder:wt-20' }))?.text).toBe('▸ wt-20 · moved-on')
    expect(await ui.find({ type: 'Text', text: 'Reading its branches…' })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: '○ main' })).toBeDefined()
    expect(world.asked.length).toBe(1)
    await ui.unmount()
  })

  test('a branch whose ref is packed or not there yet is named; a HEAD that cannot be read is not; a folder that goes leaves the list', async ($, on) => {
    const clock = mock.clock(on)
    const world = pc()
    // Nothing but HEAD is read, so it does not matter where (or whether) the branch's ref stands.
    const at = (name: string): Repo => world.repos[`D:/Work/project/${name}`] as Repo
    at('wt-1').head = 'ref: refs/heads/not-born-yet\n'
    at('wt-2').head = null
    stand(on, world)
    await $.session.start({ cwd: world.root, ...START })
    const ui = await $.ui.mount({ plugin: 'workers', surface: 'desktop', ...PANE })
    expect(world.reads.filter(path => /refs/.test(path))).toEqual([])
    expect((await ui.find({ key: 'folder:wt-1' }))?.text).toBe('▸ wt-1 · not-born-yet')
    expect((await ui.find({ key: 'folder:wt-2' }))?.text).toBe('▸ wt-2 · (unknown)')
    // wt-3 goes while the look runs (its .git is there, its files are not any more), wt-5 before it.
    at('wt-3').isBroken = true
    world.entries = world.entries.filter(entry => entry.name !== 'wt-5')
    delete world.repos['D:/Work/project/wt-5']
    at('wt-2').head = undefined
    await clock.advance(30_000)
    await rest()
    expect((await ui.find({ key: 'folder:wt-3' }))?.text).toBe('▸ wt-3 · (unknown)')
    expect(await ui.find({ key: 'folder:wt-5' })).toBeUndefined()
    expect((await ui.find({ key: 'folder:wt-2' }))?.text).toBe('▸ wt-2 · step-2')
    expect(world.asked).toEqual([])
    await ui.unmount()
  })

  test('/git asks git only for a folder whose files do not say its branch, and that answer stands between', SLOW, async ($, on) => {
    const clock = mock.clock(on)
    const world = pc()
    // A repository with a reftable names no branch in its HEAD.
    const at = (name: string): Repo => world.repos[`D:/Work/project/${name}`] as Repo
    at('wt-6').head = 'ref: refs/heads/.invalid\n'
    stand(on, world)
    await $.session.start({ cwd: world.root, ...START })
    const ui = await $.ui.mount({ plugin: 'workers', surface: 'desktop', ...PANE })
    expect((await ui.find({ key: 'folder:wt-6' }))?.text).toBe('▸ wt-6 · (unknown)')
    expect(world.asked).toEqual([])
    const answer = await $.command.run({ command: 'git', args: '', ...ASKED })
    expect(answer.text).toContain('wt-6: step-6')
    expect(answer.text).toContain('wt-4: (none, at commit abc12345)')
    expect(world.asked).toEqual(['D:/Work/project/wt-6 branch --show-current'])
    await clock.advance(20 * 60_000)
    await rest()
    expect((await ui.find({ key: 'folder:wt-6' }))?.text).toBe('▸ wt-6 · step-6')
    expect(world.asked.length).toBe(1)
    // Opening its row asks for its branch too.
    at('wt-6').branch = 'main'
    await ui.press({ key: 'folder:wt-6' })
    expect((await ui.find({ key: 'folder:wt-6' }))?.text).toBe('▾ wt-6 · main')
    await ui.unmount()
  })

  test('a chat with no window reads no folder and starts no program; one whose panes cannot be listed keeps what it shows', async ($, on) => {
    const clock = mock.clock(on)
    const world = pc()
    world.hasNoWindow = true
    stand(on, world)
    await $.session.start({ cwd: world.root, ...START })
    await clock.advance(120_000)
    await $.turn.complete(END)
    await rest()
    expect(world.reads.filter(path => path.includes('wt-') || path === 'D:/Work/project')).toEqual([])
    expect(world.asked).toEqual([])
    expect(world.opened).toEqual([])
    // /git reads them then, opens the pane, and from then on it is kept in step.
    const answer = await $.command.run({ command: 'git', args: '', ...ASKED })
    expect(answer.text).toContain('wt-7: step-7')
    const at = world.repos['D:/Work/project/wt-7'] as Repo
    at.branch = 'step-new'
    world.panesFail = true
    await clock.advance(30_000)
    await rest()
    world.panesFail = false
    const ui = await $.ui.mount({ plugin: 'workers', surface: 'desktop', ...PANE })
    expect((await ui.find({ key: 'folder:wt-7' }))?.text).toBe('▸ wt-7 · step-7')
    await clock.advance(30_000)
    await rest()
    expect((await ui.find({ key: 'folder:wt-7' }))?.text).toBe('▸ wt-7 · step-new')
    await ui.unmount()
  })

  test('a pane that stayed open over a load of the mod is kept in step by the new copy', async ($, on) => {
    const clock = mock.clock(on)
    const world = pc()
    // The chat has no window just now, and the engine still lists its pane.
    world.hasNoWindow = true
    world.pane = { isShown: false, isPlaced: false }
    stand(on, world)
    await $.session.start({ cwd: world.root, ...START })
    await clock.advance(60_000)
    await rest()
    expect(world.reads.filter(path => path.includes('wt-'))).toEqual([])
    world.pane = { isShown: true, isPlaced: true }
    await clock.advance(30_000)
    await rest()
    const ui = await $.ui.mount({ plugin: 'workers', surface: 'desktop', ...PANE })
    expect((await ui.find({ key: 'folder:wt-7' }))?.text).toBe('▸ wt-7 · step-7')
    expect(world.asked).toEqual([])
    await ui.unmount()
  })
})
