/**
 * The DevEco-style memory configuration file.
 *
 * Lives in the harness home beside the memory store, mirroring
 * DevEco's `memory-config.json` under its own config directory. A read-only
 * home is not an error — the plugin falls back to defaults and keeps working.
 *
 * @module context-memory/prefs
 */

import { readFileSync, statSync, writeFileSync } from 'node:fs'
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

/** Write one dotted-key boolean into memory-config.json, creating the file
 * when absent. The whole file is re-serialized (the file is plugin-owned, so
 * reformatting is acceptable); the plugin hot-reloads on mtime change, so the
 * next request picks the new value up without a restart. */
export function writeMemoryConfigSwitch(key: string, value: boolean): void {
  const raw = loadMemoryConfigFile()
  let node: Record<string, unknown> = raw
  const parts = key.split('.')
  for (const part of parts.slice(0, -1)) {
    const next = node[part]
    if (typeof next !== 'object' || next === null) node[part] = {}
    node = node[part] as Record<string, unknown>
  }
  node[parts[parts.length - 1]] = value
  writeFileSync(memoryConfigPath(), `${JSON.stringify(raw, null, 2)}\n`, 'utf8')
}

export function memoryConfigMtime(): number {
  try {
    return statSync(memoryConfigPath()).mtimeMs
  } catch {
    return 0
  }
}
