/**
 * A throwaway harness home for the lifetime of this test process.
 *
 * `globalStoreDir()` resolves under `dshPath('data', ...)`, which reads DSH_HOME at
 * call time. Pointing it at a fresh directory keeps tests independent of whatever
 * memories this machine happens to have, including across loaded-plugin tests.
 */

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach } from 'node:test'

const home = mkdtempSync(join(tmpdir(), 'context-memory-home-'))
process.env.DSH_HOME = home

/** Empty the data directory between tests. */
export function resetHome() {
  rmSync(join(home, 'data'), { recursive: true, force: true })
}

beforeEach(() => { resetHome() })
