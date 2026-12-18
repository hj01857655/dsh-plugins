/**
 * Model-facing memory tools — DevEco's tool set, adapted to the dsh tool
 * registry: memory-read/write/search/delete and dream-trigger/approve/reject.
 *
 * Every tool returns one rendered text block. Sub-answers that need structure
 * (lists, totals) are formatted into that block here rather than exposed as a
 * bespoke schema per tool.
 *
 * @module context-memory/tools
 */

import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'

import type { MemoryService } from './index.js'
import type { MemoryType } from './types.js'

const TYPES = ['user', 'feedback', 'project', 'reference'] as const

/** The rendered-text output shape shared by every tool below. */
const textOutput = {
  schema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      text: { type: 'string', required: true, description: 'Human-readable result.' },
    },
  },
  render: (_args: unknown, value: { text: string }) => [{ type: 'text' as const, text: value.text }],
} as const

function isType(value: unknown): value is MemoryType {
  return value === 'user' || value === 'feedback' || value === 'project' || value === 'reference'
}

export interface MemoryToolOptions {
  service: MemoryService
  /** DevEco SkillConfig.enabled: the skill system is opt-in; tools stay
   * registered but answer with an enable hint until configured on. A getter
   * rather than a boolean so a config hot-reload is honored at execute time. */
  isSkillsEnabled: () => boolean
}

