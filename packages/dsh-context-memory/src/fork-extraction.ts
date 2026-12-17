/**
 * Fork-based memory extraction agent (dsh side of DevEco's extraction runner).
 *
 * DevEco forks a child session, lets an extraction agent call memory tools, and
 * releases the fork. dsh exposes the same primitive through
 * `ctx.agents.create({ meta: { parentSession }, agentOptions, setup })` — the
 * child is unseeded (the extraction prompt carries the turn's conversation) and
 * inherits the parent's model route via `agentOptions`. The child gets a scoped
 * copy of the memory tools, so its writes go through the same storage and
 * notification path as a main-session write.
 *
 * The fork is fire-and-forget from the turn's perspective: the parent does not
 * wait for the child before answering the user. The caller only waits for the
 * child to reach idle so the test/CLI path can observe the result.
 *
 * @module context-memory/fork-extraction
 */

import { randomUUID } from 'node:crypto'
import { readdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'

import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { AgentHandle, CreateAgentOptions } from '@deepseek-ai/dsh-agent'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import { defineTool } from '@deepseek-ai/dsh-tools'

import type { MemoryService } from './index.js'
import { canonicalStatement, noiseVerdict } from './noise.js'
import { recallSource } from './source.js'

export interface ForkExtractionResult {
  ok: boolean
  reason?: string
  written: number
  deleted: number
}

/** The subset of memory operations the child is allowed to perform. */
interface ForkOptions {
  session: Session
  prompt: string
  service: MemoryService
  timeoutMs: number
  signal?: AbortSignal
  /** Diagnostic sink: records what the child did, for the extraction report. */
  onDiagnostic?: (note: string) => void
  /** The parent's LLM route, so the child can actually call the model. A bare
   * `agents.create` without `agentOptions` leaves the child with no model and it
   * never calls `memory_done` ("child did not finish"). */
  agentOptions?: { provider?: string; model?: string }
}

function textBlock(text: string): readonly [{ type: 'text'; text: string }] {
  return [{ type: 'text' as const, text }]
}

/**
 * Run the extraction agent in a forked session.
 *
 * The setup callback registers three scoped tools (`memory_write`,
 * `memory_delete`, `memory_done`). The child is prompted once with the
 * extraction prompt and a final instruction to call `memory_done` with the
 * summary. We wait for idle and read the done result from a local variable —
 * all writes land immediately via the shared service.
 */
export async function runForkExtraction(options: ForkOptions, ctxWithAgents: {
  agents: { create(options: CreateAgentOptions): Promise<AgentHandle> }
}): Promise<ForkExtractionResult> {
  const { session, prompt, service, timeoutMs } = options
  const diag = options.onDiagnostic ?? (() => {})
  const toolsCalled: string[] = []
  // No seed. The extraction prompt already carries this turn's full conversation
  // (`buildExtractionPrompt({ conversation })`), so the child needs no history.
  // Seeding the log broke two ways: a full prefix made the child re-read the whole
  // session and never converge, and slicing from the last turn/start violated the
  // host's "seed contiguous from seq 0" contract, so `agents.create` rejected every
  // fork and extraction silently fell back to a single call returning `[]`.

  let done = false
  let written = 0
  let deleted = 0
  let completedCleanly = false
  let failure: string | undefined
  const childId = randomUUID() as SessionId

  let handle: Awaited<ReturnType<typeof ctxWithAgents.agents.create>> | undefined
  try {
    handle = await ctxWithAgents.agents.create({
      sessionId: childId,
      ...(options.agentOptions === undefined ? {} : { agentOptions: options.agentOptions }),
      meta: {
        // The child's working directory must be the real checkout, not the store
        // path: its own `activeCwd()` resolves the store from this cwd, so a store
        // path here would nest a second slug. Fall back to the process cwd.
        cwd: session.header.cwd ?? process.cwd(),
        parentSession: session.id,
        origin: 'subagent',
        delegationDepth: 1,
      },
      setup: (agentCtx) => {
        // DevEco's extraction fork has memory-read/search so the child can check
        // for duplicates before writing. Our scoped fork gets the same read path:
        // without it, five restatements of one fact became five memory files.
        agentCtx.tools.register(defineTool({
          name: 'memory_read',
          description: 'List existing memories before writing. Call this first to avoid duplicating a fact under a new name.',
          parameters: {},
          output: {
            schema: { type: 'object', additionalProperties: false, properties: { text: { type: 'string', required: true } } },
            render: (_args: unknown, value: { text: string }) => [{ type: 'text' as const, text: value.text }],
          },
          isConcurrencySafe: () => true,
          async execute() {
            toolsCalled.push('memory_read')
            const rows = service.list().map((memory) => `- [${memory.type}] ${memory.name} — ${memory.description}`)
            return { text: rows.length === 0 ? 'No memories recorded.' : rows.join('\n') }
          },
        }))

        agentCtx.tools.register(defineTool({
          name: 'memory_write',
          description: 'Write or update a memory. Call once per durable fact.',
          parameters: {
            name: { type: 'string', description: 'Stable kebab-case name.', required: true },
            description: { type: 'string', description: 'One-line summary.', required: true },
            type: { type: 'string', enum: ['user', 'feedback', 'project', 'reference'], required: true },
            content: { type: 'string', description: 'Markdown body.', required: true },
          },
          output: {
            schema: { type: 'object', additionalProperties: false, properties: { text: { type: 'string', required: true } } },
            render: (_args: unknown, value: { text: string }) => [{ type: 'text' as const, text: value.text }],
          },
          isConcurrencySafe: () => true,
          async execute(args: { name: string; description: string; type: 'user' | 'feedback' | 'project' | 'reference'; content: string }) {
            toolsCalled.push(`memory_write:${args.name}`)
            try {
              service.remember({
                ...args,
                source: 'agent',
                ...(session.header.cwd === undefined ? {} : { cwd: session.header.cwd }),
              })
              written += 1
              return { text: `saved ${args.name}` }
            } catch (error) {
              return { text: `rejected: ${(error as Error).message}` }
            }
          },
        }))

        agentCtx.tools.register(defineTool({
          name: 'memory_delete',
          description: 'Delete a memory that is definitively wrong.',
          parameters: { name: { type: 'string', description: 'Memory name.', required: true } },
          output: {
            schema: { type: 'object', additionalProperties: false, properties: { text: { type: 'string', required: true } } },
            render: (_args: unknown, value: { text: string }) => [{ type: 'text' as const, text: value.text }],
          },
          isConcurrencySafe: () => true,
          async execute(args: { name: string }) {
            toolsCalled.push(`memory_delete:${args.name}`)
            if (service.forget(args.name)) deleted += 1
            return { text: deleted > 0 ? `deleted ${args.name}` : `not found ${args.name}` }
          },
        }))

        agentCtx.tools.register(defineTool({
          name: 'memory_done',
          description: 'Finish extraction. Call once after all memory operations.',
          parameters: { reason: { type: 'string', description: 'Why nothing was written, or a short summary.' } },
          output: {
            schema: { type: 'object', additionalProperties: false, properties: { text: { type: 'string', required: true } } },
            render: (_args: unknown, value: { text: string }) => [{ type: 'text' as const, text: value.text }],
          },
          isConcurrencySafe: () => true,
          async execute(args: { reason?: string }) {
            toolsCalled.push('memory_done')
            done = true
            if (args.reason !== undefined && written === 0 && deleted === 0) failure = args.reason
            return { text: 'extraction complete' }
          },
        }))
        // Narrow the child to the memory tools only. Without this the extraction
        // child inherits the parent's full tool set (cua_run_code, bash, read, …)
        // and drifts into unrelated work instead of extracting. The four tools
        // above are the entire surface an extraction agent needs.
        agentCtx.tools.restrict({ allow: ['memory_read', 'memory_write', 'memory_delete', 'memory_done'] })
      },
    })

    const message = createUserMessage({
      content: textBlock(`${prompt}\n\nBefore any memory_write, call memory_read once and compare each fact against the existing names and descriptions. If the fact is already stored, update that same name instead of writing a new one. After you have written or deleted the memories, call the memory_done tool. Nothing worth remembering → call memory_done with reason: nothing-to-extract.`),
      source: recallSource,
    })
    // Agent.send routes the message to an inbox boundary and wakes the child's
    // own driver. `whenIdle()` then follows that turn to quiescence; it must NOT
    // be used as a `runMaintenance` task (it would wait for itself).
    handle.agent.send(message, 'next-turn', true)

    // A wakeup that never converges would otherwise hold the extraction lock
    // until stale: race `whenIdle()` against the timeout signal.
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    if (options.signal !== undefined) options.signal.addEventListener('abort', () => controller.abort(), { once: true })
    try {
      await Promise.race([
        handle.agent.whenIdle(),
        new Promise<never>((_, reject) => {
          controller.signal.addEventListener('abort', () => reject(new Error(`fork timed out after ${timeoutMs}ms`)))
        }),
      ])
      diag(`idle reached: done=${done} written=${written} deleted=${deleted} tools=[${toolsCalled.join(',')}]`)
      // The child ran to completion but chose not to call memory_done (it answered
      // `[]` in text). A clean turn is a valid "nothing to extract", not a failure —
      // only a turn that ended in error should fall back to the single-call path.
      if (!done && written === 0 && deleted === 0) {
        const lastSeq = (handle.agent.session.seq as number) - 1
        const last = lastSeq >= 0 ? handle.agent.session.eventAt(lastSeq as never) : undefined
        const ended = last as { type?: string; data?: { reason?: { kind?: string } } } | undefined
        if (ended?.type === 'turn/end' && ended.data?.reason?.kind === 'completed') {
          completedCleanly = true
          diag('child completed without memory_done — treating as nothing-to-extract')
        }
      }
    } finally {
      clearTimeout(timer)
    }
  } catch (error) {
    failure = `fork failed: ${(error as Error).message}`
  } finally {
    if (handle !== undefined) {
      try { await handle.dispose() } catch { /* teardown is best-effort */ }
    }
    // The child's session directory is written to disk and never re-read; without
    // this every extraction leaks ~50KB under ~/.dsh/sessions. Remove exactly the
    // child's own directory, matched by its UUID name inside the sessions root.
    try { removeChildSessionDir(childId) } catch { /* cleanup is best-effort */ }
  }

  if (failure !== undefined) return { ok: false, reason: failure, written, deleted }
  if (!done && written === 0 && deleted === 0 && !completedCleanly) {
    return { ok: false, reason: `child did not finish (tools=[${toolsCalled.join(',') || 'none'}])`, written, deleted }
  }
  return { ok: true, written, deleted }
}

/** Normalize a statement for the fork prompt, matching the main path's noise gate. */
export function forkStatement(text: string): string | undefined {
  const statement = canonicalStatement(text)
  return noiseVerdict(statement) === null ? statement : undefined
}

/**
 * Delete the child's on-disk session directory, matched by its exact UUID name
 * under `$DSH_HOME/sessions`. The extraction child is disposable and never
 * resumed, so its stored events are dead weight; leaving them leaks one
 * directory per extraction. Matching the UUID name (not a guessed workspace
 * path) keeps the delete scoped to this child alone.
 */
export function removeChildSessionDir(childId: string): void {
  const root = dshHomePath('sessions')
  let workspaceDirs: string[]
  try { workspaceDirs = readdirSync(root) } catch { return }
  for (const workspace of workspaceDirs) {
    const candidate = join(root, workspace, childId)
    try {
      if (statSync(candidate).isDirectory()) { rmSync(candidate, { recursive: true, force: true }); return }
    } catch { /* not here, keep scanning */ }
  }
}
