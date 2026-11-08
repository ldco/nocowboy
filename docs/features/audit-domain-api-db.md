# Audit domain — API and database

The API is the contract and the database is the data layer. The audit already
had route-level boundary checks and asset-level SQL checks; this feature adds
the whole surface: every API style, the OpenAPI contract, migrations, indexes,
data access, ORM conventions and the manual controls a static scan cannot run.

```
packages/opencode/src/nocowboy/audit/
  contract/api.ts                 API rule catalog, orchestrator, `api` report section
  contract/api/
    openapi.ts                    OpenAPI/Swagger parser + contract checks + breaking changes
    graphql.ts                    SDL parser: types, fields, args, directives, server policy
    grpc.ts                       .proto parser + client deadline/retry checks
    routes.ts                     REST routes: auth middleware, error status
    trpc.ts                       tRPC procedures: auth convention, input schema
    realtime.ts                   WebSocket auth/backpressure, webhook signature/replay
    config.ts                     CORS wildcard + credentials
  contract/db/
    sql.ts                        DDL parser: tables, columns, FKs, indexes, migrations
    orms.ts                       Prisma, Drizzle, SQLAlchemy, GORM, ActiveRecord, EF adapters
    common.ts                     shared N+1, raw SQL, transaction and rollback checks
    pool.ts                       connection-pool bounds
    index.ts                      DB orchestrator, coverage, manual controls
  contract/domain/                shared source primitives and coverage types
  rules/database.ts               DB rule catalog, runner, `db` report section
  report.ts                       `renderDomainSection` (coverage + evidence + attestation)
scripts/api-db-audit.ts           CLI: prints both sections, exit 1 on an FP=0-proven finding
```

Every rule is registered in `CORE_RULES` through the existing registry
(`(language, ruleId)` keyed, append-only, non-blocking) and emits the unified
`AuditFinding`. Findings are `hypothesis`: the adapters prove the source
declaration, not the runtime.

## API rules (23)

| rule id | defect |
|---|---|
| `api/openapi-missing-schema` | request/response body with no schema |
| `api/breaking-change` | removed endpoint/response/property, changed response type, newly required request field (vs `*.baseline.*` spec) |
| `api/unversioned` | spec declares no version (`info.version` missing/`0.0.0`) |
| `api/content-type` | request body accepts `*/*` |
| `api/mass-assignment` | write body with `additionalProperties: true` or no properties |
| `api/rest-missing-pagination` | collection GET without `limit/offset/page/cursor/…` |
| `api/rest-missing-idempotency` | POST create (201) without `Idempotency-Key` |
| `api/rest-error-shape` | operation without a shaped 4xx/5xx response |
| `api/rest-error-status` | REST handler returns a 2xx status with an error body |
| `api/route-without-auth` | route without auth middleware while the app uses an auth convention |
| `api/graphql-field-without-auth` | non-scalar operation field without an auth directive while the schema uses auth |
| `api/graphql-missing-pagination` | list field with no pagination argument |
| `api/graphql-no-depth-limit` | GraphQL server config without `depthLimit`/`maxDepth`/depth validation |
| `api/graphql-introspection-enabled` | `introspection: true` |
| `api/grpc-missing-deadline` | gRPC call without `deadline`/`timeout` |
| `api/grpc-missing-retry` | gRPC client without retry/backoff/service config |
| `api/trpc-mutation-without-auth` | public mutation in a router with a protected-procedure convention |
| `api/trpc-input-missing-schema` | procedure with no `.input(...)` |
| `api/websocket-unauthenticated` | connection handler with no auth/token/jwt/session check |
| `api/websocket-no-backpressure` | send inside a loop without `bufferedAmount`/`readyState` |
| `api/webhook-unverified` | webhook handler with no signature/HMAC verification |
| `api/webhook-replay` | verified webhook with no timestamp/nonce/event-id replay guard |
| `api/cors-wildcard-credentials` | wildcard/reflected origin with `credentials: true` |

GraphQL N+1 is not duplicated: a resolver loop is the same defect as an ORM
loop and is caught by `db/n-plus-one` when the resolver calls the data layer
(covered by a test with a Prisma-backed resolver).

## Database rules (34 registry entries)

