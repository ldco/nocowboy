/**
 * Rust detectors.
 *
 * These are language-wide best-practice rules that a text audit can prove:
 * unfinished code shipped as `todo!`/`unimplemented!`, a resource leaked
 * through `std::mem::forget`, an unsafe block with no SAFETY note, a discarded
 * `Result`, a silently ignored error arm, an unbounded channel used as the
 * queue of an async service, a `std::sync::Mutex` locked from an async context,
 * and an error type erased behind `Box<dyn Error>`.
 *
 * Panic-on-the-request-path (`.unwrap()`/`.expect()`) is a framework defect and
 * lives in the Axum and Actix StackPacks, where it is path-scoped to `src/**`
 * and only runs when that framework is detected. This pack must not duplicate
 * it: a binary's fatal startup `expect` is not the same defect as a handler
 * panic.
 *
 * Pure: source text in, matches out.
 */

import { matchAt, matchRegex, scanRegex } from "../matcher"
import type { LanguageRuleSpec, RuleMatch } from "../types"

const SCOPE = "**/*.rs"
const SOURCE = "The Rust Programming Language; Clippy lint groups; Tokio documentation"

/** A `std::sync::Mutex` lock taken from a file that defines an async fn. */
function stdMutexInAsync(source: string): RuleMatch[] {
  if (!/\basync\s+fn\b/.test(source)) return []
  if (!/(?:use\s+std::sync::\{[^}]*\bMutex\b[^}]*\}|\bstd::sync::Mutex\b)/.test(source)) return []
  return matchRegex(source, /\.\s*lock\s*\(\s*\)/g)
}

