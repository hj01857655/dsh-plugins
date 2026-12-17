/**
 * Session-projection unit for turn text: the framework drives `apply` over
 * every committed session event, so the plugin holds no subscription of its
 * own. State is plain JSON, so `sessionData` checkpoints it and a cold
 * `stateOf()` replays only the log tail after the checkpoint.
 *
 * State shape: the current turn's number plus its accumulated rows. A
 * `turn/start` resets the rows, so the buffer never grows past one turn and
 * extraction at `turn/end` consumes exactly what this turn produced.
 *
 * Bump `stateVersion` whenever the state fields or fold semantics change —
 * the version invalidates persisted checkpoints.
 */

import { z as zod } from 'zod'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'

export interface TurnTextRow {
  role: 'user' | 'assistant' | 'tool'
  text: string
}

export interface TurnProjectionState {
  /** Turn the buffered rows belong to; -1 before the first turn/start. */
  turn: number
  rows: TurnTextRow[]
}

function flattenContent(content: unknown): string {
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const block of content) {
    if (block !== null && typeof block === 'object'
      && (block as { type?: string }).type === 'text'
      && typeof (block as { text?: unknown }).text === 'string') {
      parts.push((block as { text: string }).text)
    }
  }
  return parts.join('\n')
}

/**
 * One session event as a text row, or `undefined` when it carries no text.
 * Shared with the host's log-scan fallback so the projection and the fallback
 * cannot disagree about what counts as turn text.
 */
export function rowFromEvent(event: { type: string; data?: unknown }): TurnTextRow | undefined {
  if (event.type !== 'user/message' && event.type !== 'assistant/message' && event.type !== 'tool/result') return undefined
  // SessionEventMap differs by event kind: user/message carries the UserMessage
  // directly, while assistant/message and tool/result wrap it in `message`.
  const data = event.data as { message?: { content?: unknown }; content?: unknown } | undefined
  const content = event.type === 'user/message' ? data?.content : data?.message?.content
  if (content === undefined) return undefined
  const text = flattenContent(content)
  if (text.length === 0) return undefined
  return {
    role: event.type === 'user/message' ? 'user' : event.type === 'assistant/message' ? 'assistant' : 'tool',
    text,
  }
}

export const turnTextProjectionDefinition: ProjectionDefinition<'context-memory/turns', TurnProjectionState> = {
  key: 'context-memory/turns',
  stateSchema: zod.object({
    turn: zod.number(),
    rows: zod.array(zod.object({
      role: zod.enum(['user', 'assistant', 'tool']),
      text: zod.string(),
    })),
  }),
  stateVersion: 1,
  init: () => ({ turn: -1, rows: [] }),
  apply: (state, event) => {
    const data = event.data as { turn?: number; message?: { content?: unknown }; content?: unknown } | undefined
    if (event.type === 'turn/start') {
      const turn = data?.turn
      if (typeof turn === 'number' && turn !== state.turn) {
        return { ...state, turn, rows: [] }
      }
      return state
    }
    const row = rowFromEvent({ type: event.type, data: event.data })
    if (row === undefined) return state
    return { ...state, rows: [...state.rows, row] }
  },
}
