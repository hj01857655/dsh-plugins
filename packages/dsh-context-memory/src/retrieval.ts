/**
 * Memory retrieval.
 *
 * Three strategies, matching DevEco's memory plugin:
 *
 * - `keyword`: BM25 over name + description + content, with type and recency
 *   boosts. No model call, always available.
 * - `semantic`: an LLM picks the relevant memories from a manifest and returns
 *   relevance scores. Falls back to keyword when the call fails.
 * - `hybrid`: keyword candidates merged with semantic picks.
 *
 * The selector is injected rather than imported so the host can back it with
 * `ctx.llm.stream`, while tests and the CLI run keyword-only.
 *
 * @module context-memory/retrieval
 */

import { BM25 } from './bm25.js'
import type {
  Memory,
  MemoryRecallConfig,
  MemoryType,
  RecallHit,
  SemanticSelectionConfig,
} from './types.js'
import { DEFAULT_MEMORY_RECALL_CONFIG, DEFAULT_SEMANTIC_SELECTION_CONFIG } from './types.js'

/** One semantic pick. */
export interface SelectionResult {
  name: string
  relevance: number
}

/** The semantic-selection capability, provided by the host when an LLM is available. */
export interface SemanticSelector {
  select(query: string, manifest: string, limit: number, signal?: AbortSignal): Promise<SelectionResult[]>
}

/** Type weights that make a preference slightly outrank a fact when both match. */
const TYPE_BOOST: Record<MemoryType, number> = {
  user: 0.05,
  feedback: 0.04,
  project: 0.03,
  reference: 0.02,
}

export interface RetrievalOptions {
  limit?: number
  types?: MemoryType[]
  excludeNames?: string[]
  sessionId?: string
  signal?: AbortSignal
}

export class MemoryRetrieval {
  constructor(
    private readonly recallConfig: MemoryRecallConfig = DEFAULT_MEMORY_RECALL_CONFIG,
    private readonly semanticConfig: SemanticSelectionConfig = DEFAULT_SEMANTIC_SELECTION_CONFIG,
    private readonly selector?: SemanticSelector,
  ) {}

  /** Rank memories against a query. */
  async findRelevant(memories: Memory[], query: string, options: RetrievalOptions = {}): Promise<RecallHit[]> {
    const limit = Math.max(1, options.limit ?? 5)
    let population = memories
    if (options.types !== undefined && options.types.length > 0) {
      population = population.filter((memory) => options.types!.includes(memory.type))
    }
    if (options.excludeNames !== undefined && options.excludeNames.length > 0) {
      population = population.filter((memory) => !options.excludeNames!.includes(memory.name))
    }
    if (population.length === 0) return []

    const strategy = this.recallConfig.recallStrategy
    if (strategy === 'keyword' || this.selector === undefined || !this.semanticConfig.enabled) {
      return this.keywordSelection(population, query, limit)
    }
    if (strategy === 'semantic') {
      return this.semanticSelection(population, query, limit, options.signal)
    }
    return this.hybridSelection(population, query, limit, options.signal)
  }

  /** BM25 ranking with boosts. */
  keywordSelection(memories: Memory[], query: string, limit: number): RecallHit[] {
    const bm25 = new BM25()
    const documents = memories.map((memory) => `${memory.name} ${memory.description} ${memory.content}`)
    bm25.buildFromDocuments(documents)
    const scores = bm25.score(query)
    const max = Math.max(...scores, 0.001)

    const hits = memories.map((memory, index) => {
      let score = scores[index]! / max
      const ageDays = (Date.now() - (memory.mtime ?? memory.updated)) / 86400000
      if (ageDays < 1) score += 0.15
      else if (ageDays < 7) score += 0.08
      score += TYPE_BOOST[memory.type]
      const matched = tokenizeForMatch(query, `${memory.name} ${memory.description} ${memory.content}`)
      const why = `bm25 ${(scores[index]! / max).toFixed(2)}, ${memory.type}, ${Math.round(ageDays)}d old`
      return { memory, score, matched, why }
    })
    return hits
      .filter((hit) => hit.matched.length > 0)
      .sort((a, b) => b.score - a.score || (b.memory.mtime ?? 0) - (a.memory.mtime ?? 0))
      .slice(0, limit)
  }

  private async semanticSelection(memories: Memory[], query: string, limit: number, signal?: AbortSignal): Promise<RecallHit[]> {
    if (this.selector === undefined) return this.keywordSelection(memories, query, limit)
    try {
      const results = await this.selector.select(query, this.manifest(memories), limit, signal)
      const wanted = new Map(results.map((result) => [result.name, result.relevance]))
      return memories
        .filter((memory) => wanted.has(memory.name))
        .map((memory) => ({
          memory,
          score: wanted.get(memory.name)!,
          matched: [],
          why: `semantic ${(wanted.get(memory.name)!).toFixed(2)}`,
        }))
        .sort((a, b) => b.score - a.score)
        .slice(0, limit)
    } catch {
      if (this.semanticConfig.fallbackToKeyword) return this.keywordSelection(memories, query, limit)
      return []
    }
  }

  private async hybridSelection(memories: Memory[], query: string, limit: number, signal?: AbortSignal): Promise<RecallHit[]> {
    const keyword = this.keywordSelection(memories, query, memories.length)
    if (this.selector === undefined) return keyword.slice(0, limit)
    try {
      const results = await this.selector.select(query, this.manifest(memories), limit, signal)
      const merged = new Map<string, RecallHit>()
      for (const hit of keyword) merged.set(hit.memory.name, { ...hit, score: hit.score * 0.5 })
      for (const result of results) {
        const existing = merged.get(result.name)
        if (existing !== undefined) {
          merged.set(result.name, { ...existing, score: result.relevance, why: `hybrid ${result.relevance.toFixed(2)}` })
        } else {
          const memory = memories.find((candidate) => candidate.name === result.name)
          if (memory !== undefined) {
            merged.set(result.name, { memory, score: result.relevance, matched: [], why: `semantic ${result.relevance.toFixed(2)}` })
          }
        }
      }
      return [...merged.values()].sort((a, b) => b.score - a.score).slice(0, limit)
    } catch {
      return keyword.slice(0, limit)
    }
  }

  /** A compact manifest for the selection prompt. */
  private manifest(memories: Memory[]): string {
    return memories
      .map((memory) => `- ${memory.name} (${memory.type}): ${memory.description}`)
      .join('\n')
  }

  /** The guidance population: every active memory. */
  guidance(memories: Memory[]): Memory[] {
    return memories
  }
}

/** Query tokens that also occur in the memory text, for the `matched` field. */
function tokenizeForMatch(query: string, text: string): string[] {
  const lowered = `${query} ${text}`.toLowerCase()
  void lowered
  const segmenter = new Intl.Segmenter('zh-CN', { granularity: 'word' })
  const queryTokens = new Set<string>()
  for (const segment of segmenter.segment(query.toLowerCase())) {
    if (segment.isWordLike && segment.segment.length >= 1) queryTokens.add(segment.segment)
  }
  return [...queryTokens].filter((token) => text.toLowerCase().includes(token))
}
