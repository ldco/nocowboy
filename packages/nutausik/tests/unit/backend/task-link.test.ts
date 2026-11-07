import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { initFreshSchema, initSchema } from '../../../src/backend/init.js'
import { runMigrations } from '../../../src/backend/migrations/index.js'
import * as crud from '../../../src/backend/crud.js'
import { SCHEMA_VERSION } from '../../../src/types/index.js'
import type { SQLiteBackend } from '../../../src/backend/database.js'
import * as serviceTask from '../../../src/service/task.js'
import { linkFeatureTask } from '../../../src/service/task-link.js'

function createBackend(): SQLiteBackend {
  const db = new Database(':memory:')
  initFreshSchema(db)
  return { db, dbPath: ':memory:', close: () => db.close(), inTransaction: <T>(fn: () => T) => db.transaction(fn)() } as SQLiteBackend
}

function columns(be: SQLiteBackend, table: string): string[] {
  return (be.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((row) => row.name)
}

const roots: string[] = []

function project(features: unknown[]): string {
  const root = mkdtempSync(join(tmpdir(), 'nutausik-link-'))
  roots.push(root)
  mkdirSync(join(root, '.nutausik'), { recursive: true })
  mkdirSync(join(root, 'docs'), { recursive: true })
  writeFileSync(join(root, 'docs', 'roadmap.json'), JSON.stringify({ versions: [], features }, null, 2) + '\n')
  return root
}

function readRoadmap(root: string): { features: Array<{ id: string; status: string }> } {
  return JSON.parse(readFileSync(join(root, 'docs', 'roadmap.json'), 'utf-8'))
}

beforeEach(() => {})
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('task schema — feature link', () => {
  it('exposes feature_id and kind, defaulting kind to internal', () => {
    const be = createBackend()
    try {
      expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(39)
      const names = columns(be, 'tasks')
      expect(names).toContain('feature_id')
      expect(names).toContain('kind')

      crud.taskAdd(be, 'plain', 'Plain task')
      const task = crud.taskGet(be, 'plain')!
      expect(task.kind).toBe('internal')
      expect(task.feature_id).toBeNull()

      crud.taskAdd(be, 'linked', 'Linked task', { feature_id: 'item-1', kind: 'product' })
      const linked = crud.taskGet(be, 'linked')!
      expect(linked.kind).toBe('product')
      expect(linked.feature_id).toBe('item-1')
    } finally { be.close() }
  })

  it('migration adds the columns, preserves rows, marks old tasks internal and is idempotent', () => {
    const db = new Database(':memory:')
    try {
      initFreshSchema(db)
      // Simulate the schema before 39: no new columns, an existing task row.
      db.exec('DROP INDEX IF EXISTS idx_tasks_feature_id')
      db.exec('ALTER TABLE tasks DROP COLUMN feature_id')
      db.exec('ALTER TABLE tasks DROP COLUMN kind')
      db.prepare(`INSERT INTO tasks (slug, title, status, goal, acceptance_criteria, created_at, updated_at)
        VALUES ('legacy', 'Legacy task', 'planning', 'goal', 'ac', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`).run()
      db.prepare("UPDATE meta SET value = '38' WHERE key = 'schema_version'").run()
      expect(columns({ db } as unknown as SQLiteBackend, 'tasks')).not.toContain('feature_id')

      initSchema(db)
      const migrated = columns({ db } as unknown as SQLiteBackend, 'tasks')
      expect(migrated).toContain('feature_id')
      expect(migrated).toContain('kind')
      const legacy = db.prepare("SELECT * FROM tasks WHERE slug = 'legacy'").get() as { title: string; kind: string; feature_id: string | null; goal: string }
      expect(legacy.title).toBe('Legacy task')
      expect(legacy.goal).toBe('goal')
      expect(legacy.kind).toBe('internal')
      expect(legacy.feature_id).toBeNull()

      // The claim "idempotent" is only true if a second run is safe.
      expect(() => runMigrations(db as never, 38, 39)).not.toThrow()
      expect((db.prepare('SELECT COUNT(*) AS n FROM tasks').get() as { n: number }).n).toBe(1)
      const again = db.prepare("SELECT kind, feature_id FROM tasks WHERE slug = 'legacy'").get() as { kind: string; feature_id: string | null }
      expect(again).toEqual({ kind: 'internal', feature_id: null })
    } finally { db.close() }
  })
})

describe('QG-0 — product tasks need a real roadmap feature', () => {
  let be: SQLiteBackend
  let root: string

  beforeEach(() => {
    be = createBackend()
    root = project([
      { id: 'item-1', title: 'Item one', status: 'planned' },
    ])
  })
  afterEach(() => be.close())

  it('refuses a product task whose feature_id is absent from docs/roadmap.json', () => {
    crud.taskAdd(be, 'ghost', 'Ghost', { feature_id: 'missing-feature', kind: 'product', goal: 'g', acceptance_criteria: 'ac' })
    expect(() => serviceTask.taskStart(be, 'ghost', { projectRoot: root }))
      .toThrow(/QG-0 BLOCKED: product task 'ghost' links to roadmap feature 'missing-feature'/)
  })

  it('refuses a product task with no feature_id at all', () => {
    crud.taskAdd(be, 'unlinked', 'Unlinked', { kind: 'product', goal: 'g', acceptance_criteria: 'ac' })
    expect(() => serviceTask.taskStart(be, 'unlinked', { projectRoot: root }))
      .toThrow(/QG-0 BLOCKED: product task 'unlinked' has no feature_id/)
  })

  it('starts a product task linked to an existing feature', () => {
    crud.taskAdd(be, 'linked', 'Linked', { feature_id: 'item-1', kind: 'product', goal: 'g', acceptance_criteria: 'ac' })
    expect(serviceTask.taskStart(be, 'linked', { projectRoot: root })).toContain('started')
    expect(crud.taskGet(be, 'linked')!.status).toBe('active')
  })

  it('allows an internal task with no roadmap link', () => {
    crud.taskAdd(be, 'internal-1', 'Internal', { kind: 'internal', goal: 'g', acceptance_criteria: 'ac' })
    expect(serviceTask.taskStart(be, 'internal-1', { projectRoot: root })).toContain('started')
    expect(crud.taskGet(be, 'internal-1')!.status).toBe('active')
  })
})

describe('auto-link — exactly one task per feature', () => {
  let be: SQLiteBackend
  let root: string

  beforeEach(() => {
    be = createBackend()
    root = project([
      {
        id: 'item-1',
        title: 'Item one',
        status: 'in_progress',
        acceptance_criteria: [{ check: 'works', verify: 'test x', critical: true }],
      },
    ])
  })
  afterEach(() => be.close())

  it('creates the linked task once and reuses it on a repeat call', () => {
    const first = linkFeatureTask(be, { projectRoot: root, featureId: 'item-1' })
    const second = linkFeatureTask(be, { projectRoot: root, featureId: 'item-1' })

    expect(first.created).toBe(true)
    expect(second.created).toBe(false)
    expect(second.slug).toBe(first.slug)
    expect(crud.taskListByFeature(be, 'item-1')).toHaveLength(1)
    const task = crud.taskGet(be, first.slug)!
    expect(task.kind).toBe('product')
    expect(task.feature_id).toBe('item-1')
    expect(task.goal).toBe('Item one')
    expect(task.acceptance_criteria).toContain('[critical] works')
  })

  it('starts the linked task and a repeated start returns the same row', () => {
    const first = linkFeatureTask(be, { projectRoot: root, featureId: 'item-1', start: true })
    const second = linkFeatureTask(be, { projectRoot: root, featureId: 'item-1', start: true })

    expect(first.started).toBe(true)
    expect(second.started).toBe(false)
    expect(second.status).toBe('active')
    expect(crud.taskListByFeature(be, 'item-1')).toHaveLength(1)
  })

  it('reports pre-existing duplicates instead of creating a third task', () => {
    const first = linkFeatureTask(be, { projectRoot: root, featureId: 'item-1' })
    crud.taskAdd(be, 'manual-extra', 'Manual extra', { feature_id: 'item-1', kind: 'product' })

    const again = linkFeatureTask(be, { projectRoot: root, featureId: 'item-1' })
    expect(again.created).toBe(false)
    expect(again.slug).toBe(first.slug)
    expect(again.duplicates).toEqual(['manual-extra'])
    expect(crud.taskListByFeature(be, 'item-1')).toHaveLength(2)
  })
})

describe('status projection — task_done never promotes the roadmap', () => {
  it('leaves the feature in_progress and reports no promotion', async () => {
    const be = createBackend()
    try {
      const root = project([{
        id: 'item-1',
        title: 'Item one',
        status: 'in_progress',
        acceptance_criteria: [{ check: 'works', verify: 'test x', critical: true }],
      }])
      const linked = linkFeatureTask(be, { projectRoot: root, featureId: 'item-1', start: true })

      const result = await serviceTask.taskDone(be, linked.slug, true, { projectRoot: root })
      expect(result.ok).toBe(true)
      expect(result.roadmap_promoted).toBe(false)
      expect(result.roadmap_status).toBe('in_progress')
      expect((result.warnings as string[]).join('\n')).toContain('does not promote it')

      const roadmap = readRoadmap(root)
      expect(roadmap.features.find((feature) => feature.id === 'item-1')!.status).toBe('in_progress')
      expect(crud.taskGet(be, linked.slug)!.status).toBe('done')
    } finally { be.close() }
  })
})
