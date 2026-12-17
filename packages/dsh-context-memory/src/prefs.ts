/**
 * The DevEco-style memory configuration file.
 *
 * Lives in the harness home beside the memory store, mirroring
 * DevEco's `memory-config.json` under its own config directory. A read-only
 * home is not an error — the plugin falls back to defaults and keeps working.
 *
 * @module context-memory/prefs
 */

import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

import { configDir } from './scope.js'

/** The DevEco-style memory configuration file. */
export function memoryConfigPath(): string {
  return join(configDir(), 'memory-config.json')
}

/** Read the raw memory-config.json, or an empty object. */
export function loadMemoryConfigFile(): Record<string, unknown> {
  try {
    const parsed = JSON.parse(readFileSync(memoryConfigPath(), 'utf8')) as unknown
    return typeof parsed === 'object' && parsed !== null ? parsed as Record<string, unknown> : {}
  } catch {
    return {}
  }
}

export function memoryConfigMtime(): number {
  try {
    return statSync(memoryConfigPath()).mtimeMs
  } catch {
    return 0
  }
}
