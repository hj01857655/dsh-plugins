/**
 * Automatic memory extraction (DevEco's extraction agent, in-process).
 *
 * DevEco forks a child session and lets an extraction agent call memory tools.
 * Inside a dsh plugin, the same job is done with one model call: the prompt
 * carries the conversation excerpt and the current memory list, and the reply
 * is a JSON operation list that this module validates and applies.
 *
 * The parser is strict by design. A malformed reply is reported as a failed
 * extraction rather than partially applied — half-writing a bad model response
 * is how a memory log fills with noise.
 *
 * @module context-memory/extraction
 */

import type { Memory, MemoryType } from './types.js'
import { MEMORY_TYPE_DESCRIPTIONS } from './types.js'

/** A model call the host provides (`ctx.llm.stream` assembled into one string). */
export interface LlmCaller {
  complete(prompt: string, options?: { timeoutMs?: number; signal?: AbortSignal }): Promise<string>
}

/** One memory operation produced by the model. */
export type ExtractionOperation =
  | { action: 'write'; name: string; description: string; type: MemoryType; content: string }
  | { action: 'delete'; name: string }

export interface ExtractionPromptContext {
  conversation: string
  currentMemories: Memory[]
  memoryRoot: string
}

export const EXTRACTION_PROMPT_VERSION = '2.0.0'

/** Build the extraction prompt. */
export function buildExtractionPrompt(context: ExtractionPromptContext): string {
  return [
    buildHeader(),
    buildConversation(context.conversation),
    buildTask(),
    buildExisting(context.currentMemories),
    buildTypes(),
    buildFormat(),
    buildConstraints(context.memoryRoot),
  ].join('\n\n')
}

/** The turn under analysis. Without this the model sees only instructions and
 * correctly answers "nothing to extract" — the conversation was never embedded. */
function buildConversation(conversation: string): string {
  return `## Conversation Excerpt\n\n${conversation}`
}

function buildHeader(): string {
  return `# Memory Extraction Agent

You are a memory extraction agent. Analyze the conversation excerpt below and extract durable memories that should be preserved for future sessions.

Focus on the MOST RECENT exchanges — the latest turns are the most likely to contain new information.`
}

function buildTask(): string {
  return `## Your Task

1. Identify valuable, durable information worth preserving
2. Check whether it already exists in the current memories (skip duplicates, update when refining)
3. Create a new memory or update an existing one

**Extract**:
- Explicitly stated preferences and working styles
- Important architectural decisions and their rationale
- Critical project constraints
- Behavioral feedback (do / don't, corrections)
- External resources and documentation links
- Terminology definitions ("X refers to Y")

**Rule-identification keywords**: 后续 / 默认 / 指的是 / 都是指 / remember / always / never / from now on.

**Skip**: temporary code snippets, one-time questions, debugging details that will not matter later, implementation details already in the code.`
}

function buildExisting(memories: Memory[]): string {
  if (memories.length === 0) return '## Current Memories\n\nNo memories exist yet.'
  const list = memories.map((memory, index) => `${index + 1}. **${memory.name}** (${memory.type}) — ${memory.description}`).join('\n')
  return `## Current Memories

The following memories already exist. Do not duplicate them; update the existing entry when the information refines it.

${list}`
}

function buildTypes(): string {
  const lines = ['## Memory Types', '']
  for (const [type, description] of Object.entries(MEMORY_TYPE_DESCRIPTIONS)) {
    lines.push(`### ${type}`, description, '')
  }
  return lines.join('\n')
}

function buildFormat(): string {
  return `## Output Format

Reply with ONLY a JSON array. No prose, no markdown fences.

Each element is one operation:

\`\`\`json
[
  {"action": "write", "name": "coding-style", "description": "User prefers const and arrow functions", "type": "user", "content": "## Coding Style\\n\\n- Use const over let\\n- Arrow functions for callbacks"},
  {"action": "delete", "name": "obsolete-note"}
]
\`\`\`

Rules:
- \`name\`: descriptive kebab-case, stable across writes (rewriting the same name updates that memory)
- \`description\`: one line, at most 80 characters
- \`type\`: one of user / feedback / project / reference
- \`content\`: Markdown body; keep it concise and actionable
- Use \`delete\` only when a current memory is now definitively wrong and nothing replaces it
- Record every durable signal in this turn: a preference the user stated, a correction of
  your behaviour, a decision together with its reason, a convention or constraint, or a
  project fact that a future session could not infer from the code
- Return \`[]\` ONLY when the turn contains none of those. A long, tool-heavy or hard to
  summarise turn is not a reason to return \`[]\``
}

function buildConstraints(memoryRoot: string): string {
  return `## Constraints

- A few valuable memories beat many trivial ones
- Only extract what a future session could act on
- Memory root (informational): ${memoryRoot}`
}

/**
 * Parse the model's reply into validated operations.
 *
 * Throws when the reply is not a JSON array. Individual malformed elements are
 * dropped rather than failing the whole batch: a good write should not be lost
 * because one element forgot a field.
 */
