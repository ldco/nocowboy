/**
 * Read/write review verdicts in the storage database.
 *
 * The database path matches `nocowboy/task/registry.ts` so there is one local
 * database, not two. `NOCOWBOY_REVIEW_DB` exists only so tests can point at a
 * throwaway file.
 */
import { REVIEW_VERDICT_TABLE_CREATE } from "./verdict.sql"

export type Verdict = "rejected" | "pending-review" | "approved"

export interface VerdictRecord {
  feature: string
  verdict: Verdict
  findings: string[]
  reviewer?: string
  updatedAt: number
}

export function databasePath(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env.NOCOWBOY_REVIEW_DB
  if (explicit) return explicit
  const { homedir } = require("os") as typeof import("os")
  const { join } = require("path") as typeof import("path")
  return join(homedir(), ".local/share/nocowboy/storage/nocowboy.db")
}

function exists(env: NodeJS.ProcessEnv = process.env): boolean {
  const { existsSync } = require("node:fs") as typeof import("node:fs")
  return existsSync(databasePath(env))
}

function open(env: NodeJS.ProcessEnv = process.env) {
  const { Database } = require("bun:sqlite") as typeof import("bun:sqlite")
  const database = new Database(databasePath(env))
  database.exec("PRAGMA journal_mode=WAL")
  database.exec(REVIEW_VERDICT_TABLE_CREATE)
  return database
}

export function record(input: {
  feature: string
  verdict: Verdict
  findings?: string[]
  reviewer?: string
}): VerdictRecord {
  const now = Date.now()
  const findings = input.findings ?? []
  const database = open()
  try {
    database
      .prepare(
        "INSERT INTO review_verdict (feature, verdict, findings, reviewer, updated_at) VALUES (?, ?, ?, ?, ?) " +
          "ON CONFLICT(feature) DO UPDATE SET verdict=excluded.verdict, findings=excluded.findings, " +
          "reviewer=excluded.reviewer, updated_at=excluded.updated_at",
      )
      .run(input.feature, input.verdict, JSON.stringify(findings), input.reviewer ?? null, now)
    database
      .prepare("INSERT INTO review_verdict_event (feature, verdict, findings, reviewer, at) VALUES (?, ?, ?, ?, ?)")
      .run(input.feature, input.verdict, JSON.stringify(findings), input.reviewer ?? null, now)
  } finally {
    database.close()
  }
  return { feature: input.feature, verdict: input.verdict, findings, reviewer: input.reviewer, updatedAt: now }
}

export function latest(feature: string): VerdictRecord | undefined {
  // A checkout without the product database has no recorded verdict; do not
  // create one just to answer a read.
  if (!exists()) return undefined
  const database = open()
  try {
    const row = database
      .prepare("SELECT feature, verdict, findings, reviewer, updated_at FROM review_verdict WHERE feature = ?")
      .get(feature) as
      | { feature: string; verdict: Verdict; findings: string | null; reviewer: string | null; updated_at: number }
      | null
    if (!row) return undefined
    return {
      feature: row.feature,
      verdict: row.verdict,
      findings: row.findings ? (JSON.parse(row.findings) as string[]) : [],
      reviewer: row.reviewer ?? undefined,
      updatedAt: row.updated_at,
    }
  } finally {
    database.close()
  }
}

export function rejected(): VerdictRecord[] {
  if (!exists()) return []
  const database = open()
  try {
    const rows = database
      .prepare("SELECT feature, verdict, findings, reviewer, updated_at FROM review_verdict WHERE verdict = 'rejected'")
      .all() as {
      feature: string
      verdict: Verdict
      findings: string | null
      reviewer: string | null
      updated_at: number
    }[]
    return rows.map((row) => ({
      feature: row.feature,
      verdict: row.verdict,
      findings: row.findings ? (JSON.parse(row.findings) as string[]) : [],
      reviewer: row.reviewer ?? undefined,
      updatedAt: row.updated_at,
    }))
  } finally {
    database.close()
  }
}
