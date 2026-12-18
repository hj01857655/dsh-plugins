/**
 * BM25 (Best Matching 25) ranking.
 *
 * Classic IR scoring with term-frequency saturation and document-length
 * normalization. Tokenization uses `Intl.Segmenter`, so Chinese and English are
 * handled by the same pass without a dictionary dependency.
 *
 * Ported from DevEco Code's memory plugin (`util/bm25.ts`).
 *
 * @module context-memory/bm25
 */

const K1 = 1.2
const B = 0.75

const segmenter = new Intl.Segmenter('zh-CN', { granularity: 'word' })

/** Split text into signal-bearing words. */
export function tokenize(text: string): string[] {
  const input = text.toLowerCase()
  const tokens: string[] = []
  for (const segment of segmenter.segment(input)) {
    if (!segment.isWordLike) continue
    const word = segment.segment
    if (word.length >= 2) {
      tokens.push(word)
    } else if (word.length === 1 && !/[a-z0-9]/.test(word)) {
      tokens.push(word)
    }
  }
  return tokens
}

export class BM25 {
  private corpus: string[][] = []
  private docFreqs = new Map<string, number>()
  private avgDocLen = 0
  private N = 0

  buildFromDocuments(documents: string[]): void {
    this.corpus = documents.map((document) => tokenize(document))
    this.N = this.corpus.length
    this.docFreqs = new Map()

    let totalLen = 0
    for (const tokens of this.corpus) {
      totalLen += tokens.length
      for (const term of new Set(tokens)) {
        this.docFreqs.set(term, (this.docFreqs.get(term) ?? 0) + 1)
      }
    }
    this.avgDocLen = this.N > 0 ? totalLen / this.N : 0
  }

  score(query: string): number[] {
    const queryTerms = tokenize(query)
    if (queryTerms.length === 0 || this.N === 0) return this.corpus.map(() => 0)
    return this.corpus.map((docTokens) => this.scoreDocument(docTokens, queryTerms))
  }

  private scoreDocument(docTokens: string[], queryTerms: string[]): number {
    const docLen = docTokens.length
    const termFreqs = new Map<string, number>()
    for (const token of docTokens) termFreqs.set(token, (termFreqs.get(token) ?? 0) + 1)

    let total = 0
    for (const term of queryTerms) {
      const tf = termFreqs.get(term) ?? 0
      if (tf === 0) continue
      const df = this.docFreqs.get(term) ?? 0
      const idf = Math.log((this.N - df + 0.5) / (df + 0.5) + 1)
      const tfNorm = (tf * (K1 + 1)) / (tf + K1 * (1 - B + B * (docLen / this.avgDocLen)))
      total += idf * tfNorm
    }
    return total
  }
}
