# Python / Go / Rust StackPacks

The StackPack architecture (see `docs/features/audit-stack-packs.md`) shipped
the detector, registry, conformance gate and report for JavaScript/TypeScript
frameworks. This item adds the concrete packs for the other three languages the
harness meets: Python (FastAPI, SQLAlchemy, Pydantic), Go (`net/http`,
Gin, Echo, Fiber, GORM) and Rust (Axum, Actix Web).

Every pack is data plus runnable matchers: one module under
`audit/stacks/packs/`, one line in `defaultStackPackLoaders()`, one catalogue
row flipped from `implemented: false` to `implemented: true`. No second
registry, no duplicated language detectors: the Go and Python language packs
keep owning language-wide rules and the StackPacks add framework specifics.

## What shipped

Ten StackPacks and one language pack. The Rust language pack is part of this
item because the Rust framework packs alone would register Rust rules in
`CORE_RULES` without covering a Rust file that uses no framework — the coverage
report would claim "rust has rules" while nothing scanned it. The pack closes
that hole and carries the language best practices that the Python and Go packs
already had.

| pack | language | kind | detection signal | rules |
|---|---|---|---|---|
| `fastapi` | python | framework | `pyproject.toml` declares `fastapi` | 4 |
| `sqlalchemy` | python | library | manifest declares `SQLAlchemy`/`sqlalchemy` | 3 |
| `pydantic` | python | library | manifest declares `pydantic` | 3 |
| `go-net-http` | go | framework | `go.mod` convention (stdlib has no dependency row) | 4 |
| `gin` | go | framework | `go.mod` requires `github.com/gin-gonic/gin` | 4 |
| `echo` | go | framework | `go.mod` requires `github.com/labstack/echo/v4` | 3 |
| `fiber` | go | framework | `go.mod` requires `github.com/gofiber/fiber/v2` | 3 |
| `gorm` | go | library | `go.mod` requires `gorm.io/gorm` | 3 |
| `axum` | rust | framework | `Cargo.toml` declares `axum` | 3 |
| `actix` | rust | framework | `Cargo.toml` declares `actix-web` | 3 |
| `rust` (language pack) | rust | — | `.rs` extension or `Cargo.toml` | 8 |

`django` is added to the catalogue as a declared-but-absent Python framework:
a Django project is detected and reported `unchecked` with the framework name,
never `clean`. `tauri` is now a shipped pack of its own (see
`audit-stack-tauri-elixir-phoenix`). Rust GUI packs (egui, iced,
slint, Dioxus, Leptos, gpui, relm4, winit) are explicitly out of scope for this
item; their catalogue rows are `kind: "framework"`, `implemented: false`, so a
detected GUI application is reported `unchecked` with the framework name.

## Rules

### Python / FastAPI (`fastapi`)

| rule | severity | fires on |
|---|---|---|
| `route-without-response-model` | error | a path operation with no `response_model=`, no typed return annotation, no 204/`response_class=` and no streaming response |
| `blocking-call-in-async` | warning | `requests.*` or `time.sleep` inside an `async def` handler, unless offloaded |
| `deprecated-on-event` | warning | `@app.on_event`/`@router.on_event` instead of a lifespan |
| `cors-wildcard-credentials` | error | `allow_origins=["*"]` with `allow_credentials=True` |

Dependency injection, auth, status codes, background tasks and OpenAPI coverage
are in the pack's semantic recipe (`focus`, `idioms`, `contextRecipe`), because
they need the resolved `Depends` graph rather than a text pattern.

### Python / SQLAlchemy (`sqlalchemy`)

| rule | severity | fires on |
|---|---|---|
| `module-level-session` | error | `session = Session(...)` at module scope |
| `engine-per-call` | warning | `create_engine` inside a function (a pool per call) |
| `legacy-query-api` | warning | `Session.query()` in a file that imports SQLAlchemy |

N+1, raw SQL, missing transactions and migration rollback are already owned by
the database domain (`db/*`); this pack does not duplicate them.

