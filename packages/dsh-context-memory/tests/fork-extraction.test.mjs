/**
 * Fork extraction: a child agent performs the writes through scoped tools.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'

import { runForkExtraction } from '../lib/fork-extraction.js'

function fakeSession() {
  return { id: 's1', seq: 2, header: { cwd: '/tmp/project' }, eventAt: () => undefined }
}

function fakeService() {
  const memories = new Map()
  const inputs = []
  return {
    remember(input) {
      inputs.push(input)
      memories.set(input.name, input)
      return { name: input.name }
    },
    forget(name) {
      return memories.delete(name)
    },
    rows: () => [...memories.values()],
    inputs,
  }
}

/**
 * Build an agents facade whose `create` hands out a handle whose driver runs
 * `child(tools)` (the simulated child agent loop) when the turn is delivered.
 * With `hangWhenIdle`, the child never settles and the timeout path applies.
 */
function makeAgents(child, hangWhenIdle = false) {
  const sent = []
  const handles = []
  const agents = {
    async create(options) {
      const tools = []
      options.setup({ tools: { register: (tool) => tools.push(tool), restrict: () => {} } })
      const handle = {
        agent: {
          send(message) {
            sent.push(message)
            // The child driver wakes, runs its tools, and settles.
            child(tools)
          },
          whenIdle() {
            return hangWhenIdle ? new Promise(() => {}) : Promise.resolve()
          },
        },
        async dispose() {
          handle.disposed = true
        },
        disposed: false,
      }
      handles.push(handle)
      return handle
    },
  }
  return { agents, sent, handles }
}

test('a child agent writes memories through scoped tools', async () => {
  const child = (tools) => {
    const write = tools.find((t) => t.name === 'memory_write')
    const done = tools.find((t) => t.name === 'memory_done')
    write.execute({ name: 'reply-style', description: 'short answers', type: 'user', content: '## Style' })
    write.execute({ name: 'db-location', description: 'test db', type: 'project', content: '## Db' })
    done.execute({})
  }
  const { agents } = makeAgents(child)
  const service = fakeService()
  const result = await runForkExtraction(
    { session: fakeSession(), prompt: 'extract', service, timeoutMs: 1000 },
    { agents },
  )
  assert.equal(result.ok, true)
  assert.equal(result.written, 2)
  assert.equal(result.deleted, 0)
  assert.equal(service.rows().length, 2)
  // Writes must land in the session's checkout, never the harness process cwd.
  assert.deepEqual(service.inputs.map((input) => input.cwd), ['/tmp/project', '/tmp/project'])
})

test('a child that deletes reports the deletion', async () => {
  const child = (tools) => {
    const write = tools.find((t) => t.name === 'memory_write')
    const del = tools.find((t) => t.name === 'memory_delete')
    write.execute({ name: 'stale', description: 'd', type: 'project', content: 'c' })
    del.execute({ name: 'stale' })
    del.execute({ name: 'missing' })
    tools.find((t) => t.name === 'memory_done').execute({})
  }
  const { agents } = makeAgents(child)
  const service = fakeService()
  const result = await runForkExtraction(
    { session: fakeSession(), prompt: 'extract', service, timeoutMs: 1000 },
    { agents },
  )
  assert.equal(result.ok, true)
  assert.equal(result.written, 1)
  assert.equal(result.deleted, 1)
  assert.equal(service.rows().length, 0)
})

test('a child that finishes without writing reports nothing-to-extract', async () => {
  const child = (tools) => {
    tools.find((t) => t.name === 'memory_done').execute({ reason: 'nothing-to-extract' })
  }
  const { agents } = makeAgents(child)
  const service = fakeService()
  const result = await runForkExtraction(
    { session: fakeSession(), prompt: 'extract', service, timeoutMs: 1000 },
    { agents },
  )
  assert.equal(result.ok, false)
  assert.equal(result.written, 0)
})

test('a child that never settles times out and is disposed', async () => {
  const { agents, handles } = makeAgents(() => {}, true)
  const service = fakeService()
  const result = await runForkExtraction(
    { session: fakeSession(), prompt: 'extract', service, timeoutMs: 30 },
    { agents },
  )
  assert.equal(result.ok, false)
  assert.match(result.reason, /timed out/)
  assert.equal(handles[0].disposed, true)
})

