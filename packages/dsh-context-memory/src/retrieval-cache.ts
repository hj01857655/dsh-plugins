/**
 * Lazy cache for the MemoryRetrieval object: `agent/pre-step` runs for every
 * step of a long session, and rebuilding the retrieval (plus its selector
 * closure) per step is pure waste. The cache rebuilds only when the
 * fingerprint of its inputs changes — a 100-step session pays one build.
 */

export interface RetrievalDeps {
  recall: unknown
  semantic: unknown
}

/** Stable identity of the inputs a MemoryRetrieval is built from. */
export function retrievalFingerprint(deps: RetrievalDeps): string {
  return JSON.stringify([deps.recall, deps.semantic])
}

export class RetrievalCache {
  private fingerprint = ''
  private value: unknown

  constructor(private readonly build: (deps: RetrievalDeps) => unknown) {}

  /** Rebuild only on a fingerprint change; returns the current value. */
  get(deps: RetrievalDeps): unknown {
    const fingerprint = retrievalFingerprint(deps)
    if (fingerprint !== this.fingerprint) {
      this.fingerprint = fingerprint
      this.value = this.build(deps)
    }
    return this.value
  }
}