### Python / Pydantic (`pydantic`)

| rule | severity | fires on |
|---|---|---|
| `extra-allow` | warning | `extra="allow"` / `Extra.allow` |
| `deprecated-validator` | warning | `@validator` / `@root_validator` (v1 decorators under v2) |
| `orm-mode-v1` | warning | `orm_mode = True` (replaced by `from_attributes`) |

### Go / net/http (`go-net-http`)

| rule | severity | fires on |
|---|---|---|
| `server-without-timeouts` | error | `http.ListenAndServe`/`ListenAndServeTLS` or an `http.Server` literal with no read/write/idle timeout |
| `request-without-context` | warning | `http.NewRequest` instead of `http.NewRequestWithContext` |
| `body-without-limit` | warning | `json.NewDecoder(r.Body)` without `http.MaxBytesReader`/`io.LimitReader` in the file |
| `no-graceful-shutdown` | warning | `ListenAndServe` with no `Shutdown`/`signal.Notify` path in the file |

Goroutine cancellation and the default client remain language-pack rules
(`go-goroutine-without-context`, `go-default-http-client`); the pack does not
duplicate them. Race detection needs the toolchain, so it stays a semantic
focus item, not a text claim.

### Go / Gin, Echo, Fiber

| rule | pack(s) | severity | fires on |
|---|---|---|---|
| `cors-wildcard-credentials` | gin, echo, fiber | error | `AllowOrigins`/`AllowAllOrigins` wildcard plus `AllowCredentials: true` |
| `binding-error-discarded` | gin, echo, fiber | error | `_ = c.ShouldBind...` / `_ = c.Bind` / `_ = c.BodyParser` |
| `middleware-after-route` | gin, echo, fiber | warning | `.Use(...)` on a router that already has routes registered on the same receiver |
| `trusted-proxies-unset` | gin | warning | `gin.New()`/`gin.Default()` with no `SetTrustedProxies` |

The route/middleware/CORS matchers are shared helpers in `packs/shared.ts`;
each pack still declares its own rules, fixtures and corpus. Auth and rate
limiting are group-level configuration, so they are semantic focus items; the
`api/*` domain already owns route-without-auth evidence.

### Go / GORM (`gorm`)

| rule | severity | fires on |
|---|---|---|
| `open-error-ignored` | error | `db, _ := gorm.Open(...)` |
| `unscoped-delete` | error | `Unscoped().Delete/Update...` (bypasses soft delete) |
| `auto-migrate-at-startup` | warning | `AutoMigrate` outside a `migrations/` tree |

N+1, `fmt.Sprintf` raw SQL and missing transactions remain database-domain
rules.

### Rust / language (`rust`)

| rule | severity | fires on |
|---|---|---|
| `rust-todo` | error | `todo!`/`unimplemented!` |
| `rust-mem-forget` | warning | `std::mem::forget` |
| `rust-unsafe-without-safety-comment` | warning | an `unsafe` block with no `SAFETY:` note on it or the line above |
| `rust-let-underscore` | error | `let _ = ...` (discarded value, including a `Result`) |
| `rust-silent-error-arm` | error | `Err(_) => {}` |
| `rust-std-mutex-in-async` | warning | `.lock()` on `std::sync::Mutex` in a file that defines an `async fn` |
| `rust-boxed-error` | warning | `-> ... Box<dyn Error>` (type-erased error) |
| `rust-unbounded-channel` | warning | `mpsc::unbounded_channel` |

Panic-on-the-request-path is deliberately **not** a language rule: a binary's
fatal startup `expect` is not the same defect as a handler panic. It lives in
the Axum/Actix packs, path-scoped to `src/**`, and only runs when that
framework is detected.

### Rust / Axum (`axum`) and Actix Web (`actix`)

