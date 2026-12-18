/**
 * Per-session extraction cursor.
 *
 * DevEco tracks the last extracted message UUID so a repeated turn does not
 * re-extract the same conversation. dsh gives us turn numbers instead, which
 * are stable within a session. The cursor is persisted under the memory root
 * so it survives restarts and is shared by every process using that store.
 *
 * @module context-memory/cursor
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import type { SessionId } from '@deepseek-ai/dsh-session'

const CURSOR_FILE = '.extraction-cursors.json'

export interface CursorFile {
  sessions: Record<string, { lastTurn: number; at: number }>
}

function cursorPath(dir: string): string {
  return join(dir, CURSOR_FILE)
}

export function readCursors(dir: string): CursorFile {
  try {
    const parsed = JSON.parse(readFileSync(cursorPath(dir), 'utf8')) as Partial<CursorFile>
    if (parsed.sessions === null || typeof parsed.sessions !== 'object') return { sessions: {} }
    return {
      sessions: Object.fromEntries(
        Object.entries(parsed.sessions).filter(
          ([, entry]) => entry !== null && typeof entry === 'object' && typeof entry.lastTurn === 'number',
        ),
      ),
    }
  } catch {
    return { sessions: {} }
  }
}

/** The last turn already extracted for a session, or -1. */
export function lastExtractedTurn(dir: string, session: SessionId): number {
  return readCursors(dir).sessions[session]?.lastTurn ?? -1
}

/**
 * Claim a turn for extraction. Returns false if an equal or later turn was
 * already claimed, so concurrent callers never extract the same turn twice.
 */
export function claimTurn(dir: string, session: SessionId, turn: number): boolean {
  const file = readCursors(dir)
  if ((file.sessions[session]?.lastTurn ?? -1) >= turn) return false
  file.sessions[session] = { lastTurn: turn, at: Date.now() }
  writeFileSync(cursorPath(dir), `${JSON.stringify(file, null, 2)}\n`, 'utf8')
  return true
}

/** Remove a claim so a failed extraction can be retried. */
export function releaseTurn(dir: string, session: SessionId, turn: number): void {
  const file = readCursors(dir)
  const entry = file.sessions[session]
  if (entry === undefined || entry.lastTurn !== turn) return
  if (!existsSync(cursorPath(dir))) return
  delete file.sessions[session]
  writeFileSync(cursorPath(dir), `${JSON.stringify(file, null, 2)}\n`, 'utf8')
}
