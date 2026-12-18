/**
 * Per-session extraction cursors.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { claimTurn, lastExtractedTurn, readCursors, releaseTurn } from '../lib/cursor.js'

function freshDir() {
  return mkdtempSync(join(tmpdir(), 'ctxmem-cursor-'))
}

test('an unknown session has no extracted turn', () => {
  const dir = freshDir()
  assert.equal(lastExtractedTurn(dir, 's1'), -1)
  rmSync(dir, { recursive: true, force: true })
})

test('a turn is claimed exactly once', () => {
  const dir = freshDir()
  assert.equal(claimTurn(dir, 's1', 3), true)
  assert.equal(claimTurn(dir, 's1', 3), false)
  assert.equal(lastExtractedTurn(dir, 's1'), 3)
  rmSync(dir, { recursive: true, force: true })
})

test('an earlier turn is never re-claimed after a later one', () => {
  const dir = freshDir()
  claimTurn(dir, 's1', 5)
  assert.equal(claimTurn(dir, 's1', 4), false)
  rmSync(dir, { recursive: true, force: true })
})

test('sessions claim turns independently', () => {
  const dir = freshDir()
  claimTurn(dir, 's1', 2)
  claimTurn(dir, 's2', 7)
  assert.equal(lastExtractedTurn(dir, 's1'), 2)
  assert.equal(lastExtractedTurn(dir, 's2'), 7)
  rmSync(dir, { recursive: true, force: true })
})

test('release rolls the claim back so the turn can be retried', () => {
  const dir = freshDir()
  claimTurn(dir, 's1', 6)
  releaseTurn(dir, 's1', 6)
  assert.equal(lastExtractedTurn(dir, 's1'), -1)
  assert.equal(claimTurn(dir, 's1', 6), true)
  rmSync(dir, { recursive: true, force: true })
})

test('release only rolls back the claimed turn, not a newer one', () => {
  const dir = freshDir()
  claimTurn(dir, 's1', 6)
  claimTurn(dir, 's1', 8)
  releaseTurn(dir, 's1', 6)
  assert.equal(lastExtractedTurn(dir, 's1'), 8)
  rmSync(dir, { recursive: true, force: true })
})

test('a malformed cursor file starts clean', () => {
  const dir = freshDir()
  writeFileSync(join(dir, '.extraction-cursors.json'), 'garbage')
  assert.deepEqual(readCursors(dir), { sessions: {} })
  assert.equal(claimTurn(dir, 's1', 1), true)
  rmSync(dir, { recursive: true, force: true })
})
