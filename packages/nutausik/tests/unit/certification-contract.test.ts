// The certification contract: the memory tool schemas are explicit, and a done
// is only what the gateway can actually record.
//
// The client half of the contract (blocked at unavailable, allowed at
// available) lives in packages/opencode/test/nocowboy/nutausik-certification.test.ts.
// This file tests the server half: the declared tool schemas match the served
// tools, and taskDone refuses a silent pass while keeping the explicit
// ac_verified override recorded as manual evidence.
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import Database from 'better-sqlite3'
import { initFreshSchema } from '../../src/backend/init.js'
import type { SQLiteBackend } from '../../src/backend/database.js'
import * as task from '../../src/service/task.js'
import * as crud from '../../src/backend/crud.js'
import { TOOLS } from '../../src/mcp/tools.js'
import {
  MEMORY_TYPES,
  MEMORY_TOOL_CONTRACT,
  CERTIFICATION_TOOL_CONTRACT,
  HARNESS_CLIENT_CALLS,
} from '../../src/mcp/contract.js'

interface InputSchema {
  type?: string
  properties?: Record<string, unknown>
  required?: string[]
}

function schemaOf(name: string): InputSchema {
  const matches = TOOLS.filter((tool) => tool.name === name)
  expect(matches).toHaveLength(1)
  return matches[0]!.inputSchema as InputSchema
}

function createBackend(): SQLiteBackend {
  const db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  initFreshSchema(db)
  return { db, dbPath: ':memory:', close: () => db.close(), inTransaction: <T>(fn: () => T) => db.transaction(fn)() } as SQLiteBackend
}

describe('memory tool schema contract', () => {
  it('serves every declared memory tool with exactly the declared fields', () => {
    for (const spec of MEMORY_TOOL_CONTRACT) {
      const schema = schemaOf(spec.name)
      expect(schema.type).toBe('object')
      expect(Object.keys(schema.properties ?? {}).sort()).toEqual([...spec.properties].sort())
      expect([...(schema.required ?? [])].sort()).toEqual([...spec.required].sort())
    }
  })

  it('declares every served nutausik_memory_ tool (no undeclared memory surface)', () => {
    const served = TOOLS.map((tool) => tool.name)
      .filter((name) => name.startsWith('nutausik_memory_'))
      .sort()
    expect(served).toEqual(MEMORY_TOOL_CONTRACT.map((spec) => spec.name).sort())
  })

  it('pins the memory type enum to the contract', () => {
    const schema = schemaOf('nutausik_memory_add')
    const type = (schema.properties?.type ?? {}) as { enum?: string[] }
    expect(type.enum).toEqual([...MEMORY_TYPES])
  })

  it('gives every tool a description and an object input schema', () => {
    for (const tool of TOOLS) {
      expect(tool.description.trim().length).toBeGreaterThan(0)
      expect((tool.inputSchema as InputSchema).type).toBe('object')
    }
  })

  it('keeps the certification tools and their required arguments explicit', () => {
    for (const spec of CERTIFICATION_TOOL_CONTRACT) {
      const schema = schemaOf(spec.name)
      expect(Object.keys(schema.properties ?? {}).sort()).toEqual([...spec.properties].sort())
      expect([...(schema.required ?? [])].sort()).toEqual([...spec.required].sort())
    }
  })

  it('declares every argument the harness client sends and every required one it supplies', () => {
    for (const call of HARNESS_CLIENT_CALLS) {
      const schema = schemaOf(call.tool)
      const properties = Object.keys(schema.properties ?? {})
      for (const arg of call.args) expect(properties).toContain(arg)
      for (const required of schema.required ?? []) expect(call.args).toContain(required)
    }
  })

  it('makes the observed memory status an explicit task_done input', () => {
    const schema = schemaOf('nutausik_task_done')
    const status = (schema.properties?.memory_status ?? {}) as { enum?: string[] }
    expect(status.enum).toEqual(['available', 'degraded', 'unavailable'])
  })
})

describe('server-side done certification', () => {
  let be: SQLiteBackend

  beforeEach(() => {
    be = createBackend()
  })

  afterEach(() => be.close())

  function activeTask(slug: string) {
    task.taskAdd(be, slug, 'Task ' + slug, { goal: 'goal', acceptanceCriteria: 'AC' })
    task.taskStart(be, slug)
  }

  it('refuses done without ac_verified when no evidence exists (QG-2 BLOCKED)', async () => {
    activeTask('no-evidence')
    await expect(task.taskDone(be, 'no-evidence', false)).rejects.toThrow(/QG-2 BLOCKED/)
    expect(crud.taskGet(be, 'no-evidence')!.status).toBe('active')
  })

  it('allows the explicit ac_verified override and records the outcome as manual', async () => {
    activeTask('manual-override')
    const result = await task.taskDone(be, 'manual-override', true)
    expect(result.ok).toBe(true)
    expect(result.ac_verified).toBe(true)
    expect(result.cache_status).toBe('manual')
    expect(result.evidence_logged).toBe(true)
    expect(crud.taskGet(be, 'manual-override')!.status).toBe('done')
  })

  it('keeps the direct task_done gate closed for a task that is not active', async () => {
    task.taskAdd(be, 'planning-only', 'Planning only', { goal: 'g', acceptanceCriteria: 'a' })
    await expect(task.taskDone(be, 'planning-only', true)).rejects.toThrow(/Cannot transition/)
  })

  it('refuses done when the endpoint is unavailable and the override is absent', async () => {
    activeTask('unavailable-blocked')
    await expect(task.taskDone(be, 'unavailable-blocked', false, { memoryStatus: 'unavailable' })).rejects.toThrow(/CERTIFICATION BLOCKED/)
    expect(crud.taskGet(be, 'unavailable-blocked')!.status).toBe('active')
  })

  it('refuses a manual override without recorded AC evidence', async () => {
    activeTask('unavailable-no-evidence')
    await expect(task.taskDone(be, 'unavailable-no-evidence', true, { memoryStatus: 'unavailable' })).rejects.toThrow(/Record the evidence first/)
    expect(crud.taskGet(be, 'unavailable-no-evidence')!.status).toBe('active')
  })

  it('allows a manual override backed by recorded evidence and reports it as manual', async () => {
    activeTask('unavailable-evidence')
    crud.taskLogAdd(be, 'unavailable-evidence', 'AC Evidence: bun run test (exit 0)', 'done')
    const result = await task.taskDone(be, 'unavailable-evidence', true, { memoryStatus: 'unavailable' })
    expect(result.ok).toBe(true)
    expect(result.certification_state).toBe('manual')
    expect((result.warnings as string[]).join(' ')).toContain('manual/unchecked')
    expect(crud.taskGet(be, 'unavailable-evidence')!.status).toBe('done')
  })

  it('reports the gates state when the endpoint is available', async () => {
    activeTask('available')
    const result = await task.taskDone(be, 'available', true, { memoryStatus: 'available' })
    expect(result.certification_state).toBe('gates')
  })

  it('rejects an unknown memory status instead of trusting it', async () => {
    activeTask('bad-status')
    await expect(task.taskDone(be, 'bad-status', true, { memoryStatus: 'down' })).rejects.toThrow(/Invalid memory_status/)
  })
})

