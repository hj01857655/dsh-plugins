/**
 * File-based memory storage (DevEco model).
 *
 * Each memory is one Markdown file with a YAML frontmatter block, under a store
 * directory, plus a `MEMORY.md` index that lists them. Recall counters ride in
 * `recalls.jsonl`.
 *
 * Writes are atomic (temp file + rename) so a crash cannot leave a half-written
 * memory. Names resolve to safe filenames; a name that would escape the memory
 * directory is refused.
 *
 * @module context-memory/storage
 */

import { createHash } from 'node:crypto'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { basename, join, resolve, sep } from 'node:path'

import type {
  AutoDreamState,
  Memory,
  MemoryConfig,
  MemoryExpiryConfig,
  MemoryFrontmatter,
  MemoryHeader,
  MemoryState,
  MemoryType,
  PendingExpiryFile,
} from './types.js'
import {
  DEFAULT_MEMORY_CONFIG,
  DEFAULT_TRUNCATION_CONFIG,
  MEMORY_TYPE_DESCRIPTIONS,
  MEMORY_SYSTEM_PROMPT_TEMPLATE,
  BEFORE_RECOMMENDING_SECTION,
  RELATIVE_DATE_RULE,
  type TruncationConfig,
} from './types.js'

import { findDuplicate, mergeContent } from './dedup.js'

export const ENTRYPOINT_NAME = 'MEMORY.md'
const RECALL_LOG = 'recalls.jsonl'
const PENDING_EXPIRY = '.pending-expiry.json'
const DREAM_STATE = '.auto-dream-state.json'

/** Longest memory name accepted. */
export const MEMORY_NAME_MAX_CHARS = 120

/** Frontmatter delimiters. */
const FRONTMATTER_FENCE = '---'

// ============================================================================
// Names and filenames
// ============================================================================

/** A filename-safe slug for a memory name, falling back to a hash. */
export function memoryNameToFilename(name: string): string {
  const slug = name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
  if (slug.length === 0) {
    return `${createHash('sha256').update(name).digest('hex').slice(0, 12)}.md`
  }
  return `${slug}.md`
}

/** One-line description: collapse newlines and trim. */
export function normalizeMemoryDescription(description: string): string {
  return description.replace(/\s*\n\s*/g, ' ').trim()
}

// ============================================================================
// Frontmatter
// ============================================================================

interface ParsedFrontmatter {
  frontmatter: Record<string, unknown>
  body: string
}

/**
 * Parse a transparent subset of YAML: scalars, booleans, numbers, and one level
 * of nested mapping (tolerated so older or hand-written files still load).
 */
export function parseFrontmatter(text: string): ParsedFrontmatter | null {
  if (!text.startsWith(FRONTMATTER_FENCE)) return null
  const lines = text.split('\n')
  if (lines[0]?.trim() !== FRONTMATTER_FENCE) return null
  let end = -1
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i]?.trim() === FRONTMATTER_FENCE) { end = i; break }
  }
  if (end === -1) return null
  const yaml = lines.slice(1, end)
  const body = lines.slice(end + 1).join('\n')
  const frontmatter: Record<string, unknown> = {}
  let current: Record<string, unknown> | undefined

  for (const rawLine of yaml) {
    const line = rawLine.replace(/\t/g, '  ')
    if (line.trim().length === 0 || line.trim().startsWith('#')) continue
    const indent = line.length - line.trimStart().length
    const content = line.trim()
    const colon = content.indexOf(':')
    if (colon === -1) continue
    const key = content.slice(0, colon).trim()
    const valueText = content.slice(colon + 1).trim()

    if (indent > 0 && current !== undefined) {
      current[key] = parseScalar(valueText)
      continue
    }
    if (valueText.length === 0) {
      const nested: Record<string, unknown> = {}
      frontmatter[key] = nested
      current = nested
      continue
    }
    frontmatter[key] = parseScalar(valueText)
    current = undefined
  }
  return { frontmatter, body }
}

function parseScalar(raw: string): unknown {
  if (raw === '' || raw === 'undefined' || raw === 'null' || raw === '~') return undefined
  if (raw === 'true') return true
  if (raw === 'false') return false
  const quoted = /^"(.*)"$/.exec(raw) ?? /^'(.*)'$/.exec(raw)
  if (quoted !== null) return quoted[1]
  if (/^-?\d+(?:\.\d+)?$/.test(raw)) return Number(raw)
  return raw
}

