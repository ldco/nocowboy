import Database from 'better-sqlite3'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { initFreshSchema } from '../../../src/backend/init.js'
import type { SQLiteBackend } from '../../../src/backend/database.js'

export function createBackend(): SQLiteBackend {
  const db = new Database(':memory:')
  initFreshSchema(db)
  return { db, dbPath: ':memory:', close: () => db.close(), inTransaction: <T>(fn: () => T) => db.transaction(fn)() } as SQLiteBackend
}

export function columns(be: SQLiteBackend, table: string): string[] {
  return (be.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((row) => row.name)
}

const roots: string[] = []

export function project(features: unknown[]): string {
  const root = mkdtempSync(join(tmpdir(), 'nutausik-link-'))
  roots.push(root)
  mkdirSync(join(root, '.nutausik'), { recursive: true })
  mkdirSync(join(root, 'docs'), { recursive: true })
  writeFileSync(join(root, 'docs', 'roadmap.json'), JSON.stringify({ versions: [], features }, null, 2) + '\n')
  return root
}

export function readRoadmap(root: string): { features: Array<{ id: string; status: string }> } {
  return JSON.parse(readFileSync(join(root, 'docs', 'roadmap.json'), 'utf-8'))
}

export function cleanupProjects(): void {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
}
