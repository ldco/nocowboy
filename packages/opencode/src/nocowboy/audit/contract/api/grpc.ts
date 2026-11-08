/**
 * gRPC adapter.
 *
 * `.proto` files are parsed for services and RPCs; client call sites in code
 * are checked for a per-call deadline and for a retry policy. Both checks are
 * structural: a call whose statement carries no `deadline`/`timeout` cannot be
 * proven to bound its latency, and a client with no retry policy has no
 * backoff. The adapter therefore reports a hypothesis, never a proof of a
 * runtime failure.
 */

import { createFinding, type AuditFinding } from "../../finding"
import { baseName, extensionOf, lineAt, normalizePath, type SourceFile } from "../domain/source"

export const GRPC_RULE_IDS = {
  missingDeadline: "api/grpc-missing-deadline",
  missingRetry: "api/grpc-missing-retry",
} as const

const RULE_VERSION = "1.0.0"
const REPRO = "nocowboy audit api-db"

interface ProtoRpc {
  service: string
  name: string
  request: string
  response: string
  line: number
}

interface ProtoService {
  path: string
  name: string
  package: string
  rpcs: ProtoRpc[]
}

const SERVICE = /\bservice\s+([_A-Za-z][_0-9A-Za-z]*)\s*\{/g
const RPC = /\brpc\s+([_A-Za-z][_0-9A-Za-z]*)\s*\(\s*(?:stream\s+)?([_A-Za-z][_0-9A-Za-z.]*)\s*\)\s*returns\s*\(\s*(?:stream\s+)?([_A-Za-z][_0-9A-Za-z.]*)\s*\)/g

/** Parse every service in a proto file. */
function parseProto(path: string, source: string): ProtoService[] {
  const services: ProtoService[] = []
  const packageName = source.match(/^\s*package\s+([_A-Za-z][_0-9A-Za-z.]*)\s*;/m)?.[1] ?? ""
  for (const match of source.matchAll(SERVICE)) {
    const name = match[1] ?? ""
    const open = (match.index ?? 0) + match[0].length - 1
    let depth = 0
    let close = source.length
    for (let index = open; index < source.length; index++) {
      const ch = source.charAt(index)
      if (ch === "{") depth++
      else if (ch === "}") {
        depth--
        if (depth === 0) {
          close = index
          break
        }
      }
    }
    const body = source.slice(open, close)
    const rpcs: ProtoRpc[] = []
    for (const rpc of body.matchAll(RPC)) {
      rpcs.push({
        service: name,
        name: rpc[1] ?? "",
        request: rpc[2] ?? "",
        response: rpc[3] ?? "",
        line: lineAt(source, open + (rpc.index ?? 0)),
      })
    }
    services.push({ path, name, package: packageName, rpcs })
  }
  return services
}

function isProtoPath(path: string): boolean {
  return extensionOf(path) === "proto"
}

const GRPC_CODE = /@grpc\/grpc-js|from\s+["']grpc["']|require\(["']grpc["']\)|grpc\.(?:loadPackageDefinition|credentials)/
const CLIENT_CALL = /(?:[A-Za-z_$][\w$]*\.)*(?:[A-Za-z_$][\w$]*Client|[cC]lient)\s*\.\s*([A-Za-z_$][\w$]*)\s*\(/g
const DEADLINE = /deadline\s*:|timeout\s*:|Date\.now\(\)\s*\+\s*\d+/
const RETRY = /retry|maxRetries|max_attempts|maxAttempts|serviceConfig|backoff/

interface GrpcScan {
  services: ProtoService[]
  findings: AuditFinding[]
  clientFiles: string[]
}

export function scanGrpc(files: readonly SourceFile[]): GrpcScan {
  const services: ProtoService[] = []
  for (const file of files) {
    if (!isProtoPath(file.path)) continue
    services.push(...parseProto(file.path, file.source))
  }
  const findings: AuditFinding[] = []
  const clientFiles: string[] = []
  for (const file of files) {
    if (!["ts", "tsx", "js", "jsx", "mjs", "cjs", "go", "py", "cs"].includes(extensionOf(file.path))) continue
    if (!GRPC_CODE.test(file.source) && !/new\s+[A-Za-z_$][\w$]*Client\s*\(/.test(file.source)) continue
    const calls = [...file.source.matchAll(CLIENT_CALL)].filter((match) => {
      const name = match[1] ?? ""
      // A gRPC client call is not the constructor and not a well-known local
      // helper; the name filter keeps `.close()`/`.waitForReady()` out.
      return !["constructor", "close", "getChannel", "waitForReady", "makeUnaryRequest"].includes(name)
    })
    if (calls.length === 0) continue
    clientFiles.push(file.path)
    const unguarded = calls.filter((match) => {
      const index = match.index ?? 0
      const statementEnd = file.source.indexOf(";", index)
      const statement = file.source.slice(index, statementEnd === -1 ? index + 400 : statementEnd)
      return !DEADLINE.test(statement)
    })
    if (unguarded.length > 0) {
      const first = unguarded[0]
      findings.push(
        createFinding({
          language: "any",
          ruleId: GRPC_RULE_IDS.missingDeadline,
          ruleVersion: RULE_VERSION,
          severity: "warning",
          confidence: "hypothesis",
          detector: "deterministic",
          path: file.path,
          line: lineAt(file.source, first?.index ?? 0),
          evidence: [
            `${unguarded.length} of ${calls.length} gRPC call(s) carry no deadline/timeout`,
            `first call: ${(first?.[0] ?? "").trim()}`,
          ],
          repro: REPRO,
          message: "gRPC call has no deadline/timeout",
          symbol: `grpc:${normalizePath(file.path)}`,
        }),
      )
    }
    if (!RETRY.test(file.source)) {
      findings.push(
        createFinding({
          language: "any",
          ruleId: GRPC_RULE_IDS.missingRetry,
          ruleVersion: RULE_VERSION,
          severity: "info",
          confidence: "hypothesis",
          detector: "deterministic",
          path: file.path,
          line: lineAt(file.source, Math.max(0, file.source.search(/new\s+[A-Za-z_$][\w$]*Client/))),
          evidence: [`client file: ${baseName(file.path)}`, "no retry/maxRetries/serviceConfig/backoff"],
          repro: REPRO,
          message: "gRPC client has no retry policy",
          symbol: `grpc-retry:${normalizePath(file.path)}`,
        }),
      )
    }
  }
  return { services, findings, clientFiles }
}
