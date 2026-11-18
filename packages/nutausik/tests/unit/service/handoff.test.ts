import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import Database from 'better-sqlite3'
import { initFreshSchema } from '../../../src/backend/init.js'
import type { SQLiteBackend } from '../../../src/backend/database.js'
import * as handoff from '../../../src/service/handoff.js'
import * as escalation from '../../../src/service/escalation.js'

function createBE(): SQLiteBackend {
  const db = new Database(':memory:')
  initFreshSchema(db)
  return { db, dbPath: ':memory:', close: () => db.close(), inTransaction: <T>(fn: () => T) => db.transaction(fn)() } as SQLiteBackend
}

describe('handoffLoad escalations', () => {
  let be: SQLiteBackend
  beforeEach(() => { be = createBE() })
  afterEach(() => be.close())

  it('carries the escalation project root to the next session without dropping handoff fields', () => {
    handoff.handoffSave(be, {
      session_id: 'sess-1',
      task_slug: 'pm4-verify-deadlock',
      summary: 'stopped on a foreign verifier refusal',
      state: { phase: 'blocked' },
    })
    escalation.escalationCreate(be, {
      severity: 'P1',
      agent: 'worker',
      reason: 'verifier refuses a project it does not own',
      projectRoot: '/work/PuppetMaster4',
    })

    const payload = JSON.parse(handoff.handoffLoad(be, 'sess-1')) as {
      summary: string
      state: Record<string, string>
      escalations: { reason: string; projectRoot: string | null }[]
    }
    expect(payload.summary).toBe('stopped on a foreign verifier refusal')
    expect(payload.state).toEqual({ phase: 'blocked' })
    expect(payload.escalations).toHaveLength(1)
    expect(payload.escalations[0].projectRoot).toBe('/work/PuppetMaster4')
  })

  it('reports a null project root for a row written without one', () => {
    escalation.escalationCreate(be, {
      severity: 'P2',
      agent: 'worker',
      reason: 'filed with no project context',
    })

    const payload = JSON.parse(handoff.handoffLoad(be)) as {
      escalations: { projectRoot: string | null }[]
    }
    expect(payload.escalations[0].projectRoot).toBeNull()
  })
})
