/**
 * Cumulative extraction threshold: ported from DevEco Code's extractionThreshold.ts.
 * Triggers only after N messages + M turns since last extraction.
 *
 * @module context-memory/extraction-threshold
 */

export interface ExtractionThresholdState {
  /** Last message UUID processed (cursor for deduplication). */
  lastExtractionMessageUuid: string | undefined
  /** Extraction in progress flag. */
  inProgress: boolean
  /** Turns since last extraction (for throttle). */
  turnsSinceLastExtraction: number
  /** Skill iterations since last review (for skill review threshold). */
  skill_iters_since_review: number
  /** Last message UUID of current extraction run (set before agent trigger, consumed on idle). */
  pendingLastMessageUuid: string | undefined
}

export const DEFAULT_EXTRACTION_THRESHOLD_STATE: ExtractionThresholdState = {
  lastExtractionMessageUuid: undefined,
  inProgress: false,
  turnsSinceLastExtraction: 0,
  skill_iters_since_review: 0,
  pendingLastMessageUuid: undefined,
}

export interface ExtractionConfig {
  enabled: boolean
  minMessages: number
  throttle: number
}

export const DEFAULT_EXTRACTION_CONFIG: ExtractionConfig = {
  enabled: true,
  minMessages: 5,
  throttle: 3,
}

export interface ThresholdCheckResult {
  shouldTrigger: boolean
  reason: string
  messageCount: number
  turnsSinceLastExtraction: number
  inProgress: boolean
  skill_iters_since_review: number
  skillThresholdMet: boolean
}

function buildThresholdResult(
  state: ExtractionThresholdState,
  shouldTrigger: boolean,
  reason: string,
  messageCount: number,
  skillThresholdMet: boolean,
): ThresholdCheckResult {
  return {
    shouldTrigger,
    reason,
    messageCount,
    turnsSinceLastExtraction: state.turnsSinceLastExtraction,
    inProgress: state.inProgress,
    skill_iters_since_review: state.skill_iters_since_review,
    skillThresholdMet,
  }
}

/**
 * Check if auto memory extraction should be triggered.
 *
 * Conditions:
 * 1. Not already in progress
 * 2. Minimum messages threshold met
 * 3. Throttle threshold met (turns since last extraction)
 */
export function shouldTriggerExtraction(
  state: ExtractionThresholdState,
  config: ExtractionConfig = DEFAULT_EXTRACTION_CONFIG,
  newMessageCount: number,
  skillAutoTrigger: boolean = false,
  skillReviewInterval: number = 5,
): ThresholdCheckResult {
  // Auto skill review is opt-in: enabling the skill system alone must not
  // start background reviews (DevEco trigger.ts parity).
  const skillThresholdMet = skillAutoTrigger && state.skill_iters_since_review >= skillReviewInterval
  const build = (trigger: boolean, reason: string) =>
    buildThresholdResult(state, trigger, reason, newMessageCount, skillThresholdMet)

  if (!config.enabled) { return build(false, "extraction_disabled") }
  if (state.inProgress) { return build(false, "extraction_in_progress") }
  if (newMessageCount < config.minMessages) {
    return build(false, "min_messages_not_met")
  }
  if (state.turnsSinceLastExtraction < config.throttle) {
    return build(false, "throttle_not_met")
  }
  return build(true, "threshold_met")
}

/**
 * Increment turn counter. Called after each assistant response.
 */
export function incrementTurnCounter(
  state: ExtractionThresholdState
): ExtractionThresholdState {
  return {
    ...state,
    turnsSinceLastExtraction: state.turnsSinceLastExtraction + 1,
  }
}

/**
 * Reset turn counter. Called after extraction completes.
 */
export function resetTurnCounter(
  state: ExtractionThresholdState
): ExtractionThresholdState {
  return {
    ...state,
    turnsSinceLastExtraction: 0,
  }
}

/**
 * Increment skill counter. Called after each tool execution (except skill-manage).
 */
export function incrementSkillCounter(
  state: ExtractionThresholdState
): ExtractionThresholdState {
  return {
    ...state,
    skill_iters_since_review: state.skill_iters_since_review + 1,
  }
}

/**
 * Reset skill counter. Called after skill-manage tool is used or skill review completes.
 */
export function resetSkillCounter(
  state: ExtractionThresholdState
): ExtractionThresholdState {
  return {
    ...state,
    skill_iters_since_review: 0,
  }
}

/**
 * Mark extraction as started. Sets inProgress flag to prevent concurrent extractions.
 */
export function markExtractionStarted(
  state: ExtractionThresholdState
): ExtractionThresholdState {
  return {
    ...state,
    inProgress: true,
  }
}

/**
 * Mark extraction as completed. Resets counters and updates cursor.
 */
export function markExtractionCompleted(
  state: ExtractionThresholdState,
  lastMessageUuid?: string
): ExtractionThresholdState {
  return {
    ...resetTurnCounter(state),
    inProgress: false,
    lastExtractionMessageUuid: lastMessageUuid || state.lastExtractionMessageUuid,
    pendingLastMessageUuid: undefined,
  }
}
