/**
 * Cross-process locks for extraction and consolidation.
 *
 * A PID lock file is the dsh-side equivalent of DevEco's `extractionLock` /
 * `consolidationLock`. It is advisory: a holder writes its PID and timestamp,
 * a contender treats a stale lock as free. Concurrent processes editing the
 * same memory directory otherwise interleave writes and produce a torn
 * MEMORY.md index.
 *
 * @module context-memory/locks
 */

import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export interface LockInfo {
  pid: number
  at: number
  kind: 'extraction' | 'dream'
  owner?: string
}

const LOCK_SUFFIX = '.lock.json'
const DEFAULT_STALE_MS = 30 * 60 * 1000

function lockPath(dir: string, kind: 'extraction' | 'dream'): string {
  return join(dir, `.${kind}${LOCK_SUFFIX}`)
}

/** Read the current holder, ignoring malformed files. */
export function readLock(dir: string, kind: 'extraction' | 'dream'): LockInfo | undefined {
  try {
    const parsed = JSON.parse(readFileSync(lockPath(dir, kind), 'utf8')) as Partial<LockInfo>
    if (typeof parsed.pid !== 'number' || typeof parsed.at !== 'number') return undefined
    return {
      pid: parsed.pid,
      at: parsed.at,
      kind: parsed.kind === kind ? parsed.kind : kind,
      ...(typeof parsed.owner === 'string' ? { owner: parsed.owner } : {}),
    }
  } catch {
    return undefined
  }
}

/** Whether the process that owns a lock is still alive. */
function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // EPERM means the process exists but belongs to another user: still alive.
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** Whether a lock has aged out or its owner is gone. */
export function isLockStale(info: LockInfo | undefined, staleMs = DEFAULT_STALE_MS): boolean {
  if (info === undefined) return true
  if (!pidAlive(info.pid)) return true
  return Date.now() - info.at > staleMs
}

/**
 * Try to acquire a lock atomically (`wx` fails when a file already exists).
 * A stale lock is removed first; a fresh lock held by a live process is refused.
 */
export function tryAcquireLock(
  dir: string,
  kind: 'extraction' | 'dream',
  owner?: string,
  staleMs = DEFAULT_STALE_MS,
): boolean {
  mkdirSync(dir, { recursive: true })
  const path = lockPath(dir, kind)
  const existing = readLock(dir, kind)
  if (existsSync(path)) {
    if (!isLockStale(existing, staleMs)) return false
    try { unlinkSync(path) } catch { return false }
  }
  const info: LockInfo = {
    pid: process.pid,
    at: Date.now(),
    kind,
    ...(owner === undefined ? {} : { owner }),
  }
  try {
    writeFileSync(path, `${JSON.stringify(info)}\n`, { encoding: 'utf8', flag: 'wx' })
    return true
  } catch {
    return false
  }
}

/** Release a lock only if this process still owns it. */
export function releaseLock(dir: string, kind: 'extraction' | 'dream'): void {
  const info = readLock(dir, kind)
  if (info !== undefined && info.pid !== process.pid) return
  try { unlinkSync(lockPath(dir, kind)) } catch { /* already released */ }
}
