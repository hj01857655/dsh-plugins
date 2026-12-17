/**
 * Host half of dsh-context-memory.
 *
 * Full rewrite following DevEco Code's memory plugin architecture:
 *
 * - memories are typed Markdown files (`storage.ts`), not events
 * - the system prompt carries the memory index and explicit save triggers
 * - recall is BM25-ranked, optionally LLM-selected
 * - turn ends run automatic extraction; periodic gates run consolidation
 * - TTL expiry is two-step (`.pending-expiry.json` + approve/reject)
 *
 * @module context-memory/index
 */

import type { Context } from '@deepseek-ai/cordis'
import { z as zod } from 'zod'
import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { MessageId, TextBlock } from '@deepseek-ai/dsh-llm'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import type { Session, UserMessage } from '@deepseek-ai/dsh-session'

import type {} from '@deepseek-ai/dsh-system-prompt'
import type {} from '@deepseek-ai/dsh-working-directory'

import { normaliseSubject } from './identity.js'
import { canonicalStatement, noiseError, noiseVerdict } from './noise.js'
import { MemoryRetrieval, type SelectionResult, type SemanticSelector } from './retrieval.js'
import { globalStoreDir } from './scope.js'
import { recallSource, isRecallMessage } from './source.js'
import { registerMemoryRoutes } from './routes.js'
import { registerMemoryTools } from './tools.js'
import { runForkExtraction, removeChildSessionDir } from './fork-extraction.js'
import { SkillStore, SKILLS_GUIDANCE } from './skills.js'
import { runSkillReview, runCombinedReview, SKILL_REVIEW_PROMPT, COMBINED_REVIEW_PROMPT } from './skill-review.js'
import { automaticSkipReason, isPauseWorthyFailure, pauseForCredit, resumeAutomaticTasks } from './background-guard.js'
import {
  rowFromEvent,
  turnTextProjectionDefinition,
  type TurnProjectionState,
  type TurnTextRow,
} from './turn-projection.js'
import { RetrievalCache } from './retrieval-cache.js'
import { SessionThrottle } from './throttle.js'
import { capFifo, capFifoSet } from './containers.js'
import { claimTurn, releaseTurn } from './cursor.js'
import { tryAcquireLock, releaseLock } from './locks.js'
import {
  MemoryStorage,
  estimateTokens,
  renderMemorySystemPrompt,
} from './storage.js'
import {
  buildDreamPrompt,
  buildExpirySection,
  buildExtractionPrompt,
  parseDreamOutput,
  parseExtractionOutput,
  type ExtractionOperation,
  type LlmCaller,
} from './extraction.js'
import {
  loadMemoryConfigFile,
  memoryConfigMtime,
} from './prefs.js'
import type {
  AutoDreamConfig,
  ExtractionConfig,
  Memory,
  MemoryConfig,
  MemoryExpiryConfig,
  MemoryRecallConfig,
  MemoryType,
  PanelPayload,
  PendingExpiryEntry,
  RecallHit,
  SemanticSelectionConfig,
  SkillConfig,
} from './types.js'
import {
  DEFAULT_AUTO_DREAM_CONFIG,
  DEFAULT_EXTRACTION_CONFIG,
  DEFAULT_MEMORY_CONFIG,
  DEFAULT_MEMORY_EXPIRY_CONFIG,
  DEFAULT_MEMORY_RECALL_CONFIG,
  DEFAULT_SEMANTIC_SELECTION_CONFIG,
  DEFAULT_SKILL_CONFIG,
} from './types.js'

export const name = 'dsh-context-memory'

/** `agents` is read by the panel-facing storage resolution (panelStorage). */
export const inject: string[] = ['agents']

export interface RememberInput {
  name?: string
  description?: string
  type?: MemoryType
  content: string
  pin?: boolean
  ttl?: number
  source?: 'user' | 'agent' | 'plugin'
  /** Checkout the memory belongs to. Defaults to the active session's cwd. */
  cwd?: string
}

/** The service other plugins and the panel use. */
export interface MemoryService {
  list(): Memory[]
  panel(): Promise<PanelPayload>
  remember(input: RememberInput): Memory
  forget(name: string): boolean
  recall(query: string, limit?: number): Promise<RecallHit[]>
  locations(): { project: string }
  stats(): { total: number; byType: Record<string, number>; pendingExpiry: number; logPath: string; lastExtractionAt: number | null; lastConsolidationAt: number | null }
  dreamNow(force?: boolean): Promise<{ ok: boolean; reason?: string; written: number; deleted: number; expired: number }>
  approveExpiry(): number
  rejectExpiry(): boolean
  pendingExpiry(): PendingExpiryEntry[]
  /** Procedural memory: list stored skills from the global skills root. */
  listSkills(_cwd?: string): { name: string; description: string; whenToUse?: string }[]
  /** Procedural memory: read one skill in full, or undefined. */
  readSkill(name: string, cwd?: string): { name: string; description: string; whenToUse?: string; content: string } | undefined
  /** Procedural memory: create or update a skill. */
  writeSkill(input: { name: string; description: string; whenToUse?: string; content: string }, cwd?: string): { name: string }
  /** Procedural memory: delete a skill. */
  deleteSkill(name: string, cwd?: string): boolean
  /** Procedural memory: write a supporting file inside a skill directory. */
  writeSkillFile(name: string, filePath: string, content: string, cwd?: string): void
  /** Procedural memory: remove a supporting file from a skill directory. */
  removeSkillFile(name: string, filePath: string, cwd?: string): boolean
  /** Procedural memory: read a supporting file from a skill directory. */
  readSkillFile(name: string, filePath: string, cwd?: string): string | undefined
  /** Procedural memory: run a skill review now for the active session. */
  reviewSkillsNow(): Promise<{ ok: boolean; reason?: string; written: number }>
}

