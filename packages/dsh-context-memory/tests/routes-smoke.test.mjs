/**
 * Integration smoke: the real `registerMemoryRoutes` wired over a real HTTP
 * server, exercised the way the panel calls it. The stub service returns the
 * exact shapes the TypeScript types promise, so the assertions here pin the
 * route layer (path, method, body parsing, response envelope) — the boundary
 * the 65 unit tests do not cover.
 *
 * @module routes smoke
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'

import {
  MEMORY_PANEL_PATH, MEMORY_RECALL_PATH, MEMORY_REMEMBER_PATH,
  MEMORY_FORGET_PATH, MEMORY_DREAM_PATH, MEMORY_EXPIRY_PATH,
  MEMORY_SKILL_PATH,
  registerMemoryRoutes,
} from '../lib/routes.js'

const sampleMemory = {
  name: 'use-typescript',
  description: 'Default to const, not var.',
  type: 'feedback',
  created: 1_700_000_000_000,
  updated: 1_700_000_000_000,
  content: '# Use TypeScript\nNever `var`.',
  filepath: 'C:/data/memory/project_abc/use-typescript.md',
}

const stubService = {
  panel: async () => ({
    active: [sampleMemory],
    pendingExpiry: [],
    totals: { active: 1, pendingExpiry: 0 },
    lastExtractionAt: 1_700_000_000_000,
    lastConsolidationAt: null,
    locations: { project: 'C:/data/memory/project_abc' },
    stores: [{ slug: 'project_abc', path: 'C:/data/memory/project_abc' }],
    skills: [{ category: 'coding', name: 'use-typescript', description: 'Default to const.' }],
  }),
  readSkill: (category, name) => category === 'coding' && name === 'use-typescript'
    ? { category, name, description: 'Default to const.', content: '# Use TypeScript' }
    : undefined,
  deleteSkill: (category, name) => category === 'coding' && name === 'use-typescript',
  recall: async () => [{ memory: sampleMemory, score: 0.9, matched: ['typescript'], why: 'type match' }],
  remember: (input) => ({ ...sampleMemory, ...input }),
  forget: () => true,
  dreamNow: async () => ({ ok: true, written: 1, deleted: 1, expired: 0 }),
  approveExpiry: () => 1,
  rejectExpiry: () => true,
  pendingExpiry: () => [],
}

/** Minimal cordis Context double: reflect.get answers the webServer instance. */
function installRoutes() {
  const handlers = new Map()
  const taken = new Map()
  const webServer = {
    exact: taken,
    register: (route) => {
      handlers.set(route.path, route)
      taken.set(route.path, true)
      return () => {}
    },
  }
  const ctx = {
    reflect: { get: (name) => (name === 'webServer' ? webServer : undefined) },
    effect: (fn) => fn(),
  }
  registerMemoryRoutes(ctx, stubService)
  assert.equal(handlers.size, 10, 'every route registered')
  const server = createServer((req, res) => {
    const route = handlers.get(req.url.split('?')[0])
    if (route === undefined) { res.writeHead(404); res.end(); return }
    if (route.resource !== undefined && (req.method === 'GET' || req.method === 'HEAD')) {
      const request = new Request(`http://x${req.url}`, { method: req.method, headers: req.headers })
      void (async () => {
        const response = await route.resource(request)
        res.writeHead(response.status, { 'content-type': response.headers.get('content-type') ?? 'application/json' })
        res.end(await response.text())
      })().catch(() => { res.writeHead(500); res.end() })
      return
    }
    if (route.handler !== undefined) {
      void Promise.resolve(route.handler(req, res)).catch(() => { if (!res.headersSent) { res.writeHead(500); res.end() } })
      return
    }
    res.writeHead(404); res.end()
  })
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)))
}

test('panel GET returns the full PanelPayload the view consumes', async () => {
  const server = await installRoutes()
  const port = server.address().port
  try {
    const response = await fetch(`http://127.0.0.1:${port}${MEMORY_PANEL_PATH}`)
    assert.equal(response.status, 200)
    const payload = await response.json()
    // Fields view.tsx reads, verbatim.
    assert.deepEqual(Object.keys(payload).sort(),
      ['active', 'lastConsolidationAt', 'lastExtractionAt', 'locations', 'pendingExpiry', 'skills', 'stores', 'totals'])
    assert.equal(payload.active[0].name, 'use-typescript')
    assert.equal(payload.locations.project, 'C:/data/memory/project_abc')
    assert.deepEqual(Object.keys(payload.locations), ['project'])
  } finally { server.close() }
})

