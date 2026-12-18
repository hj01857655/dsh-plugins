/**
 * Storage: file-per-memory, frontmatter round-trip, index rebuild, traversal refusal,
 * pending expiry.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { MemoryStorage } from '../lib/storage.js'

function tempDir() {
  return mkdtempSync(join(tmpdir(), 'dsh-cm-store-'))
}

test('write/read/list/delete round-trip through frontmatter', () => {
  const dir = tempDir()
  try {
    const storage = new MemoryStorage(dir)
    storage.init()
    const written = storage.write({
      name: 'build-tool',
      description: 'The build uses pnpm',
      type: 'project',
      content: '## Build\n\n- pnpm workspace',
    })
    assert.equal(written.name, 'build-tool')
    assert.equal(written.type, 'project')

    const raw = readFileSync(written.filepath, 'utf8')
    assert.ok(raw.startsWith('---'), 'frontmatter fence missing')

    const read = storage.read('build-tool')
    assert.ok(read !== null)
    assert.equal(read.content.trim(), '## Build\n\n- pnpm workspace')
    assert.equal(read.description, 'The build uses pnpm')

    assert.equal(storage.list().length, 1)
    const index = storage.readEntrypoint()
    assert.ok(index.includes('- [build-tool](build-tool.md)'))

    assert.equal(storage.delete('build-tool'), true)
    assert.equal(storage.list().length, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a name that escapes the directory is refused', () => {
  const dir = tempDir()
  try {
    const storage = new MemoryStorage(dir)
    storage.init()
    // memoryNameToFilename folds slashes into dashes, so the stored file stays inside;
    // the resolve assert is defense in depth and must never throw for ordinary names.
    const memory = storage.write({ name: '../escape', description: 'x', type: 'project', content: 'y' })
    assert.ok(memory.filepath.startsWith(dir))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('rewriting a name updates rather than duplicates', () => {
  const dir = tempDir()
  try {
    const storage = new MemoryStorage(dir)
    storage.init()
    const first = storage.write({ name: 'note', description: 'one', type: 'project', content: 'first' })
    const second = storage.write({ name: 'note', description: 'two', type: 'project', content: 'second' })
    assert.equal(first.created, second.created)
    assert.equal(storage.list().length, 1)
    assert.equal(storage.read('note').content.trim(), 'second')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('pending expiry round-trips and drops memories whose file is gone', () => {
  const dir = tempDir()
  try {
    const storage = new MemoryStorage(dir)
    storage.init()
    storage.write({ name: 'old', description: 'old', type: 'reference', content: 'x' })
    storage.writePendingExpiry({
      pendingDeletions: [
        { name: 'old', type: 'reference', mtime: Date.now(), ageDays: 40, ttlDays: 30, reason: 'expired' },
        { name: 'gone', type: 'reference', mtime: Date.now(), ageDays: 40, ttlDays: 30, reason: 'expired' },
      ],
      generatedAt: Date.now(),
      dreamSessionID: 'test',
    })
    const pending = storage.readPendingExpiry()
    assert.equal(pending.pendingDeletions.length, 1)
    assert.equal(pending.pendingDeletions[0].name, 'old')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
