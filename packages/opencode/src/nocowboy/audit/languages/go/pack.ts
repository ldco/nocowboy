/**
 * Go pack.
 *
 * Tree-sitter parses Go, but structured definitions/call edges are TS/JS-only,
 * so the pack reports `parse: true` with `confidence: none`. The detectors are
 * deterministic text/structure matchers, not the Go toolchain.
 */

import { annotateRules, type LanguagePack } from "../types"
import { GO_RULES } from "./rules"

const NOTES = {
  "go-ignored-error": {
    rationale: "Assigning an error to the blank identifier declares that the failure is impossible, which is the assumption every silent corruption starts from.",
    fix: "Check the error and return it with context, or log and handle it at the boundary; never discard it.",
  },
  "go-panic": {
    rationale: "panic unwinds across library boundaries and skips the caller's error policy, turning a recoverable condition into a process crash.",
    fix: "Return an error and let the caller decide whether the condition is fatal.",
  },
  "go-default-http-client": {
    rationale: "http.Get and friends use a client with no timeout, so a stalled peer pins a goroutine and its connection indefinitely.",
    fix: "Construct an http.Client with explicit timeouts and a bounded transport, then reuse it.",
  },
  "go-defer-in-loop": {
    rationale: "A defer registered inside a loop runs only when the enclosing function returns, so every iteration keeps its file, socket or lock open.",
    fix: "Move the deferred cleanup into a helper function called per iteration, or close explicitly before the next iteration.",
  },
  "go-context-todo": {
    rationale: "context.TODO is a placeholder that never carries deadlines or cancellation, so the work it starts cannot be stopped when the caller goes away.",
    fix: "Accept a context parameter from the caller and propagate it; reserve TODO for a genuinely unfinished migration.",
  },
  "go-goroutine-without-context": {
    rationale: "A goroutine with no context or cancellation path can outlive its request and hold references, which is the classic goroutine leak.",
    fix: "Pass a context, select on ctx.Done() and a result channel, and give the goroutine an exit path for every branch.",
  },
} as const

export const goPack: LanguagePack = {
  language: "go",
  title: "Go",
  detection: {
    extensions: ["go"],
    manifests: ["go.mod", "go.sum", "go.work"],
  },
  parser: { parse: true, definitions: false, calls: false, confidence: "none" },
  security: [
    {
      rule: "go-ignored-error",
      threat: "a failed authorization or validation is mistaken for success",
      control: "check every error and fail closed at the boundary",
    },
    {
      rule: "go-default-http-client",
      threat: "resource exhaustion: a stalled peer pins a goroutine with no timeout",
      control: "use an http.Client with explicit timeouts and a bounded transport",
    },
  ],
  rules: annotateRules(GO_RULES, NOTES),
  idioms: [
    "errors discarded with the blank identifier",
    "panic used where an error return belongs",
    "package-level HTTP helpers without a timeout",
    "defer inside a loop keeping files/sockets open",
    "context.TODO placeholder shipped to production",
    "goroutine literals with no cancellation path",
    "shared slice aliasing across goroutines",
    "unbounded channel sends without select",
  ],
  testConventions: [
    "table-driven tests with subtests (`t.Run`)",
    "`t.TempDir` for filesystem state",
    "`go vet` and `staticcheck` are part of the gate",
    "race detector: `go test -race`",
    "a bad/good source pair per detector is required",
    "errors carry context with fmt.Errorf %w so callers can use errors.Is",
    "goroutines are bounded by errgroup or an explicit context",
  ],
  source: "Go language specification; go vet; staticcheck rule set; Effective Go",
  version: "1.0.0",
}
