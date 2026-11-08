/**
 * Axum StackPack.
 *
 * Axum handlers are async functions on a multi-threaded runtime, so the two
 * classic Rust service defects are a panic on the request path and a blocking
 * call that pins a runtime worker. A third defect is the `reqwest` client built
 * without a timeout: the default client has none, so a stalled peer pins the
 * request forever. Extractor order, state sharing and SQLx query style stay in
 * the semantic recipe because the compiler already enforces the first two.
 */

import { matchRegex } from "../../languages/matcher"
import { whenPath } from "../match"
import type { StackPack, StackRule, StackRuleMatch } from "../types"
import { blockingInAsync, isRustSource, unwrapPanic } from "./shared"

const VERSION = "1.0.0"
const SOURCE = "Axum, Tokio and reqwest documentation: handlers, blocking work, client timeouts"

const REQWEST_CLIENT = /\breqwest::Client::(?:new|builder)\s*\(/g

function clientWithoutTimeout(source: string): StackRuleMatch[] {
  if (/\.timeout\s*\(/.test(source)) return []
  return matchRegex(source, REQWEST_CLIENT)
}

const RULES: StackRule[] = [
  {
    id: "unwrap-panic",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "axum handler unwrap",
    message: "A handler unwraps or expects a `Result`/`Option` and panics on the error branch",
    match: whenPath(isRustSource, (file) => unwrapPanic(file.source)),
    examples: {
      path: "src/handlers/users.rs",
      bad: ["pub async fn get_user(state: State<AppState>, id: i64) -> UserOut {", "    let user = state.users.get(id).await.unwrap();", "    UserOut::from(user)", "}", ""].join("\n"),
      good: ["pub async fn get_user(state: State<AppState>, id: i64) -> Result<UserOut, ApiError> {", "    let user = state.users.get(id).await?;", "    Ok(UserOut::from(user))", "}", ""].join("\n"),
    },
    rationale:
      "An `unwrap` turns a missing row or a database error into a panic, which Axum serves as a connection reset rather than a status code.",
    fix: "Return a typed error (`Result<T, ApiError>`) and map it to a response.",
    source: SOURCE,
  },
  {
    id: "blocking-in-async",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "axum async handlers",
    message: "An async function performs a blocking call",
    match: whenPath(isRustSource, (file) => blockingInAsync(file.source)),
    examples: {
      path: "src/handlers/files.rs",
      bad: ["pub async fn load(path: &str) -> Result<String, ApiError> {", "    let body = std::fs::read_to_string(path)?;", "    Ok(body)", "}", ""].join("\n"),
      good: ["pub async fn load(path: &str) -> Result<String, ApiError> {", "    let body = tokio::fs::read_to_string(path).await?;", "    Ok(body)", "}", ""].join("\n"),
    },
    rationale:
      "`std::fs` and `std::thread::sleep` block the executor worker thread, so one slow disk read stalls every task scheduled on that worker.",
    fix: "Use the async runtime's equivalent (`tokio::fs`, `tokio::time::sleep`) or `spawn_blocking`.",
    source: SOURCE,
  },
  {
    id: "client-without-timeout",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "axum outbound HTTP client configuration",
    message: "A reqwest client is built without a request timeout",
    match: whenPath(isRustSource, (file) => clientWithoutTimeout(file.source)),
    examples: {
      path: "src/clients/http.rs",
      bad: ["pub async fn fetch() -> Result<String, ApiError> {", "    let client = reqwest::Client::new();", '    let body = client.get("https://example.com").send().await?.text().await?;', "    Ok(body)", "}", ""].join("\n"),
      good: ["use std::time::Duration;", "use std::sync::LazyLock;", "", "static CLIENT: LazyLock<reqwest::Client> = LazyLock::new(|| {", "    reqwest::Client::builder().timeout(Duration::from_secs(5)).build().expect(\"client\")", "});", ""].join("\n"),
    },
    rationale:
      "The reqwest default client sets no request timeout, so a stalled peer keeps the handler awaiting forever and the task never releases its resources.",
    fix: "Build the client once with `.timeout(...)` and share it through state.",
    source: SOURCE,
  },
]

export const AXUM_PACK: StackPack = {
  id: "axum",
  title: "Axum",
  language: "rust",
  frameworks: ["axum"],
  priority: "P1",
  kind: "framework",
  detection: { dependencies: ["axum"], configFiles: [], conventions: [] },
  rules: RULES,
  semantic: {
    focus: [
      "extractors: body extractors last, typed rejection mapped to a status code",
      "state: shared through `State` and a pooled client, not rebuilt per request",
      "errors: a typed error that implements `IntoResponse` instead of a panic",
      "blocking work moved to `spawn_blocking`; SQLx queries use the compile-time macros where the SQL is static",
    ],
    idioms: [
      "`Result<T, ApiError>` is the handler return type; `ApiError: IntoResponse` owns the status",
      "`extract::State` wraps `Arc<AppState>`",
      "`sqlx::query!` checks the SQL against the live schema at compile time",
    ],
    contextRecipe: [
      "the handler signature and its extractors",
      "the `AppState` and the clients it owns",
      "the SQLx queries the handler runs",
    ],
  },
  corpus: {
    clean: [
      {
        id: "typed-handler-clean",
        files: [
          {
            path: "src/handlers/users.rs",
            source: [
              "use axum::{extract::State, Json};",
              "use std::sync::{Arc, LazyLock};",
              "use std::time::Duration;",
              "",
              "static CLIENT: LazyLock<reqwest::Client> = LazyLock::new(|| {",
              "    reqwest::Client::builder()",
              "        .timeout(Duration::from_secs(5))",
              "        .build()",
              "        .unwrap_or_default()",
              "});",
              "",
              "pub async fn create_user(State(state): State<Arc<AppState>>, Json(payload): Json<CreateUser>) -> Result<Json<UserOut>, ApiError> {",
              "    let user = state.users.insert(payload).await?;",
              "    Ok(Json(user))",
              "}",
              "",
            ].join("\n"),
          },
        ],
      },
    ],
    defect: [
      {
        id: "unwrap-panic",
        files: [
          {
            path: "src/handlers/users.rs",
            source: ["pub async fn get_user(state: State<AppState>, id: i64) -> UserOut {", "    let user = state.users.get(id).await.unwrap();", "    UserOut::from(user)", "}", ""].join("\n"),
          },
        ],
        expected: [{ ruleId: "unwrap-panic", path: "src/handlers/users.rs" }],
      },
      {
        id: "blocking-in-async",
        files: [
          {
            path: "src/handlers/files.rs",
            source: ["pub async fn load(path: &str) -> Result<String, ApiError> {", "    let body = std::fs::read_to_string(path)?;", "    Ok(body)", "}", ""].join("\n"),
          },
        ],
        expected: [{ ruleId: "blocking-in-async", path: "src/handlers/files.rs" }],
      },
      {
        id: "client-without-timeout",
        files: [
          {
            path: "src/clients/http.rs",
            source: ["pub async fn fetch() -> Result<String, ApiError> {", "    let client = reqwest::Client::new();", '    let body = client.get("https://example.com").send().await?.text().await?;', "    Ok(body)", "}", ""].join("\n"),
          },
        ],
        expected: [{ ruleId: "client-without-timeout", path: "src/clients/http.rs" }],
      },
    ],
  },
  source: SOURCE,
  version: VERSION,
}
