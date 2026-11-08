/**
 * Actix Web StackPack.
 *
 * Actix Web is an async runtime with a registration API, so it shares the Rust
 * handler defects (unwrap, blocking call) and adds one registration defect:
 * `App::data` is deprecated in actix-web 4 in favour of `app_data`. SQLx query
 * style and state sharing stay in the semantic recipe.
 */

import { matchRegex } from "../../languages/matcher"
import { whenPath } from "../match"
import type { StackPack, StackRule, StackRuleMatch } from "../types"
import { blockingInAsync, isRustSource, unwrapPanic } from "./shared"

const VERSION = "1.0.0"
const SOURCE = "Actix Web documentation: application state, async handlers"

const APP_DATA_DEPRECATED = /App\s*::\s*new\s*\(\s*\)[^\n]*\.\s*data\s*\(/g

function appDataDeprecated(source: string): StackRuleMatch[] {
  return matchRegex(source, APP_DATA_DEPRECATED)
}

const RULES: StackRule[] = [
  {
    id: "unwrap-panic",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "actix handler unwrap",
    message: "A handler unwraps or expects a `Result`/`Option` and panics on the error branch",
    match: whenPath(isRustSource, (file) => unwrapPanic(file.source)),
    examples: {
      path: "src/handlers/users.rs",
      bad: ["pub async fn get_user(pool: web::Data<Pool>, id: web::Path<i64>) -> UserOut {", "    let user = repo::get(pool.get_ref(), id.into_inner()).await.unwrap();", "    UserOut::from(user)", "}", ""].join("\n"),
      good: ["pub async fn get_user(pool: web::Data<Pool>, id: web::Path<i64>) -> Result<UserOut, ApiError> {", "    let user = repo::get(pool.get_ref(), id.into_inner()).await?;", "    Ok(UserOut::from(user))", "}", ""].join("\n"),
    },
    rationale:
      "An `unwrap` turns a missing row or a database error into a panic, which Actix serves as a dropped connection rather than a status code.",
    fix: "Return a typed error and map it to an `actix_web::Error` response.",
    source: SOURCE,
  },
  {
    id: "blocking-in-async",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "actix async handlers",
    message: "An async function performs a blocking call",
    match: whenPath(isRustSource, (file) => blockingInAsync(file.source)),
    examples: {
      path: "src/handlers/files.rs",
      bad: ["pub async fn load(path: &str) -> Result<String, ApiError> {", "    let body = std::fs::read_to_string(path)?;", "    Ok(body)", "}", ""].join("\n"),
      good: ["pub async fn load(path: &str) -> Result<String, ApiError> {", "    let body = tokio::fs::read_to_string(path).await?;", "    Ok(body)", "}", ""].join("\n"),
    },
    rationale:
      "`std::fs` and `std::thread::sleep` block the Actix worker thread, so one slow disk read stalls every task on that worker.",
    fix: "Use the async equivalent or `web::block` for the blocking operation.",
    source: SOURCE,
  },
  {
    id: "app-data-deprecated",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "actix App::data registration",
    message: "`App::data` is deprecated in actix-web 4",
    match: whenPath(isRustSource, (file) => appDataDeprecated(file.source)),
    examples: {
      path: "src/main.rs",
      bad: ["use actix_web::{web, App, HttpServer};", "", "pub fn app() -> App<", "    impl actix_web::dev::ServiceFactory<", "        actix_web::dev::ServiceRequest,", "        Config = (),", "        Error = actix_web::Error,", "        InitError = (),", "    >,", "> {", "    App::new().data(web::Data::new(pool()))", "}", ""].join("\n"),
      good: ["use actix_web::{web, App, HttpServer};", "", "pub fn app() -> App<", "    impl actix_web::dev::ServiceFactory<", "        actix_web::dev::ServiceRequest,", "        Config = (),", "        Error = actix_web::Error,", "        InitError = (),", "    >,", "> {", "    App::new().app_data(web::Data::new(pool()))", "}", ""].join("\n"),
    },
    rationale:
      "`App::data` was renamed to `app_data` in actix-web 4; the deprecated call keeps compiling through a shim that will be removed.",
    fix: "Register shared state with `App::app_data`.",
    source: SOURCE,
  },
]

export const ACTIX_PACK: StackPack = {
  id: "actix",
  title: "Actix Web",
  language: "rust",
  frameworks: ["actix-web"],
  priority: "P1",
  kind: "framework",
  detection: { dependencies: ["actix-web"], configFiles: [], conventions: [] },
  rules: RULES,
  semantic: {
    focus: [
      "state registration through `app_data` and typed `web::Data` handlers",
      "errors: a typed error that maps to a status instead of a panic",
      "blocking work moved to `web::block`; SQLx queries use the compile-time macros where the SQL is static",
    ],
    idioms: [
      "`App::app_data` registers shared state",
      "`web::Data<T>` is the extractor for that state",
      "`sqlx::query!` checks the SQL against the live schema at compile time",
    ],
    contextRecipe: [
      "the application factory and its state registration",
      "the handler signature and extractors",
      "the SQLx queries the handler runs",
    ],
  },
  corpus: {
    clean: [
      {
        id: "app-data-clean",
        files: [
          {
            path: "src/main.rs",
            source: [
              "use actix_web::{web, App, HttpServer};",
              "",
              "pub fn app() -> App<",
              "    impl actix_web::dev::ServiceFactory<",
              "        actix_web::dev::ServiceRequest,",
              "        Config = (),",
              "        Error = actix_web::Error,",
              "        InitError = (),",
              "    >,",
              "> {",
              "    App::new().app_data(web::Data::new(pool()))",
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
            source: ["pub async fn get_user(pool: web::Data<Pool>, id: web::Path<i64>) -> UserOut {", "    let user = repo::get(pool.get_ref(), id.into_inner()).await.unwrap();", "    UserOut::from(user)", "}", ""].join("\n"),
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
        id: "app-data-deprecated",
        files: [
          {
            path: "src/main.rs",
            source: [
              "use actix_web::{web, App, HttpServer};",
              "",
              "pub fn app() -> App<",
              "    impl actix_web::dev::ServiceFactory<",
              "        actix_web::dev::ServiceRequest,",
              "        Config = (),",
              "        Error = actix_web::Error,",
              "        InitError = (),",
              "    >,",
              "> {",
              "    App::new().data(web::Data::new(pool()))",
              "}",
              "",
            ].join("\n"),
          },
        ],
        expected: [{ ruleId: "app-data-deprecated", path: "src/main.rs" }],
      },
    ],
  },
  source: SOURCE,
  version: VERSION,
}
