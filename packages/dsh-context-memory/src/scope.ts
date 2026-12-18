/**
 * Where a memory lives.
 *
 * DevEco's default `storageMode: 'global'`: every project has one memory store
 * under the harness data directory, keyed by a slug of the project path. There
 * is no second, user-level store — the four `user`/`feedback`/`project`/
 * `reference` types are memory *types* inside the same store.
 *
 * @module context-memory/scope
 */

import { createHash } from 'node:crypto'
import { readdirSync, statSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'

import { dshHomePath } from '@deepseek-ai/dsh-home-paths'

/** Directory names that mark the top of a project, in probe order. */
export const PROJECT_ROOT_MARKERS = ['.git', 'pnpm-workspace.yaml'] as const

/** Where the DevEco-style `memory-config.json` lives. */
export function configDir(): string {
  return dshHomePath('context-memory')
}

/** Slug for a project ID, matching DevEco's `slugifyProjectID`. */
export function slugifyProjectID(id: string): string {
  const hash = createHash('sha256').update(id).digest('hex').slice(0, 12)
  const safeName = id
    .replace(/[\\/:]/g, '_')
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 64)
  return `${safeName}_${hash}`
}

/**
 * Find the top of the project containing `start`.
 *
 * Climb while the marker is absent; stop at the first directory that carries
 * one. Without a marker `start` is its own project.
 */
export function findProjectRoot(start: string): string {
  const origin = resolve(start)
  let current = origin
  for (;;) {
    for (const marker of PROJECT_ROOT_MARKERS) {
      if (exists(join(current, marker))) return current
    }
    const parent = dirname(current)
    if (parent === current) return origin
    current = parent
  }
}

/** `statSync` that answers a yes/no question without throwing on absence. */
function exists(path: string): boolean {
  try {
    statSync(path)
    return true
  } catch {
    return false
  }
}

/**
 * The single store for a project, under the plugin's own home directory.
 *
 * dsh plugins keep their data at `dshHomePath('<plugin>', …)` (see
 * `speech-to-text`, `office-kit`, `cua-mcp`), with no `data/` category layer.
 * Memories live beside `memory-config.json` under `~/.dsh/context-memory/`,
 * bucketed per project so two checkouts do not share a log — DevEco's global
 * mode, mapped onto the dsh home convention.
 */
export function globalStoreDir(cwd?: string): string {
  const root = findProjectRoot(cwd !== undefined && isAbsolute(cwd) ? cwd : resolve('.'))
  const id = root.replace(/\\/g, '/')
  return dshHomePath('context-memory', 'memory', slugifyProjectID(id))
}

/** One project store on disk: its slug directory and full path. */
export interface ProjectStore {
  slug: string
  path: string
}

/**
 * Every project store under the memory root, most recently written first.
 * Read-only enumeration for the panel's store switcher: a project with no
 * memories yet has no directory and simply does not appear.
 */
export function listProjectStores(): ProjectStore[] {
  const root = dshHomePath('context-memory', 'memory')
  const entries: ProjectStore[] = []
  let names: string[]
  try {
    names = readdirSync(root)
  } catch {
    return entries
  }
  for (const name of names) {
    const path = join(root, name)
    try {
      if (!statSync(path).isDirectory()) continue
    } catch {
      continue
    }
    entries.push({ slug: name, path })
  }
  entries.sort((a, b) => {
    try {
      return statSync(b.path).mtimeMs - statSync(a.path).mtimeMs
    } catch {
      return 0
    }
  })
  return entries
}
