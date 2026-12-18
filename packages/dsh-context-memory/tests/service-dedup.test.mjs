/**
 * Service-level integration: load the real plugin through a cordis Context
 * double and drive `service.remember()` end to end, proving the dedup that
 * lives in `storage.write()` is actually reached through the index.ts service
 * path — not only in a direct storage unit test.
 */

import './helpers/hermetic-home.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const plugin = await import('../lib/index.js')

/** A Context double exposing only what apply() touches. */
function fakeContext(cwd) {
  const services = new Map()
  const ctx = {
    agents: { list: () => (cwd === undefined ? [] : [{ session: { header: { cwd } } }]) },
    logger: () => ({ warn() {}, info() {}, debug() {}, error() {} }),
    on: () => {},
    inject: (deps, cb) => {
      const provided = {}
      for (const dep of deps) {
        if (dep === 'connection') provided.connection = { fetch: { register: () => {} } }
        else if (dep === 'tools') provided.tools = { register: () => {} }
        else if (dep === 'systemPrompt') provided.systemPrompt = { section: () => {} }
        else if (dep === 'commands') provided.commands = { register: () => {} }
        else provided[dep] = {}
      }
      // The injected scope carries effect, as cordis scopes do.
      provided.effect = (fn) => { fn() }
      cb(provided)
    },
    get: (name) => services.get(name),
    provide: (name, value) => services.set(name, value),
    plugin: () => {},
    effect: (fn) => { fn() },
  }
  return { ctx, services }
}

function project() {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-cm-svc-'))
  mkdirSync(join(dir, '.git'))
  return dir
}

test('service.remember folds a renamed restatement into one file', () => {
  const cwd = project()
  try {
    const { ctx, services } = fakeContext(cwd)
    plugin.apply(ctx, {})
    const service = services.get('contextMemory')
    assert.ok(service, 'plugin registered the contextMemory service')

    service.remember({ name: 'dsh-asar-needs-read-tool', description: 'app.asar 内文档只能用 read 工具访问，命令行读不到', type: 'reference', content: '## asar 读取\n\napp.asar 内的文件只能用 read 工具读取。', cwd })
    const second = service.remember({ name: 'dsh-asar-requires-read-tool', description: 'DSH 的 app.asar 内部只能用 read 工具读，shell 与 grep 会失败', type: 'reference', content: '## 补充\n\nshell 与 grep 对 asar 内部一律返回空。', cwd })

    assert.equal(second.name, 'dsh-asar-needs-read-tool', 'renamed restatement lands on the original name')
    const list = service.list()
    assert.equal(list.length, 1, 'one memory, not two')
    assert.match(list[0].content, /asar 读取/)
    assert.match(list[0].content, /补充/)
  } finally { rmSync(cwd, { recursive: true, force: true }) }
})

test('service.remember keeps genuinely distinct memories apart', () => {
  const cwd = project()
  try {
    const { ctx, services } = fakeContext(cwd)
    plugin.apply(ctx, {})
    const service = services.get('contextMemory')
    service.remember({ name: 'only-do-what-is-asked', description: '只做被明确要求的事，不擅自追加功能或文件', type: 'user', content: '## 范围纪律\n\n只做被明确要求的事，不擅自追加功能或文件。', cwd })
    service.remember({ name: 'evidence-first-conclusions', description: '结论先行，必须有实测证据，中文回答', type: 'user', content: '## 汇报\n\n结论先行，必须有实测证据，中文回答。', cwd })
    assert.equal(service.list().length, 2)
  } finally { rmSync(cwd, { recursive: true, force: true }) }
})

test('a remember without cwd lands in the active session bucket, not the process cwd', () => {
  const cwd = project()
  try {
    const { ctx, services } = fakeContext(cwd)
    plugin.apply(ctx, {})
    const service = services.get('contextMemory')
    // No cwd passed: storageFor() must resolve to the active session's checkout,
    // so the write and the panel read share one store instead of splitting.
    service.remember({ name: 'no-cwd-write', description: '不传 cwd 的写入应落进活跃会话桶', type: 'project', content: '## 说明\n\n不传 cwd 时也走活跃会话的 store。' })
    assert.equal(service.list().length, 1)
    assert.equal(service.locations().project, service.list()[0].filepath.replace(/[\\/][^\\/]+$/, ''))
  } finally { rmSync(cwd, { recursive: true, force: true }) }
})
