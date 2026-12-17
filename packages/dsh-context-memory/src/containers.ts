/**
 * Bounded containers: long-lived processes must not accumulate per-session
 * or per-project entries forever. FIFO eviction (Map/Set preserve insertion
 * order); an evicted entry rebuilds correctly on next access.
 */

/** FIFO-cap a Map at `limit` entries. */
export function capFifo<K, V>(map: Map<K, V>, limit: number): void {
  while (map.size > limit) map.delete(map.keys().next().value as K)
}

/** FIFO-cap a Set at `limit` entries. */
export function capFifoSet(set: Set<string>, limit: number): void {
  while (set.size > limit) set.delete(set.values().next().value as string)
}
