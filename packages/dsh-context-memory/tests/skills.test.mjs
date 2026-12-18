/**
 * Procedural memory: skill store round-trips, name validation, the category
 * layer (DevEco parity: `<root>/<category>/<name>/SKILL.md`).
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { SkillStore, renderSkillFile, parseSkillFile, isSkillName, isCategoryName } from '../lib/skills.js'
import { COMBINED_REVIEW_PROMPT } from '../lib/skill-review.js'

function tmp() {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-cm-skill-'))
  return dir
}

// SkillStore roots at the resolved dsh home, so tests isolate by pointing
// $DSH_HOME at a temp dir (resolveDshHome reads process.env at call time).
function useDshHome(dir) {
  const prev = process.env.DSH_HOME
  process.env.DSH_HOME = dir
  return () => {
    if (prev === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prev
  }
}

test('skill names follow the dsh kebab grammar', () => {
  assert.equal(isSkillName('debug-oom'), true)
  assert.equal(isSkillName('a'), true)
  assert.equal(isSkillName('Debug-OOM'), false)
  assert.equal(isSkillName('-bad'), false)
  assert.equal(isSkillName('has space'), false)
})

test('category names follow the same grammar', () => {
  assert.equal(isCategoryName('debugging'), true)
  assert.equal(isCategoryName('a'), true)
  assert.equal(isCategoryName('Debugging'), false)
  assert.equal(isCategoryName('-bad'), false)
  assert.equal(isCategoryName('has space'), false)
})

test('render then parse round-trips a skill, category included', () => {
  const skill = { category: 'debugging', name: 'debug-oom', description: 'Find and fix OOM in Node', whenToUse: 'process crashes with heap error', content: '## Steps\n\n1. Run with --max-old-space-size' }
  const parsed = parseSkillFile(renderSkillFile(skill))
  assert.deepEqual(parsed, skill)
})

test('a skill file without category frontmatter reads back as general', () => {
  const text = '---\nname: legacy\n\ndescription: no category here\n---\n\nbody'
  const parsed = parseSkillFile(text)
  assert.equal(parsed?.category, 'general')
  assert.equal(parsed?.name, 'legacy')
})

test('the store writes and reads SKILL.md under <root>/<category>/<name>/', () => {
  const dir = tmp()
  const restore = useDshHome(dir)
  try {
    const store = new SkillStore()
    store.write({ category: 'debugging', name: 'debug-oom', description: 'Find OOM', content: '## Steps\n\n1. profile' })
    const list = store.list()
    assert.equal(list.length, 1)
    assert.equal(list[0].category, 'debugging')
    assert.equal(list[0].name, 'debug-oom')
    assert.match(store.read('debugging', 'debug-oom').content, /profile/)
    assert.equal(store.delete('debugging', 'debug-oom'), true)
    assert.equal(store.list().length, 0)
  } finally { restore(); rmSync(dir, { recursive: true, force: true }) }
})

test('list sorts by category then name and filters by category', () => {
  const dir = tmp()
  const restore = useDshHome(dir)
  try {
    const store = new SkillStore()
    store.write({ category: 'z-cat', name: 'aaa', description: 'ok', content: 'body' })
    store.write({ category: 'a-cat', name: 'zzz', description: 'ok', content: 'body' })
    store.write({ category: 'a-cat', name: 'mmm', description: 'ok', content: 'body' })
    assert.deepEqual(store.list().map((s) => `${s.category}/${s.name}`), ['a-cat/mmm', 'a-cat/zzz', 'z-cat/aaa'])
    assert.deepEqual(store.list('a-cat').map((s) => s.name), ['mmm', 'zzz'])
    assert.equal(store.list('nope').length, 0)
  } finally { restore(); rmSync(dir, { recursive: true, force: true }) }
})

test('a malformed skill file is skipped, not thrown', () => {
  const dir = tmp()
  const restore = useDshHome(dir)
  try {
    const store = new SkillStore()
    store.write({ category: 'debugging', name: 'good-one', description: 'ok', content: 'body' })
    // A stray file with no frontmatter must not break listing.
    mkdirSync(join(store.root, 'broken'), { recursive: true })
    writeFileSync(join(store.root, 'broken', 'SKILL.md'), 'no frontmatter here', 'utf8')
    assert.deepEqual(store.list().map((s) => s.name), ['good-one'])
  } finally { restore(); rmSync(dir, { recursive: true, force: true }) }
})

test('the combined review prompt names both tasks and the done tool', () => {
  assert.match(COMBINED_REVIEW_PROMPT, /Memory/)
  assert.match(COMBINED_REVIEW_PROMPT, /Skills/)
  assert.match(COMBINED_REVIEW_PROMPT, /review_done/)
})

test('write_file adds a supporting file inside the skill dir; remove_file deletes it', () => {
  const dir = tmp()
  try {
    const store = new SkillStore(dir)
    store.write({ category: 'testing', name: 'run-tests', description: 'Run the suite', content: '## Steps\n\n1. run' })
    store.writeFile('testing', 'run-tests', 'scripts/run.sh', '#!/bin/sh\npnpm test\n')
    assert.ok(existsSync(join(store.root, 'testing', 'run-tests', 'scripts', 'run.sh')))
    assert.match(readFileSync(join(store.root, 'testing', 'run-tests', 'scripts', 'run.sh'), 'utf8'), /pnpm test/)
    assert.equal(store.removeFile('testing', 'run-tests', 'scripts/run.sh'), true)
    assert.equal(existsSync(join(store.root, 'testing', 'run-tests', 'scripts', 'run.sh')), false)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('write_file refuses path traversal outside the skill dir', () => {
  const dir = tmp()
  try {
    const store = new SkillStore(dir)
    store.write({ category: 'safety', name: 'safe', description: 'ok', content: 'body' })
    assert.throws(() => store.writeFile('safety', 'safe', '../../escape.txt', 'x'), /invalid file path/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('readFile returns a supporting file, and refuses traversal', () => {
  const dir = tmp()
  try {
    const store = new SkillStore(dir)
    store.write({ category: 'testing', name: 'run-tests', description: 'Run', content: 'body' })
    store.writeFile('testing', 'run-tests', 'scripts/run.sh', 'echo hi')
    assert.equal(store.readFile('testing', 'run-tests', 'scripts/run.sh'), 'echo hi')
    assert.equal(store.readFile('testing', 'run-tests', '../../etc/passwd'), undefined)
    assert.equal(store.readFile('testing', 'run-tests', 'nope.txt'), undefined)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
