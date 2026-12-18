/**
 * Circuit breaker for the automatic memory background tasks (extraction, dream,
 * skill review).
 *
 * Ported from DevEco's `backgroundGuard`, adapted to dsh's LLM failure taxonomy.
 * When the account is out of quota or the credential is rejected, every
 * automatic request is bound to fail the same way; without a breaker the plugin
 * spends one doomed request per turn. The breaker pauses automatic triggers
 * until a user turn succeeds again. A plain failure (rate limit, transport,
 * timeout) never pauses — it simply waits for the next natural trigger.
 *
 * State is in memory, keyed by memory root (one per project); after a restart
 * the pipeline starts open and schedules normally.
 *
 * @module context-memory/background-guard
 */

/** Failure codes that mean "retrying will fail identically until the user acts". */
const PAUSE_CODES: ReadonlySet<string> = new Set([
  'ACCOUNT_QUOTA',
  'QUOTA',
  'AUTH',
  'ACCOUNT_TOKEN_INVALID',
  'ACCOUNT_SIGN_IN_REQUIRED',
  'MISSING_CREDENTIAL',
  'INVALID_CREDENTIAL',
])

export type BackgroundTaskState = 'succeeded' | 'failed' | 'credit_paused'

export interface BackgroundTaskStatus {
  state: BackgroundTaskState
  updatedAt: number
  reason?: string
}

const statusByRoot = new Map<string, BackgroundTaskStatus>()

export function getBackgroundTaskStatus(root: string): BackgroundTaskStatus {
  return statusByRoot.get(root) ?? { state: 'succeeded', updatedAt: 0 }
}

export function isCreditPaused(root: string): boolean {
  return getBackgroundTaskStatus(root).state === 'credit_paused'
}

/** Pause automatic tasks after a non-retryable quota/auth failure. */
export function pauseForCredit(root: string, reason: string): void {
  if (isCreditPaused(root)) return
  statusByRoot.set(root, { state: 'credit_paused', updatedAt: Date.now(), reason })
}

/** Resume after a user turn succeeds. Returns whether the breaker was open. */
export function resumeAutomaticTasks(root: string): boolean {
  if (!isCreditPaused(root)) return false
  statusByRoot.set(root, { state: 'succeeded', updatedAt: Date.now() })
  return true
}

/** Record a plain failure. Never pauses; only the credit breaker blocks. */
export function markBackgroundFailed(root: string, reason: string): void {
  if (isCreditPaused(root)) return
  statusByRoot.set(root, { state: 'failed', updatedAt: Date.now(), reason })
}

/** Why automatic triggers must stay closed now, or undefined when they may run. */
export function automaticSkipReason(root: string): 'credit_paused' | undefined {
  return isCreditPaused(root) ? 'credit_paused' : undefined
}

/** Whether an LLM failure code means the account needs the user to act. */
export function isPauseWorthyFailure(code: string | undefined): boolean {
  return code !== undefined && PAUSE_CODES.has(code)
}
