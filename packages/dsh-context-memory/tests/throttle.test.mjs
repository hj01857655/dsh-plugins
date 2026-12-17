/**
 * Per-session throttle with a global floor (P1).
 *
 * One live session's activity must not suppress another session's
 * extraction/reverify inside its own window; any two runs anywhere stay
 * floorMs apart. The clock is injected, so these tests are deterministic.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'

import { SessionThrottle } from '../lib/throttle.js'

test('two alternating sessions each trigger once', () => {
  const throttle = new SessionThrottle(60_000)
  // Session A extracts at t=0; session B's own window has never run, and the
  // floor has passed by t=120s, so B extracts too; then A again at t=240s.
  assert.equal(throttle.tryRun('A', 0, 60_000), true)
  assert.equal(throttle.tryRun('B', 120_000, 60_000), true)
  assert.equal(throttle.tryRun('A', 240_000, 60_000), true)
})

test('one session does not suppress another inside its own window', () => {
  const throttle = new SessionThrottle(60_000)
  assert.equal(throttle.tryRun('A', 0, 60_000), true)
  // B never ran, but the global floor blocks it while A's run is fresh.
  assert.equal(throttle.tryRun('B', 30_000, 60_000), false)
  assert.equal(throttle.tryRun('B', 120_000, 60_000), true)
})

test('a session\'s consecutive turns stay throttled by its own window', () => {
  const throttle = new SessionThrottle(60_000)
  assert.equal(throttle.tryRun('A', 0, 60_000), true)
  assert.equal(throttle.tryRun('A', 30_000, 60_000), false)
  assert.equal(throttle.tryRun('A', 59_999, 60_000), false)
  assert.equal(throttle.tryRun('A', 60_000, 60_000), true)
})

test('the global floor keeps any two runs apart across sessions', () => {
  const throttle = new SessionThrottle(60_000)
  assert.equal(throttle.tryRun('A', 0, 0), true)
  // Even with A's own window expired, B waits out the floor.
  assert.equal(throttle.tryRun('B', 59_999, 0), false)
  assert.equal(throttle.tryRun('B', 60_000, 0), true)
})

test('a zero floor disables the cross-session guard', () => {
  const throttle = new SessionThrottle(0)
  assert.equal(throttle.tryRun('A', 0, 60_000), true)
  assert.equal(throttle.tryRun('B', 1, 60_000), true)
})

test('forget releases a session so it can run again immediately', () => {
  // Floor 0 isolates the per-session window: forget must clear A's own stamp.
  const throttle = new SessionThrottle(0)
  assert.equal(throttle.tryRun('A', 0, 60_000), true)
  assert.equal(throttle.tryRun('A', 1, 60_000), false)
  throttle.forget('A')
  assert.equal(throttle.tryRun('A', 1, 60_000), true)
})

test('a fresh session\'s first run always passes', () => {
  const throttle = new SessionThrottle(60_000)
  assert.equal(throttle.tryRun('latecomer', 5, 60_000), true)
})
