/**
 * Lazy retrieval cache (P3): `agent/pre-step` runs per step, so the retrieval
 * object must rebuild only when its config fingerprint changes — a 100-step
 * session pays one build, not one per step.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'

import { RetrievalCache, retrievalFingerprint } from '../lib/retrieval-cache.js'

test('100 steps with unchanged config rebuild exactly once', () => {
  let builds = 0
  const cache = new RetrievalCache(() => {
    builds += 1
    return { id: builds }
  })
  const deps = { recall: { topK: 5 }, semantic: { enabled: true } }
  for (let step = 0; step < 100; step += 1) {
    const value = cache.get(deps)
    assert.equal(value.id, 1)
  }
  assert.equal(builds, 1)
})

test('a config change triggers exactly one rebuild on the next step', () => {
  let builds = 0
  const cache = new RetrievalCache(() => {
    builds += 1
    return { id: builds }
  })
  const before = { recall: { topK: 5 }, semantic: { enabled: true } }
  const after = { recall: { topK: 8 }, semantic: { enabled: true } }
  assert.equal(cache.get(before).id, 1)
  for (let step = 0; step < 100; step += 1) assert.equal(cache.get(before).id, 1)
  assert.equal(builds, 1)
  assert.equal(cache.get(after).id, 2)
  assert.equal(builds, 2)
  for (let step = 0; step < 100; step += 1) assert.equal(cache.get(after).id, 2)
  assert.equal(builds, 2)
})

test('the fingerprint is stable for equal inputs', () => {
  const a = retrievalFingerprint({ recall: { topK: 5 }, semantic: { timeoutMs: 1000 } })
  const b = retrievalFingerprint({ recall: { topK: 5 }, semantic: { timeoutMs: 1000 } })
  assert.equal(a, b)
  assert.notEqual(a, retrievalFingerprint({ recall: { topK: 6 }, semantic: { timeoutMs: 1000 } }))
  assert.notEqual(a, retrievalFingerprint({ recall: { topK: 5 }, semantic: { timeoutMs: 2000 } }))
})
