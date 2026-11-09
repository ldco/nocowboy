# Trust-boundary validation rule

> Part of the audit contract for v1.23.0. This document is the human-readable
> counterpart of `packages/opencode/src/nocowboy/audit/rules/boundary.ts` and
> the adapters under `packages/opencode/src/nocowboy/audit/languages/boundary/`.

## Description

HTTP routes, IPC channels, tool arguments and MCP calls receive bytes from
outside the process. Type checks do not protect those entry points: a handler
can read `request.body` and pass it on as a typed value without any runtime
check. The boundary rule makes that omission visible as a deterministic,
contract-valid `AuditFinding` with a `file:line` location.

The question is the same at every boundary: **is untrusted input checked
against a non-permissive schema before it is used?** The answer is supplied by a
per-framework adapter, not by an LLM.

Registry entries (appended to `CORE_RULES`):

| language | rule id | version | detector | autofixable |
|---|---|---|---|---|
| `typescript` | `boundary/unvalidated-input` | `1.0.0` | deterministic | false |
| `python` | `boundary/unvalidated-input` | `1.0.0` | deterministic | false |

Findings are `critical`, `confirmed` and deterministic. The stable id includes
the boundary symbol (`http:POST /users`, `tool:team_spawn`, …), so two routes in
one file remain distinct while a moved line does not create a new identity.

## Inventory and adapters

`scanBoundaryFiles(files)` is the test seam; `scanBoundaryProject(root)` walks
production files through `listAuditSourceFiles` (which already excludes
`.nocowboy/**`, `node_modules`, fixtures and build output) and reads only files
that can contain a boundary marker. The prefilter is **derived from the same
catalogue as the adapters** (`languages/boundary/catalog.ts`): extension sets,
HTTP methods, route receivers, MCP tool receiver (`*server.tool` /
`*server.registerTool`) and the unsupported-framework patterns all come from one
place. A framework registered in the catalogue is therefore reachable
from the project scan by construction; there is no second hand-maintained
marker regex.

| kind | frameworks with an adapter | detection |
|---|---|---|
| http | Effect `HttpApiEndpoint`, Express/Fastify/Hono style `app.post` (receivers `app`, `router`, `server`, `fastify`, `api`), Node `http.createServer` | endpoint options, route call + raw input read, request stream/`JSON.parse` |
| ipc | Electron `ipcMain.handle/on`, Node worker `parentPort.on` | channel registration + payload use |
| tool | NoCowboy `Tool.define` / `defineTool` | `parameters` property and its schema expression |
| mcp | MCP SDK `setRequestHandler(CallToolRequestSchema, …)`, any receiver ending in `server` with `.tool`/`.registerTool` (e.g. `mcpServer.tool`) | handler arguments, schema argument/`inputSchema` |

### TypeScript schema dialects

The TypeScript adapter parses with the TypeScript syntax tree and recognises
three dialects:

- `zod` — `z.object`, `z.strictObject`, `z.record`, `z.array`, unions, and any
  other `z.*` constructor;
- `valibot` — `v.object`, `v.partial`, unions, arrays;
- `effect-schema` — `Schema.Struct`, `Schema.Record`, `Schema.Union`,
  `Schema.Array`, and local schema factories such as `parameterSchema(...)`.

A validation point is a call on a schema: `.parse`, `.parseAsync`,
`.safeParse`, `.safeParseAsync`, `Schema.decodeUnknown*`, or a `validate`
middleware. `JSON.parse` is deliberately **not** validation: it produces bytes,
not a checked shape.

### Python pydantic / FastAPI

The Python adapter reads class and route declarations line by line, but
multi-line constructs are collected to balanced parentheses: a route decorator
such as `@app.post(\n "/orders",\n)` and a long `async def` signature both
produce one site.

- a `BaseModel` subclass (or a subclass of one) is a schema;
- annotation validation is **semantic across unions, containers, `Literal`,
  `Annotated` and forward references**, not decided by the outer spelling:
  - scalar/pseudo-scalar leaves (`str`, `int`, `float`, `bool`, `bytes`,
    `datetime`, `date`, `time`, `Decimal`, `UUID`, `EmailStr`, `HttpUrl`) are
    validated by FastAPI, which answers 422 on bad input;
  - a bare PascalCase identifier (`payload: UserCreate`) is an imported
    pydantic model and is validated even when declared in another module;
  - PEP 604 `|` and `typing.Union` validate only when every arm validates:
    `str | None`, `list[int] | None` and `UserCreate | None` are clean, while
    `Dict | None`, `Any | None`, `Mapping | None` and `dict | None` are
    findings;
  - a container/combinator (`list`, `List`, `Sequence`, `tuple`, `set`,
    `Optional`, `dict`, `Dict`, `Mapping`, …) validates only when every type
    argument validates: `list[int]`, `Dict[str, str]` and
    `Optional[list[str]]` are clean; `Dict[str, Any]`, `Optional[dict]`,
    `Union[dict, str]` and `list[dict]` are findings;
  - `Literal[...]` is a validated leaf regardless of its value arguments;
  - `Annotated[X, ...metadata]` validates only `X`; metadata is not a type;
  - forward references (`payload: "UserCreate"`, `Optional["UserCreate"]`) are
    unquoted and parsed recursively;
