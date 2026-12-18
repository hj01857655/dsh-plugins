/**
 * Per-session throttle with a global floor: one live session's activity must
 * not suppress another session's extraction inside its own window, while any
 * two runs anywhere stay at least `floorMs` apart (storm guard).
 * The clock is a parameter so tests inject fake time.
 */

export class SessionThrottle {
  private readonly lastAt = new Map<string, number>()
  // -Infinity so the first run anywhere always passes the floor.
  private anywhereAt = -Infinity

  constructor(private readonly floorMs: number) {}

  /** Whether `sessionId` may run now; stamps it when it does. */
  tryRun(sessionId: string, now: number, windowMs: number): boolean {
    // -Infinity so a session's first run always passes its own window.
    const lastSession = this.lastAt.get(sessionId) ?? -Infinity
    if (now - lastSession < windowMs) return false
    if (now - this.anywhereAt < this.floorMs) return false
    this.lastAt.set(sessionId, now)
    this.anywhereAt = now
    return true
  }

  /** Drop one session's stamps (agent disposal). */
  forget(sessionId: string): void {
    this.lastAt.delete(sessionId)
  }
}
