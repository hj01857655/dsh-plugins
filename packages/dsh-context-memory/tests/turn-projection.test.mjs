/**
 * Turn-text projection unit: pure fold over committed session events.
 *
 * apply must return the same state reference for events the unit ignores —
 * an unchanged reference produces zero downstream work.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'

import { turnTextProjectionDefinition } from '../lib/turn-projection.js'

const apply = turnTextProjectionDefinition.apply
const init = turnTextProjectionDefinition.init

const textBlock = (text) => [{ type: 'text', text }]

test('stateVersion is present for checkpoint invalidation', () => {
  assert.equal(typeof turnTextProjectionDefinition.stateVersion, 'number')
  assert.ok(turnTextProjectionDefinition.stateVersion >= 1)
})

test('init starts at turn -1 with no rows', () => {
  assert.deepEqual(init(undefined, 0), { turn: -1, rows: [] })
})

test('an uninteresting event returns the same state reference', () => {
  const state = init(undefined, 0)
  const result = apply(state, { type: 'step/start', data: {} })
  assert.equal(result, state)
})

test('a message event with no text returns the same state reference', () => {
  const state = init(undefined, 0)
  assert.equal(apply(state, { type: 'assistant/message', data: { message: { content: [{ type: 'image', image: 'x' }] } } }), state)
  assert.equal(apply(state, { type: 'assistant/message', data: {} }), state)
})

test('user/message carries content directly, others wrap it in message', () => {
  const state = apply(init(undefined, 0), { type: 'turn/start', data: { turn: 1 } })
  const afterUser = apply(state, { type: 'user/message', data: { content: textBlock('one question') } })
  assert.deepEqual(afterUser, { turn: 1, rows: [{ role: 'user', text: 'one question' }] })

  const afterAssistant = apply(afterUser, { type: 'assistant/message', data: { turn: 1, message: { content: textBlock('one answer') } } })
  assert.deepEqual(afterAssistant, {
    turn: 1,
    rows: [
      { role: 'user', text: 'one question' },
      { role: 'assistant', text: 'one answer' },
    ],
  })

  const afterTool = apply(afterAssistant, { type: 'tool/result', data: { turn: 1, message: { content: textBlock('tool output') } } })
  assert.equal(afterTool.rows.length, 3)
  assert.deepEqual(afterTool.rows[2], { role: 'tool', text: 'tool output' })
})

test('a turn/start resets the rows for the new turn', () => {
  let state = apply(init(undefined, 0), { type: 'turn/start', data: { turn: 1 } })
  state = apply(state, { type: 'user/message', data: { content: textBlock('q1') } })
  state = apply(state, { type: 'turn/start', data: { turn: 2 } })
  assert.deepEqual(state, { turn: 2, rows: [] })
  state = apply(state, { type: 'user/message', data: { content: textBlock('q2') } })
  assert.deepEqual(state, { turn: 2, rows: [{ role: 'user', text: 'q2' }] })
})

test('a repeated turn/start keeps the state reference', () => {
  const state = apply(init(undefined, 0), { type: 'turn/start', data: { turn: 1 } })
  assert.equal(apply(state, { type: 'turn/start', data: { turn: 1 } }), state)
})

test('a turn/start without a turn number keeps the state reference', () => {
  const fresh = init(undefined, 0)
  const state = apply(fresh, { type: 'turn/start', data: {} })
  assert.equal(state, fresh)
  assert.equal(apply(state, { type: 'turn/start', data: {} }), state)
})

test('tool results and assistant messages accumulate in order', () => {
  let state = apply(init(undefined, 0), { type: 'turn/start', data: { turn: 4 } })
  state = apply(state, { type: 'assistant/message', data: { message: { content: textBlock('a') } } })
  state = apply(state, { type: 'tool/result', data: { message: { content: textBlock('t') } } })
  state = apply(state, { type: 'assistant/message', data: { message: { content: textBlock('b') } } })
  assert.deepEqual(state.rows, [
    { role: 'assistant', text: 'a' },
    { role: 'tool', text: 't' },
    { role: 'assistant', text: 'b' },
  ])
})