test('recall GET parses query params and wraps hits', async () => {
  const server = await installRoutes()
  const port = server.address().port
  try {
    const response = await fetch(`http://127.0.0.1:${port}${MEMORY_RECALL_PATH}?q=typescript&limit=10`)
    assert.equal(response.status, 200)
    const value = await response.json()
    assert.deepEqual(Object.keys(value), ['hits'])
    assert.equal(value.hits[0].memory.name, 'use-typescript')
    assert.equal(value.hits[0].score, 0.9)
  } finally { server.close() }
})

test('remember POST accepts the modal body and echoes the memory', async () => {
  const server = await installRoutes()
  const port = server.address().port
  try {
    const response = await fetch(`http://127.0.0.1:${port}${MEMORY_REMEMBER_PATH}`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'use-typescript', description: 'x', type: 'feedback', content: 'body', pin: false, source: 'user' }),
    })
    assert.equal(response.status, 200)
    const memory = await response.json()
    assert.equal(memory.name, 'use-typescript')
    assert.equal(memory.type, 'feedback')
  } finally { server.close() }
})

test('remember POST rejects an empty body with 400', async () => {
  const server = await installRoutes()
  const port = server.address().port
  try {
    const response = await fetch(`http://127.0.0.1:${port}${MEMORY_REMEMBER_PATH}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
    })
    assert.equal(response.status, 400)
    assert.equal((await response.json()).error, 'missing content')
  } finally { server.close() }
})

test('memory modal save shapes succeed (pin, ttl, types)', async () => {
  const server = await installRoutes()
  const port = server.address().port
  try {
    const bodies = [
      { name: 'a', description: 'd', type: 'feedback', content: 'body', pin: false, source: 'user' },
      { name: 'b', description: 'd', type: 'user', content: 'body', pin: true, ttl: 30, source: 'user' },
      { name: 'c', description: 'd', type: 'reference', content: 'body', pin: true, source: 'user' },
    ]
    for (const body of bodies) {
      const response = await fetch(`http://127.0.0.1:${port}${MEMORY_REMEMBER_PATH}`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      assert.equal(response.status, 200, `body ${JSON.stringify(body)} must succeed`)
      await response.json()
    }
    const forget = await fetch(`http://127.0.0.1:${port}${MEMORY_FORGET_PATH}`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'a' }),
    })
    assert.equal(forget.status, 200)
  } finally { server.close() }
})

test('skill GET reads one skill; POST deletes it', async () => {
  const server = await installRoutes()
  const port = server.address().port
  try {
    const read = await fetch(`http://127.0.0.1:${port}${MEMORY_SKILL_PATH}?category=coding&name=use-typescript`)
    assert.equal(read.status, 200)
    assert.equal((await read.json()).content, '# Use TypeScript')

    const missing = await fetch(`http://127.0.0.1:${port}${MEMORY_SKILL_PATH}?category=coding&name=nope`)
    assert.equal(missing.status, 404)

    const del = await fetch(`http://127.0.0.1:${port}${MEMORY_SKILL_PATH}`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ category: 'coding', name: 'use-typescript' }),
    })
    assert.equal(del.status, 200)
    assert.deepEqual(await del.json(), { ok: true })
  } finally { server.close() }
})

test('dream / expiry POST return their documented envelopes', async () => {
  const server = await installRoutes()
  const port = server.address().port
  try {
    const dream = await (await fetch(`http://127.0.0.1:${port}${MEMORY_DREAM_PATH}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ force: true }),
    })).json()
    assert.deepEqual(dream, { ok: true, written: 1, deleted: 1, expired: 0 })

    const approve = await (await fetch(`http://127.0.0.1:${port}${MEMORY_EXPIRY_PATH}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'approve' }),
    })).json()
    assert.deepEqual(approve, { deleted: 1 })

    const reject = await (await fetch(`http://127.0.0.1:${port}${MEMORY_EXPIRY_PATH}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'reject' }),
    })).json()
    assert.deepEqual(reject, { ok: true })
  } finally { server.close() }
})
