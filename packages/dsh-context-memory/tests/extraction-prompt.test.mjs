/**
 * The extraction prompt must embed the conversation under analysis. Without it
 * the model sees only instructions and correctly answers "nothing to extract",
 * so no memory is ever written.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'

import { buildExtractionPrompt } from '../lib/extraction.js'

test('the prompt embeds the conversation excerpt', () => {
  const conversation = '[user] 记住：构建用 pnpm\n\n[assistant] 好的，已记下。'
  const prompt = buildExtractionPrompt({
    conversation,
    currentMemories: [],
    memoryRoot: 'C:/memory',
  })
  assert.match(prompt, /## Conversation Excerpt/)
  assert.ok(prompt.includes(conversation), 'the exact conversation text must appear in the prompt')
  assert.ok(prompt.includes('[user] 记住：构建用 pnpm'))
})

test('an empty conversation still produces a well-formed prompt', () => {
  const prompt = buildExtractionPrompt({ conversation: '', currentMemories: [], memoryRoot: 'C:/memory' })
  assert.match(prompt, /## Conversation Excerpt/)
})
