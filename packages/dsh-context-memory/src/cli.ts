/**
 * Command-line entry.
 *
 * Uses the same storage and retrieval modules the host uses, without booting
 * dsh — so a project's memory can be inspected from a terminal or CI.
 *
 * @module context-memory/cli
 */

import { parseArgs } from 'node:util'

import { MemoryRetrieval } from './retrieval.js'
import { globalStoreDir } from './scope.js'
import { MemoryStorage } from './storage.js'
import { loadMemoryConfigFile, memoryConfigPath } from './prefs.js'
import { DEFAULT_MEMORY_RECALL_CONFIG, DEFAULT_SEMANTIC_SELECTION_CONFIG, type MemoryType } from './types.js'

function isType(value: string | undefined): value is MemoryType {
  return value === 'user' || value === 'feedback' || value === 'project' || value === 'reference'
}

export function run(argv: string[]): number {
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      type: { type: 'string' },
      description: { type: 'string' },
      name: { type: 'string' },
      limit: { type: 'string' },
      pin: { type: 'boolean' },
      ttl: { type: 'string' },
      cwd: { type: 'string' },
    },
  })
  // The store is keyed by project root; `--cwd` lets a caller inspect a project
  // other than the shell's, instead of silently reading the current directory's.
  const storage = new MemoryStorage(globalStoreDir(values.cwd))
  storage.init()
  const all = (): ReturnType<MemoryStorage['list']> => storage.list().sort((a, b) => (b.mtime ?? b.updated) - (a.mtime ?? a.updated))
  const command = positionals[0] ?? 'list'

  switch (command) {
    case 'remember': {
      const content = positionals.slice(1).join(' ')
      if (content.trim().length === 0) {
        console.log('Usage: dsh-context-memory remember "<content>" [--name <name>] [--type user|feedback|project|reference]')
        return 1
      }
      const name = values.name ?? (content.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || `memory-${Date.now()}`)
      try {
        const memory = storage.write({
          name,
          description: (values.description ?? content).slice(0, 120),
          type: isType(values.type) ? values.type : 'project',
          content,
          ...(values.pin === true ? { pin: true } : {}),
          ...(values.ttl === undefined ? {} : { ttl: Number(values.ttl) }),
        })
        console.log(`Remembered ${memory.name} [${memory.type}]: ${memory.description}`)
        return 0
      } catch (error) {
        console.error((error as Error).message)
        return 1
      }
    }

    case 'list': {
      const memories = all()
      if (memories.length === 0) {
        console.log('No memories recorded.')
        return 0
      }
      for (const memory of memories) {
        console.log(`${memory.name} [${memory.type}]  ${memory.description}`)
      }
      return 0
    }

    case 'recall': {
      const query = positionals.slice(1).join(' ')
      if (query.trim().length === 0) {
        console.log('Usage: dsh-context-memory recall "<query>"')
        return 1
      }
      const retrieval = new MemoryRetrieval(DEFAULT_MEMORY_RECALL_CONFIG, DEFAULT_SEMANTIC_SELECTION_CONFIG)
      const limit = values.limit === undefined ? 5 : Number(values.limit)
      const hits = retrieval.keywordSelection(retrieval.guidance(all()), query, Number.isFinite(limit) ? limit : 5)
      if (hits.length === 0) {
        console.log('Nothing relevant is remembered.')
        return 0
      }
      for (const hit of hits) {
        console.log(`${hit.score.toFixed(3)}  ${hit.memory.name} [${hit.memory.type}]: ${hit.memory.description}`)
        console.log(`         ${hit.why}`)
      }
      return 0
    }

    case 'forget': {
      const name = positionals[1] ?? values.name ?? ''
      if (name.length === 0) {
        console.log('Usage: dsh-context-memory forget <name>')
        return 1
      }
      const deleted = storage.delete(name)
      console.log(deleted ? `Deleted ${name}` : `No memory named ${name}`)
      return deleted ? 0 : 1
    }

    case 'config': {
      // The plugin's own switch set: each one's effective value (config file
      // wins, otherwise the plugin default), the dotted key, and the source.
      const raw = loadMemoryConfigFile()
      const read = (path: string): boolean | undefined => {
        let node: unknown = raw
        for (const part of path.split('.')) {
          if (typeof node !== 'object' || node === null) return undefined
          node = (node as Record<string, unknown>)[part]
        }
        return typeof node === 'boolean' ? node : undefined
      }
      const switches: Array<[string, string, boolean]> = [
        ['memory.enabled', 'Memory system (master switch)', true],
        ['memoryRecall.enabled', 'Recall injection', true],
        ['extraction.enabled', 'Auto extraction', true],
        ['autoDream.enabled', 'Auto dream', true],
        ['skills.enabled', 'Skill extraction (procedural memory)', false],
      ]
      for (const [key, label, fallback] of switches) {
        const value = read(key) ?? fallback
        const source = read(key) === undefined ? 'default' : 'config'
        console.log(`${value ? 'on ' : 'off'}  ${label.padEnd(38)} (${key}, ${source})`)
      }
      console.log(`\nconfig file: ${memoryConfigPath()}`)
      return 0
    }

    case 'stats': {
      const memories = all()
      const byType: Record<string, number> = {}
      for (const memory of memories) byType[memory.type] = (byType[memory.type] ?? 0) + 1
      console.log(`total ${memories.length}`)
      for (const [type, count] of Object.entries(byType)) console.log(`  ${type}: ${count}`)
      console.log(`memory store: ${storage.getMemoryPath()}`)
      const pending = storage.readPendingExpiry()?.pendingDeletions ?? []
      if (pending.length > 0) console.log(`pending expiry: ${pending.length} (approve with \`approve\`, keep with \`reject\`)`)
      return 0
    }

    case 'approve': {
      const pending = storage.readPendingExpiry()
      if (pending === null) { console.log('No pending expiry.'); return 0 }
      let deleted = 0
      for (const entry of pending.pendingDeletions) if (storage.delete(entry.name)) deleted += 1
      storage.clearPendingExpiry()
      console.log(`Deleted ${deleted} expired memory(ies).`)
      return 0
    }

    case 'reject': {
      storage.clearPendingExpiry()
      console.log('Pending expiry cleared; all memories kept.')
      return 0
    }

    case 'dream': {
      console.log('Consolidation needs a live agent (it makes a model call). Run /dream in a session, or call dream-trigger from the model.')
      return 1
    }

    case 'help':
    default:
      console.log('Usage: dsh-context-memory <command>')
      console.log('Commands:')
      console.log('  remember "<content>" --name <name> [--type user|feedback|project|reference]')
      console.log('  list                          list memories')
      console.log('  recall "<query>"              rank memories by relevance')
      console.log('  forget <name>                 delete a memory')
      console.log('  stats                         totals, types, store paths, pending expiry')
      console.log('  config                        the 7 memory switches (DevEco Memory settings panel)')
      console.log('  approve | reject              confirm or cancel pending TTL expiry')
      console.log(`\nmemory store: ${storage.getMemoryPath()}`)
      return 0
  }
}