| rule | pack | severity | fires on |
|---|---|---|---|
| `unwrap-panic` | axum, actix | error | `.unwrap()`/`.expect()` under `src/**` |
| `blocking-in-async` | axum, actix | error | `std::fs::*`, `std::thread::sleep`, `block_on` in a file with `async fn`, unless on a `spawn_blocking`/`web::block` line |
| `client-without-timeout` | axum | warning | `reqwest::Client::new/builder` with no `.timeout(...)` in the file |
| `app-data-deprecated` | actix | warning | `App::new().data(...)` (renamed to `app_data` in v4) |

Extractor order and `IntoResponse` are compiler-enforced, so they are semantic
focus items. SQLx compile-time query coverage (`sqlx::query!` over runtime
`query()`) is a semantic focus item; a text rule would flag legitimate dynamic
SQL.

## Detection

Detection is unchanged: per package root, from a declared dependency, a config
file or a path convention. The packs use the existing manifests:

- FastAPI, SQLAlchemy, Pydantic — `pyproject.toml` (PEP 508 and Poetry),
  `requirements.txt` is not parsed by `manifest.ts` today; a project that only
  declares FastAPI in `requirements.txt` is not detected and therefore not
  claimed `checked` (it has no Python package root either). This is recorded as
  a known limitation of manifest parsing, not a silent clean.
- Go — `go.mod` `require` lines. `net/http` is part of the module, so the pack
  is detected from the `go.mod` convention; a project that uses Gin also
  receives the `net/http` pack, which is correct because both APIs are present.
- Rust — `Cargo.toml` `[dependencies]`.

`detection` is recorded in the report: the evidence column names the manifest
and the dependency that proved the stack.

## Corpus and conformance

Each pack ships at least one clean case (zero findings) and one defect case per
rule with the exact expected `(rule, path)` set. The shared
`STACK_CONFORMANCE_SUITE` executes the corpus through the same `scanStack` the
repository run uses, so a clean case that produces a finding or a defect case
that misses/extra-fires fails registration. `bun scripts/audit-conformance.ts`
also registers every stack rule fixture in the shared registry lint.

## Report

`renderStackSection` now prints an `evidence` column next to status, so a
`checked` row names what proved the stack (`pyproject.toml declares fastapi`).
A detected framework without a pack (`django`, the Rust GUI family)
stays `unchecked` with its framework name and becomes a `stack:<id>` unchecked
zone in the confidence report.

## Acceptance criteria → evidence

| AC | evidence |
|---|---|
| FastAPI, Go net/http/Gin, Rust Axum detected with bad/good cases | `test/nocowboy/audit/stacks/stack-packs-python-go-rust.test.ts` — "FastAPI is detected from pyproject.toml and reported checked", "Go net/http is detected from go.mod and Gin from its dependency", "Axum is detected from Cargo.toml and reported checked"; `stack-packs.test.ts` — "every shipped pack passes its own bad/good fixtures and corpus" |
| FastAPI without response model, Go without timeout/context, Rust unwrap/blocking | same file — "FastAPI without a response model is flagged", "Go without timeouts and without a request context is flagged", "Rust unwrap and blocking calls in async are flagged" |
| Clean cases no FP; unsupported framework `unchecked` | "clean FastAPI, Go net/http and Axum projects produce no finding", "an unsupported Python framework is unchecked with its name" |
| Report stack section with evidence | "the stack report carries the detection evidence" |

## Commands

```
cd packages/opencode && bun run typecheck
cd packages/opencode && bun run script/test-runner.ts nocowboy/audit
bun scripts/audit-conformance.ts
bun scripts/audit-baseline-guard.ts
```

## Rules added to the repository self-audit

None of the new rules fire on this repository: the only Rust source
(`packaging/nocowboy-daemon/src/main.rs`) contains none of the language-pack
patterns, its `Cargo.toml` declares no Axum/Actix, and there is no Go module or
Python package with the framework dependencies. The baseline guard passes with
no entries dropped, so the rules are proven FP=0 on this tree rather than
baselined away.
