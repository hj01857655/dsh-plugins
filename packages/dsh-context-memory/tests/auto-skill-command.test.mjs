/**
 * The /auto-skill slash command: registration shape (DevEco parity) and the
 * dispatch path — the command runs the same reviewSkillsNow the tool and the
 * panel button run, against the session of the agent that received it.
 */

import './helpers/hermetic-home.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const plugin = await import('../lib/index.js')

/** A Context double whose `commands` service captures registrations. */
function fakeContext() {
  const services = new Map()
  const registrations = []
  const ctx = {
    agents: { list: () => [] },
    logger: () => ({ warn() {}, info() {}, debug() {}, error() {} }),
    on: () => {},
    inject: (deps, cb) => {
      const provided = {}
      for (const dep of deps) {
        if (dep === 'tools') provided.tools = { register: () => {} }
        else if (dep === 'systemPrompt') provided.systemPrompt = { section: () => {} }
        else if (dep === 'commands') {
          provided.commands = { register: (definition) => { registrations.push(definition); return () => {} } }
        }
        else provided[dep] = {}
      }
      provided.effect = (fn) => { fn() }
      cb(provided)
    },
    get: (name) => services.get(name),
    provide: (name, value) => services.set(name, value),
    plugin: () => {},
    effect: (fn) => { fn() },
  }
  return { ctx, services, registrations }
}

test('apply registers the /auto-skill command with the DevEco shape', () => {
  const { ctx, registrations } = fakeContext()
  plugin.apply(ctx, {})
  assert.equal(registrations.length, 1)
  const [command] = registrations
  assert.equal(command.name, 'auto-skill')
  assert.match(command.definitionId, /^@deepseek-ai\/dsh-command-auto-skill$/)
  assert.match(command.description, /distill/i)
  assert.equal(typeof command.handler, 'function')
})

test('the /auto-skill handler dispatches to reviewSkillsNow with the caller session', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-cm-cmd-'))
  try {
    const { ctx, services, registrations } = fakeContext()
    plugin.apply(ctx, {})
    const service = services.get('contextMemory')

    // Record the session the handler hands over; the real review needs a
    // live agents service, so the recording double stands in for it.
    const seen = []
    const real = service.reviewSkillsNow
    service.reviewSkillsNow = async (sessionOverride) => {
      seen.push(sessionOverride)
      return { ok: false, reason: 'no live agent', written: 0 }
    }

    const callerSession = { header: { cwd: dir }, id: 'caller-session' }
    const invocation = { agent: { session: callerSession }, rawInput: '' }
    const result = await registrations[0].handler(invocation)

    assert.deepEqual(seen, [callerSession], 'the command reviews the session of the agent that received it')
    assert.equal(result.kind, 'error')
    assert.match(result.text, /not started/i)
    service.reviewSkillsNow = real
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
