/**
 * Procedural memory: auto-generated skills.
 *
 * DevEco's memory plugin pairs declarative memory (facts, `storage.ts`) with
 * procedural memory — reusable approaches distilled from a hard task and saved
 * as a skill. This module ports that second half onto dsh's own skill system:
 * a generated skill is written as `<dshHome>/skills/<name>/SKILL.md`, which
 * dsh's `skill-filesystem` provider discovers (the `user-dsh` root) and
 * `tool-skill` loads, so the model sees it through the same path as any
 * hand-written skill.
 *
 * @module context-memory/skills
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'

import { dshHomePath } from '@deepseek-ai/dsh-home-paths'

/** A skill as stored on disk and registered with dsh. */
export interface SkillRecord {
  /** Category the skill is filed under (`<root>/<category>/<name>`). */
  category: string
  name: string
  description: string
  whenToUse?: string
  content: string
}

/** The skill name grammar dsh enforces (`isSkillName`). */
const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

/** Category grammar, same shape as the name grammar (DevEco parity:
 * `validateCategoryName`). */
const CATEGORY_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

export function isSkillName(name: string): boolean {
  return SKILL_NAME.test(name)
}

export function isCategoryName(name: string): boolean {
  return CATEGORY_NAME.test(name)
}

/** Category flat skills written before the category layer existed are read
 * under. New writes always pass an explicit category. */
export const DEFAULT_CATEGORY = 'general'

/** Where generated skills live: the global root dsh's filesystem provider
 * scans (`<dshHome>/skills`, source `user-dsh`). Procedural memory is
 * cross-project by design — a distilled workflow should outlive any single
 * checkout, matching DevEco's global `Global.Path.config/skills` layout.
 * `cwd` is accepted for call-site compatibility and ignored. */
export function skillsRoot(_cwd?: string): string {
  return dshHomePath('skills')
}

/** Escape a value for a single-line YAML scalar. */
function yamlScalar(value: string): string {
  return JSON.stringify(value)
}

/** Serialize a skill to SKILL.md text (frontmatter + body). */
export function renderSkillFile(skill: SkillRecord): string {
  const lines = [
    '---',
    `category: ${yamlScalar(skill.category)}`,
    `name: ${yamlScalar(skill.name)}`,
    `description: ${yamlScalar(skill.description)}`,
    ...(skill.whenToUse === undefined ? [] : [`whenToUse: ${yamlScalar(skill.whenToUse)}`]),
    '---',
    '',
    skill.content.trim(),
    '',
  ]
  return lines.join('\n')
}

/** Parse SKILL.md text back into a record; undefined when malformed. */
export function parseSkillFile(text: string): SkillRecord | undefined {
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text)
  if (match === null) return undefined
  const field = (key: string): string | undefined => {
    const line = new RegExp(`^${key}:\\s*(.+)$`, 'm').exec(match[1])
    if (line === null) return undefined
    const raw = line[1].trim()
    try { return raw.startsWith('"') ? JSON.parse(raw) as string : raw } catch { return raw }
  }
  const category = field('category') ?? DEFAULT_CATEGORY
  const name = field('name')
  const description = field('description')
  if (name === undefined || description === undefined || !isSkillName(name)) return undefined
  if (!isCategoryName(category)) return undefined
  const whenToUse = field('whenToUse')
  return {
    category,
    name,
    description,
    ...(whenToUse === undefined ? {} : { whenToUse }),
    content: match[2].trim(),
  }
}

/** File-backed skill store rooted at the global skills root (`<dshHome>/skills`). */
export class SkillStore {
  readonly root: string

  constructor(cwd?: string) {
    this.root = skillsRoot(cwd)
  }

  /** Every stored skill, sorted by category then name. Malformed files are
   * skipped. A top-level `<name>/SKILL.md` (written before the category layer
   * existed) reads back under {@link DEFAULT_CATEGORY}. */
  list(category?: string): SkillRecord[] {
    let entries: string[]
    try { entries = readdirSync(this.root) } catch { return [] }
    const skills: SkillRecord[] = []
    for (const entry of entries) {
      if (category !== undefined && entry !== category) continue
      if (!isCategoryName(entry)) continue
      const file = join(this.root, entry, 'SKILL.md')
      // Legacy flat layout: a top-level directory holding SKILL.md directly.
      try {
        if (statSync(file).isFile()) {
          const parsed = parseSkillFile(readFileSync(file, 'utf8'))
          if (parsed !== undefined) skills.push({ ...parsed, category: parsed.category })
          continue
        }
      } catch { /* fall through to the category layout */ }
      let skillEntries: string[]
      try { skillEntries = readdirSync(join(this.root, entry)) } catch { continue }
      for (const skillName of skillEntries) {
        const parsed = this.readFrom(entry, skillName)
        // The directory is the category's ground truth: a file written
        // before the category layer (no `category:` frontmatter) still
        // belongs to the category it is filed under.
        if (parsed !== undefined) skills.push({ ...parsed, category: entry })
      }
    }
    return skills.sort((a, b) => (a.category === b.category ? (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) : (a.category < b.category ? -1 : 1)))
  }