- `Model.model_validate(...)`, `Model.model_validate_json(...)`,
  `parse_obj_as(Model, ...)` and `TypeAdapter(Model).validate_python(...)` are
  validation points;
- `Request`, an **unannotated parameter** (`async def search(q)`) and an
  `await request.json()` read without a model are unvalidated boundaries and
  remain findings.

### Nested and partial schemas

Schema detection follows chains (`.partial()`, `.annotate()`), records nested
fields whose value is itself a schema, and marks `.partial()` / `Schema.partial`
/ `v.partial` as `partial: true`. A partial schema is still a schema: a valid
partial payload is not flagged. Nested fields are understood both inline
(`profile: z.object(...)`) and by reference (`address: Address` in a pydantic
model).

### Unsupported frameworks

A framework with no adapter is never a silent pass. The catalogue in
`languages/boundary/catalog.ts` recognises Spring, ASP.NET, Laravel, Rails,
Axum, Go `net/http`, NestJS and Koa. Those patterns feed both
`detectUnsupportedBoundaries` and `hasBoundaryMarker`, so a NestJS `.ts`
controller survives the project prefilter and produces an
`unsupported-framework` entry in the coverage section (path, line, framework,
language, kind). Adding an adapter removes the markers from the catalogue and
adds a real analysis path.

## Allowlist

`scripts/audit-boundary-allowlist.json` contains explicit exceptions:

```json
{
  "allow": [
    {
      "path": "packages/opencode/src/nocowboy/mcp/proxy.ts",
      "kind": "http",
      "symbol": "createServer",
      "reason": "Transparent JSON-RPC relay: the spawned MCP server owns the request schema."
    }
  ]
}
```

`parseBoundaryAllowlist` rejects an entry without a path, an invalid kind, or a
reason shorter than 12 characters. Matching is exact on path plus the optional
kind/symbol filters; a near miss does not suppress a finding. The allowlist file
is loaded by `loadBoundaryAllowlist` and validated by the boundary test suite.

## Baseline

`scripts/audit-boundary-baseline.json` is a tracked `AuditBaseline` (the same
format and comparison code as `scripts/audit-baseline.json`, but a separate
file so the graph baseline is never rewritten by this rule). Existing boundaries
are accepted by stable id; a new unvalidated boundary is a new finding and fails
the ratchet. The baseline is generated from `writeBaseline` and is append-only in
purpose: removing an entry is allowed only after the boundary is actually fixed.

The targeted test compares a fresh scan with the checked-in baseline and
asserts that `newFindings` is empty on the current tree.

Regenerate the baseline in the trunk, never in a clean git worktree: the scan
walks the filesystem, so an untracked source tree (`packaging/mcp-servers/**` is
gitignored) is only visible from the trunk and would otherwise appear as new
findings.

## Usage

```ts
import {
  scanBoundaryProject,
  loadBoundaryAllowlist,
  loadBoundaryBaseline,
  compareBoundaryBaseline,
  BOUNDARY_ALLOWLIST_PATH,
  BOUNDARY_BASELINE_PATH,
} from "@/nocowboy/audit/rules/boundary"
import { join } from "node:path"

const root = process.cwd()
const allowlist = loadBoundaryAllowlist(join(root, BOUNDARY_ALLOWLIST_PATH))
const result = scanBoundaryProject(root, { allowlist })
const comparison = compareBoundaryBaseline(result.findings, loadBoundaryBaseline(join(root, BOUNDARY_BASELINE_PATH)))

console.log(result.coverage.frameworks) // supported adapters and per-framework site counts
console.log(result.coverage.unsupported) // unsupported-framework entries
console.log(comparison.newFindings) // must be empty for a passing ratchet
```

The result contains:

| field | meaning |
|---|---|
| `findings` | unvalidated boundaries after the allowlist, as `AuditFinding` |
| `sites` | every detected boundary, validated or not (the inventory) |
| `allowlisted` | suppressed sites with the matched entry and justification |
| `coverage.frameworks` | framework/language, `supported`, site and finding counts |
| `coverage.unsupported` | frameworks recognised but not adapted |
| `coverage.adapters` | adapter ids used (`typescript`, `python`) |

## Tests

`packages/opencode/test/nocowboy/audit/boundary/boundary.test.ts` and fixtures
cover:

