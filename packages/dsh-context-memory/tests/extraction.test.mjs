/**
 * Extraction / dream reply parsing.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'

import { parseDreamOutput, parseExtractionOutput } from '../lib/extraction.js'

test('parses a write operation', () => {
  const operations = parseExtractionOutput(JSON.stringify([
    { action: 'write', name: 'coding-style', description: 'prefers const', type: 'user', content: '## Style' },
  ]))
  assert.equal(operations.length, 1)
  assert.equal(operations[0].action, 'write')
  assert.equal(operations[0].name, 'coding-style')
})

test('parses a delete operation', () => {
  const operations = parseExtractionOutput(JSON.stringify([{ action: 'delete', name: 'obsolete' }]))
  assert.deepEqual(operations, [{ action: 'delete', name: 'obsolete' }])
})

test('drops malformed elements instead of failing the batch', () => {
  const operations = parseExtractionOutput(JSON.stringify([
    { action: 'write', name: 'ok', description: 'd', type: 'project', content: 'c' },
    { action: 'write', name: '', description: 'd', type: 'project', content: 'c' },
    { action: 'write', name: 'bad-type', description: 'd', type: 'wat', content: 'c' },
    { action: 'nope' },
  ]))
  assert.equal(operations.length, 1)
  assert.equal(operations[0].name, 'ok')
})

test('a reply with no JSON array throws', () => {
  assert.throws(() => parseExtractionOutput('nothing here'))
})

test('dream parsing returns operations and expired names', () => {
  const { operations, expired } = parseDreamOutput(JSON.stringify({
    operations: [{ action: 'delete', name: 'dup' }],
    expired: ['old-ref', 42, ''],
  }))
  assert.equal(operations.length, 1)
  assert.deepEqual(expired, ['old-ref'])
})

test('an empty array is a valid extraction answer', () => {
  assert.deepEqual(parseExtractionOutput('[]'), [])
})