test('a failing create is reported, not thrown', async () => {
  const result = await runForkExtraction(
    { session: fakeSession(), prompt: 'extract', service: fakeService(), timeoutMs: 1000 },
    { agents: { async create() { throw new Error('no factory') } } },
  )
  assert.equal(result.ok, false)
  assert.match(result.reason, /fork failed: no factory/)
})

test('the fork is unseeded: no seed, no inheritedEventCount, no parentSource', async () => {
  const events = [
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'message', data: 'old exchange' },
    { type: 'turn/start', data: { turn: 2 } },
    { type: 'message', data: 'the exchange being distilled' },
  ]
  const session = {
    id: 's1',
    seq: events.length,
    header: { cwd: '/tmp/project' },
    eventAt: (seq) => events[seq],
    snapshotEvents: () => events,
  }
  let captured
  const agents = {
    async create(options) {
      captured = options
      options.setup({ tools: { register: () => {}, restrict: () => {} } })
      return {
        agent: { send() {}, whenIdle: () => Promise.resolve() },
        async dispose() {},
        disposed: false,
      }
    },
  }
  await runForkExtraction(
    { session, prompt: 'extract', service: fakeService(), timeoutMs: 1000 },
    { agents },
  )
  // The prompt already carries the turn's conversation, so the child needs no
  // history. A seed from a mid-log seq violated the host's "contiguous from 0"
  // contract and made every fork fail.
  assert.equal(captured.seed, undefined)
  assert.equal(captured.inheritedEventCount, undefined)
  assert.equal(captured.parentSource, undefined)
  assert.equal(captured.meta.isSeeded, undefined)
})

test('the fork passes the parent model route so the child can call the LLM', async () => {
  let captured
  const tools = []
  const agents = {
    async create(options) {
      captured = options
      options.setup({ tools: { register: (t) => tools.push(t), restrict: () => {} } })
      return {
        agent: {
          send() { tools.find((t) => t.name === 'memory_done')?.execute({}) },
          whenIdle: () => Promise.resolve(),
        },
        async dispose() {},
        disposed: false,
      }
    },
  }
  const result = await runForkExtraction(
    {
      session: fakeSession(), prompt: 'extract', service: fakeService(), timeoutMs: 1000,
      agentOptions: { provider: 'deveco', model: 'DeepSeek-V4.1-Flash' },
    },
    { agents },
  )
  assert.equal(captured.agentOptions.provider, 'deveco')
  assert.equal(captured.agentOptions.model, 'DeepSeek-V4.1-Flash')
  assert.equal(result.ok, true)
})

test('the fork passes the host seed-contiguity contract (unseeded create is accepted)', async () => {
  // Mirror the host's validation: a seed whose index 0 is not seq 0 is rejected
  // ("seed must be contiguous from 0"). The unseeded fork must not trip it.
  const hostCreate = async (options) => {
    const seed = options.seed
    if (seed !== undefined && seed.length > 0) {
      for (let i = 0; i < seed.length; i += 1) {
        if (seed[i].seq !== i) {
          throw new Error(`seed event at index ${i} has seq ${seed[i].seq} (expected ${i}); seed must be contiguous from 0`)
        }
      }
    }
    const tools = []
    options.setup({ tools: { register: (tool) => tools.push(tool), restrict: () => {} } })
    return {
      agent: {
        send() {
          const write = tools.find((t) => t.name === 'memory_write')
          const done = tools.find((t) => t.name === 'memory_done')
          write.execute({ name: 'x', description: 'y', type: 'project', content: '## z' })
          done.execute({})
        },
        whenIdle: () => Promise.resolve(),
      },
      async dispose() {},
      disposed: false,
    }
  }
  // A mid-log session: seq starts high. If the fork seeded from here it would fail.
  const session = {
    id: 's1', seq: 7091, header: { cwd: '/tmp/project' },
    eventAt: () => ({ type: 'message', seq: 7090, data: {} }),
    snapshotEvents: () => Array.from({ length: 7091 }, (_, i) => ({ type: 'message', seq: i, data: {} })),
  }
  const result = await runForkExtraction(
    { session, prompt: 'extract', service: fakeService(), timeoutMs: 1000 },
    { agents: { create: hostCreate } },
  )
  assert.equal(result.ok, true, `fork must succeed under host contract, got: ${result.reason ?? ''}`)
})

