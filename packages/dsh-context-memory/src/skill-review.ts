/**
 * Forked skill-review agent: distills a reusable approach from the turn into a
 * stored skill.
 *
 * Same fork shape as `fork-extraction.ts` (unseeded child, parent model route,
 * scoped tools, idle wait), but the child's tool surface is skill-only:
 * `skill_list` / `skill_write` / `skill_done`. The child writes through
 * {@link SkillStore}, which lands a `SKILL.md` dsh's own skill provider then
 * discovers.
 *
 * @module context-memory/skill-review
 */

import { randomUUID } from 'node:crypto'

import type { Context } from '@deepseek-ai/cordis'
import type { AgentHandle } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import { defineTool } from '@deepseek-ai/dsh-tools'

import { SKILL_REVIEW_PROMPT, SkillStore, type SkillRecord } from './skills.js'
import { removeChildSessionDir } from './fork-extraction.js'

interface SkillReviewOptions {
  session: Session
  prompt: string
  skills: SkillStore
  timeoutMs: number
  signal?: AbortSignal
  agentOptions?: { provider?: string; model?: string }
  onDiagnostic?: (note: string) => void
}

interface SkillReviewResult {
  ok: boolean
  reason?: string
  written: number
}

const textOutput = {
  schema: { type: 'object' as const, additionalProperties: false, properties: { text: { type: 'string' as const, required: true as const } } },
  render: (_args: unknown, value: { text: string }) => [{ type: 'text' as const, text: value.text }],
}

/** Run one skill-review fork. Returns how many skills it wrote. */
export async function runSkillReview(options: SkillReviewOptions, ctx: Context): Promise<SkillReviewResult> {
  const { session, prompt, skills, timeoutMs } = options
  const diag = options.onDiagnostic ?? (() => {})
  const toolsCalled: string[] = []

  const agents = ctx.get('agents')
  if (agents === undefined) return { ok: false, reason: 'agents service unavailable', written: 0 }

  const childId = randomUUID() as SessionId
  let handle: AgentHandle | undefined
  let done = false
  let written = 0
  let completedCleanly = false
  let failure: string | undefined
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)

  try {
    handle = await agents.create({
      sessionId: childId,
      ...(options.agentOptions === undefined ? {} : { agentOptions: options.agentOptions }),
      meta: {
        cwd: session.header.cwd ?? process.cwd(),
        parentSession: session.id,
        origin: 'subagent',
        delegationDepth: 1,
      },
      setup: (agentCtx) => {
        agentCtx.tools.register(defineTool({
          name: 'skill_list',
          description: 'List existing skills before writing, to update rather than duplicate.',
          parameters: {},
          output: textOutput,
          isConcurrencySafe: () => true,
          async execute() {
            toolsCalled.push('skill_list')
            const rows = skills.list().map((skill) => `- ${skill.name}: ${skill.description}`)
            return { text: rows.length === 0 ? 'No skills yet.' : rows.join('\n') }
          },
        }))

        agentCtx.tools.register(defineTool({
          name: 'skill_write',
          description: 'Create or update a skill. Call once per reusable approach.',
          parameters: {
            name: { type: 'string', description: 'Kebab-case skill name.', required: true },
            description: { type: 'string', description: 'One-line summary of when to use it.', required: true },
            whenToUse: { type: 'string', description: 'Optional trigger conditions.' },
            content: { type: 'string', description: 'Markdown body: steps, commands, pitfalls, verification.', required: true },
          },
          output: textOutput,
          isConcurrencySafe: () => true,
          async execute(args: { name: string; description: string; whenToUse?: string; content: string }) {
            toolsCalled.push(`skill_write:${args.name}`)
            try {
              const record: SkillRecord = {
                name: args.name,
                description: args.description,
                ...(args.whenToUse === undefined ? {} : { whenToUse: args.whenToUse }),
                content: args.content,
              }
              skills.write(record)
              written += 1
              return { text: `Saved skill ${args.name}` }
            } catch (error) {
              return { text: `Failed: ${(error as Error).message}` }
            }
          },
        }))

        agentCtx.tools.register(defineTool({
          name: 'skill_done',
          description: 'Signal that the review is complete.',
          parameters: { reason: { type: 'string', description: 'Why you stopped (e.g. nothing-to-save).' } },
          output: textOutput,
          isConcurrencySafe: () => true,
          async execute() {
            toolsCalled.push('skill_done')
            done = true
            return { text: 'review complete' }
          },
        }))

        agentCtx.tools.restrict({ allow: ['skill_list', 'skill_write', 'skill_done'] })
      },
    })

    const message = createUserMessage({
      content: [{ type: 'text', text: `${prompt}\n\nBefore writing, call skill_list once. After you have written or updated a skill, call skill_done. Nothing worth saving → skill_done with reason 'nothing-to-save'.` }],
      source: { kind: 'dsh-context-memory', form: 'recall' },
    })
    handle.agent.send(message, 'next-turn', true)

    try {
      await Promise.race([
        handle.agent.whenIdle(),
        new Promise<never>((_, reject) => {
          controller.signal.addEventListener('abort', () => reject(new Error(`skill review timed out after ${timeoutMs}ms`)))
        }),
      ])
      diag(`skill idle: done=${done} written=${written} tools=[${toolsCalled.join(',')}]`)
      if (!done && written === 0) {
        const lastSeq = (handle.agent.session.seq as number) - 1
        const last = lastSeq >= 0 ? handle.agent.session.eventAt(lastSeq as never) : undefined
        const ended = last as { type?: string; data?: { reason?: { kind?: string } } } | undefined
        if (ended?.type === 'turn/end' && ended.data?.reason?.kind === 'completed') completedCleanly = true
      }
    } finally {
      clearTimeout(timer)
    }
  } catch (error) {
    failure = `skill review failed: ${(error as Error).message}`
  } finally {
    if (handle !== undefined) {
      try { await handle.dispose() } catch { /* best-effort */ }
    }
    try { removeChildSessionDir(childId) } catch { /* best-effort */ }
  }

  if (failure !== undefined) return { ok: false, reason: failure, written }
  if (!done && written === 0 && !completedCleanly) {
    return { ok: false, reason: `skill child did not finish (tools=[${toolsCalled.join(',') || 'none'}])`, written }
  }
  return { ok: true, written }
}