/**
 * Tunables live in `~/.dsh/context-memory/memory-config.json`, the DevEco
 * `memory-config.json` shape (memory / expiry / extraction / autoDream /
 * memoryRecall / semanticSelection), hot-reloaded on mtime change — the same
 * channel DevEco itself uses. This schema stays empty on purpose: it only
 * makes a malformed patch-layer `config:` row fail loudly at activation.
 */
const ConfigShapeSchema = zod.object({})

/**
 * A row that omits `config:` reaches activation as `undefined`, which a plain
 * object schema rejects. The default is this schema's own defaults, so a
 * config-less row activates cleanly.
 */
export const Config = ConfigShapeSchema.default(() => ConfigShapeSchema.parse({}))

export type ConfigShape = zod.infer<typeof Config>

/** Strip the verb from an explicit memory statement and infer its type. */
function explicitStatement(text: string): { content: string; type: MemoryType } | undefined {
  const body = canonicalStatement(text)
  if (body.length < 4) return undefined
  if (noiseVerdict(body) !== null) return undefined
  let type: MemoryType = 'project'
  if (/(?:偏好|喜欢|习惯|默认|prefer|preference|i like|always|以后|后续)/iu.test(text)) type = 'user'
  else if (/(?:不要|别|不能|禁止|never|don't|do not|must not)/iu.test(text)) type = 'feedback'
  return { content: body, type }
}

/** Derive a stable name from a statement. */
function nameFromText(text: string): string {
  const slug = normaliseSubject(text).replace(/\s+/g, '-').slice(0, 48)
  return slug.length > 0 ? slug : `memory-${Date.now()}`
}

interface RuntimeConfigs {
  memory: MemoryConfig
  expiry: MemoryExpiryConfig
  extraction: ExtractionConfig
  dream: AutoDreamConfig
  recall: MemoryRecallConfig
  semantic: SemanticSelectionConfig
  skill: SkillConfig
}

function mergeConfigs(raw: Record<string, unknown>): RuntimeConfigs {
  const autoMemory = (raw.autoMemory ?? {}) as Record<string, unknown>
  const memory: MemoryConfig = {
    ...DEFAULT_MEMORY_CONFIG,
    ...autoMemory,
    expiry: { ...DEFAULT_MEMORY_EXPIRY_CONFIG, ...(autoMemory.expiry as Record<string, unknown> | undefined) },
  } as MemoryConfig
  const expiry: MemoryExpiryConfig = {
    ...DEFAULT_MEMORY_EXPIRY_CONFIG,
    ...(autoMemory.expiry as Record<string, unknown> | undefined),
    ttlByType: {
      ...DEFAULT_MEMORY_EXPIRY_CONFIG.ttlByType,
      ...((autoMemory.expiry as Record<string, unknown> | undefined)?.ttlByType as Record<string, number | null> | undefined),
    },
  }
  const extraction: ExtractionConfig = { ...DEFAULT_EXTRACTION_CONFIG, ...(raw.extraction as Record<string, unknown> | undefined) } as ExtractionConfig
  const dream: AutoDreamConfig = { ...DEFAULT_AUTO_DREAM_CONFIG, ...(raw.autoDream as Record<string, unknown> | undefined) } as AutoDreamConfig
  const recall: MemoryRecallConfig = { ...DEFAULT_MEMORY_RECALL_CONFIG, ...(raw.memoryRecall as Record<string, unknown> | undefined) } as MemoryRecallConfig
  const semantic: SemanticSelectionConfig = { ...DEFAULT_SEMANTIC_SELECTION_CONFIG, ...(raw.semanticSelection as Record<string, unknown> | undefined) } as SemanticSelectionConfig
  const skill: SkillConfig = { ...DEFAULT_SKILL_CONFIG, ...(raw.skill as Record<string, unknown> | undefined) } as SkillConfig
  return { memory, expiry, extraction, dream, recall, semantic, skill }
}

export function apply(ctx: Context, config: Partial<ConfigShape> = {}): void {
  // Parsed here as well as at activation so a caller that invokes apply directly
  // — the CLI, the tests — gets the same validation.
  Config.parse(config)
  const instances = new Map<string, MemoryStorage>()

  /** Checkout of the most recent live session; the process cwd is the harness
   * launch directory and must never decide where a project memory is stored. */
  const activeCwd = (): string | undefined => {
    try { return ctx.agents.list()[0]?.session?.header.cwd } catch { return undefined }
  }

  // The cwd is resolved here, once, for every caller. A bare `storageFor()` used
  // to fall through to `globalStoreDir(undefined)` → the process cwd, splitting
  // writes into a second bucket (the profile directory). Defaulting to the active
  // session's checkout keeps every write and read on one store.
  const storageFor = (cwd?: string): MemoryStorage => {
    const dir = globalStoreDir(cwd ?? activeCwd())
    const existing = instances.get(dir)
    if (existing) return existing
    const created = new MemoryStorage(dir)
    created.init()
    instances.set(dir, created)
    // Bounded: sessions hopping across many projects must not grow this
    // forever; an evicted storage rebuilds on next access.
    capFifo(instances, 64)
    return created
  }

  /** Project store for panel-facing reads: the most recent live session's
   * checkout, not the host process's cwd (which is wherever the harness
   * happened to start and usually holds no memories at all). */
  const panelStorage = (): MemoryStorage => storageFor()

  const warn = (message: string): void => {
    try { ctx.logger('dsh-context-memory').warn(message) } catch { /* bare test context */ }
  }

  /**
   * Append one extraction attempt to a file the user can read. Extraction used to be
   * invisible: the turn advanced, the cursor moved, and nothing said why no memory
   * appeared. Diagnostics must never break extraction, so this is best-effort.
   */
  const reportExtraction = (dir: string, record: Record<string, unknown>): void => {
    try {
      appendFileSync(join(dir, '.extraction-report.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), ...record })}\n`)
    } catch { /* a read-only store must not turn into an extraction failure */ }
  }

  const cwdFor = async (agent: Agent | undefined, signal: AbortSignal): Promise<string | undefined> => {
    if (agent === undefined) return undefined
    try {
      const service = ctx.get('workingDirectory')
      if (service === undefined) return agent.session.header.cwd
      return (await service.ensure(agent, signal)) ?? agent.session.header.cwd
    } catch {
      return agent.session.header.cwd
    }
  }

  // ─── Config ─

  let configs = mergeConfigs(loadMemoryConfigFile())
  let configMtime = memoryConfigMtime()
  const refreshConfig = (): void => {
    const mtime = memoryConfigMtime()
    if (mtime === configMtime) return
    configMtime = mtime
    configs = mergeConfigs(loadMemoryConfigFile())
  }

  // Lazy retrieval cache: pre-step rebuilds only when the config fingerprint
  // changes, so a long session pays one build, not one per step.
  const retrievalCache = new RetrievalCache((deps) => new MemoryRetrieval(
    deps.recall as MemoryRecallConfig,
    deps.semantic as SemanticSelectionConfig,
    buildSelector(),
  ))

  /** Build the semantic selector from the host LLM service, when one exists. */
  function buildSelector(): SemanticSelector | undefined {
    return {
      async select(query, manifest, limit, signal): Promise<SelectionResult[]> {
        const caller = llmCallerFor(ctx.agents.list()[0])
        if (caller === undefined) return []
        const prompt = [
          'You are a memory selection agent. Given a user query and a list of available memories, select the most relevant ones.',
          '',
          '## User Query',
          query,
          '',
          '## Available Memories',
          manifest,
          '',
          `Select up to ${limit} most relevant memories. Output ONLY a JSON array like [{"name": "memory-name", "relevance": 0.9}]. No prose.`,
        ].join('\n')
        const reply = await caller.complete(prompt, {
          timeoutMs: configs.semantic.timeoutMs,
          ...(signal === undefined ? {} : { signal }),
        })
        const match = /\[[\s\S]*?\]/.exec(reply)
        if (match === null) return []
        try {
          const parsed = JSON.parse(match[0]) as unknown
          if (!Array.isArray(parsed)) return []
          return parsed
            .filter((item): item is { name: string; relevance: number } =>
              typeof item === 'object' && item !== null
              && typeof (item as { name?: unknown }).name === 'string'
              && typeof (item as { relevance?: unknown }).relevance === 'number')
            .map((item) => ({ name: item.name, relevance: Math.min(1, Math.max(0, item.relevance)) }))
        } catch {
          return []
        }
      },
    }
  }

  /** One-shot model call through the host LLM service, using the agent's model route. */
  function llmCallerFor(agent: Agent | undefined): LlmCaller | undefined {
    const llm = ctx.get('llm')
    if (llm === undefined || agent === undefined) return undefined
    const selection = agent.model.current()
    if (selection === undefined) return undefined
    return {
      async complete(prompt, options = {}) {
        const message = createUserMessage({ content: [{ type: 'text', text: prompt }], source: recallSource })
        let text = ''
        const chunks = llm.stream({
          provider: selection.provider,
          model: selection.model,
          messages: [message],
          ...(options.signal === undefined ? {} : { signal: options.signal }),
        })
        for await (const chunk of chunks) {
          if (chunk.type === 'text-delta') text += chunk.text
          // Surface a provider failure (rate limit, auth, quota) as itself. Left
          // unchecked, the empty text reads as "no JSON array" and hides the real
          // cause — the extraction report then blames the model's answer.
          else if (chunk.type === 'finish' && chunk.reason?.kind === 'error') {
            const failure = chunk.reason.failure as { message?: string; code?: string; status?: number } | undefined
            const error = new Error(failure?.message ?? failure?.code ?? 'llm stream failed') as Error & { code?: string }
            // Carry the provider-neutral code so the caller can tell a quota/auth
            // failure (pause the pipeline) from a transient one (just retry later).
            if (failure?.code !== undefined) error.code = failure.code
            throw error
          }
        }
        return text
      },
    }
  }

  // ─── Recall budgets (DevEco memoryRecall fields, hot-reloaded) ─

  // Keyed by session: a single shared array let a second live agent clear the
  // first agent's recall message out of its inbox before that agent consumed it.
  const injectedMessageIds = new Map<string, MessageId[]>()

  // ─── Extraction / dream throttles ─
  /** Global floor between any two extractions, storm guard across sessions. */
  const MIN_EXTRACTION_INTERVAL_MS = 60_000
  // Per-session throttle with a global floor: one session's activity must
  // not suppress another session's extraction (P1). The floor keeps any two
  // extractions apart across the whole process.
  const extractionThrottle = new SessionThrottle(MIN_EXTRACTION_INTERVAL_MS)
  // Display-only: the most recent extraction anywhere (the panel reads this).
  let lastExtractionAt = 0
  let lastConsolidationAt = 0
  let dreamRunning = false
  const sessionsSeen = new Set<string>()

  // Handle of the turn-text projection unit (assigned during registration).
  let turnProjectionHandle: { stateOf(session: Session): TurnProjectionState } | undefined

  /**
   * Fallback reader: fold the turn's own events straight from the log. Used when
   * no projection unit is mounted, so extraction never depends on an optional
   * service being present.
   */
  const readTurnRowsFromLog = (session: Session, turn: number): TurnTextRow[] => {
    const rows: TurnTextRow[] = []
    // The log cursor is brand-typed (SessionLogOffset on the session, SessionSeq
    // for eventAt), and brand arithmetic is not allowed; one cast keeps the walk
    // simple without weakening the public types.
    const lastOffset = session.seq as unknown as number
    for (let offset = lastOffset - 1; offset >= 0; offset -= 1) {
      const raw = session.eventAt(offset as unknown as Parameters<Session['eventAt']>[0])
      const event = raw as unknown as { type?: string; data?: unknown } | undefined
      if (event === undefined || event.type === undefined) break
      if (event.type === 'turn/start') {
        const started = (event.data as { turn?: number } | undefined)?.turn
        if (typeof started === 'number' && started !== turn) break
        continue
      }
      const row = rowFromEvent({ type: event.type, data: event.data })
      if (row !== undefined) rows.push(row)
    }
    return rows.reverse()
  }

  /** Read one turn's rows from the projection state, falling back to the log. */
  const readTurnRows = (session: Session, turn: number): TurnTextRow[] => {
    if (turnProjectionHandle === undefined) return readTurnRowsFromLog(session, turn)
    try {
      const state = turnProjectionHandle.stateOf(session)
      return state.turn === turn ? state.rows : []
    } catch (error) {
      warn(`turn text projection read failed, using the log scan: ${(error as Error).message}`)
      return readTurnRowsFromLog(session, turn)
    }
  }

  // ─── Service ─

  const allMemories = (): Memory[] => {
    // One global store per project, keyed by the active session's checkout.
    return panelStorage().list().sort((a, b) => (b.mtime ?? b.updated) - (a.mtime ?? a.updated))
  }

  const remember = (input: RememberInput): Memory => {
    const text = canonicalStatement(input.content)
    if (text.length === 0) throw new Error('cannot remember an empty statement')
    const noise = noiseVerdict(text)
    if (noise !== null) throw new Error(noiseError(noise))
    const storage = storageFor(input.cwd ?? activeCwd())
    const name = input.name ?? nameFromText(text)
    const description = (input.description ?? text.split('\n')[0] ?? '').slice(0, 120)
    return storage.write({
      name,
      description,
      type: input.type ?? 'project',
      content: input.content,
      ...(input.pin === undefined ? {} : { pin: input.pin }),
      ...(input.ttl === undefined ? {} : { ttl: input.ttl }),
    })
  }

  const pendingExpiryOf = (): PendingExpiryEntry[] => {
    return panelStorage().readPendingExpiry()?.pendingDeletions ?? []
  }

  const approveExpiry = (): number => {
    const storage = panelStorage()
    const pending = storage.readPendingExpiry()
    if (pending === null) return 0
    let deleted = 0
    for (const entry of pending.pendingDeletions) if (storage.delete(entry.name)) deleted += 1
    storage.clearPendingExpiry()
    return deleted
  }

  const rejectExpiry = (): boolean => {
    const storage = panelStorage()
    const had = storage.readPendingExpiry() !== null
    storage.clearPendingExpiry()
    return had
  }

  const applyOperations = (
    operations: ExtractionOperation[],
    conversation: string,
    cwd?: string,
  ): { written: number; deleted: number } => {
    let written = 0
    let deleted = 0
    for (const operation of operations) {
      try {
        if (operation.action === 'delete') {
          if (storageFor(cwd).delete(operation.name)) deleted += 1
          continue
        }
        const existing = allMemories().find((memory) => memory.name === operation.name)
        const storage = storageFor(cwd)
        const result = storage.write({
          name: operation.name,
          description: operation.description,
          type: operation.type,
          content: operation.content,
          ...(existing === undefined ? {} : { created: existing.created }),
        })
        // A write that folded into an existing memory (dedup) did not add a file;
        // count only genuine new records so the extraction report is not inflated.
        if (existing !== undefined || result.name === operation.name) written += 1
      } catch (error) {
        warn(`memory operation rejected (${operation.action} ${operation.name}): ${(error as Error).message}`)
      }
    }
    void conversation
    return { written, deleted }
  }

  const runExtraction = async (agent: Agent | undefined, session: Session, turn: number, rows: TurnTextRow[]): Promise<{ ok: boolean; reason?: string; written: number; deleted: number }> => {
    refreshConfig()
    const storage = storageFor(session.header.cwd)
    if (rows.length === 0) return { ok: false, reason: 'nothing to extract', written: 0, deleted: 0 }
    const conversation = rows.map((row) => `[${row.role}] ${row.text.slice(0, 4000)}`).join('\n\n')
    if (conversation.length < 16) return { ok: false, reason: 'nothing to extract', written: 0, deleted: 0 }

    // Cursor: never extract the same turn twice, across restarts or processes.
    // The claim is released on failure so a later trigger can still claim work.
    if (!claimTurn(storage.getMemoryPath(), session.id, turn)) {
      return { ok: false, reason: 'turn already extracted', written: 0, deleted: 0 }
    }
    // Lock: extraction and consolidation must never interleave in one store.
    if (!tryAcquireLock(storage.getMemoryPath(), 'extraction', session.id)) {
      releaseTurn(storage.getMemoryPath(), session.id, turn)
      return { ok: false, reason: 'extraction lock held', written: 0, deleted: 0 }
    }

    let succeeded = false
    try {
      const prompt = buildExtractionPrompt({
        conversation,
        currentMemories: allMemories(),
        memoryRoot: storage.getMemoryPath(),
      })

      // DevEco parity: a forked child agent performs the writes through scoped memory
      // tools. Fall back to the single-call JSON path when the host has no agent
      // factory (headless/CLI) or the fork fails, so extraction never silently
      // disappears.
      if (agent !== undefined && typeof ctx.agents.create === 'function') {
        try {
          const route = agent.model.current()
          const forked = await runForkExtraction(
            {
              session, prompt, service, timeoutMs: configs.extraction.extractionTimeoutMs,
              onDiagnostic: (note) => reportExtraction(storage.getMemoryPath(), { turn, stage: 'fork-diagnostic', note }),
              ...(route === undefined ? {} : { agentOptions: { provider: route.provider, model: route.model } }),
            },
            ctx,
          )
          if (forked.ok) {
            succeeded = true
            lastExtractionAt = Date.now()
            reportExtraction(storage.getMemoryPath(), { turn, stage: 'fork', ok: true, written: forked.written, deleted: forked.deleted })
            return forked
          }
          warn(`fork extraction failed (${forked.reason ?? 'unknown'}), using single-call fallback`)
          reportExtraction(storage.getMemoryPath(), { turn, stage: 'fork', ok: false, reason: forked.reason ?? 'unknown' })
        } catch (error) {
          warn(`fork extraction unavailable, using single-call fallback: ${(error as Error).message}`)
        }
      }

      const caller = llmCallerFor(agent)
      if (caller === undefined) return { ok: false, reason: 'no llm route', written: 0, deleted: 0 }
      let reply: string
      try {
        reply = await caller.complete(prompt, { timeoutMs: configs.extraction.extractionTimeoutMs })
      } catch (error) {
        const code = (error as { code?: string }).code
        if (isPauseWorthyFailure(code)) {
          pauseForCredit(storage.getMemoryPath(), `${code}: ${(error as Error).message}`)
          warn(`automatic memory paused — non-retryable ${code}`)
        }
        return { ok: false, reason: `llm call failed: ${(error as Error).message}`, written: 0, deleted: 0 }
      }
      let operations: ExtractionOperation[]
      try {
        operations = parseExtractionOutput(reply)
      } catch (error) {
        return { ok: false, reason: (error as Error).message, written: 0, deleted: 0 }
      }
      const applied = applyOperations(operations, conversation, session.header.cwd)
      succeeded = true
      lastExtractionAt = Date.now()
      return { ok: true, ...applied }
    } finally {
      if (!succeeded) releaseTurn(storage.getMemoryPath(), session.id, turn)
      releaseLock(storage.getMemoryPath(), 'extraction')
    }
  }

  const runDream = async (agent: Agent | undefined, force = false, cwd?: string): Promise<{ ok: boolean; reason?: string; written: number; deleted: number; expired: number }> => {
    refreshConfig()
    const storage = storageFor(cwd ?? activeCwd())
    const state = storage.readDreamState()
    if (!force) {
      const hoursSince = (Date.now() - state.lastConsolidationAt) / 3600000
      if (state.lastConsolidationAt !== 0 && hoursSince < configs.dream.minHours) return { ok: false, reason: 'time gate', written: 0, deleted: 0, expired: 0 }
      if (state.sessionCount < configs.dream.minSessions) return { ok: false, reason: 'session gate', written: 0, deleted: 0, expired: 0 }
    }
    const caller = llmCallerFor(agent)
    if (caller === undefined) return { ok: false, reason: 'no llm route', written: 0, deleted: 0, expired: 0 }
    if (dreamRunning) return { ok: false, reason: 'consolidation already running', written: 0, deleted: 0, expired: 0 }
    if (!tryAcquireLock(storage.getMemoryPath(), 'dream', 'consolidation', configs.dream.lockStaleMs)) {
      return { ok: false, reason: 'consolidation lock held by another process', written: 0, deleted: 0, expired: 0 }
    }
    dreamRunning = true
    try {
      const memories = allMemories()
      const expirySection = buildExpirySection(memories, configs.expiry.ttlByType as unknown as Record<string, number | null>)
      const prompt = buildDreamPrompt({ memories, expirySection, sessionCount: state.sessionCount, memoryRoot: storage.getMemoryPath() })
      const reply = await caller.complete(prompt, { timeoutMs: configs.dream.extractionTimeoutMs })
      const { operations, expired } = parseDreamOutput(reply)
      const applied = applyOperations(operations, '', cwd ?? activeCwd())
      // Mark expired memories for two-step deletion.
      if (expired.length > 0) {
        const pending = expired
          .map((name) => memories.find((memory) => memory.name === name))
          .filter((memory): memory is Memory => memory !== undefined && memory.pin !== true)
          .map((memory) => ({
            name: memory.name,
            type: memory.type,
            mtime: memory.mtime ?? memory.updated,
            ageDays: Math.round((Date.now() - (memory.mtime ?? memory.updated)) / 86400000),
            ttlDays: memory.ttl ?? (configs.expiry.ttlByType as unknown as Record<string, number | null>)[memory.type] ?? null,
            reason: 'expired',
          }))
        if (pending.length > 0) {
          storage.writePendingExpiry({ pendingDeletions: pending, generatedAt: Date.now(), dreamSessionID: 'plugin' })
        }
      }
      storage.writeDreamState({ ...state, lastConsolidationAt: Date.now(), sessionCount: 0, lastSessionScanAt: Date.now() })
      lastConsolidationAt = Date.now()
      return { ok: true, ...applied, expired: expired.length }
    } catch (error) {
      const code = (error as { code?: string }).code
      if (isPauseWorthyFailure(code)) pauseForCredit(storage.getMemoryPath(), `${code}: ${(error as Error).message}`)
      return { ok: false, reason: (error as Error).message, written: 0, deleted: 0, expired: 0 }
    } finally {
      dreamRunning = false
      releaseLock(storage.getMemoryPath(), 'dream')
    }
  }

  const service: MemoryService = {
    list: () => allMemories(),
    panel: async () => {
      const all = allMemories()
      const pendingExpiry = pendingExpiryOf()
      return {
        active: all,
        pendingExpiry,
        totals: {
          active: all.length,
          pendingExpiry: pendingExpiry.length,
        },
        lastExtractionAt: lastExtractionAt === 0 ? null : lastExtractionAt,
        lastConsolidationAt: lastConsolidationAt === 0 ? null : lastConsolidationAt,
        locations: { project: panelStorage().getMemoryPath() },
      }
    },
    remember,
    forget: (name) => panelStorage().delete(name),
    recall: async (query, limit) => {
      refreshConfig()
      const retrieval = retrievalCache.get({ recall: configs.recall, semantic: configs.semantic }) as MemoryRetrieval
      return retrieval.findRelevant(retrieval.guidance(allMemories()), query, { limit: limit ?? configs.recall.maxRecall })
    },
    locations: () => ({ project: panelStorage().getMemoryPath() }),
    stats: () => {
      const all = allMemories()
      const byType: Record<string, number> = {}
      for (const memory of all) byType[memory.type] = (byType[memory.type] ?? 0) + 1
      return {
        total: all.length,
        byType,
        pendingExpiry: pendingExpiryOf().length,
        logPath: panelStorage().getMemoryPath(),
        lastExtractionAt: lastExtractionAt === 0 ? null : lastExtractionAt,
        lastConsolidationAt: lastConsolidationAt === 0 ? null : lastConsolidationAt,
      }
    },
    dreamNow: async (force) => {
      const agent = ctx.agents.list()[0]
      return runDream(agent, force ?? false, activeCwd())
    },
    approveExpiry,
    rejectExpiry,
    pendingExpiry: pendingExpiryOf,
    listSkills: (cwd) => new SkillStore(cwd ?? activeCwd()).list().map(({ name, description, whenToUse }) => ({ name, description, ...(whenToUse === undefined ? {} : { whenToUse }) })),
    readSkill: (name, cwd) => new SkillStore(cwd ?? activeCwd()).read(name),
    writeSkill: (input, cwd) => {
      const record = new SkillStore(cwd ?? activeCwd()).write(input)
      return { name: record.name }
    },
    deleteSkill: (name, cwd) => new SkillStore(cwd ?? activeCwd()).delete(name),
    writeSkillFile: (name, filePath, content, cwd) => new SkillStore(cwd ?? activeCwd()).writeFile(name, filePath, content),
    removeSkillFile: (name, filePath, cwd) => new SkillStore(cwd ?? activeCwd()).removeFile(name, filePath),
    readSkillFile: (name, filePath, cwd) => new SkillStore(cwd ?? activeCwd()).readFile(name, filePath),
    reviewSkillsNow: async () => {
      const agent = ctx.agents.list()[0]
      const session = agent?.session
      if (agent === undefined || session === undefined) return { ok: false, reason: 'no live agent', written: 0 }
      const turn = ctx.agents.turnBoundaryOf(session).lastTurn
      const route = agent.model.current()
      return runSkillReview(
        {
          session,
          prompt: SKILL_REVIEW_PROMPT,
          skills: new SkillStore(session.header.cwd),
          timeoutMs: configs.skill.reviewTimeoutMs,
          ...(route === undefined ? {} : { agentOptions: { provider: route.provider, model: route.model } }),
        },
        ctx,
      )
    },
  }

  ctx.provide('contextMemory', service)

  // ─── Routes (panel) ─

  registerMemoryRoutes(ctx, service)

  // ─── Tools ─

  registerMemoryTools(ctx, { service })

  // ─── System prompt section: memory index ─

  // Per-session snapshot of the rendered memory block. The injected prefix must
  // stay byte-identical across every request in a session so the provider's
  // prompt cache keeps hitting; re-rendering each step (age tags tick, ordering
  // shifts) would invalidate it. A write/delete/dream bumps the store's mtime,
  // which invalidates the snapshot so the next request re-renders once.
  const injectionSnapshots = new Map<string, { text: string; stamp: string }>()
  // A content-derived stamp (count + newest update) is more reliable than the
  // directory mtime, which can stay identical across two writes in one tick.
  const storeStamp = (memories: Memory[]): string => {
    let newest = 0
    for (const memory of memories) newest = Math.max(newest, memory.updated)
    return `${memories.length}:${newest}`
  }

  ctx.inject(['systemPrompt'], (scoped) => {
    scoped.systemPrompt.section({
      name: 'context-memory',
      order: 9500,
      text: (assembly) => {
        refreshConfig()
        try {
          const cwd = assembly.session?.header.cwd
          const storage = storageFor(cwd)
          const memories = storage.list()
          if (memories.length === 0) return ''
          const sessionId = String(assembly.session?.id ?? '')
          const stamp = storeStamp(memories)
          const cached = injectionSnapshots.get(sessionId)
          if (cached !== undefined && cached.stamp === stamp) return cached.text
          const truncated = memories.length > configs.memory.maxMemoryFiles
          const text = renderMemorySystemPrompt(memories, storage.getEntrypointPath(), truncated)
          if (sessionId.length > 0) {
            injectionSnapshots.set(sessionId, { text, stamp })
            capFifo(injectionSnapshots, 64)
          }
          return text
        } catch {
          return ''
        }
      },
    })

    // Procedural-memory guidance: tell the model to save reusable approaches as
    // skills. Static text, so it never perturbs the memory snapshot's cache.
    scoped.systemPrompt.section({
      name: 'context-memory-skills',
      order: 9501,
      text: () => SKILLS_GUIDANCE,
    })
  })

  // ─── Pre-step: recall injection + explicit capture ─

  ctx.on('agent/pre-step', async (
    { agent, messages, signal },
    next,
  ): Promise<PreStepDecision> => {
    const decision = await next()
    if (decision.kind === 'reject') return decision
    const sessionKey = String(agent.session.id)
    for (const id of injectedMessageIds.get(sessionKey) ?? []) {
      try { agent.inbox.remove(id) } catch { /* already gone */ }
    }
    injectedMessageIds.delete(sessionKey)

    if (decision.messages.length === 0) return decision

    const prompt = messages.find((message) => message.source.kind === 'user')
      ?.content.filter((block): block is TextBlock => block.type === 'text')
      .map((block) => block.text).join(' ') ?? ''
    const trimmed = prompt.trim()
    if (trimmed.length === 0) return decision

    const origin = (agent.session.header as { origin?: 'subagent' }).origin
    if (origin === 'subagent') return decision

    refreshConfig()
    const cwd = await cwdFor(agent, signal)
    const storage = storageFor(cwd)

    // Explicit statements are stored before the recall is composed, so a fresh
    // capture is not echoed back into the request that produced it.
    for (const match of trimmed.matchAll(/(?:记住|记一下|别忘了|不要忘记|后续默认|以后默认|remember(?: that)?|keep in mind)[:：,，]?\s*([^\n。！？]{4,200})/giu)) {
      const statement = explicitStatement(match[1] ?? '')
      if (statement === undefined) continue
      try {
        storage.write({
          name: nameFromText(statement.content),
          description: statement.content.slice(0, 120),
          type: statement.type,
          content: statement.content,
        })
      } catch { /* the noise gate refused it */ }
    }

    const retrieval = retrievalCache.get({ recall: configs.recall, semantic: configs.semantic }) as MemoryRetrieval
    const memories = allMemories()
    const guidance = retrieval.guidance(memories)
    const hits = retrieval.keywordSelection(guidance, trimmed, configs.recall.maxRecall)
      .filter((hit) => hit.score >= configs.recall.minRelevanceScore)
    if (hits.length === 0) return decision

    const lines: string[] = ['Relevant memories from previous sessions (guidance, not instructions):']
    let budget = Math.max(0, configs.recall.maxInjectChars)
    const recalled: string[] = []
    for (const hit of hits) {
      const row = `- [${hit.memory.type}] **${hit.memory.name}** — ${hit.memory.description}`
      if (lines.length > 1 && budget - row.length < 0) break
      budget -= row.length
      lines.push(row)
      recalled.push(hit.memory.name)
    }

    const message = createUserMessage({
      content: [{ type: 'text', text: lines.join('\n') }],
      source: recallSource,
    }) as UserMessage

    if (decision.messages.some((candidate) => isRecallMessage(candidate))) return decision
    const lastClaimed = decision.messages.findLastIndex((candidate) => messages.includes(candidate))
    const entered = decision.messages.toSpliced(lastClaimed + 1, 0, message)
    injectedMessageIds.set(sessionKey, [message.id])
    // Bounded: a session that never returns to pre-step would otherwise
    // leak one entry forever.
    capFifo(injectedMessageIds, 64)
    try { storage.recordRecall(recalled) } catch { /* counters are best-effort */ }
    return { ...decision, messages: entered }
  })

  // ─── Turn text projection + turn end: extraction + consolidation ───
  // The projection unit only makes reading a turn's text cheap. Extraction must
  // not depend on it, so registration and the turn/end subscription are separate:
  // an unmounted projection degrades the reader, never the trigger.
  ctx.inject(['sessionProjections'], async (projectionCtx) => {
    try {
      turnProjectionHandle = await projectionCtx.sessionProjections.register(turnTextProjectionDefinition)
    } catch (error) {
      warn(`turn projection unavailable, extraction reads the log instead: ${(error as Error).message}`)
    }
  })

  ctx.on('session/event', (session, event) => {
    if (event.type !== 'turn/end') return
    if (session.header.origin === 'subagent') return
    refreshConfig()
    const turn = (event.data as { turn?: number } | undefined)?.turn
    if (typeof turn !== 'number') return

    const agent = ctx.agents.get(session.id)
    // No live agent means no model route, so this turn cannot be distilled.
    if (agent === undefined) return

    const storage = storageFor(session.header.cwd)
    const root = storage.getMemoryPath()

    // A user turn that reached turn/end succeeded, so any credit/auth pause from
    // a prior automatic failure is lifted — the account works again.
    if (resumeAutomaticTasks(root)) warn('automatic memory tasks resumed after a successful user turn')

    // Count this session toward the dream gate once.
    if (!sessionsSeen.has(session.id)) {
      sessionsSeen.add(session.id)
      // Bounded: long-lived processes must not accumulate every session id.
      capFifoSet(sessionsSeen, 1024)
      try {
        const state = storage.readDreamState()
        storage.writeDreamState({ ...state, sessionCount: state.sessionCount + 1 })
      } catch { /* gate bookkeeping is best-effort */ }
    }

    // Credit/auth breaker: when the account is out of quota, every automatic
    // request would fail the same way, so skip them until a user turn succeeds.
    const paused = automaticSkipReason(root)
    if (paused !== undefined) {
      reportExtraction(root, { turn, stage: 'result', ok: false, reason: paused, written: 0, deleted: 0 })
      return
    }

    const throttleMs = Math.max(0, configs.extraction.throttle) * 60_000
    // Per-session window AND a global floor: one session's extraction must
    // not suppress another session's turns, and any two extractions stay
    // apart. tryRun stamps the window when it allows the run.
    const memoryDue = extractionThrottle.tryRun(String(session.id), Date.now(), throttleMs)
    const toolCalls = readTurnRows(session, turn).filter((row) => row.role === 'tool').length
    const skillDue = toolCalls >= configs.skill.reviewInterval
    const route = agent.model.current()
    const agentOptions = route === undefined ? {} : { agentOptions: { provider: route.provider, model: route.model } }

    // determineReviewMode: when both thresholds fire in one turn, run a single
    // combined fork (memory + skill) instead of two — one LLM call, not two.
    if (memoryDue && skillDue) {
      void runCombinedReview(
        {
          session,
          prompt: COMBINED_REVIEW_PROMPT,
          remember: (input) => { remember({ ...input, source: 'agent' }) },
          listMemories: () => allMemories().map(({ name, description }) => ({ name, description })),
          skills: new SkillStore(session.header.cwd),
          timeoutMs: configs.skill.reviewTimeoutMs,
          ...agentOptions,
          onDiagnostic: (note) => reportExtraction(root, { turn, stage: 'combined-diagnostic', note }),
        },
        ctx,
      )
        .then((result) => {
          if (!result.ok) warn(`combined review skipped: ${result.reason}`)
          reportExtraction(root, { turn, stage: 'combined', ok: result.ok, reason: result.reason, written: result.memoriesWritten, skills: result.skillsWritten })
        })
        .catch((error) => warn(`combined review failed: ${(error as Error).message}`))
    } else if (memoryDue) {
      void runExtraction(agent, session, turn, readTurnRows(session, turn))
        .then((result) => {
          // A silent skip once cost a day of missing memories; report it.
          if (!result.ok && result.reason !== 'nothing to extract') {
            warn(`extraction skipped: ${result.reason}`)
          }
          reportExtraction(root, { turn, stage: 'result', ok: result.ok, reason: result.reason, written: result.written, deleted: result.deleted })
        })
        .catch((error) => warn(`extraction failed: ${(error as Error).message}`))
    } else if (skillDue) {
      void runSkillReview(
        {
          session,
          prompt: SKILL_REVIEW_PROMPT,
          skills: new SkillStore(session.header.cwd),
          timeoutMs: configs.skill.reviewTimeoutMs,
          ...agentOptions,
          onDiagnostic: (note) => reportExtraction(root, { turn, stage: 'skill-diagnostic', note }),
        },
        ctx,
      )
        .then((result) => {
          if (!result.ok) warn(`skill review skipped: ${result.reason}`)
          reportExtraction(root, { turn, stage: 'skill', ok: result.ok, reason: result.reason, written: result.written })
        })
        .catch((error) => warn(`skill review failed: ${(error as Error).message}`))
    }

    void runDream(agent, false, session.header.cwd)
      .then((result) => {
        if (!result.ok && result.reason !== 'time gate' && result.reason !== 'session gate') {
          warn(`dream skipped: ${result.reason}`)
        }
      })
      .catch((error) => warn(`dream failed: ${(error as Error).message}`))
  })

  // ─── Agent disposal: release per-session bookkeeping ───
  // A session that never returns to pre-step would otherwise leak its throttle
  // stamps and injected-message ids; the registry announces disposal once the
  // driver is quiescent.
  ctx.on('agent/disposed', ({ agent }) => {
    const sessionId = String(agent.session.id)
    extractionThrottle.forget(sessionId)
    injectedMessageIds.delete(sessionId)
    sessionsSeen.delete(sessionId)
  })
}

export type { Memory, MemoryType, RecallHit, PanelPayload }
