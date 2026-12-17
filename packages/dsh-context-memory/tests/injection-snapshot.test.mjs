/**
 * Injection snapshot: the rendered memory block is cached per session and only
 * re-rendered when the store's content changes, so the injected prefix stays
 * byte-identical across a session's requests (provider prompt-cache friendly).
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'

import { renderMemorySystemPrompt } from '../lib/storage.js'

function memory(name, description, updated) {
  return { name, description, type: 'project', created: 1, updated, filepath: `/tmp/${name}.md`, content: '' }
}

// Mirror the plugin's stamp: count + newest updated.
const stamp = (memories) => `${memories.length}:${memories.reduce((m, x) => Math.max(m, x.updated), 0)}`

test('identical content yields an identical stamp (snapshot stays valid)', () => {
  const a = [memory('a', 'x', 100), memory('b', 'y', 200)]
  const b = [memory('a', 'x', 100), memory('b', 'y', 200)]
  assert.equal(stamp(a), stamp(b))
})

test('a new or updated memory changes the stamp (snapshot invalidates)', () => {
  const base = [memory('a', 'x', 100)]
  assert.notEqual(stamp(base), stamp([...base, memory('b', 'y', 200)]))
  assert.notEqual(stamp(base), stamp([memory('a', 'x', 150)]))
})

test('the rendered block is deterministic for the same memories', () => {
  const memories = [memory('a', 'desc a', 100), memory('b', 'desc b', 200)]
  const one = renderMemorySystemPrompt(memories, '/tmp/MEMORY.md', false)
  const two = renderMemorySystemPrompt(memories, '/tmp/MEMORY.md', false)
  assert.equal(one, two)
})
