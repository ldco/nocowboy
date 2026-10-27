import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { SQLiteBackend } from '../../../src/backend/database.js'
import { initFreshSchema } from '../../../src/backend/init.js'
import Database from 'better-sqlite3'

describe('SQLiteBackend', () => {
  let tmpDir: string
  let dbPath: string
  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'db-test-'))
    dbPath = join(tmpDir, 'nutausik.db')
  })
  afterEach(() => { rmSync(tmpDir, { recursive: true, force: true }) })

  it('opens and initializes schema', () => {
    const be = new SQLiteBackend(dbPath)
    expect(be.db).toBeDefined()
    expect(be.dbPath).toBe(dbPath)
    be.close()
  })

  it('close is idempotent', () => {
    const be = new SQLiteBackend(dbPath)
    be.close()
    // second close should not throw
    be.close()
  })

  it('inTransaction wraps a function', () => {
    const be = new SQLiteBackend(dbPath)
    const result = be.inTransaction(() => 42)
    expect(result).toBe(42)
    be.close()
  })
})
