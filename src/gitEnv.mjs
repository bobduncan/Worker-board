// F125 (2026-12-01): a git that finds one of these variables in its environment works on the repository it names, whatever folder it
// was started for (also with `-C`). A measurement gave its tests a GIT_DIR of the board's real repository: tests that make a
// repository of their own wrote their settings, commits and branches there. This is the one list of those variables, and an import of
// this file takes them out of the process (its last line), and so out of all it starts. Every file that starts git imports it
// first (test/gitEnvGuard.test.mjs), before any other import could start one. A call that needs such a variable gives it to that call alone.
// tools/one-at-a-time.mjs, which is also copied into the game, has the same list, and so do land.ps1 and install.ps1 (test/gitEnv.test.mjs).

/**
 * The variables that say which repository git works on, or which part of it: git's own list of them (`git rev-parse --local-env-vars`),
 * and GIT_NAMESPACE. Left alone: what names no repository (GIT_EDITOR, GIT_SSH, ...), and GIT_CONFIG_GLOBAL and
 * GIT_CONFIG_NOSYSTEM, which choose the PC's own settings and keep a test away from the person's.
 */
export const GIT_PLACE = [
  'GIT_DIR', 'GIT_WORK_TREE', 'GIT_IMPLICIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_PREFIX', 'GIT_NAMESPACE',
  'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_SHALLOW_FILE', 'GIT_GRAFT_FILE', 'GIT_NO_REPLACE_OBJECTS', 'GIT_REPLACE_REF_BASE',
  'GIT_CONFIG', 'GIT_CONFIG_PARAMETERS', 'GIT_CONFIG_COUNT',
]

/** Whether `name` is one of them, in any letter case (Windows has one variable for all of them), or a setting GIT_CONFIG_COUNT counts. */
export const isGitPlace = name => GIT_PLACE.includes(name.toUpperCase()) || /^GIT_CONFIG_(?:KEY|VALUE)_\d+$/i.test(name)

/** Takes them out of `env` itself (a process's own environment: every program it starts after this is without them). */
export function clearGitPlace(env = process.env) {
  for (const name of Object.keys(env)) if (isGitPlace(name)) delete env[name]
  return env
}

clearGitPlace()
