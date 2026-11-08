/**
 * Rust pack.
 *
 * Tree-sitter parses Rust, but structured definitions/call edges are TS/JS-only,
 * so the pack reports `parse: true` with `confidence: none`. The detectors are
 * deterministic text matchers, not the Rust toolchain.
 */

import { annotateRules, type LanguagePack } from "../types"
import { RUST_RULES } from "./rules"

const NOTES = {
  "rust-todo": {
    rationale: "`todo!` and `unimplemented!` compile cleanly and abort at the first call, so an unfinished path ships as a runtime crash.",
    fix: "Return a typed error for the unhandled branch, or keep the code out of the release build.",
  },
  "rust-mem-forget": {
    rationale: "`mem::forget` suppresses `Drop`, so the file, socket or lock the value owned is never released.",
    fix: "Keep the value alive by returning it or storing it; do not trade ownership for a leak.",
  },
  "rust-let-underscore": {
    rationale: "`let _ =` drops the value without inspecting it; for a `Result` it discards the failure, and for a guard it releases the lock immediately.",
    fix: "Handle the value or bind it with a descriptive name.",
  },
  "rust-silent-error-arm": {
    rationale: "An empty `Err` arm turns a failed write into a successful response, which is exactly the failure mode a typed `Result` exists to prevent.",
    fix: "Map the error into the service error and return it.",
  },
  "rust-std-mutex-in-async": {
    rationale: "A `std::sync::Mutex` guard is not `Send`; held across an `.await` it blocks the executor and can deadlock the task.",
    fix: "Use `tokio::sync::Mutex` when the guard can span an await point.",
  },
  "rust-boxed-error": {
    rationale: "`Box<dyn Error>` erases the error type, so a caller cannot match a cause without downcasting a stringly-typed chain.",
    fix: "Return a named error enum that lists the causes the caller may handle.",
  },
  "rust-unsafe-without-safety-comment": {
    rationale: "An unsafe block is a proof obligation the compiler cannot check; without a SAFETY note the next editor cannot tell why the invariant holds.",
    fix: "Write the invariant the block relies on above it as a `// SAFETY:` comment.",
  },
  "rust-unbounded-channel": {
    rationale: "An unbounded channel grows for as long as the producer outruns the consumer, which turns a slow dependency into an out-of-memory failure.",
    fix: "Use a bounded channel so the producer awaits capacity and the pressure is visible.",
  },
} as const

export const rustPack: LanguagePack = {
  language: "rust",
  title: "Rust",
  detection: {
    extensions: ["rs"],
    manifests: ["Cargo.toml"],
  },
  parser: { parse: true, definitions: false, calls: false, confidence: "none" },
  security: [],
  rules: annotateRules(RUST_RULES, NOTES),
  idioms: [
    "`?` propagates a recoverable error; a panic aborts the task",
    "`let _ =` drops a `Result` without inspecting it",
    "an `Err(_)` arm with an empty body is a silent failure",
    "`todo!`/`unimplemented!` compile but abort at runtime",
    "resources implement `Drop`, so RAII releases them on every path",
    "an unbounded channel has no backpressure",
    "`std::mem::forget` skips the destructor",
    "blocking calls on an async runtime stall the worker thread",
    "`Arc<Mutex<T>>` shares state; a lock guard must not cross an `.await`",
    "`Clone` shares ownership only when the value is cheap; prefer `&T` or `Arc<T>`",
    "an error type is an enum of causes, not a `String` or a boxed trait object",
  ],
  testConventions: [
    "`#[cfg(test)]` modules live beside the code and run under `cargo test`",
    "`cargo clippy -- -D warnings` is part of the gate",
    "a bad/good source pair per detector is required",
    "errors carry context through `thiserror` or `anyhow`",
    "integer conversions go through `try_from`, not `as`",
    "async tests use `#[tokio::test]`",
    "`cargo fmt --check` runs before `clippy` in the gate",
    "property tests cover the parsers and the serializers",
    "a regression discovered by a property test becomes a fixed case",
  ],
  source: "The Rust Programming Language; Clippy lint groups; Tokio documentation",
  version: "1.0.0",
}