export function registerMemoryTools(ctx: Context, options: MemoryToolOptions): void {
  ctx.inject(['tools'], (toolCtx) => {
    const service = options.service

    toolCtx.tools.register(defineTool({
      name: 'memory-read',
      description: 'Read project memories. Call with no arguments to list every memory (name, type, description); pass a name to read one memory in full.',
      parameters: {
        name: { type: 'string', description: 'Memory name to read. Omit to list all memories.' },
      },
      output: textOutput,
      isConcurrencySafe: () => true,
      async execute(args: { name?: string }) {
        const name = args.name?.trim()
        if (name !== undefined && name.length > 0) {
          const memory = service.list().find((item) => item.name === name)
          if (memory === undefined) return { text: `Memory not found: ${name}` }
          const lines = [`## ${memory.name} (${memory.type})`, '', memory.description, '', memory.content]
          return { text: lines.join('\n') }
        }
        const memories = service.list()
        if (memories.length === 0) return { text: 'No memories recorded.' }
        const lines = [`## Memories (${memories.length})`, '']
        for (const memory of memories) {
          lines.push(`- **${memory.name}** [${memory.type}] — ${memory.description}`)
        }
        return { text: lines.join('\n') }
      },
    }))

    toolCtx.tools.register(defineTool({
      name: 'memory-write',
      description: 'Write or update a project memory. Use for durable conventions, decisions, preferences, pitfalls, and references — not transient task state. Rewriting an existing name updates that memory.',
      parameters: {
        name: { type: 'string', description: 'Stable kebab-case name; rewriting it updates the memory.' },
        description: { type: 'string', description: 'One-line summary, at most 80 characters.' },
        type: { type: 'string', enum: [...TYPES], description: 'user | feedback | project | reference' },
        content: { type: 'string', description: 'Markdown body.' },
        pin: { type: 'boolean', description: 'Pin to prevent TTL expiry.' },
        ttl: { type: 'integer', description: 'Custom TTL in days, overriding the type default.' },
      },
      output: textOutput,
      isConcurrencySafe: () => true,
      async execute(args: { name?: string; description?: string; type?: string; content?: string; pin?: boolean; ttl?: number }) {
        const content = args.content ?? ''
        if (content.trim().length === 0) return { text: 'Not recorded: content is empty.' }
        try {
          const memory = service.remember({
            ...(args.name === undefined ? {} : { name: args.name }),
            ...(args.description === undefined ? {} : { description: args.description }),
            ...(isType(args.type) ? { type: args.type } : {}),
            ...(args.pin === undefined ? {} : { pin: args.pin }),
            ...(args.ttl === undefined ? {} : { ttl: args.ttl }),
            content,
            source: 'agent',
          })
          return { text: `Remembered ${memory.name} [${memory.type}]` }
        } catch (error) {
          return { text: `Not recorded: ${(error as Error).message}` }
        }
      },
    }))

    toolCtx.tools.register(defineTool({
      name: 'memory-search',
      description: 'Search stored memories and return the strongest matches. Use before relying on a remembered fact, or when the user asks what is remembered.',
      parameters: {
        query: { type: 'string', description: 'What to look for.' },
        limit: { type: 'integer', description: 'How many results (1-20, default 5).' },
      },
      output: textOutput,
      async execute(args: { query?: string; limit?: number }) {
        const query = args.query?.trim() ?? ''
        if (query.length === 0) {
          const recent = service.list().slice(0, Math.min(20, Math.max(1, args.limit ?? 5)))
          return { text: recent.length === 0 ? 'No memories recorded.' : recent.map((memory) => `- [${memory.type}] ${memory.name} — ${memory.description}`).join('\n') }
        }
        const limit = Math.min(20, Math.max(1, args.limit ?? 5))
        const hits = await service.recall(query, limit)
        if (hits.length === 0) return { text: 'No stored memory matched.' }
        const lines = [`${hits.length} memory match(es):`]
        for (const hit of hits) {
          lines.push(`- [${hit.memory.type}] ${hit.memory.name} — ${hit.memory.description}`)
        }
        return { text: lines.join('\n') }
      },
    }))

    toolCtx.tools.register(defineTool({
      name: 'memory-delete',
      description: 'Delete a stored memory by name. Use when the user asks to forget something, or when a fact is definitively wrong and nothing replaces it. For a superseded fact prefer memory-write with corrected content.',
      parameters: {
        name: { type: 'string', description: 'Memory name to delete.' },
      },
      output: textOutput,
      async execute(args: { name?: string }) {
        const name = args.name?.trim() ?? ''
        if (name.length === 0) return { text: 'Not deleted: name is required.' }
        const deleted = service.forget(name)
        return { text: deleted ? `Deleted: ${name}` : `Not found: ${name}` }
      },
    }))

    toolCtx.tools.register(defineTool({
      name: 'dream-trigger',
      description: 'Manually trigger memory consolidation: merge overlapping memories, update stale facts, and mark expired memories for deletion. Use when the user asks to organize/clean/merge memories (整理记忆、清理记忆、合并记忆), or types /dream. Pass force=true to bypass the time and session gates.',
      parameters: {
        force: { type: 'boolean', description: 'Bypass the time and session gates.' },
      },
      output: textOutput,
      async execute(args: { force?: boolean }) {
        const result = await service.dreamNow(args.force === true)
        if (!result.ok) return { text: `Dream not started: ${result.reason ?? 'unknown reason'}` }
        return { text: `Dream complete: ${result.written} written, ${result.deleted} deleted, ${result.expired} marked for expiry.` }
      },
    }))

    toolCtx.tools.register(defineTool({
      name: 'dream-approve',
      description: 'Approve pending memory expiry deletions. Deletes every memory listed in the pending-expiry file. Use only after the user confirms.',
      parameters: {},
      output: textOutput,
      async execute() {
        const deleted = service.approveExpiry()
        return { text: deleted === 0 ? 'No pending expiry to approve.' : `Deleted ${deleted} expired memory(ies).` }
      },
    }))

    toolCtx.tools.register(defineTool({
      name: 'dream-reject',
      description: 'Reject pending memory expiry deletions. Keeps every memory and clears the pending-expiry list.',
      parameters: {},
      output: textOutput,
      async execute() {
        const had = service.rejectExpiry()
        return { text: had ? 'Pending expiry cleared; all memories kept.' : 'No pending expiry to reject.' }
      },
    }))

    toolCtx.tools.register(defineTool({
      name: 'skill-review-trigger',
      description: 'Trigger the skill-review agent to extract or update skills from this conversation. Call when the user asks to create/extract/review skills ("提取技能", "总结成技能", "save this as a skill", "review my skills"). Runs in the background as a forked session.',
      parameters: {},
      output: textOutput,
      async execute() {
        if (!options.isSkillsEnabled()) {
          return { text: 'Skills feature is disabled. Enable it via config: skills.enabled = true' }
        }
        const result = await service.reviewSkillsNow()
        return {
          text: result.ok
            ? `## Skill Review Launched\n\nSkill review agent is running in the background. It will create/update skills autonomously.${result.written > 0 ? ` (${result.written} written)` : ''}`
            : `## Skill Review Not Started\n\n${result.reason ?? 'A review may already be in progress.'}`,
        }
      },
    }))

    toolCtx.tools.register(defineTool({
      name: 'skill-manage',
      description: 'Manage procedural memory: reusable approaches saved as skills. Actions: create, patch, edit, delete, write_file, remove_file. Create after a complex task (5+ calls), a hard-won fix, or a non-trivial workflow worth repeating. Patch a skill (old_string→new_string) when it is stale or wrong. write_file adds a supporting file (script, template) the skill can use at runtime. Use skill-list to enumerate and skill-view to read one.',
      parameters: {
        action: { type: 'string', enum: ['create', 'patch', 'edit', 'delete', 'write_file', 'remove_file'], required: true, description: 'Operation to perform.' },
        category: { type: 'string', required: true, description: 'Skill category (kebab-case, e.g. "debugging"). Required for all actions.' },
        name: { type: 'string', description: 'Kebab-case skill name. Required for all actions.' },
        description: { type: 'string', description: 'One-line summary of when to use it (required for create/edit).' },
        whenToUse: { type: 'string', description: 'Optional trigger conditions.' },
        content: { type: 'string', description: 'Markdown body (required for create/edit) or file content (write_file).' },
        old_string: { type: 'string', description: 'Exact text to replace (required for patch).' },
        new_string: { type: 'string', description: 'Replacement text (required for patch).' },
        file_path: { type: 'string', description: 'Supporting file path relative to the skill directory (write_file/remove_file).' },
      },
      output: textOutput,
      async execute(args: { action: string; category?: string; name?: string; description?: string; whenToUse?: string; content?: string; old_string?: string; new_string?: string; file_path?: string }) {
        if (!options.isSkillsEnabled()) {
          return { text: 'Error: skill-manage is disabled. Enable the skill system via config: skills.enabled = true' }
        }
        try {
          if (args.category === undefined || args.name === undefined) {
            return { text: 'Error: category and name are required.' }
          }
          if (args.action === 'delete') {
            return { text: service.deleteSkill(args.category, args.name) ? `Deleted skill ${args.category}/${args.name}.` : `No skill named ${args.category}/${args.name}.` }
          }
          if (args.action === 'write_file') {
            if (args.file_path === undefined || args.content === undefined) return { text: 'Error: file_path and content are required for write_file.' }
            service.writeSkillFile(args.category, args.name, args.file_path, args.content)
            return { text: `Wrote ${args.file_path} into skill ${args.category}/${args.name}.` }
          }
          if (args.action === 'remove_file') {
            if (args.file_path === undefined) return { text: 'Error: file_path is required for remove_file.' }
            return { text: service.removeSkillFile(args.category, args.name, args.file_path) ? `Removed ${args.file_path} from skill ${args.category}/${args.name}.` : `No such file ${args.file_path} in skill ${args.category}/${args.name}.` }
          }
          if (args.action === 'patch') {
            if (args.old_string === undefined || args.new_string === undefined) {
              return { text: 'Error: old_string and new_string are required for patch.' }
            }
            const skill = service.readSkill(args.category, args.name)
            if (skill === undefined) return { text: `No skill named ${args.category}/${args.name}.` }
            if (!skill.content.includes(args.old_string)) {
              return { text: `Error: old_string not found in skill ${args.category}/${args.name}.` }
            }
            const updated = skill.content.replace(args.old_string, args.new_string)
            service.writeSkill({ category: skill.category, name: skill.name, description: skill.description, ...(skill.whenToUse === undefined ? {} : { whenToUse: skill.whenToUse }), content: updated })
            return { text: `Patched skill ${args.category}/${args.name}.` }
          }
          if (args.action === 'create' || args.action === 'edit') {
            if (args.description === undefined || args.content === undefined) {
              return { text: 'Error: description and content are required for create/edit.' }
            }
            service.writeSkill({ category: args.category, name: args.name, description: args.description, ...(args.whenToUse === undefined ? {} : { whenToUse: args.whenToUse }), content: args.content })
            return { text: `Saved skill ${args.category}/${args.name}.` }
          }
          return { text: `Unknown action ${args.action}.` }
        } catch (error) {
          return { text: `Error: ${(error as Error).message}` }
        }
      },
    }))

    toolCtx.tools.register(defineTool({
      name: 'skill-list',
      description: 'List stored skills (name and description only). Use skill-view to read one in full.',
      parameters: {
        category: { type: 'string', description: 'Filter by skill category (kebab-case). Omit to list all skills.' },
      },
      output: textOutput,
      async execute(args: { category?: string }) {
        const skills = service.listSkills(args.category)
        if (skills.length === 0) return { text: 'No skills found. Create one with skill-manage (create action).' }
        const lines = [`## Skills (${skills.length} total)`, '']
        for (const skill of skills) lines.push(`- [${skill.category}] ${skill.name}: ${skill.description}`)
        lines.push('', '---', '', 'Use `skill-view` to see full content.')
        return { text: lines.join('\n') }
      },
    }))

    toolCtx.tools.register(defineTool({
      name: 'skill-view',
      description: 'Read one skill in full, optionally a supporting file inside its directory.',
      parameters: {
        category: { type: 'string', required: true, description: 'Skill category (kebab-case).' },
        name: { type: 'string', required: true, description: 'Skill name.' },
        file_path: { type: 'string', description: 'Optional supporting file path relative to the skill directory (e.g. "scripts/run.sh").' },
      },
      output: textOutput,
      async execute(args: { category: string; name: string; file_path?: string }) {
        const skill = service.readSkill(args.category, args.name)
        if (skill === undefined) return { text: `Skill not found: ${args.category}/${args.name}\n\nUse \`skill-list\` to see available skills.` }
        if (args.file_path !== undefined) {
          const file = service.readSkillFile(args.category, args.name, args.file_path)
          if (file === undefined) return { text: `File not found: ${args.file_path} in skill ${args.category}/${args.name}.` }
          return { text: file }
        }
        const header = [`# ${skill.category}/${skill.name}`, '', skill.description, ...(skill.whenToUse === undefined ? [] : ['', `When to use: ${skill.whenToUse}`])]
        return { text: [...header, '', skill.content].join('\n') }
      },
    }))
  })
}