/** Re-export so callers can build the prompt from one place. */
export { SKILL_REVIEW_PROMPT }

/** The combined review prompt: one fork extracts memories AND saves skills. */
export const COMBINED_REVIEW_PROMPT = `
Review the conversation above and consider two things.

**Memory**: Has the user revealed things about themselves — their persona,
desires, preferences, or personal details? Have they expressed expectations
about how you should behave, their work style, or ways they want you to operate?
If so, save it with memory_write.

**Skills**: Was a non-trivial approach used to complete a task that required
trial and error, or changing course due to experiential findings, or did the
user expect a different method or outcome? If a relevant skill already exists,
update it. Otherwise create one if the approach is reusable.

Only act if there is something genuinely worth saving. Call memory_read and
skill_list once before writing to avoid duplicates. When done, call
review_done. If nothing stands out, call review_done with reason 'nothing-to-save'.
`.trim()

interface CombinedReviewOptions {
  session: Session
  prompt: string
  /** Writes memories; the same service the main path uses. */
  remember: (input: { name: string; description: string; type: 'user' | 'feedback' | 'project' | 'reference'; content: string; cwd?: string }) => void
  /** Reads existing memories for the dedup check. */
  listMemories: () => { name: string; description: string }[]
  skills: SkillStore
  timeoutMs: number
  agentOptions?: { provider?: string; model?: string }
  onDiagnostic?: (note: string) => void
}

interface CombinedReviewResult {
  ok: boolean
  reason?: string
  memoriesWritten: number
  skillsWritten: number
}

/**
 * One fork that does both memory extraction and skill review — the `combined`
 * mode of DevEco's `determineReviewMode`. Saves one LLM call when both
 * thresholds are met in the same turn.
 */