| rule id | languages | defect |
|---|---|---|
| `db/destructive-migration` | sql | `DROP TABLE/COLUMN`, `TRUNCATE`, unqualified `DELETE`, column type change |
| `db/missing-index` | sql, typescript, python, csharp | foreign key without a leading index (SQL, Prisma/Drizzle, SQLAlchemy, EF) |
| `db/migration-without-transaction` | sql | multiple DDL statements with no `BEGIN/COMMIT` |
| `db/weak-isolation` | sql | `READ UNCOMMITTED` |
| `db/raw-sql` | sql, typescript, python, go, ruby, csharp | dynamic SQL / ORM escape hatch with interpolation |
| `db/schema-drift` | sql, typescript, python | ORM model and database schema disagree: missing table or missing columns; inline DDL counts as schema |
| `db/n-plus-one` | typescript, python, go, ruby, csharp | data-layer call inside a loop |
| `db/missing-transaction` | typescript, python, go, ruby, csharp | several writes without a transaction boundary |
| `db/migration-without-rollback` | python, ruby, csharp | `upgrade/up` without `downgrade/down/change` |
| `db/unbounded-connection-pool` | typescript, python, go | pool with no `max`/`connectionLimit`/`pool_size`/`SetMaxOpenConns` |
| `db/hard-delete-with-soft-delete` | sql, any | hard `DELETE` of a table/model that declares `deleted_at` |

ORM coverage: Prisma, Drizzle, SQLAlchemy, GORM, ActiveRecord, EF Core. A
detected ORM/API style with no adapter (TypeORM, Sequelize, Knex, MikroORM,
Mongoose, Hibernate/JPA, Diesel; SOAP/WSDL, JSON-RPC, MQTT, AMQP) is reported
as `unchecked` in the section — never silently passed.

Retention, backup/restore and the production migration/rollback plan are
manual controls: the report prints them under `attestation required`.

## Blocking policy

A domain rule may block only when its clean fixture produces **zero** findings.
The rule catalog marks those rules `blockingEligible`; the test suite carries a
`CLEAN_PROOF` map from every eligible rule to its clean fixture and asserts
silence. `scripts/api-db-audit.ts` exits 1 only for findings of eligible rules.
No domain rule is registered as a hard merge gate: the shared gate requires a
clean-corpus case in `precision/policy.ts`, which is a separate, explicit
promotion. N+1 is deliberately reported but not blocking: a paginated loop and
a migration loop are textually indistinguishable from N+1, so the rule keeps
`hypothesis` posture instead of gating.

## Acceptance criteria → evidence

| AC | Evidence |
|---|---|
| Each API style has defect and clean cases | `test/nocowboy/audit/api-db/api-db.test.ts` → “API styles: defect and clean cases” loops all six styles over `fixtures/api/<style>/{bad,good}` |
| Each supported DB has defect and clean cases | Same file → “database adapters: defect and clean cases” loops `sql, prisma, drizzle, sqlalchemy, gorm, activerecord, ef` over `fixtures/db/<adapter>/{bad,good}` |
| Destructive migration detected | “required defect classes → destructive migration …” + `fixtures/db/sql/bad/migrations/001_bad.sql` |
| Missing index detected | “missing foreign-key index …” + SQL/Prisma/Drizzle/SQLAlchemy/EF bad fixtures |
| N+1 detected | “N+1 is detected for every supported ORM” + “a GraphQL resolver loop is caught by the shared N+1 rule” |
| Schema drift detected | “schema drift between the ORM model and migrations” + `fixtures/db/drift/{bad,good}` |
| Breaking API change detected | “a breaking OpenAPI change is detected; a compatible change is not” + `fixtures/api/breaking/{bad,good}` |
| Missing auth on route and field | “missing auth is detected on a REST route and on a GraphQL field” |
| Blocking only when FP = 0 | “blocking is allowed only with zero false positives” (CLEAN_PROOF) + CLI gate |
| Report has `api` and `db` sections with evidence | “report sections carry coverage, evidence and attestation” calls `renderApiSection`/`renderDatabaseSection` and asserts `evidence:`, coverage rows, manual controls and the blocking line |
| Unsupported DB/style is `unchecked` | “unsupported surfaces are unchecked, never silently passed” (TypeORM, SOAP/WSDL, unparseable OpenAPI) |
| Tests per class | 48 tests in `api-db.test.ts`; the full audit suite is 48 files |

## How to run

```bash
cd packages/opencode
bun run typecheck
bun run script/test-runner.ts nocowboy/audit
bun run script/test-runner.ts nocowboy/audit/api-db

# human report on the current tree
cd ../..
bun scripts/api-db-audit.ts
```

`bun scripts/api-db-audit.ts` prints the `api:` and `db:` sections with
coverage, evidence, unchecked surfaces and attestation controls. Its exit code
is 1 when a proven rule (clean fixture FP = 0) produced a finding.

`scripts/audit-baseline.json` records only this module's graph findings: the
adapter-dispatch helpers in `contract/db/orms.ts` that the graph cannot resolve
through `adapter.analyze(...)`. It deliberately does not contain the three
pre-existing `graph/dead-exports` entries for `session/router.ts`
(`RouteDropReason`, `RouteVerdict`, `HandoffTargetResolution`): those exist on
the trunk independently of this item and are owned by the trunk wave, so this
item does not absorb them into its baseline.
