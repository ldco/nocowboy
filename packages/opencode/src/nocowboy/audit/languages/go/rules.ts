/**
 * Go detectors.
 *
 * `defer-in-loop` and `goroutine-without-context` need structure, so they scan
 * braces with a quote-aware counter; the rest are exact token patterns. All
 * matchers are deterministic and run without the Go toolchain.
 */

import { findBalanced, matchAt, matchRegex, scanRegex } from "../matcher"
import type { LanguageRuleSpec, RuleMatch } from "../types"

const SCOPE = "**/*.go"
const SOURCE = "Go specification; go vet; staticcheck rule set; Effective Go"

/** Absolute offset of each line start, for the line-oriented loop matcher. */
const lineStarts = (source: string): number[] => {
  const starts = [0]
  for (let index = 0; index < source.length; index += 1) {
    if (source.charCodeAt(index) === 10) starts.push(index + 1)
  }
  return starts
}

/** Count braces outside quotes and line comments. */
const braceCounts = (line: string): { open: number; close: number } => {
  let open = 0
  let close = 0
  let quote: string | undefined
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index]
    if (quote) {
      if (char === "\\") index += 1
      else if (char === quote) quote = undefined
      continue
    }
    if (char === '"' || char === "'" || char === "`") {
      quote = char
      continue
    }
    if (char === "/" && line[index + 1] === "/") break
    if (char === "{") open += 1
    else if (char === "}") close += 1
  }
  return { open, close }
}

const deferInLoop = (source: string): RuleMatch[] => {
  const matches: RuleMatch[] = []
  const starts = lineStarts(source)
  const lines = source.split("\n")
  const loopDepths: number[] = []
  let depth = 0
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    if (/^\s*defer\b/.test(line) && loopDepths.length > 0 && depth >= loopDepths[loopDepths.length - 1]) {
      matches.push(matchAt(source, starts[index] + (line.length - line.trimStart().length)))
    }
    const opensLoop = /^\s*for\b/.test(line)
    const counts = braceCounts(line)
    if (opensLoop && counts.open > 0) loopDepths.push(depth + 1)
    depth += counts.open - counts.close
    while (loopDepths.length > 0 && loopDepths[loopDepths.length - 1] > depth) loopDepths.pop()
  }
  return matches
}

