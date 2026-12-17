/**
 * Store location: one bucket per project under the plugin's own home dir.
 */

import './helpers/hermetic-home.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const { globalStoreDir, slugifyProjectID } = await import('../lib/scope.js')

function project(marker) {
  const dir = mkdtempSync(join(tmpdir(), `dsh-cm-project-${marker}-`))
  mkdirSync(join(dir, '.git'))
  return dir
}

test('the store lives under $DSH_HOME/context-memory/memory with a project-ID bucket', () => {
  const dir = project('a')
  const store = globalStoreDir(dir)
  const root = store.replace(/\\/g, '/')
  assert.ok(root.startsWith(`${process.env.DSH_HOME.replace(/\\/g, '/')}/context-memory/memory/`))
  assert.ok(root.endsWith('/' + slugifyProjectID(dir.replace(/\\/g, '/'))))
})

test('two projects get two buckets; the same project is stable', () => {
  const a = project('a')
  const b = project('b')
  assert.notEqual(globalStoreDir(a), globalStoreDir(b))
  assert.equal(globalStoreDir(a), globalStoreDir(join(a, 'deep', 'subdir')))
})