  read(category: string, name: string): SkillRecord | undefined {
    if (!isCategoryName(category) || !isSkillName(name)) return undefined
    return this.readFrom(category, name)
  }

  private readFrom(category: string, name: string): SkillRecord | undefined {
    try {
      return parseSkillFile(readFileSync(join(this.root, category, name, 'SKILL.md'), 'utf8'))
    } catch { return undefined }
  }

  /** Write (create or replace) a skill. Returns the stored record. */
  write(skill: SkillRecord): SkillRecord {
    if (!isCategoryName(skill.category)) throw new Error(`invalid skill category "${skill.category}"`)
    if (!isSkillName(skill.name)) throw new Error(`invalid skill name "${skill.name}"`)
    if (skill.description.trim().length === 0) throw new Error('skill description must not be empty')
    const dir = join(this.root, skill.category, skill.name)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'SKILL.md'), renderSkillFile(skill), 'utf8')
    return skill
  }

  delete(category: string, name: string): boolean {
    if (!isCategoryName(category) || !isSkillName(name)) return false
    const dir = join(this.root, category, name)
    if (!existsSync(dir)) return false
    rmSync(dir, { recursive: true, force: true })
    return true
  }

  /**
   * Write a supporting file inside a skill directory. dsh surfaces the skill's
   * base directory to the model (`Base directory for this skill: …`), so files
   * written here — scripts, templates, fixtures — are reachable when the skill
   * runs. `filePath` is relative to the skill directory and must stay inside it.
   */
  writeFile(category: string, name: string, filePath: string, content: string): void {
    if (!isCategoryName(category) || !isSkillName(name)) throw new Error(`invalid skill "${category}/${name}"`)
    const dir = resolve(this.root, category, name)
    if (!existsSync(dir)) throw new Error(`skill "${category}/${name}" does not exist`)
    const target = resolve(dir, filePath)
    // Refuse traversal: the resolved path must remain under the skill directory.
    if (target !== dir && !target.startsWith(dir + sep)) throw new Error(`invalid file path "${filePath}"`)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, content, 'utf8')
  }

  /** Remove a supporting file from a skill directory. */
  removeFile(category: string, name: string, filePath: string): boolean {
    if (!isCategoryName(category) || !isSkillName(name)) return false
    const dir = resolve(this.root, category, name)
    const target = resolve(dir, filePath)
    if (target !== dir && !target.startsWith(dir + sep)) return false
    if (!existsSync(target)) return false
    rmSync(target, { force: true })
    return true
  }

  /** Read a supporting file from a skill directory, or undefined. */
  readFile(category: string, name: string, filePath: string): string | undefined {
    if (!isCategoryName(category) || !isSkillName(name)) return undefined
    const dir = resolve(this.root, category, name)
    const target = resolve(dir, filePath)
    if (target !== dir && !target.startsWith(dir + sep)) return undefined
    try { return readFileSync(target, 'utf8') } catch { return undefined }
  }
}

/**
 * The guidance injected into the system prompt so the model proactively saves
 * reusable approaches. Ported from DevEco's SKILLS_GUIDANCE.
 */
export const SKILLS_GUIDANCE = `
After completing a complex task (5+ tool calls), fixing a tricky error, or
discovering a non-trivial workflow, save the approach as a skill with
skill-manage so you can reuse it next time.

When using a skill and finding it outdated, incomplete, or wrong, patch it
immediately with skill-manage(action='patch') — don't wait to be asked. Skills
that aren't maintained become liabilities.
`.trim()

/** The review prompt for the forked skill-review agent. Ported from DevEco. */
export const SKILL_REVIEW_PROMPT = `
Review the conversation above and consider saving or updating a skill if appropriate.

Focus on: was a non-trivial approach used to complete a task that required trial
and error, or changing course due to experiential findings along the way, or did
the user expect or desire a different method or outcome?

If a relevant skill already exists, update it with what you learned. Otherwise,
create a new skill if the approach is reusable.

A good skill has: trigger conditions, numbered steps with exact commands, a
pitfalls section, and verification steps. If nothing is worth saving, call
skill_done with reason 'nothing-to-save' and stop.
`.trim()
