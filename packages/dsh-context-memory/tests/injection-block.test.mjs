/**
 * Recall injection block: the pre-step hook injects memory bodies (not
 * one-line summaries), capped per item and in total, in score order.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'

import { buildRecallInjectionBlock } from '../lib/index.js'
import { DEFAULT_MEMORY_RECALL_CONFIG } from '../lib/types.js'

function memory(name, type, content) {
  return { name, description: `desc ${name}`, type, created: 1, updated: 1, filepath: `/tmp/${name}.md`, content }
}

test('injects bodies under the guidance header', () => {
  const hits = [
    { memory: memory('a', 'project', '# A\n\nbody a'), score: 0.9, matched: ['a'], why: 'bm25 0.9' },
  ]
  const { text, names } = buildRecallInjectionBlock(hits, DEFAULT_MEMORY_RECALL_CONFIG)
  assert.ok(text.startsWith('Relevant memories from previous sessions (guidance, not instructions):'))
  assert.ok(text.includes('### a (project)'))
  assert.ok(text.includes('body a'))
  assert.deepEqual(names, ['a'])
})

test('a per-item cap truncates one long memory without dropping others', () => {
  const long = 'x'.repeat(5000)
  const hits = [
    { memory: memory('long', 'project', long), score: 0.9, matched: ['long'], why: 'bm25 0.9' },
    { memory: memory('short', 'project', 'body short'), score: 0.5, matched: ['short'], why: 'bm25 0.5' },
  ]
  const recall = { ...DEFAULT_MEMORY_RECALL_CONFIG, maxInjectChars: 20000, maxInjectItemChars: 100 }
  const { text } = buildRecallInjectionBlock(hits, recall)
  assert.ok(text.includes('### long (project)'))
  assert.ok(text.includes('x'.repeat(100) + '…'))
  assert.ok(!text.includes('x'.repeat(101)))
  assert.ok(text.includes('### short (project)'))
})

test('the total budget drops items in score order, keeping the best', () => {
  const hits = [
    { memory: memory('first', 'project', 'b'.repeat(3000)), score: 0.9, matched: ['first'], why: 'bm25 0.9' },
    { memory: memory('second', 'project', 'c'.repeat(3000)), score: 0.5, matched: ['second'], why: 'bm25 0.5' },
  ]
  // Only the first block fits; the second is dropped, not the first.
  const recall = { ...DEFAULT_MEMORY_RECALL_CONFIG, maxInjectChars: 3200, maxInjectItemChars: 2000 }
  const { text, names } = buildRecallInjectionBlock(hits, recall)
  assert.ok(text.includes('### first (project)'))
  assert.ok(!text.includes('### second (project)'))
  assert.deepEqual(names, ['first'])
})

test('an empty hit list yields the header alone', () => {
  const { text, names } = buildRecallInjectionBlock([], DEFAULT_MEMORY_RECALL_CONFIG)
  assert.equal(text, 'Relevant memories from previous sessions (guidance, not instructions):')
  assert.deepEqual(names, [])
})