/** Serialize one frontmatter value (scalar or one-level mapping). */
function formatValue(key: string, value: unknown): string[] {
  if (typeof value === 'object' && value !== null) {
    const inner = Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined)
      .map(([innerKey, entry]) => `  ${innerKey}: ${serializeScalar(entry)}`)
    return [`${key}:`, ...inner]
  }
  return [`${key}: ${serializeScalar(value)}`]
}

function serializeScalar(value: unknown): string {
  if (typeof value === 'string') {
    return /^[\w .:/@+-]+$/.test(value) ? value : JSON.stringify(value)
  }
  return String(value)
}

/** Render a memory file: frontmatter + body. */
export function createMemoryContent(frontmatter: Record<string, unknown>, body: string): string {
  const lines: string[] = [FRONTMATTER_FENCE]
  for (const [key, value] of Object.entries(frontmatter)) {
    if (value === undefined) continue
    lines.push(...formatValue(key, value))
  }
  lines.push(FRONTMATTER_FENCE, '')
  lines.push(body.trim(), '')
  return lines.join('\n')
}

/** Whether a filename is a memory file (not the index, not a dotfile). */
export function isMemoryFile(filename: string): boolean {
  return filename.endsWith('.md') && filename !== ENTRYPOINT_NAME && !filename.startsWith('.')
}

// ============================================================================
// Truncation utilities
// ============================================================================

function containsChinese(text: string): boolean {
  return /[\u4e00-\u9fff\u3400-\u4dbf]/.test(text)
}

/** Estimate tokens for a string using the configured char-per-token ratios. */
export function estimateTokens(text: string, config: TruncationConfig = DEFAULT_TRUNCATION_CONFIG): number {
  if (text.length === 0) return 0
  const ratio = containsChinese(text) ? config.estimateRatio.chinese : config.estimateRatio.english
  return Math.ceil(text.length / ratio)
}

interface TruncatedMemory {
  header: MemoryHeader
  content: string
  tokens: number
  truncated: boolean
}

/** Truncate by type priority and a total token budget. */
export function truncateEntrypointContent(
  memories: Memory[],
  config: TruncationConfig = DEFAULT_TRUNCATION_CONFIG,
): TruncatedMemory[] {
  if (!config.enabled) {
    return memories.map((memory) => ({
      header: memory,
      content: memory.content,
      tokens: estimateTokens(memory.content, config),
      truncated: false,
    }))
  }
  const sorted = [...memories].sort((a, b) => (config.typePriority[b.type] ?? 0) - (config.typePriority[a.type] ?? 0))
  const out: TruncatedMemory[] = []
  let total = 0
  for (const memory of sorted) {
    const fullTokens = estimateTokens(memory.content, config)
    let content = memory.content
    let truncated = false
    let tokens = fullTokens
    if (fullTokens > config.maxTokensPerItem) {
      const ratio = containsChinese(memory.content) ? config.estimateRatio.chinese : config.estimateRatio.english
      content = `${memory.content.slice(0, config.maxTokensPerItem * ratio)}\n\n[...truncated...]`
      truncated = true
      tokens = estimateTokens(content, config)
    }
    if (total + tokens > config.maxTotalTokens) continue
    out.push({ header: memory, content, tokens, truncated })
    total += tokens
  }
  return out
}

// ============================================================================
// MemoryStorage
// ============================================================================

/** What a caller supplies to write a memory. */
export interface WriteInput {
  name: string
  description: string
  type: MemoryType
  content: string
  created?: number
  pin?: boolean
  ttl?: number
}

export class MemoryStorage {
  private readonly dir: string
  private readonly config: MemoryConfig
  private readonly expiry: MemoryExpiryConfig

  constructor(
    dir: string,
    config: Partial<MemoryConfig> = {},
  ) {
    this.config = { ...DEFAULT_MEMORY_CONFIG, ...config }
    this.expiry = { ...(config.expiry ?? DEFAULT_MEMORY_CONFIG.expiry!) } as MemoryExpiryConfig
    this.dir = dir
  }

  /** The directory holding this store's memories. */
  getMemoryPath(): string {
    return this.dir
  }

