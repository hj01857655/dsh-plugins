/**
 * Retrieval: BM25 ranking, type boost.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'

import { MemoryRetrieval } from '../lib/retrieval.js'

function memory(name, description, content, type = 'project', extra = {}) {
  return {
    name,
    description,
    type,
    content,
    created: Date.now(),
    updated: Date.now(),
    filepath: `/tmp/${name}.md`,
    mtime: Date.now(),
    ...extra,
  }
}

test('the memory that matches the query ranks first', () => {
  const retrieval = new MemoryRetrieval()
  const memories = [
    memory('build-tool', 'The build uses pnpm', 'pnpm workspace'),
    memory('test-framework', 'Tests run with vitest', 'vitest config'),
    memory('deploy-note', 'Deployment happens on fridays', 'deploy fridays'),
  ]
  const hits = retrieval.keywordSelection(memories, 'how do I run tests', 3)
  assert.equal(hits[0].memory.name, 'test-framework')
})

test('Chinese queries match Chinese memories on shared segments', () => {
  const retrieval = new MemoryRetrieval()
  const memories = [
    memory('build', '构建使用 pnpm', '构建工具是 pnpm'),
    memory('deploy', '部署在周五', '部署流程'),
  ]
  const hits = retrieval.keywordSelection(memories, '构建用什么', 2)
  assert.equal(hits[0].memory.name, 'build')
})
