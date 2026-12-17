/**
 * Bounded containers (P2): FIFO eviction keeps long-lived processes from
 * accumulating per-session / per-project entries forever, and an evicted
 * entry must rebuild correctly on next access.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'

import { capFifo, capFifoSet } from '../lib/containers.js'

test('capFifo bounds the size and evicts the oldest entry', () => {
  const map = new Map()
  for (let i = 0; i < 100; i += 1) map.set(`k${i}`, i)
  capFifo(map, 64)
  assert.equal(map.size, 64)
  // Insertion order is preserved: k0..k35 were evicted, k36..k99 remain.
  assert.equal(map.get('k0'), undefined)
  assert.equal(map.get('k35'), undefined)
  assert.equal(map.get('k36'), 36)
  assert.equal(map.get('k99'), 99)
})

test('an evicted key rebuilds correctly on next access', () => {
  const map = new Map()
  map.set('project-a', 'storage-a')
  capFifo(map, 1)
  assert.equal(map.size, 1)
  assert.equal(map.get('project-a'), 'storage-a')
  // A different project evicts the first; the first rebuilds when it returns.
  map.set('project-b', 'storage-b')
  capFifo(map, 1)
  assert.equal(map.get('project-a'), undefined)
  map.set('project-a', 'storage-a-rebuilt')
  capFifo(map, 1)
  assert.equal(map.get('project-a'), 'storage-a-rebuilt')
  assert.equal(map.get('project-b'), undefined)
})

test('capFifo is a no-op under the limit', () => {
  const map = new Map([['a', 1], ['b', 2]])
  capFifo(map, 64)
  assert.deepEqual([...map.keys()], ['a', 'b'])
})

test('capFifoSet bounds the size and evicts the oldest entry', () => {
  const set = new Set()
  for (let i = 0; i < 2048; i += 1) set.add(`session-${i}`)
  capFifoSet(set, 1024)
  assert.equal(set.size, 1024)
  assert.equal(set.has('session-0'), false)
  assert.equal(set.has('session-1023'), false)
  assert.equal(set.has('session-1024'), true)
  assert.equal(set.has('session-2047'), true)
})

test('an evicted session id can be re-added', () => {
  const set = new Set(['s1', 's2'])
  capFifoSet(set, 1)
  assert.equal(set.has('s1'), false)
  set.add('s1')
  capFifoSet(set, 1)
  assert.equal(set.has('s1'), true)
  assert.equal(set.has('s2'), false)
})