  /** The index file path. */
  getEntrypointPath(): string {
    return join(this.dir, ENTRYPOINT_NAME)
  }

  init(): void {
    mkdirSync(this.dir, { recursive: true })
    if (!existsSync(this.getEntrypointPath())) this.writeEntrypoint([])
  }

  /** Resolve a memory name to a path inside this directory; refuses traversal. */
  resolveMemoryFile(name: string): string {
    const filename = memoryNameToFilename(name)
    const root = resolve(this.dir)
    const filepath = resolve(root, filename)
    if (filepath === root || !filepath.startsWith(root + sep)) {
      throw new Error(`Memory name resolves outside the memory directory: ${JSON.stringify(name)}`)
    }
    return filepath
  }

  /** Read one memory by name. */
  read(name: string): Memory | null {
    let filepath: string
    try {
      filepath = this.resolveMemoryFile(name)
    } catch {
      return null
    }
    try {
      const text = readFileSync(filepath, 'utf8')
      const parsed = parseFrontmatter(text)
      if (parsed === null) return null
      return this.buildMemory(parsed.frontmatter, parsed.body, filepath)
    } catch {
      return null
    }
  }

  private buildMemory(frontmatter: Record<string, unknown>, body: string, filepath: string): Memory | null {
    const name = typeof frontmatter.name === 'string' ? frontmatter.name : undefined
    const type = frontmatter.type
    const description = frontmatter.description
    if (name === undefined || typeof description !== 'string' || !isType(type)) return null
    let mtime: number | undefined
    try { mtime = statSync(filepath).mtimeMs } catch { /* a missing stat is not fatal */ }
    const created = typeof frontmatter.created === 'number' ? frontmatter.created : (mtime ?? Date.now())
    const updated = typeof frontmatter.updated === 'number' ? frontmatter.updated : created
    const memory: Memory = {
      name,
      description,
      type,
      created,
      updated,
      content: body.trim(),
      filepath,
      ...(typeof frontmatter.pin === 'boolean' ? { pin: frontmatter.pin } : {}),
      ...(typeof frontmatter.ttl === 'number' ? { ttl: frontmatter.ttl } : {}),
      ...(mtime === undefined ? {} : { mtime }),
    }
    return memory
  }

  /** Write a new memory or update an existing one. */
  write(memory: WriteInput): Memory {
    const name = memory.name
    if (name.trim().length === 0) throw new Error('Memory name must not be empty')
    if (name.length > MEMORY_NAME_MAX_CHARS) throw new Error(`Memory name exceeds ${MEMORY_NAME_MAX_CHARS} characters`)
    const description = normalizeMemoryDescription(memory.description)
    if (description.length === 0) throw new Error('Memory description must not be empty')
    // A second name for the same claim must update the first record, not create
    // another file. Extraction models routinely restate one fact under several
    // names; identity by name alone produced five copies of "app.asar is read-only".
    const existing = this.read(name)
    const duplicate = existing ?? findDuplicate(this.list(), name, description)
    const targetName = duplicate?.name ?? name
    const filepath = this.resolveMemoryFile(targetName)
    const now = Date.now()
    // A rewrite keeps the memory's original creation time: re-stating a fact is not
    // the memory being new, and resetting it would let repeats outrank older records.
    const existingCreated = memory.created ?? existing?.created
    const created = existingCreated !== undefined && existingCreated <= now + 86400000 ? existingCreated : now
    // Explicit same-name writes (the panel editing a memory) replace its body. A
    // near-duplicate under a different name folds in as a refinement instead.
    const content = duplicate === undefined || duplicate.name === name
      ? memory.content
      : mergeContent(duplicate.content, memory.content)

    const frontmatter: MemoryFrontmatter = {
      name: targetName,
      description,
      type: memory.type,
      created,
      updated: now,
      ...(memory.pin === undefined ? {} : { pin: memory.pin }),
      ...(memory.ttl === undefined ? {} : { ttl: memory.ttl }),
    }

    const text = createMemoryContent(frontmatter as unknown as Record<string, unknown>, content)
    const temp = `${filepath}.${process.pid}.tmp`
    writeFileSync(temp, text, 'utf8')
    renameSync(temp, filepath)
    this.writeEntrypoint(this.list())
    return this.read(targetName) ?? { ...memory, name: targetName, filepath, created, updated: now, content }
  }

