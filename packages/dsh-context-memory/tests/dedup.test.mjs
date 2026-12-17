/**
 * Write-time dedup: five phrasings of one fact fold into one memory.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { MemoryStorage } from '../lib/storage.js'
import { findDuplicate } from '../lib/dedup.js'

const dir = () => mkdtempSync(join(tmpdir(), 'dsh-cm-dedup-'))

const duplicates = [
  ['dsh-asar-needs-read-tool', 'app.asar 内文档只能用 read 工具访问，命令行读不到'],
  ['dsh-asar-read-via-read-only', 'DSH 官方包在 app.asar 内，只有 read 能读，搜索会返回空'],
  ['asar-files-read-only-via-read-tool', 'asar 内文件只能用 read 工具，shell 与 rg 无法访问'],
  ['dsh-asar-requires-read-tool', 'DSH 的 app.asar 内部只能用 read 工具读，shell 与 grep 会失败'],
  ['dsh-asar-files-need-read-tool', 'DSH 的 app.asar 归档内文件只能用 read 工具访问'],
]

test('the five real asar restatements all fold into one record', () => {
  const storage = new MemoryStorage(dir())
  storage.init()
  storage.write({ name: duplicates[0][0], description: duplicates[0][1], type: 'reference', content: 'first wording' })
  for (const [name, description] of duplicates.slice(1)) {
    storage.write({ name, description, type: 'reference', content: `${name} details` })
  }
  assert.equal(storage.list().length, 1)
  const folded = storage.list()[0]
  assert.equal(folded.name, duplicates[0][0])
  assert.match(folded.content, /first wording/)
  assert.match(folded.content, /dsh-asar-requires-read-tool details/)
})

test('distinct memories about the same domain survive', () => {
  const memory = (name, description) => ({ name, description, type: 'project', created: 1, updated: 1, filepath: `/tmp/${name}.md`, content: '' })
  const existing = [
    memory('dsh-plugin-install-must-use-plugin-manager', 'DSH 插件必须用 plugin_manager 安装，手改 profile 会被 pnpm 覆盖'),
    memory('context-memory-pipeline-no-optional-gate', 'turn/end 里的提取不能包在 ctx.inject 回调内'),
    memory('only-do-what-is-asked', '只做用户明确要求的事，不擅自追加功能或文件'),
  ]
  assert.equal(findDuplicate(existing, 'working-style-zh-direct-evidence', '中文回答先结论再依据，改文件前备份'), undefined)
  assert.equal(findDuplicate(existing, 'concurrent-editor-check', '并发编辑文件前先查 mtime，避免多个 agent 同时改同一份'), undefined)
})

test('a different name for the same fact updates the original, not a new file', () => {
  const root = dir()
  try {
    const storage = new MemoryStorage(root)
    storage.init()
    const first = storage.write({ name: 'only-do-what-is-asked', description: '只做要求的事，不擅自追加功能', type: 'feedback', content: 'original' })
    const second = storage.write({ name: 'user-prefers-only-requested-work', description: '只做用户明确要求的事，不擅自追加功能或文件', type: 'feedback', content: 'restated' })
    const count = readdirSync(root).filter((name) => name.endsWith('.md') && name !== 'MEMORY.md').length
  assert.equal(count, 1)
    assert.equal(second.name, first.name)
    assert.match(second.content, /original/)
    assert.match(second.content, /restated/)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
