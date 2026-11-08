/**
 * WebSocket and webhook adapters.
 *
 * WebSocket: a connection handler that never authenticates the upgrade, and a
 * send loop that ignores `bufferedAmount`/`readyState` (no backpressure).
 * Webhooks: an endpoint that never verifies the signature, and a verified
 * endpoint with no replay protection.
 *
 * Both are structural hypotheses: the adapter proves the marker is absent from
 * the handler source, not that the process cannot authenticate elsewhere.
 */

import { createFinding, type AuditFinding } from "../../finding"
import { balancedRegion, extensionOf, lineAt, normalizePath, type SourceFile } from "../domain/source"

export const REALTIME_RULE_IDS = {
  websocketUnauthenticated: "api/websocket-unauthenticated",
  websocketBackpressure: "api/websocket-no-backpressure",
  webhookUnverified: "api/webhook-unverified",
  webhookReplay: "api/webhook-replay",
} as const

const RULE_VERSION = "1.0.0"
const REPRO = "nocowboy audit api-db"

const WS_MARKER =
  /new\s+WebSocketServer\b|new\s+WebSocket\.Server\b|\.on\(\s*["']connection["']|from\s+["']ws["']|from\s+["']socket\.io["']|socket\.io/
const WS_AUTH = /\b(?:auth|authenticate|authorize|token|jwt|session|verify|handshake)\b/i
const WS_SEND_LOOP = /(?:for\s*\(|while\s*\(|\.forEach\s*\(|setInterval\s*\()/i
const WS_BACKPRESSURE = /bufferedAmount|readyState\s*===\s*1|drain\b/
/**
 * A webhook is a real route registration, not a word in a path. Only a route
 * call whose path contains `webhook` enters the webhook checks, so the audit's
 * own rule-id strings (`api/webhook-unverified`) cannot match themselves.
 */
// No `g` flag: a shared global regex carries `lastIndex` from one file into the
// next and silently misses a route below the previous offset. `String#match`
// on a non-global regex is stateless.
const WEBHOOK_ROUTES: readonly RegExp[] = [
  /\b(?:app|router|server|fastify|api)\s*\.\s*(?:get|post|put|patch|delete|all|route)\s*\(\s*["'`]([^"'`]*webhook[^"'`]*)["'`]/i,
  /@\s*[\w.]+\s*\.\s*(?:get|post|put|patch|delete|route)\s*\(\s*["']([^"']*webhook[^"']*)["']/i,
  /\b\w+\s*\.\s*(?:GET|POST|PUT|PATCH|DELETE|HandleFunc|Handle)\s*\(\s*"([^"]*webhook[^"]*)"/,
]
const WEBHOOK_VERIFY = /constructEvent|verifySignature|verifyWebhook|createHmac|timingSafeEqual|x-hub-signature|stripe-signature|signature\s*[:=]/i
const WEBHOOK_REPLAY = /timestamp|replay|nonce|event\.id|seenEvents|idempotency/i

interface RealtimeScan {
  websocketFiles: string[]
  webhookFiles: string[]
  findings: AuditFinding[]
}

interface WebhookRoute {
  index: number
  route: string
}

/** The first real webhook route registration in a file, if any. */
function webhookRoute(source: string): WebhookRoute | undefined {
  for (const pattern of WEBHOOK_ROUTES) {
    const match = source.match(pattern)
    if (match?.[1] !== undefined && match.index !== undefined) return { index: match.index, route: match[1] }
  }
  return undefined
}

function handlerRegion(source: string, index: number): string {
  const open = source.indexOf("(", index)
  if (open === -1) return source.slice(index, index + 800)
  const args = balancedRegion(source, open, { open: "(", close: ")" })
  if (!args) return source.slice(index, index + 800)
  const after = source.slice(open + args.length)
  const brace = after.indexOf("{")
  if (brace === -1) return source.slice(index, index + 800)
  const block = balancedRegion(after, brace, { open: "{", close: "}" })
  return block ?? source.slice(index, index + 800)
}

export function scanRealtime(files: readonly SourceFile[]): RealtimeScan {
  const findings: AuditFinding[] = []
  const websocketFiles: string[] = []
  const webhookFiles: string[] = []

  for (const file of files) {
    const extension = extensionOf(file.path)
    if (!["ts", "tsx", "js", "jsx", "mts", "cts", "mjs", "cjs", "py", "go"].includes(extension)) continue

    // ── WebSocket ─────────────────────────────────────────────────────────
    if (WS_MARKER.test(file.source)) {
      websocketFiles.push(file.path)
      const connection = file.source.search(/\.on\(\s*["']connection["']/)
      if (connection !== -1) {
        const region = handlerRegion(file.source, connection)
        if (!WS_AUTH.test(region)) {
          findings.push(
            createFinding({
              language: "any",
              ruleId: REALTIME_RULE_IDS.websocketUnauthenticated,
              ruleVersion: RULE_VERSION,
              severity: "warning",
              confidence: "hypothesis",
              detector: "deterministic",
              path: file.path,
              line: lineAt(file.source, connection),
              evidence: ["connection handler has no auth/token/jwt/session check"],
              repro: REPRO,
              message: "WebSocket connection handler does not authenticate the peer",
              symbol: `ws-auth:${normalizePath(file.path)}`,
            }),
          )
        }
      }
      const send = file.source.search(/\b(?:ws|socket|client)\s*\.\s*send\s*\(/)
      if (send !== -1 && WS_SEND_LOOP.test(file.source.slice(Math.max(0, send - 600), send)) && !WS_BACKPRESSURE.test(file.source)) {
        findings.push(
          createFinding({
            language: "any",
            ruleId: REALTIME_RULE_IDS.websocketBackpressure,
            ruleVersion: RULE_VERSION,
            severity: "warning",
            confidence: "hypothesis",
            detector: "deterministic",
            path: file.path,
            line: lineAt(file.source, send),
            evidence: ["send() runs inside a loop/broadcast", "no bufferedAmount or readyState guard"],
            repro: REPRO,
            message: "WebSocket broadcast ignores backpressure",
            symbol: `ws-backpressure:${normalizePath(file.path)}`,
          }),
        )
      }
    }

    // ── Webhooks ──────────────────────────────────────────────────────────
    const webhook = webhookRoute(file.source)
    if (!webhook) continue
    webhookFiles.push(file.path)
    if (!WEBHOOK_VERIFY.test(file.source)) {
      findings.push(
        createFinding({
          language: "any",
          ruleId: REALTIME_RULE_IDS.webhookUnverified,
          ruleVersion: RULE_VERSION,
          severity: "critical",
          confidence: "hypothesis",
          detector: "deterministic",
          path: file.path,
          line: lineAt(file.source, webhook.index),
          evidence: [`webhook route: ${webhook.route}`, "no signature/HMAC verification marker"],
          repro: REPRO,
          message: "webhook endpoint does not verify the sender signature",
          symbol: `webhook-verify:${normalizePath(file.path)}`,
        }),
      )
    } else if (!WEBHOOK_REPLAY.test(file.source)) {
      findings.push(
        createFinding({
          language: "any",
          ruleId: REALTIME_RULE_IDS.webhookReplay,
          ruleVersion: RULE_VERSION,
          severity: "warning",
          confidence: "hypothesis",
          detector: "deterministic",
          path: file.path,
          line: lineAt(file.source, webhook.index),
          evidence: [`webhook route: ${webhook.route}`, "signature is verified", "no timestamp/nonce/event-id replay guard"],
          repro: REPRO,
          message: "webhook endpoint has no replay protection",
          symbol: `webhook-replay:${normalizePath(file.path)}`,
        }),
      )
    }
  }
  return { websocketFiles, webhookFiles, findings }
}