  /** Delete one memory by name. */
  delete(name: string): boolean {
    try {
      unlinkSync(this.resolveMemoryFile(name))
      this.writeEntrypoint(this.list())
      return true
    } catch {
      return false
    }
  }

  /** All memories in this store, newest first. */
  list(): Memory[] {
    let filenames: string[]
    try {
      filenames = readdirSync(this.dir).filter(isMemoryFile)
    } catch {
      return []
    }
    const memories: Memory[] = []
    for (const filename of filenames) {
      const filepath = join(this.dir, filename)
      try {
        const parsed = parseFrontmatter(readFileSync(filepath, 'utf8'))
        if (parsed === null) continue
        const memory = this.buildMemory(parsed.frontmatter, parsed.body, filepath)
        if (memory !== null) memories.push(memory)
      } catch {
        // A memory file that cannot be read is skipped rather than failing the list.
      }
    }
    return memories.sort((a, b) => (b.mtime ?? b.updated) - (a.mtime ?? a.updated)).slice(0, this.config.maxMemoryFiles)
  }

  /** Rebuild the MEMORY.md index from a directory scan. */
  writeEntrypoint(entries: Memory[]): void {
    const lines: string[] = ['# Memory Index', '', '## Memories', '']
    for (const entry of entries) {
      const filename = basename(entry.filepath)
      lines.push(`- [${entry.name}](${filename}) ${entry.description}`)
    }
    let content = lines.join('\n')
    const maxBytes = this.config.maxEntrypointBytes
    const maxLines = this.config.maxEntrypointLines
    let contentLines = content.split('\n')
    if (contentLines.length > maxLines) contentLines = contentLines.slice(0, maxLines)
    content = contentLines.join('\n')
    if (Buffer.byteLength(content, 'utf8') > maxBytes) {
      while (Buffer.byteLength(content, 'utf8') > maxBytes) content = content.slice(0, -100)
    }
    writeFileSync(this.getEntrypointPath(), `${content}\n`, 'utf8')
  }

  /** Read the index file. */
  readEntrypoint(): string {
    try { return readFileSync(this.getEntrypointPath(), 'utf8') } catch { return '' }
  }

  /** Statistics for the CLI and panel. */
  getStats(): { total: number; byType: Record<string, number>; oldest: number | null; newest: number | null } {
    const memories = this.list()
    const byType: Record<string, number> = {}
    for (const memory of memories) byType[memory.type] = (byType[memory.type] ?? 0) + 1
    const times = memories.map((memory) => memory.mtime ?? memory.updated)
    return {
      total: memories.length,
      byType,
      oldest: times.length > 0 ? Math.min(...times) : null,
      newest: times.length > 0 ? Math.max(...times) : null,
    }
  }

  /** Record that these memories were shown to a step. */
  recordRecall(names: readonly string[]): void {
    if (names.length === 0) return
    try {
      appendFileSync(join(this.dir, RECALL_LOG), `${JSON.stringify({ at: Date.now(), names })}\n`, 'utf8')
    } catch { /* counters are best-effort */ }
  }

  /** How many recall rows each memory name has — the panel's call counts.
   * Rows are aggregated on read, so the log keeps its append-only shape. */
  recallCounts(): Map<string, number> {
    const counts = new Map<string, number>()
    try {
      const rows = readFileSync(join(this.dir, RECALL_LOG), 'utf8').split('\n')
      for (const row of rows) {
        if (row.trim().length === 0) continue
        try {
          const parsed = JSON.parse(row) as { names?: unknown }
          if (!Array.isArray(parsed.names)) continue
          for (const name of parsed.names) {
            if (typeof name !== 'string') continue
            counts.set(name, (counts.get(name) ?? 0) + 1)
          }
        } catch { /* a torn row is skipped, the rest still counts */ }
      }
    } catch { /* no log yet: every count is 0 */ }
    return counts
  }

  // ─── Pending expiry ─

  readPendingExpiry(): PendingExpiryFile | null {
    try {
      const parsed = JSON.parse(readFileSync(join(this.dir, PENDING_EXPIRY), 'utf8')) as PendingExpiryFile
      if (!Array.isArray(parsed.pendingDeletions)) return null
      const existing = new Set(readdirSync(this.dir))
      parsed.pendingDeletions = parsed.pendingDeletions.filter((entry) => existing.has(memoryNameToFilename(entry.name)))
      return parsed
    } catch {
      return null
    }
  }

