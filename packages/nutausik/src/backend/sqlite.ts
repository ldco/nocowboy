import { createRequire } from 'node:module'

/**
 * The SQLite surface the backend actually uses. It is deliberately tiny so the
 * package can run on two runtimes without a shared native dependency:
 *
 *  - Bun (the embedded MCP server inside the NoCowboy binary): `bun:sqlite`,
 *    compiled into the binary, no `.node` file to ship or rebuild per platform.
 *  - Node (the standalone `@nocowboy/nutausik` package and the CLI/hooks):
 *    `better-sqlite3`, loaded only when Bun is not the runtime.
 */
export interface SqlStatement {
  run(...params: unknown[]): { changes: number; lastInsertRowid: number | bigint }
  get(...params: unknown[]): unknown
  all(...params: unknown[]): unknown[]
}

export interface SqlDatabase {
  prepare(sql: string): SqlStatement
  exec(sql: string): void
  pragma(statement: string): unknown[]
  transaction<T>(fn: () => T): () => T
  close(): void
}

export interface OpenSqliteOptions {
  readonly?: boolean
}

interface BunStatement {
  run(...params: unknown[]): { changes: number; lastInsertRowid: number | bigint }
  get(...params: unknown[]): unknown
  all(...params: unknown[]): unknown[]
}

interface BunDatabase {
  prepare(sql: string): BunStatement
  exec(sql: string): void
  query(sql: string): { all(...params: unknown[]): unknown[] }
  transaction<T>(fn: () => T): () => T
  close(): void
}

const nodeRequire = createRequire(import.meta.url)

function isBun(): boolean {
  return typeof (globalThis as { Bun?: unknown }).Bun !== 'undefined'
}

function wrapBun(db: BunDatabase): SqlDatabase {
  return {
    prepare: (sql) => db.prepare(sql),
    exec: (sql) => db.exec(sql),
    pragma: (statement) => {
      // `PRAGMA key = value` mutates; `PRAGMA key` (and `PRAGMA key(args)`)
      // reads. Bun exposes reads through query(); writes through exec().
      if (statement.includes('=')) {
        db.exec(`PRAGMA ${statement}`)
        return []
      }
      return db.query(`PRAGMA ${statement}`).all()
    },
    transaction: (fn) => db.transaction(fn),
    close: () => db.close(),
  }
}

function wrapNode(db: {
  prepare(sql: string): BunStatement
  exec(sql: string): void
  pragma(statement: string): unknown[]
  transaction<T>(fn: () => T): () => T
  close(): void
}): SqlDatabase {
  return {
    prepare: (sql) => db.prepare(sql),
    exec: (sql) => db.exec(sql),
    pragma: (statement) => db.pragma(statement),
    transaction: (fn) => db.transaction(fn),
    close: () => db.close(),
  }
}

export function openSqlite(path: string, options: OpenSqliteOptions = {}): SqlDatabase {
  if (isBun()) {
    const { Database } = nodeRequire('bun:sqlite') as {
      Database: new (path: string, options?: { readonly?: boolean }) => BunDatabase
    }
    const db = new Database(path, options.readonly ? { readonly: true } : undefined)
    return wrapBun(db)
  }

  const Database = nodeRequire('better-sqlite3') as new (
    path: string,
    options?: { readonly?: boolean; timeout?: number },
  ) => {
    prepare(sql: string): BunStatement
    exec(sql: string): void
    pragma(statement: string): unknown[]
    transaction<T>(fn: () => T): () => T
    close(): void
  }
  // better-sqlite3 rejects `readonly: undefined`; only pass the option when set.
  const db = new Database(path, {
    timeout: 10_000,
    ...(options.readonly === undefined ? {} : { readonly: options.readonly }),
  })
  return wrapNode(db)
}
