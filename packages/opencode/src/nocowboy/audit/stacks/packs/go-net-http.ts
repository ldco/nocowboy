/**
 * Go `net/http` StackPack.
 *
 * The standard library server has no timeouts unless the caller sets them, the
 * default client has no timeout at all, and a request body is unbounded unless
 * it is wrapped. The pack proves those three boundaries plus the shutdown path.
 * Goroutine cancellation and the default client are already language-pack
 * rules (`go-goroutine-without-context`, `go-default-http-client`); this pack
 * does not duplicate them.
 *
 * `net/http` is a standard-library package, so module presence is the strongest
 * detection signal a path-based detector can see: the convention is `go.mod`.
 */

import { matchAt, matchRegex, scanRegex } from "../../languages/matcher"
import { whenPath } from "../match"
import type { StackPack, StackRule, StackRuleMatch } from "../types"
import { isGoSource, serverLiteralWithoutTimeouts } from "./shared"

const VERSION = "1.0.0"
const SOURCE = "Go standard library: net/http server, client and graceful shutdown"

const DEFAULT_SERVE = /\bhttp\.ListenAndServe(?:TLS)?\s*\(/g
const NEW_REQUEST = /\bhttp\.NewRequest\s*\(/g
const BODY_DECODE = /json\.NewDecoder\s*\(\s*(?:r|req|request|c\.Request)\.Body\s*\)/g
const BODY_LIMIT = /http\.MaxBytesReader|io\.LimitReader/
const SERVE_ANY = /\b[A-Za-z_]\w*\s*\.\s*ListenAndServe(?:TLS)?\s*\(/g

function serverWithoutTimeouts(source: string): StackRuleMatch[] {
  return [...matchRegex(source, DEFAULT_SERVE), ...serverLiteralWithoutTimeouts(source)].sort(
    (left, right) => left.line - right.line,
  )
}

function bodyWithoutLimit(source: string): StackRuleMatch[] {
  if (BODY_LIMIT.test(source)) return []
  return matchRegex(source, BODY_DECODE)
}

function noGracefulShutdown(source: string): StackRuleMatch[] {
  if (/\.Shutdown\s*\(|\bsignal\.Notify\s*\(/.test(source)) return []
  return scanRegex(source, SERVE_ANY).map((serve) => matchAt(source, serve.index))
}

const RULES: StackRule[] = [
  {
    id: "server-without-timeouts",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "go net/http server construction",
    message: "An HTTP server is started without read/write/idle timeouts",
    match: whenPath(isGoSource, (file) => serverWithoutTimeouts(file.source)),
    examples: {
      path: "cmd/api/main.go",
      bad: ["package main", "", 'import "net/http"', "", "func main() {", '    server := &http.Server{Addr: ":8080"}', "    server.ListenAndServe()", "}", ""].join("\n"),
      good: [
        "package main",
        "",
        'import ("net/http"; "time")',
        "",
        "func main() {",
        '    server := &http.Server{Addr: ":8080", ReadHeaderTimeout: 5 * time.Second, WriteTimeout: 10 * time.Second}',
        "    server.ListenAndServe()",
        "}",
        "",
      ].join("\n"),
    },
    rationale:
      "A server without a header/read timeout lets a slow client hold a connection and a goroutine indefinitely; the default `http.ListenAndServe` has no timeouts at all.",
    fix: "Build an `http.Server` with `ReadHeaderTimeout`, `ReadTimeout`, `WriteTimeout` and `IdleTimeout`, or a `http.TimeoutHandler` for the handler.",
    source: SOURCE,
  },
  {
    id: "request-without-context",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "go net/http outbound requests",
    message: "An outbound request is built with `http.NewRequest` and cannot be cancelled",
    match: whenPath(isGoSource, (file) => matchRegex(file.source, NEW_REQUEST)),
    examples: {
      path: "internal/client/client.go",
      bad: ["package client", "", 'import "net/http"', "", "func fetch(url string) (*http.Response, error) {", '    request, err := http.NewRequest("GET", url, nil)', "    if err != nil {", "        return nil, err", "    }", "    return http.DefaultClient.Do(request)", "}", ""].join("\n"),
      good: [
        "package client",
        "",
        'import ("context"; "net/http")',
        "",
        "func fetch(ctx context.Context, url string) (*http.Response, error) {",
        '    request, err := http.NewRequestWithContext(ctx, "GET", url, nil)',
        "    if err != nil {",
        "        return nil, err",
        "    }",
        "    return http.DefaultClient.Do(request)",
        "}",
        "",
      ].join("\n"),
    },
    rationale:
      "`http.NewRequest` uses `context.Background`, so a caller that goes away or times out cannot stop the request; the connection and goroutine stay until the peer answers.",
    fix: "Use `http.NewRequestWithContext` and propagate the caller's context.",
    source: SOURCE,
  },
  {
    id: "body-without-limit",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "go net/http request body decoding",
    message: "A request body is decoded without a size limit",
    match: whenPath(isGoSource, (file) => bodyWithoutLimit(file.source)),
    examples: {
      path: "internal/http/decode.go",
      bad: ["package httpapi", "", 'import ("encoding/json"; "net/http")', "", "func decode(w http.ResponseWriter, r *http.Request) error {", "    var payload Payload", "    return json.NewDecoder(r.Body).Decode(&payload)", "}", ""].join("\n"),
      good: [
        "package httpapi",
        "",
        'import ("encoding/json"; "net/http")',
        "",
        "func decode(w http.ResponseWriter, r *http.Request) error {",
        "    var payload Payload",
        "    r.Body = http.MaxBytesReader(w, r.Body, 1<<20)",
        "    return json.NewDecoder(r.Body).Decode(&payload)",
        "}",
        "",
      ].join("\n"),
    },
    rationale:
      "The request body is a stream from an untrusted client; decoding it without a limit lets one request allocate until the process is out of memory.",
    fix: "Wrap the body with `http.MaxBytesReader` (or `io.LimitReader`) before decoding.",
    source: SOURCE,
  },
  {
    id: "no-graceful-shutdown",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "go net/http server lifecycle",
    message: "The HTTP server has no graceful shutdown path",
    match: whenPath(isGoSource, (file) => noGracefulShutdown(file.source)),
    examples: {
      path: "cmd/api/main.go",
      bad: ["package main", "", 'import ("net/http"; "time")', "", "func main() {", '    server := &http.Server{Addr: ":8080", ReadHeaderTimeout: time.Second}', "    server.ListenAndServe()", "}", ""].join("\n"),
      good: [
        "package main",
        "",
        'import ("context"; "net/http"; "os"; "os/signal"; "time")',
        "",
        "func main() {",
        '    server := &http.Server{Addr: ":8080", ReadHeaderTimeout: time.Second}',
        "    idle := make(chan struct{})",
        "    go func() {",
        "        signal.Notify(make(chan os.Signal, 1), os.Interrupt)",
        "        <-idle",
        "        server.Shutdown(context.Background())",
        "    }()",
        "    server.ListenAndServe()",
        "}",
        "",
      ].join("\n"),
    },
    rationale:
      "Without `Shutdown` the process drops in-flight requests when it stops, so a rolling deploy truncates responses and loses work.",
    fix: "Listen for a termination signal and call `server.Shutdown(ctx)` with a bounded context.",
    source: SOURCE,
  },
]

export const GO_NET_HTTP_PACK: StackPack = {
  id: "go-net-http",
  title: "Go net/http",
  language: "go",
  frameworks: ["net/http"],
  priority: "P1",
  kind: "framework",
  detection: { dependencies: [], configFiles: [], conventions: ["(?:^|/)go\\.mod$"] },
  rules: RULES,
  semantic: {
    focus: [
      "context propagation: a handler that stores the request context and passes it to every call",
      "server and client timeouts, including the request body and the outbound dependencies",
      "goroutine lifetime: work started from a handler that outlives the request without cancellation",
      "resource cleanup on every error path, including the response body close",
    ],
    idioms: [
      "the request context (`r.Context()`) is the cancellation root of the handler",
      "`http.Server` is configured explicitly; the package-level helpers have no timeouts",
      "`http.MaxBytesReader` bounds an untrusted body",
    ],
    contextRecipe: [
      "the main server wiring and its shutdown path",
      "the handler functions that touch the request body",
      "the outbound HTTP calls the handler makes",
    ],
  },
  corpus: {
    clean: [
      {
        id: "bounded-server-clean",
        files: [
          {
            path: "cmd/api/main.go",
            source: [
              "package main",
              "",
              'import ("context"; "encoding/json"; "net/http"; "os"; "os/signal"; "time")',
              "",
              "func decode(w http.ResponseWriter, r *http.Request) error {",
              "    var payload Payload",
              "    r.Body = http.MaxBytesReader(w, r.Body, 1<<20)",
              "    return json.NewDecoder(r.Body).Decode(&payload)",
              "}",
              "",
              "func fetch(ctx context.Context, url string) (*http.Response, error) {",
              '    request, err := http.NewRequestWithContext(ctx, "GET", url, nil)',
              "    if err != nil {",
              "        return nil, err",
              "    }",
              "    return http.DefaultClient.Do(request)",
              "}",
              "",
              "func main() {",
              '    server := &http.Server{Addr: ":8080", ReadHeaderTimeout: 5 * time.Second, WriteTimeout: 10 * time.Second}',
              "    go func() {",
              "        signal.Notify(make(chan os.Signal, 1), os.Interrupt)",
              "        server.Shutdown(context.Background())",
              "    }()",
              "    server.ListenAndServe()",
              "}",
              "",
            ].join("\n"),
          },
        ],
      },
    ],
    defect: [
      {
        id: "server-without-timeouts",
        files: [
          {
            path: "cmd/api/main.go",
            source: [
              "package main",
              "",
              'import ("context"; "net/http")',
              "",
              "func main() {",
              '    server := &http.Server{Addr: ":8080"}',
              "    go func() { server.Shutdown(context.Background()) }()",
              "    server.ListenAndServe()",
              "}",
              "",
            ].join("\n"),
          },
        ],
        expected: [{ ruleId: "server-without-timeouts", path: "cmd/api/main.go" }],
      },
      {
        id: "request-without-context",
        files: [
          {
            path: "internal/client/client.go",
            source: [
              "package client",
              "",
              'import "net/http"',
              "",
              "func fetch(url string) (*http.Response, error) {",
              '    request, err := http.NewRequest("GET", url, nil)',
              "    if err != nil {",
              "        return nil, err",
              "    }",
              "    return http.DefaultClient.Do(request)",
              "}",
              "",
            ].join("\n"),
          },
        ],
        expected: [{ ruleId: "request-without-context", path: "internal/client/client.go" }],
      },
      {
        id: "body-without-limit",
        files: [
          {
            path: "internal/http/decode.go",
            source: [
              "package httpapi",
              "",
              'import ("encoding/json"; "net/http")',
              "",
              "func decode(w http.ResponseWriter, r *http.Request) error {",
              "    var payload Payload",
              "    return json.NewDecoder(r.Body).Decode(&payload)",
              "}",
              "",
            ].join("\n"),
          },
        ],
        expected: [{ ruleId: "body-without-limit", path: "internal/http/decode.go" }],
      },
      {
        id: "no-graceful-shutdown",
        files: [
          {
            path: "cmd/api/main.go",
            source: [
              "package main",
              "",
              'import ("net/http"; "time")',
              "",
              "func main() {",
              '    server := &http.Server{Addr: ":8080", ReadHeaderTimeout: time.Second}',
              "    server.ListenAndServe()",
              "}",
              "",
            ].join("\n"),
          },
        ],
        expected: [{ ruleId: "no-graceful-shutdown", path: "cmd/api/main.go" }],
      },
    ],
  },
  source: SOURCE,
  version: VERSION,
}