const goroutinesWithoutContext = (source: string): RuleMatch[] => {
  const matches: RuleMatch[] = []
  for (const launch of scanRegex(source, /\bgo\s+func\s*\(/g)) {
    const openParen = launch.index + launch.text.length - 1
    const closeParen = findBalanced(source, openParen, "(", ")")
    if (closeParen === -1) continue
    const openBrace = source.indexOf("{", closeParen)
    if (openBrace === -1) continue
    const closeBrace = findBalanced(source, openBrace, "{", "}")
    if (closeBrace === -1) continue
    const body = source.slice(openBrace, closeBrace + 1)
    if (/\bctx\b|context\.|\.Done\(\)/.test(body)) continue
    matches.push(matchAt(source, launch.index, (snippet) => `${snippet} (goroutine body has no ctx/cancellation path)`))
  }
  return matches
}

export const GO_RULES: readonly LanguageRuleSpec[] = [
  {
    id: "go-ignored-error",
    version: "1.0.0",
    severity: "error",
    detector: "deterministic",
    scope: SCOPE,
    message: "error result is discarded with the blank identifier",
    security: true,
    match: (source) => matchRegex(source, /^[ \t]*_[ \t]*=[ \t]*[\w.]+[ \t]*\(/gm),
    examples: {
      bad: [
        "type Store struct {",
        "    Items []Item",
        "}",
        "",
        "func load(data []byte) Store {",
        "    var store Store",
        "    _ = json.Unmarshal(data, &store)",
        "    return store",
        "}",
        "",
        "func persist(path string, store Store) {",
        "    encoded, _ := json.Marshal(store)",
        "    _ = os.WriteFile(path, encoded, 0o644)",
        "}",
      ].join("\n"),
      good: [
        "func load(data []byte) (Store, error) {",
        "    var store Store",
        "    if err := json.Unmarshal(data, &store); err != nil {",
        "        return Store{}, fmt.Errorf(\"decode store: %w\", err)",
        "    }",
        "    return store, nil",
        "}",
        "",
        "func persist(path string, store Store) error {",
        "    encoded, err := json.Marshal(store)",
        "    if err != nil {",
        "        return err",
        "    }",
        "    return os.WriteFile(path, encoded, 0o644)",
        "}",
      ].join("\n"),
    },
    source: SOURCE,
  },
  {
    id: "go-panic",
    version: "1.0.0",
    severity: "error",
    detector: "deterministic",
    scope: SCOPE,
    message: "panic in library code bypasses the caller's error handling",
    security: false,
    match: (source) => matchRegex(source, /^[ \t]*panic\s*\(/gm),
    examples: {
      bad: [
        "func divide(a, b int) int {",
        "    if b == 0 {",
        "        panic(\"division by zero\")",
        "    }",
        "    return a / b",
        "}",
        "",
        "func lookup(name string) Config {",
        "    config, ok := registry[name]",
        "    if !ok {",
        "        panic(\"unknown config: \" + name)",
        "    }",
        "    return config",
        "}",
      ].join("\n"),
      good: [
        "func divide(a, b int) (int, error) {",
        "    if b == 0 {",
        "        return 0, errors.New(\"division by zero\")",
        "    }",
        "    return a / b, nil",
        "}",
        "",
        "func lookup(name string) (Config, error) {",
        "    config, ok := registry[name]",
        "    if !ok {",
        "        return Config{}, fmt.Errorf(\"unknown config: %s\", name)",
        "    }",
        "    return config, nil",
        "}",
      ].join("\n"),
    },
    source: SOURCE,
  },
  {
    id: "go-default-http-client",
    version: "1.0.0",
    severity: "warning",
    detector: "deterministic",
    scope: SCOPE,
    message: "package-level HTTP helper has no timeout and blocks indefinitely",
    security: true,
    match: (source) => matchRegex(source, /\bhttp\.(?:Get|Post|Head|PostForm)\s*\(/g),
    examples: {
      bad: [
        "func fetch(url string) (*http.Response, error) {",
        "    return http.Get(url)",
        "}",
        "",
        "func submit(endpoint string, body io.Reader) (*http.Response, error) {",
        "    return http.Post(endpoint, \"application/json\", body)",
        "}",
      ].join("\n"),
      good: [
        "var client = &http.Client{",
        "    Timeout: 5 * time.Second,",
        "    Transport: &http.Transport{MaxConnsPerHost: 8},",
        "}",
        "",
        "func fetch(url string) (*http.Response, error) {",
        "    return client.Get(url)",
        "}",
        "",
        "func submit(endpoint string, body io.Reader) (*http.Response, error) {",
        "    return client.Post(endpoint, \"application/json\", body)",
        "}",
      ].join("\n"),
    },
    source: SOURCE,
  },
  {
    id: "go-defer-in-loop",
    version: "1.0.0",
    severity: "warning",
    detector: "deterministic",
    scope: SCOPE,
    message: "defer inside a loop stacks resources until the function returns",
    security: false,
    match: deferInLoop,
    examples: {
      bad: [
        "func readAll(paths []string) error {",
        "    for _, path := range paths {",
        "        file, err := os.Open(path)",
        "        if err != nil {",
        "            return err",
        "        }",
        "        defer file.Close()",
        "    }",
        "    return nil",
        "}",
        "",
        "func flushAll(writers []io.WriteCloser) {",
        "    for _, writer := range writers {",
        "        defer writer.Close()",
        "    }",
        "}",
      ].join("\n"),
      good: [
        "func readOne(path string) error {",
        "    file, err := os.Open(path)",
        "    if err != nil {",
        "        return err",
        "    }",
        "    defer file.Close()",
        "    return nil",
        "}",
        "",
        "func readAll(paths []string) error {",
        "    for _, path := range paths {",
        "        if err := readOne(path); err != nil {",
        "            return err",
        "        }",
        "    }",
        "    return nil",
        "}",
      ].join("\n"),
    },
    source: SOURCE,
  },
  {
    id: "go-context-todo",
    version: "1.0.0",
    severity: "warning",
    detector: "deterministic",
    scope: SCOPE,
    message: "context.TODO placeholder reaches production code",
    security: false,
    match: (source) => matchRegex(source, /\bcontext\.TODO\s*\(/g),
    examples: {
      bad: [
        "func run() {",
        "    ctx := context.TODO()",
        "    start(ctx)",
        "}",
        "",
        "func handle(request *Request) Response {",
        "    return load(context.TODO(), request.ID)",
        "}",
      ].join("\n"),
      good: [
        "func run(ctx context.Context) {",
        "    start(ctx)",
        "}",
        "",
        "func handle(request *Request) Response {",
        "    return load(request.Context(), request.ID)",
        "}",
      ].join("\n"),
    },
    source: SOURCE,
  },
  {
    id: "go-goroutine-without-context",
    version: "1.0.0",
    severity: "warning",
    detector: "deterministic",
    scope: SCOPE,
    message: "goroutine literal has no context or cancellation path and can leak",
    security: false,
    match: goroutinesWithoutContext,
    examples: {
      bad: [
        "func start(results chan<- int) {",
        "    go func() {",
        "        results <- work()",
        "    }()",
        "}",
        "",
        "func watch(events chan Event) {",
        "    go func() {",
        "        for event := range events {",
        "            publish(event)",
        "        }",
        "    }()",
        "}",
      ].join("\n"),
      good: [
        "func start(ctx context.Context, results chan<- int) {",
        "    go func() {",
        "        select {",
        "        case results <- work():",
        "        case <-ctx.Done():",
        "        }",
        "    }()",
        "}",
        "",
        "func watch(ctx context.Context, events chan Event) {",
        "    go func() {",
        "        for {",
        "            select {",
        "            case event := <-events:",
        "                publish(event)",
        "            case <-ctx.Done():",
        "                return",
        "            }",
        "        }",
        "    }()",
        "}",
      ].join("\n"),
    },
    source: SOURCE,
  },
]