- HTTP, IPC, tool-args and MCP unvalidated fixtures → one critical `${path}:${line}` finding each;
- zod and pydantic symmetry: both unvalidated fixtures flag, both validated
  fixtures are clean;
- schema-present boundaries (`zod`, Effect `HttpApi`, IPC, tool, MCP) are clean;
- justified allowlist suppresses exactly one boundary; wrong kind/symbol and
  missing justification do not;
- the repository allowlist loads and every entry names an existing file;
- a fresh scan has no finding above the tracked baseline;
- a Spring fixture yields `unsupported-framework` coverage and no finding;
- a NestJS controller scanned through `scanBoundaryProject` yields
  `unsupported-framework` coverage, and an `api.post` unvalidated route scanned
  through the same project path yields a critical finding;
- a declared zod schema without a parse call is still a finding, while a
  partial schema used as an endpoint payload is clean without a parse call;
- imported model, scalar and typed-container annotations are validated and not
  flagged, while permissive containers (`Dict[str, Any]`, `Optional[dict]`,
  `Union[dict, str]`, `list[dict]`), an unannotated parameter
  (`async def search(q)`) and a `dict`/`request.json()` body remain findings;
- a multiline `@app.post(...)` decorator produces one clean site;
- nested zod/pydantic schemas and a valid partial zod schema are understood;
- the rule is registered for `typescript` and `python` in `CORE_RULES`.

## Re-verification after audit #2

Re-checked on 2026-11-09. Audit #2 reopened this feature because its
`{ type: "test" }` directive was compiled to
`bun test '<repo-root-relative path>'` and executed with cwd = the repository
root, where the root `bunfig.toml` sets
`[test] root = "./do-not-run-tests-from-root"`; bun exits 1 before scanning:

```
Failed to scan non-existent root directory for tests: ".../do-not-run-tests-from-root"
```

The failure was the *cwd*, not the rule. `compileVerify`
(`packages/opencode/src/nocowboy/roadmap/verify.ts`) now derives the owning
workspace package and compiles the directive to run from there, so this
feature's entry uses
`cd packages/opencode && bun test test/nocowboy/audit/boundary/boundary.test.ts`.
No source change under `src/nocowboy/audit/` was needed.

Evidence on this tree (`packages/opencode` as cwd where applicable):

| command (from the repository root) | result |
|---|---|
| `cd packages/opencode && bun test test/nocowboy/audit/boundary/boundary.test.ts` | exit 0 — 37 pass, 0 fail, 191 `expect()` calls |
| `test -f` on `rules/boundary.ts`, `languages/boundary/{catalog,typescript,python}.ts`, `scripts/audit-boundary-{allowlist,baseline}.json`, this document | all 7 present |
| `cd packages/opencode && bun run typecheck` | exit 0 (`tsgo --noEmit`, no output) |

The same boundary suite also passes in the trunk checkout (`37 pass, 0 fail`),
which is the only tree where the gitignored `packaging/mcp-servers/**` baseline
entries are scannable; the worktree run still reports `comparison.newFindings`
empty, it simply sees fewer pre-existing boundaries.

Acceptance criteria → assertions:

| AC | assertion |
|---|---|
| HTTP/IPC/tool-args/MCP without validation → one `critical`, `confirmed`, deterministic `file:line` finding | `test/nocowboy/audit/boundary/boundary.test.ts:49-74` (cases `:50-56`, assertions `:61-72`) |
| TS zod and Python pydantic are symmetric | `:78-88` (same rule id and `critical` severity for both); validated pair clean and naming the schema `:125-134` |
| A boundary with a schema is clean | `:153-160` (zod, Effect `HttpApi`, IPC, tool, MCP fixtures) |
| The allowlist excludes only with a justification | `:166-180` suppresses exactly the match; `:182-191` wrong kind/symbol does not; `:193-200` missing or `<12`-char reason is rejected by `parseBoundaryAllowlist`; `:202-211` repo allowlist loads and every path exists |
| No false positive above the tracked baseline | `:214-229` — `comparison.newFindings` is `[]` and `comparison.ok` is `true` over `scanBoundaryProject(ROOT)` |
| A framework without an adapter yields `unsupported-framework`, not a silent pass | `:233-241` (Spring fixture, no finding, `supported: false`), `:346-371` (NestJS controller through `scanBoundaryProject`); catalogue `languages/boundary/catalog.ts:94-159` |
| Nested and partial schemas are understood | `:432-464` — nested zod fields `:438-441`, valid partial zod not flagged `:444-452`, nested pydantic fields `:454-463`; implementation `languages/boundary/typescript.ts:216-271`, `python.ts:329-332` |
| Declared schema is not validation by itself | `:137-151` — declared-but-unparsed is a finding, partial endpoint payload is clean |
