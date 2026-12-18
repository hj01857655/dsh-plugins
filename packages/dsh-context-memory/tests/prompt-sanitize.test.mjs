/**
 * A memory captured from code or error dumps can carry literal `{{…}}`
 * (e.g. `{{cwd}}` from a template literal). The system-prompt renderer
 * interpolates prompt variables, so an unescaped `{{cwd}}` in the index
 * failed the whole run ("unknown prompt variable"). The renderer must
 * neutralize those sequences before the text reaches the interpolator.
 *
 * @module prompt sanitize
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'

import { renderMemorySystemPrompt } from '../lib/storage.js'

const memory = (overrides = {}) => ({
  name: 'plain-memory',
  description: 'A normal description.',
  type: 'feedback',
  created: 1_700_000_000_000,
  updated: 1_700_000_000_000,
  content: 'body',
  ...overrides,
})

test('a memory name carrying {{cwd}} does not reach the renderer as a variable', () => {
  const text = renderMemorySystemPrompt(
    [memory({ name: 'use-{{cwd}}-carefully', description: 'do not template {{ provider }}' })],
    '/proj/.memory/MEMORY.md',
    false,
  )
  assert.equal(text.includes('{{cwd}}'), false)
  assert.equal(text.includes('{{ provider }}'), false)
  assert.match(text, /use-{ {cwd}}-carefully/)
})

test('a description carrying a JS template literal is neutralized too', () => {
  const text = renderMemorySystemPrompt(
    [memory({ description: 'style={{ ...rowStyle, borderBottom: "none" }}' })],
    '/proj/.memory/MEMORY.md',
    false,
  )
  assert.equal(text.includes('{{'), false)
})

test('normal memories render unchanged', () => {
  const text = renderMemorySystemPrompt([memory()], '/proj/.memory/MEMORY.md', false)
  assert.match(text, /- \*\*feedback\*\*: plain-memory — A normal description\./)
  assert.match(text, /\/proj\/\.memory\/MEMORY\.md/)
})
