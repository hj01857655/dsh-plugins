/**
 * Cross-process lock file behavior.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { isLockStale, readLock, releaseLock, tryAcquireLock } from '../lib/locks.js'

function freshDir() {
  return mkdtempSync(join(tmpdir(), 'ctxmem-lock-'))
}

test('a held lock refuses a second acquirer in the same process', () => {
  const dir = freshDir()
  assert.equal(tryAcquireLock(dir, 'extraction', 's1'), true)
  assert.equal(tryAcquireLock(dir, 'extraction', 's2'), false)
  releaseLock(dir, 'extraction')
  assert.equal(tryAcquireLock(dir, 'extraction', 's2'), true)
  releaseLock(dir, 'extraction')
  rmSync(dir, { recursive: true, force: true })
})

test('extraction and dream locks are independent', () => {
  const dir = freshDir()
  assert.equal(tryAcquireLock(dir, 'extraction'), true)
  assert.equal(tryAcquireLock(dir, 'dream'), true)
  releaseLock(dir, 'extraction')
  releaseLock(dir, 'dream')
  rmSync(dir, { recursive: true, force: true })
})

test('an aged lock is reclaimed', () => {
  const dir = freshDir()
  const path = join(dir, '.extraction.lock.json')
  writeFileSync(path, JSON.stringify({ pid: process.pid, at: Date.now() - 31 * 60 * 1000, kind: 'extraction' }))
  assert.equal(tryAcquireLock(dir, 'extraction'), true)
  releaseLock(dir, 'extraction')
  rmSync(dir, { recursive: true, force: true })
})

test('a lock with a custom stale window is reclaimed earlier', () => {
  const dir = freshDir()
  const path = join(dir, '.dream.lock.json')
  writeFileSync(path, JSON.stringify({ pid: process.pid, at: Date.now() - 60 * 1000, kind: 'dream' }))
  assert.equal(isLockStale(readLock(dir, 'dream'), 30 * 1000), true)
  assert.equal(tryAcquireLock(dir, 'dream', 'consolidation', 30 * 1000), true)
  releaseLock(dir, 'dream')
  rmSync(dir, { recursive: true, force: true })
})

test('a fresh lock owned by a live process is not stale', () => {
  const dir = freshDir()
  writeFileSync(join(dir, '.extraction.lock.json'), JSON.stringify({ pid: process.pid, at: Date.now(), kind: 'extraction' }))
  assert.equal(isLockStale(readLock(dir, 'extraction')), false)
  assert.equal(tryAcquireLock(dir, 'extraction'), false)
  rmSync(dir, { recursive: true, force: true })
})

test('malformed lock files are ignored', () => {
  const dir = freshDir()
  writeFileSync(join(dir, '.extraction.lock.json'), 'not json')
  assert.equal(readLock(dir, 'extraction'), undefined)
  assert.equal(isLockStale(undefined), true)
  assert.equal(tryAcquireLock(dir, 'extraction'), true)
  const info = JSON.parse(readFileSync(join(dir, '.extraction.lock.json'), 'utf8'))
  assert.equal(info.pid, process.pid)
  assert.equal(info.kind, 'extraction')
  releaseLock(dir, 'extraction')
  rmSync(dir, { recursive: true, force: true })
})

test('releaseLock keeps a lock owned by another pid', () => {
  const dir = freshDir()
  writeFileSync(join(dir, '.extraction.lock.json'), JSON.stringify({ pid: process.pid + 1, at: Date.now(), kind: 'extraction' }))
  releaseLock(dir, 'extraction')
  assert.equal(readLock(dir, 'extraction')?.pid, process.pid + 1)
  rmSync(dir, { recursive: true, force: true })
})
