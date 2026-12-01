// F125: the first import of every test file (and test helper) that starts git. It takes every variable that could point git at another
// repository (src/gitEnv.mjs) out of this process, and so out of all it starts, boards too. Imports run in their order, so no other
// import has started a git before it. test/gitEnvGuard.test.mjs fails a file that starts git without it.
import { clearGitPlace } from '../src/gitEnv.mjs'

clearGitPlace()