  writePendingExpiry(data: PendingExpiryFile): void {
    writeFileSync(join(this.dir, PENDING_EXPIRY), JSON.stringify(data, null, 2), 'utf8')
  }

  clearPendingExpiry(): void {
    try { unlinkSync(join(this.dir, PENDING_EXPIRY)) } catch { /* already gone */ }
  }

  // ─── Dream state ─

  readDreamState(): AutoDreamState {
    try {
      const parsed = JSON.parse(readFileSync(join(this.dir, DREAM_STATE), 'utf8')) as Partial<AutoDreamState>
      return {
        lastConsolidationAt: typeof parsed.lastConsolidationAt === 'number' ? parsed.lastConsolidationAt : 0,
        sessionCount: typeof parsed.sessionCount === 'number' ? parsed.sessionCount : 0,
        lastSessionScanAt: typeof parsed.lastSessionScanAt === 'number' ? parsed.lastSessionScanAt : 0,
        lastPid: typeof parsed.lastPid === 'number' ? parsed.lastPid : 0,
      }
    } catch {
      return { lastConsolidationAt: 0, sessionCount: 0, lastSessionScanAt: 0, lastPid: 0 }
    }
  }

  writeDreamState(state: AutoDreamState): void {
    writeFileSync(join(this.dir, DREAM_STATE), JSON.stringify(state, null, 2), 'utf8')
  }

  /** The expiry configuration this store uses. */
  expiryConfig(): MemoryExpiryConfig {
    return this.expiry
  }
}

function isType(value: unknown): value is MemoryType {
  return value === 'user' || value === 'feedback' || value === 'project' || value === 'reference'
}

// ============================================================================
// Index / prompt rendering
// ============================================================================

/** Build the MEMORY.md index text from active memories. */
export function buildMemoryIndexContent(memories: Memory[]): string {
  const lines = ['## Memories', '']
  for (const memory of memories) {
    const ageDays = memory.mtime === undefined ? 0 : Math.round((Date.now() - memory.mtime) / 86400000)
    const ageTag = ageDays > 1 ? ` (${ageDays}d old)` : ''
    lines.push(`- [${memory.name}](${basename(memory.filepath)}) ${memory.description}${ageTag}`)
  }
  return lines.join('\n')
}

/** Render the DevEco-style memory block for the system prompt. */
/** Neutralize `{{…}}` in memory-derived text: the section renderer
 * interpolates prompt variables, and a memory whose text carries a literal
 * `{{cwd}}` (captured from code or error dumps) would fail the whole run. */
function sanitizePromptText(text: string): string {
  return text.replace(/\{\{/g, '{ {')
}

export function renderMemorySystemPrompt(memories: Memory[], indexPath: string, truncated: boolean): string {
  const typeDescriptions = Object.entries(MEMORY_TYPE_DESCRIPTIONS)
    .map(([type, description]) => `### ${type}\n${description}`)
    .join('\n\n')
  const index = memories.length === 0
    ? 'No memories indexed yet.'
    : memories
      .map((memory) => {
        const ageDays = memory.mtime === undefined ? 0 : Math.round((Date.now() - memory.mtime) / 86400000)
        const ageTag = ageDays > 1 ? ` (${ageDays}d old)` : ''
        return `- **${memory.type}**: ${sanitizePromptText(memory.name)}${ageTag} — ${sanitizePromptText(memory.description)}`
      })
      .join('\n')
  const truncationNotice = truncated
    ? '\n\n**Note**: Memory content was truncated due to size limits. Lower priority memories may have been omitted.'
    : ''
  return MEMORY_SYSTEM_PROMPT_TEMPLATE
    .replace('{{memoryTypeDescriptions}}', typeDescriptions)
    .replace('{{memoryIndex}}', index)
    .replace('{{indexPath}}', indexPath)
    .replace('{{beforeRecommending}}', BEFORE_RECOMMENDING_SECTION)
    .replace('{{relativeDateRule}}', RELATIVE_DATE_RULE)
    .replace('{{memoryContent}}', `Relevant memories will be loaded automatically based on your questions. Use \`memory-search\` tool to search for specific memories.${truncationNotice}`)
}

export type { MemoryState }
