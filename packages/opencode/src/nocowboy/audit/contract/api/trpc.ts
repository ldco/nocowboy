/**
 * tRPC adapter.
 *
 * tRPC makes auth and input validation explicit in the procedure chain. The
 * adapter proves two contract defects from that chain:
 *
 *   - a `publicProcedure` mutation in a router that also defines a
 *     `protectedProcedure` (the convention exists, this mutation bypasses it);
 *   - a mutation with no `.input(...)` schema.
 *
 * A router that has no protected procedure is not guessed at: its public
 * mutations are reported as unchecked auth, not as defects.
 */

import { createFinding, type AuditFinding } from "../../finding"
import { extensionOf, lineAt, type SourceFile } from "../domain/source"

export const TRPC_RULE_IDS = {
  mutationWithoutAuth: "api/trpc-mutation-without-auth",
  inputMissing: "api/trpc-input-missing-schema",
} as const

const RULE_VERSION = "1.0.0"
const REPRO = "nocowboy audit api-db"

const TRPC_MARKER = /from\s+["']@trpc\/server["']|initTRPC\s*\.|createTRPCRouter\s*\(|\b(?:public|protected|authed|private|auth)Procedure\s*=/
const PROTECTED = /\b(?:(?:protected|authed|private|auth)Procedure)\b/

interface TrpcProcedure {
  path: string
  line: number
  kind: "mutation" | "query"
  base: string
  hasInput: boolean
}

/** Procedure chains that end in `.mutation(` or `.query(`. */
function scanTrpcProcedures(file: SourceFile): TrpcProcedure[] {
  if (!TRPC_MARKER.test(file.source)) return []
  const out: TrpcProcedure[] = []
  const pattern = /\.\s*(mutation|query)\s*\(/g
  for (const match of file.source.matchAll(pattern)) {
    const kind = match[1] as TrpcProcedure["kind"]
    const index = match.index ?? 0
    const before = file.source.slice(Math.max(0, index - 600), index)
    const statementStart = Math.max(before.lastIndexOf(";") + 1, before.lastIndexOf("router(") + 7)
    const chain = before.slice(statementStart)
    const base = chain.match(/\b(publicProcedure|protectedProcedure|authedProcedure|privateProcedure|authProcedure|procedure)\b/)?.[1] ?? "procedure"
    out.push({
      path: file.path,
      line: lineAt(file.source, index),
      kind,
      base,
      hasInput: /\.input\s*\(/.test(chain),
    })
  }
  return out
}

interface TrpcScan {
  procedures: TrpcProcedure[]
  findings: AuditFinding[]
  /** True when the router defines a protected-procedure convention. */
  protectedConvention: boolean
}

export function scanTrpc(files: readonly SourceFile[]): TrpcScan {
  const procedures: TrpcProcedure[] = []
  let protectedConvention = false
  const relevant: SourceFile[] = []
  for (const file of files) {
    if (!["ts", "tsx", "js", "jsx", "mts", "cts", "mjs", "cjs"].includes(extensionOf(file.path))) continue
    if (!TRPC_MARKER.test(file.source)) continue
    relevant.push(file)
    if (PROTECTED.test(file.source)) protectedConvention = true
    procedures.push(...scanTrpcProcedures(file))
  }

  const findings: AuditFinding[] = []
  for (const procedure of procedures) {
    if (procedure.kind === "mutation" && protectedConvention && procedure.base === "publicProcedure") {
      findings.push(
        createFinding({
          language: "any",
          ruleId: TRPC_RULE_IDS.mutationWithoutAuth,
          ruleVersion: RULE_VERSION,
          severity: "warning",
          confidence: "hypothesis",
          detector: "deterministic",
          path: procedure.path,
          line: procedure.line,
          evidence: ["router also defines a protected procedure", "this mutation uses publicProcedure"],
          repro: REPRO,
          message: "tRPC mutation is public in a router that has a protected-procedure convention",
          symbol: `trpc-auth:${procedure.path}:${procedure.line}`,
        }),
      )
    }
    if (!procedure.hasInput) {
      findings.push(
        createFinding({
          language: "any",
          ruleId: TRPC_RULE_IDS.inputMissing,
          ruleVersion: RULE_VERSION,
          severity: "warning",
          confidence: "hypothesis",
          detector: "deterministic",
          path: procedure.path,
          line: procedure.line,
          evidence: [`${procedure.kind} chain has no .input(...) schema`],
          repro: REPRO,
          message: `tRPC ${procedure.kind} has no input schema`,
          symbol: `trpc-input:${procedure.path}:${procedure.line}`,
        }),
      )
    }
  }
  return { procedures, findings, protectedConvention }
}