export function parseExtractionOutput(raw: string): ExtractionOperation[] {
  const match = /\[[\s\S]*\]/.exec(raw)
  if (match === null) throw new Error('extraction reply contained no JSON array')
  let parsed: unknown
  try {
    parsed = JSON.parse(match[0])
  } catch (error) {
    throw new Error(`extraction reply was not valid JSON: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (!Array.isArray(parsed)) throw new Error('extraction reply was not a JSON array')

  const operations: ExtractionOperation[] = []
  for (const item of parsed) {
    if (typeof item !== 'object' || item === null) continue
    const record = item as Record<string, unknown>
    if (record.action === 'delete') {
      if (typeof record.name === 'string' && record.name.trim().length > 0) {
        operations.push({ action: 'delete', name: record.name.trim() })
      }
      continue
    }
    if (record.action !== 'write') continue
    const name = typeof record.name === 'string' ? record.name.trim() : ''
    const description = typeof record.description === 'string' ? record.description.trim() : ''
    const content = typeof record.content === 'string' ? record.content.trim() : ''
    const type = record.type
    if (name.length === 0 || description.length === 0 || content.length === 0) continue
    if (type !== 'user' && type !== 'feedback' && type !== 'project' && type !== 'reference') continue
    operations.push({ action: 'write', name, description, type, content })
  }
  return operations
}

// ============================================================================
// Dream (consolidation)
// ============================================================================

export const DREAM_CONSOLIDATION_PROMPT_BASE = `# Dream: Memory Consolidation

You are a memory consolidation agent. Organize and optimize the project's memory files.

## Phase 1 - Orient
- Read the current memory index and memory files below
- Note themes, duplicates, and memories that look stale

## Phase 2 - Gather signal
- Identify memories that overlap, contradict, or have drifted from the current state
- Look for memories whose descriptions no longer match their content

## Phase 3 - Consolidate
- Merge overlapping memories into one file
- Update outdated facts
- Delete contradicted facts rather than keeping both versions
- Remove redundant content

## Phase 4 - Prune and index
- Keep descriptions short (under 80 characters)
- Convert relative dates to absolute dates
- Report expired memories (see expiry rules in the caller-provided section)`

export interface DreamPromptContext {
  memories: Memory[]
  expirySection: string
  sessionCount: number
  memoryRoot: string
}

/** Build the consolidation prompt. */
export function buildDreamPrompt(context: DreamPromptContext): string {
  const manifest = context.memories
    .map((memory) => `### ${memory.name} (${memory.type})\nDescription: ${memory.description}\n\n${memory.content}`)
    .join('\n\n---\n\n')
  return [
    DREAM_CONSOLIDATION_PROMPT_BASE,
    context.sessionCount > 0 ? `## Context\n\nThis consolidation runs after ${context.sessionCount} sessions. Prioritize recent signals.` : '',
    context.expirySection,
    `## Current Memories\n\n${manifest}`,
    buildDreamFormat(),
  ].filter((section) => section.length > 0).join('\n\n')
}

function buildDreamFormat(): string {
  return `## Output Format

Reply with ONLY a JSON object:

\`\`\`json
{
  "operations": [
    {"action": "write", "name": "merged-name", "description": "one line", "type": "project", "content": "## ..."},
    {"action": "delete", "name": "redundant-name"}
  ],
  "expired": ["memory-name-to-expire"]
}
\`\`\`

Rules:
- \`operations\`: the consolidations to apply (empty array when nothing to change)
- \`expired\`: names whose TTL has passed and that should be marked for deletion (two-step confirmation; do NOT delete them yourself)`
}

/** The TTL table + age table for the dream prompt. */
export function buildExpirySection(memories: Memory[], ttlByType: Record<string, number | null>): string {
  const now = Date.now()
  const rows = memories
    .filter((memory) => memory.pin !== true)
    .map((memory) => {
      const daysOld = memory.mtime === undefined ? Infinity : Math.round((now - memory.mtime) / 86400000)
      const ttlDays = memory.ttl ?? ttlByType[memory.type] ?? null
      const status = ttlDays === null ? 'OK' : (Number.isFinite(daysOld) && daysOld > ttlDays ? 'EXPIRED' : 'OK')
      return `| ${memory.name} | ${memory.type} | ${Number.isFinite(daysOld) ? daysOld : 'unknown'} | ${ttlDays === null ? '∞' : ttlDays} | ${status} |`
    })
    .join('\n')
  return `## Expiry Rules

| Type | Default TTL (days) |
|---|---|
| user | ${ttlByType.user === null ? '∞ (never)' : ttlByType.user} |
| feedback | ${ttlByType.feedback} |
| project | ${ttlByType.project} |
| reference | ${ttlByType.reference} |

\`pin: true\` never expires; a \`ttl\` field overrides the type default.

| Name | Type | Age (days) | TTL (days) | Status |
|---|---|---|---|---|
${rows}

Only list memories whose Status is EXPIRED in the \`expired\` array.`
}

/** Parse the dream reply. */
export function parseDreamOutput(raw: string): { operations: ExtractionOperation[]; expired: string[] } {
  const match = /\{[\s\S]*\}/.exec(raw)
  if (match === null) throw new Error('dream reply contained no JSON object')
  let parsed: unknown
  try {
    parsed = JSON.parse(match[0])
  } catch (error) {
    throw new Error(`dream reply was not valid JSON: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (typeof parsed !== 'object' || parsed === null) throw new Error('dream reply was not a JSON object')
  const record = parsed as Record<string, unknown>
  const operations = parseExtractionOutput(JSON.stringify(Array.isArray(record.operations) ? record.operations : []))
  const expired = Array.isArray(record.expired)
    ? record.expired.filter((name): name is string => typeof name === 'string' && name.trim().length > 0).map((name) => name.trim())
    : []
  return { operations, expired }
}
