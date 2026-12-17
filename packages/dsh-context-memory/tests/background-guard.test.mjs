/**
 * Circuit breaker: quota/auth failures pause automatic tasks; transient ones do not.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  automaticSkipReason, isCreditPaused, isPauseWorthyFailure, pauseForCredit, resumeAutomaticTasks,
} from '../lib/background-guard.js'

test('quota and auth codes are pause-worthy; transient ones are not', () => {
  assert.equal(isPauseWorthyFailure('ACCOUNT_QUOTA'), true)
  assert.equal(isPauseWorthyFailure('QUOTA'), true)
  assert.equal(isPauseWorthyFailure('AUTH'), true)
  assert.equal(isPauseWorthyFailure('RATE_LIMIT'), false)
  assert.equal(isPauseWorthyFailure('TIMEOUT'), false)
  assert.equal(isPauseWorthyFailure('TRANSPORT'), false)
  assert.equal(isPauseWorthyFailure(undefined), false)
})

test('a pause blocks automatic triggers until a user turn resumes it', () => {
  const root = 'C:/proj/.dsh/memory/x'
  assert.equal(automaticSkipReason(root), undefined)
  pauseForCredit(root, 'ACCOUNT_QUOTA: out of credits')
  assert.equal(isCreditPaused(root), true)
  assert.equal(automaticSkipReason(root), 'credit_paused')
  assert.equal(resumeAutomaticTasks(root), true)
  assert.equal(automaticSkipReason(root), undefined)
  // Resuming an already-open breaker is a no-op.
  assert.equal(resumeAutomaticTasks(root), false)
})
