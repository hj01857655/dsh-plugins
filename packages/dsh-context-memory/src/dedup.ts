/**
 * Write-time deduplication.
 *
 * The extraction model can restate one fact under five different names. Filename
 * identity alone cannot catch that, so the store compares the name + description
 * token signature against existing memories before writing. Matching memories
 * fold into the oldest one: the fact stays a single record and newer wording
 * updates it instead of spawning a near-duplicate.
 *
 * The rule is deliberately conservative: an IDF-weighted containment of 0.4 on
 * name + description. In the real 27-memory log it matched all five `asar / read
 * tool` duplicates and the `only do what was asked` cluster, while leaving
 * unrelated memories alone.
 *
 * @module context-memory/dedup
 */

import type { Memory } from './types.js'
import { normaliseSubject } from './identity.js'

/** Words that carry no identity; kebab parts and Chinese bigrams do. */
const STOPWORDS = new Set([
  'the', 'a', 'an', 'of', 'to', 'in', 'on', 'and', 'for', 'with', 'is', 'are',
  'via', 'only', 'file', 'files', 'memory', 'memories',
])

const segmenter = new Intl.Segmenter('zh-CN', { granularity: 'word' })

function signature(text: string): Set<string> {
  const out = new Set<string>()
  const normalized = normaliseSubject(text).toLowerCase().replace(/[`"'.,;:!?()[\]{}|/\\]+/g, ' ')
  for (const part of segmenter.segment(normalized)) {
    if (!part.isWordLike) continue
    const token = part.segment.trim()
    if (token.length > 1 && !STOPWORDS.has(token)) out.add(token)
  }
  // Chinese bigrams survive segmenter differences between phrasings.
  for (const run of normalized.match(/[\u4e00-\u9fff]{2,}/g) ?? []) {
    for (let i = 0; i + 1 < run.length; i += 1) {
      const token = run.slice(i, i + 2)
      if (!STOPWORDS.has(token)) out.add(token)
    }
  }
  return out
}

const line = (memory: Memory): string => `${memory.name} ${memory.description}`

/** Distinctive ASCII tokens of a kebab-case name (length ≥ 3, not a stopword). */
function nameTokens(name: string): Set<string> {
  const out = new Set<string>()
  for (const token of normaliseSubject(name).split(/[^a-z0-9]+/)) {
    if (token.length >= 3 && !STOPWORDS.has(token)) out.add(token)
  }
  return out
}

/**
 * The existing memory that `name` + `description` duplicates, if any.
 *
 * Returns the earliest matching record so repeated writes always fold into one
 * stable file. Two rules, either sufficient: the normalized names are equal, or
 * the names share at least two distinctive ASCII tokens (`dsh asar read`). The
 * name-token rule catches restatements whose prose diverges too far for the
 * description score — "官方包在 app.asar 内，只有 read 能读" vs "app.asar 内文档
 * 只能用 read 工具访问" share `dsh asar read` but almost no description tokens.
 */
export function findDuplicate(existing: readonly Memory[], name: string, description: string): Memory | undefined {
  const incomingNameTokens = nameTokens(name)
  const incoming = signature(`${name} ${description}`)
  if (existing.length === 0) return undefined

  const signatures = existing.map((memory) => signature(line(memory)))
  const df = new Map<string, number>()
  for (const tokens of signatures) {
    for (const token of tokens) df.set(token, (df.get(token) ?? 0) + 1)
  }
  const total = existing.length
  const idf = (token: string): number => Math.log(1 + total / (df.get(token) ?? 1))

  let incomingWeight = 0
  for (const token of incoming) incomingWeight += idf(token)

  let best: Memory | undefined
  let bestScore = 0
  for (let i = 0; i < existing.length; i += 1) {
    const memory = existing[i]
    if (memory.name === name) return memory

    let sharedNameTokens = 0
    for (const token of incomingNameTokens) if (nameTokens(memory.name).has(token)) sharedNameTokens += 1
    if (sharedNameTokens >= 2) return memory

    if (incoming.size === 0) continue
    let shared = 0
    for (const token of incoming) if (signatures[i].has(token)) shared += idf(token)
    const candidateWeight = [...signatures[i]].reduce((sum, token) => sum + idf(token), 0)
    const score = candidateWeight === 0 || incomingWeight === 0
      ? 0
      : shared / Math.min(candidateWeight, incomingWeight)
    // One shared name token plus strong description overlap is enough: the same
    // incident restated as "extraction-trigger-not-behind-inject" and
    // "context-memory-pipeline-must-not-depend-on-optional-service" shares only
    // `extraction`/`pipeline` in the name but describes one event.
    const threshold = sharedNameTokens >= 1 ? 0.35 : 0.4
    if (score >= threshold && score > bestScore) {
      best = memory
      bestScore = score
    }
  }
  return best
}

/** Merge two restatements of one fact into one body, keeping both details. */
export function mergeContent(existing: string, incoming: string): string {
  const old = existing.trim()
  const fresh = incoming.trim()
  if (old.length === 0) return fresh
  if (fresh.length === 0) return old
  if (old === fresh || old.includes(fresh)) return old
  if (fresh.includes(old)) return fresh
  return `${old}\n\n## Refinement\n\n${fresh}`
}