export async function runCombinedReview(options: CombinedReviewOptions, ctx: Context): Promise<CombinedReviewResult> {
  const { session, prompt, remember, listMemories, skills, timeoutMs } = options
  const diag = options.onDiagnostic ?? (() => {})
  const toolsCalled: string[] = []

  const agents = ctx.get('agents')
  if (agents === undefined) return { ok: false, reason: 'agents service unavailable', memoriesWritten: 0, skillsWritten: 0 }

  const childId = randomUUID() as SessionId
  let handle: AgentHandle | undefined
  let done = false
  let memoriesWritten = 0
  let skillsWritten = 0
  let completedCleanly = false
  let failure: string | undefined
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const cwd = session.header.cwd

  try {
    handle = await agents.create({
      sessionId: childId,
      ...(options.agentOptions === undefined ? {} : { agentOptions: options.agentOptions }),
      meta: { cwd: cwd ?? process.cwd(), parentSession: session.id, origin: 'subagent', delegationDepth: 1 },
      setup: (agentCtx) => {
        agentCtx.tools.register(defineTool({
          name: 'memory_read',
          description: 'List existing memories before writing, to avoid duplicates.',
          parameters: {},
          output: textOutput,
          isConcurrencySafe: () => true,
          async execute() {
            toolsCalled.push('memory_read')
            const rows = listMemories().map((memory) => `- ${memory.name}: ${memory.description}`)
            return { text: rows.length === 0 ? 'No memories recorded.' : rows.join('\n') }
          },
        }))

        agentCtx.tools.register(defineTool({
          name: 'memory_write',
          description: 'Write or update a durable fact.',
          parameters: {
            name: { type: 'string', description: 'Stable kebab-case name.', required: true },
            description: { type: 'string', description: 'One-line summary.', required: true },
            type: { type: 'string', enum: ['user', 'feedback', 'project', 'reference'], required: true },
            content: { type: 'string', description: 'Markdown body.', required: true },
          },
          output: textOutput,
          isConcurrencySafe: () => true,
          async execute(args: { name: string; description: string; type: 'user' | 'feedback' | 'project' | 'reference'; content: string }) {
            toolsCalled.push(`memory_write:${args.name}`)
            try {
              remember({ ...args, ...(cwd === undefined ? {} : { cwd }) })
              memoriesWritten += 1
              return { text: `saved ${args.name}` }
            } catch (error) {
              return { text: `rejected: ${(error as Error).message}` }
            }
          },
        }))

        agentCtx.tools.register(defineTool({
          name: 'skill_list',
          description: 'List existing skills before writing, to update rather than duplicate.',
          parameters: {},
          output: textOutput,
          isConcurrencySafe: () => true,
          async execute() {
            toolsCalled.push('skill_list')
            const rows = skills.list().map((skill) => `- ${skill.name}: ${skill.description}`)
            return { text: rows.length === 0 ? 'No skills yet.' : rows.join('\n') }
          },
        }))

        agentCtx.tools.register(defineTool({
          name: 'skill_write',
          description: 'Create or update a reusable approach as a skill.',
          parameters: {
            name: { type: 'string', description: 'Kebab-case skill name.', required: true },
            description: { type: 'string', description: 'One-line summary of when to use it.', required: true },
            whenToUse: { type: 'string', description: 'Optional trigger conditions.' },
            content: { type: 'string', description: 'Markdown body: steps, commands, pitfalls, verification.', required: true },
          },
          output: textOutput,
          isConcurrencySafe: () => true,
          async execute(args: { name: string; description: string; whenToUse?: string; content: string }) {
            toolsCalled.push(`skill_write:${args.name}`)
            try {
              skills.write({ name: args.name, description: args.description, ...(args.whenToUse === undefined ? {} : { whenToUse: args.whenToUse }), content: args.content })
              skillsWritten += 1
              return { text: `saved skill ${args.name}` }
            } catch (error) {
              return { text: `rejected: ${(error as Error).message}` }
            }
          },
        }))

        agentCtx.tools.register(defineTool({
          name: 'review_done',
          description: 'Signal that the combined review is complete.',
          parameters: { reason: { type: 'string', description: 'Why you stopped (e.g. nothing-to-save).' } },
          output: textOutput,
          isConcurrencySafe: () => true,
          async execute() {
            toolsCalled.push('review_done')
            done = true
            return { text: 'review complete' }
          },
        }))

        agentCtx.tools.restrict({ allow: ['memory_read', 'memory_write', 'skill_list', 'skill_write', 'review_done'] })
      },
    })

    const message = createUserMessage({
      content: [{ type: 'text', text: `${prompt}\n\nCall memory_read and skill_list once before writing. When done, call review_done.` }],
      source: { kind: 'dsh-context-memory', form: 'recall' },
    })
    handle.agent.send(message, 'next-turn', true)

    try {
      await Promise.race([
        handle.agent.whenIdle(),
        new Promise<never>((_, reject) => {
          controller.signal.addEventListener('abort', () => reject(new Error(`combined review timed out after ${timeoutMs}ms`)))
        }),
      ])
      diag(`combined idle: done=${done} mem=${memoriesWritten} skill=${skillsWritten} tools=[${toolsCalled.join(',')}]`)
      if (!done && memoriesWritten === 0 && skillsWritten === 0) {
        const lastSeq = (handle.agent.session.seq as number) - 1
        const last = lastSeq >= 0 ? handle.agent.session.eventAt(lastSeq as never) : undefined
        const ended = last as { type?: string; data?: { reason?: { kind?: string } } } | undefined
        if (ended?.type === 'turn/end' && ended.data?.reason?.kind === 'completed') completedCleanly = true
      }
    } finally {
      clearTimeout(timer)
    }
  } catch (error) {
    failure = `combined review failed: ${(error as Error).message}`
  } finally {
    if (handle !== undefined) {
      try { await handle.dispose() } catch { /* best-effort */ }
    }
    try { removeChildSessionDir(childId) } catch { /* best-effort */ }
  }

  if (failure !== undefined) return { ok: false, reason: failure, memoriesWritten, skillsWritten }
  if (!done && memoriesWritten === 0 && skillsWritten === 0 && !completedCleanly) {
    return { ok: false, reason: `combined child did not finish (tools=[${toolsCalled.join(',') || 'none'}])`, memoriesWritten, skillsWritten }
  }
  return { ok: true, memoriesWritten, skillsWritten }
}