/** An `unsafe` block/fn/impl with no `SAFETY:` justification nearby. */
function unsafeWithoutSafety(source: string): RuleMatch[] {
  const matches: RuleMatch[] = []
  for (const hit of scanRegex(source, /\bunsafe\s*(?:\{|fn\b|impl\b|trait\b)/g)) {
    const lineStart = source.lastIndexOf("\n", hit.index - 1) + 1
    const previousStart = source.lastIndexOf("\n", Math.max(0, lineStart - 2)) + 1
    const lineEnd = source.indexOf("\n", hit.index)
    const line = source.slice(lineStart, lineEnd === -1 ? source.length : lineEnd)
    const previous = source.slice(previousStart, lineStart)
    if (/SAFETY:/.test(line) || /SAFETY:/.test(previous)) continue
    matches.push(matchAt(source, hit.index))
  }
  return matches
}

export const RUST_RULES: readonly LanguageRuleSpec[] = [
  {
    id: "rust-todo",
    version: "1.0.0",
    severity: "error",
    detector: "deterministic",
    scope: SCOPE,
    message: "`todo!`/`unimplemented!` is shipped in production code",
    security: false,
    match: (source) => matchRegex(source, /\b(?:todo|unimplemented)!\s*\(/g),
    examples: {
      bad: [
        "pub fn charge(amount: Money) -> Receipt {",
        "    todo!(\"wire the payment provider\")",
        "}",
        "",
        "pub fn refund(id: ReceiptId) -> Refund {",
        "    unimplemented!()",
        "}",
        "",
      ].join("\n"),
      good: [
        "pub fn charge(amount: Money) -> Result<Receipt, PaymentError> {",
        "    provider::charge(amount).map_err(PaymentError::from)",
        "}",
        "",
        "pub fn refund(id: ReceiptId) -> Result<Refund, PaymentError> {",
        "    provider::refund(id).map_err(PaymentError::from)",
        "}",
        "",
      ].join("\n"),
    },
    source: SOURCE,
  },
  {
    id: "rust-mem-forget",
    version: "1.0.0",
    severity: "warning",
    detector: "deterministic",
    scope: SCOPE,
    message: "`std::mem::forget` skips the destructor and leaks the resource",
    security: false,
    match: (source) => matchRegex(source, /\bstd::mem::forget\s*\(/g),
    examples: {
      bad: [
        "pub fn keep_handle(handle: File) {",
        "    std::mem::forget(handle);",
        "}",
        "",
        "pub fn keep_socket(socket: TcpStream) {",
        "    std::mem::forget(socket);",
        "}",
        "",
      ].join("\n"),
      good: [
        "pub fn keep_handle(handle: File) -> File {",
        "    handle",
        "}",
        "",
      ].join("\n"),
    },
    source: SOURCE,
  },
  {
    id: "rust-unsafe-without-safety-comment",
    version: "1.0.0",
    severity: "warning",
    detector: "deterministic",
    scope: SCOPE,
    message: "An `unsafe` block carries no `SAFETY:` justification",
    security: false,
    match: (source) => unsafeWithoutSafety(source),
    examples: {
      bad: [
        "pub fn read(ptr: *const u8, len: usize) -> Vec<u8> {",
        "    unsafe { std::slice::from_raw_parts(ptr, len).to_vec() }",
        "}",
        "",
      ].join("\n"),
      good: [
        "pub fn read(ptr: *const u8, len: usize) -> Vec<u8> {",
        "    // SAFETY: the caller guarantees `ptr` is valid for `len` bytes.",
        "    unsafe { std::slice::from_raw_parts(ptr, len).to_vec() }",
        "}",
        "",
      ].join("\n"),
    },
    source: SOURCE,
  },
  {
    id: "rust-let-underscore",
    version: "1.0.0",
    severity: "error",
    detector: "deterministic",
    scope: SCOPE,
    message: "A value is discarded with `let _ =`",
    security: false,
    match: (source) => matchRegex(source, /^[ \t]*let\s+_\s*=/gm),
    examples: {
      bad: [
        "pub async fn save(pool: &Pool, user: &User) {",
        "    let _ = repo::save(pool, user).await;",
        "}",
        "",
      ].join("\n"),
      good: [
        "pub async fn save(pool: &Pool, user: &User) -> Result<(), ApiError> {",
        "    repo::save(pool, user).await?;",
        "    Ok(())",
        "}",
        "",
      ].join("\n"),
    },
    source: SOURCE,
  },
  {
    id: "rust-silent-error-arm",
    version: "1.0.0",
    severity: "error",
    detector: "deterministic",
    scope: SCOPE,
    message: "A wildcard `Result` error arm is silently ignored",
    security: false,
    match: (source) => matchRegex(source, /\bErr\s*\(\s*_\s*\)\s*=>\s*\{\s*\}/g),
    examples: {
      bad: [
        "pub async fn save(pool: &Pool, user: &User) {",
        "    match repo::save(pool, user).await {",
        "        Ok(()) => {}",
        "        Err(_) => {}",
        "    }",
        "}",
        "",
      ].join("\n"),
      good: [
        "pub async fn save(pool: &Pool, user: &User) -> Result<(), ApiError> {",
        "    match repo::save(pool, user).await {",
        "        Ok(()) => Ok(()),",
        "        Err(err) => Err(ApiError::from(err)),",
        "    }",
        "}",
        "",
      ].join("\n"),
    },
    source: SOURCE,
  },
  {
    id: "rust-std-mutex-in-async",
    version: "1.0.0",
    severity: "warning",
    detector: "deterministic",
    scope: SCOPE,
    message: "A `std::sync::Mutex` is locked from an async context",
    security: false,
    match: (source) => stdMutexInAsync(source),
    examples: {
      bad: [
        "use std::sync::Mutex;",
        "",
        "pub async fn bump(counter: &Mutex<u64>) {",
        "    let mut guard = counter.lock().unwrap();",
        "    *guard += 1;",
        "}",
        "",
      ].join("\n"),
      good: [
        "use tokio::sync::Mutex;",
        "",
        "pub async fn bump(counter: &Mutex<u64>) {",
        "    let mut guard = counter.lock().await;",
        "    *guard += 1;",
        "}",
        "",
      ].join("\n"),
    },
    source: SOURCE,
  },
  {
    id: "rust-boxed-error",
    version: "1.0.0",
    severity: "warning",
    detector: "deterministic",
    scope: SCOPE,
    message: "An error type is erased behind `Box<dyn Error>`",
    security: false,
    match: (source) => matchRegex(source, /->\s*[^\n{]*\bBox<\s*dyn\s+(?:std::error::)?Error\b[^>]*>/g),
    examples: {
      bad: [
        "pub fn load(path: &str) -> Result<Config, Box<dyn std::error::Error>> {",
        "    let raw = fs::read_to_string(path)?;",
        "    toml::from_str(&raw).map_err(Into::into)",
        "}",
        "",
      ].join("\n"),
      good: [
        "pub fn load(path: &str) -> Result<Config, ConfigError> {",
        "    let raw = fs::read_to_string(path).map_err(ConfigError::Read)?;",
        "    toml::from_str(&raw).map_err(ConfigError::Parse)",
        "}",
        "",
      ].join("\n"),
    },
    source: SOURCE,
  },
  {
    id: "rust-unbounded-channel",
    version: "1.0.0",
    severity: "warning",
    detector: "deterministic",
    scope: SCOPE,
    message: "An unbounded channel has no backpressure",
    security: false,
    match: (source) => matchRegex(source, /\bmpsc::unbounded_channel\s*\(/g),
    examples: {
      bad: [
        "use tokio::sync::mpsc;",
        "",
        "pub fn queue() -> mpsc::UnboundedSender<Job> {",
        "    let (tx, _rx) = mpsc::unbounded_channel();",
        "    tx",
        "}",
        "",
        "pub fn fan_in(peers: &[Peer]) -> mpsc::UnboundedReceiver<Event> {",
        "    let (tx, rx) = mpsc::unbounded_channel();",
        "    for peer in peers {",
        "        peer.forward(tx.clone());",
        "    }",
        "    rx",
        "}",
        "",
      ].join("\n"),
      good: [
        "use tokio::sync::mpsc;",
        "",
        "pub fn queue() -> mpsc::Sender<Job> {",
        "    let (tx, _rx) = mpsc::channel(1024);",
        "    tx",
        "}",
        "",
      ].join("\n"),
    },
    source: SOURCE,
  },
]
