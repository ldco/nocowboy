# Contract drift — tools, events, permissions, roadmap verify

RENAR rule 2: code is not the source of truth — when code and contract
disagree, the contract wins, and the disagreement must be visible. This
feature adds the deterministic detectors for the contracts the harness keeps.
It is the cheapest class of findings with direct impact on real bugs, because
each one is a registry entry or a proof directive that stopped matching the
tree.

```
packages/opencode/src/nocowboy/audit/
  rules/contract.ts        rule metadata + detectors + runContractAudit
  contract/
    files.ts               tree walker, module resolution, text-file policy
    text.ts                balanced regions, top-level splitting, line lookup
    typescript.ts          tool / permission / event / command / skill adapter
    roadmap.ts             verify-directive adapter (done + merged items)
    python.ts              FastAPI body-schema adapter
    go.ts                  http.ResponseWriter handler/registration adapter
    manifests.ts           local-path reference adapter for every manifest
    allowlist.ts           reviewed exceptions with mandatory justification
scripts/contract-audit.ts  runner: exit 1 on a critical/error finding
```

`runContractAudit(root, { allowlist? })` walks the tree once, builds facts with
the adapters and emits the unified `AuditFinding`. Rules are registered in
`CORE_RULES` (language `any`, append-only; they sit before the language-pack
tail because the packs are the catalog tail by contract).

## Rules

| rule id | severity | finding |
|---|---|---|
| `contract/tool-permission` | critical / error / warning | tool with no permission entry; permission with no tool; `Tool.define` without an `execute` handler |
| `contract/event-subscriber` | warning | event published with no in-repo subscriber; subscriber for an event nothing publishes |
| `contract/command-registry` | error / warning | command/skill registry entry whose file is missing; file the registry never imports |
| `contract/roadmap-verify` | critical / error | done/merged item with no runnable verify; verify directive naming a missing path or command |
| `contract/roadmap-task-drift` | error / warning | in_progress item with no live task; task done before a merge (only a completion newer than the roadmap's own reopen counts); two tasks for one item |
| `contract/python-route-without-schema` | warning | FastAPI POST/PUT/PATCH handler with no body model |
| `contract/go-handler-not-registered` | warning | `http.ResponseWriter` handler no routing call names |
| `contract/manifest-missing-local-target` | error | manifest local reference that resolves to nothing |

A rule family covers several defects; the stable id stays distinct because the
`symbol` encodes the direction (`beta:permission`, `beta:handler`,
`session.idle:emit`, `session.ghost:subscriber`, `feature:empty-verify`).

The roadmap rules are the 2026-11-06 guard: four items were promoted to `done`
with `verify: []`, so nothing could fail. `contract/roadmap-verify` uses
the same `runnableVerifyCount` gate as the roadmap verifier, and the fixture
`test/nocowboy/audit/contract/fixtures/roadmap/incident-2026-11-06` reproduces
that incident exactly (merged item, empty verify, caught as critical).

## Adapters, not language-specific rules

The TypeScript registry adapter is one adapter, not the model. Every rule
consumes facts; another language adds an adapter under `audit/contract/` and
reuses the same detectors.

- **TypeScript** — `Tool.define` (with multiline type arguments), the
  permission `Schema.Struct`, bus
  `BusEvent.define`/`Bus.publish`/`bus.publish`/`Bus.subscribe`, `commands =
  [...]` with its transitive import graph (static and dynamic, including `@/`
  aliases), and `BUILTIN_SKILLS`. A tool's permission binding is the inline
  `permission: "…"` its body (or, for a single-tool file, its helpers) asks
  for; the id is only a fallback when that id is a declared permission key.
  Custom keys are valid bindings because the config schema accepts them
  through its rest record.
- **Python** — every dotted route decorator (`@router.post`, `@app.put`, …).
  A body method counts as schema-validated when a handler parameter is
  annotated with a non-primitive body type; `Query`/`Path`/`Header`/`Depends`
  and primitive parameters do not count.
- **Go** — a handler accepts `http.ResponseWriter`; it is registered when its
  identifier appears inside a routing call (`HandleFunc`, `Handle`,
  `HandlerFunc`, `router.GET`, …). Reflection-based registration remains a
  hypothesis, which is why the rule's confidence is conservative.
- **Manifests** — `package.json` (`file:`/`link:`, literal workspace globs),
  `pyproject.toml`/`Cargo.toml` (`path =`), `go.mod` (local `replace`),
  `pom.xml` (`module`, `systemPath`), `build.gradle(.kts)` (`include`),
  `composer.json` (path repositories), `Gemfile` (`path:`), `*.csproj`
  (`ProjectReference`, `HintPath`).

## Event sinks

An `emit without a subscriber` finding means nothing in the tree consumes the
event. A global `subscribeAll` sink — the HTTP event-replay log
(`event-replay.ts`) and the plugin event hook both use it — receives **every**
event, so per-type emit checks are satisfied while such a sink exists. The
`subscriber without emit` direction stays active. A repository without a global
sink (the fixtures) still reports an emit with no subscriber.

## Source masking

Call-site detection runs against a code mask: comment text and string/template
literals are excluded, so documentation like ``Tool.define(SOME_ID, …)`` or a
message template that mentions `Bus.publish` is not a registration. Argument
parsing still reads the raw source, because the tool id and the event type are
string literals inside a real call. A dynamic id (`ShellID.ToolID`) stays
unresolved rather than guessed.

## Unresolved is coverage, not a finding

A scan is structural, never an execution. A dynamic tool id, an event
reference that matches no definition, or a roadmap file that does not parse is
recorded in `coverage.unresolved` / `coverage.parseErrors`. It is never turned
into a guessed finding: a false positive costs more trust than a missed
pattern, and the coverage list keeps the miss visible.

Test and fixture directories are outside the production contract scope: a
throwaway `Tool.define` in a test is not a registry entry. A fixture root
passed directly to the audit has no such path segment, so its files are
scanned.

## Allowlist

`contract/allowlist.ts` holds reviewed exceptions. Every entry names a rule, a
target and a written justification; `validateAllowlist` rejects a missing or
too-short reason and duplicate targets, and `createAllowlist` throws before the
audit runs. The list is calibrated: it holds twelve harness-internal control
tools (`goal_set`, `plan_exit`, `worktree`, `team_spawn`, `complete_task`,
`check`, `escalate`, `invalid`, `task_status`, `roadmap_audit`, `suggest`,
`goal_clear`) that operate on state the session already owns and therefore ask
for no permission key. Each entry suppresses exactly one finding, and the real
repository regression test asserts that equality — there are no wildcards, no
dead entries and no whole-rule suppression.

## Running

```
bun scripts/contract-audit.ts        # exit 1 on a critical/error finding
bun run --cwd packages/opencode test nocowboy/audit/contract
```

Fixtures under `packages/opencode/test/nocowboy/audit/contract/fixtures/`
provide a drift and a clean case for every rule, including an alias-imported
command registry and a global event sink. The test suite asserts that the union
of drift fixtures exercises every registered rule, so a rule cannot ship
without a reproducing tree.

A real-repository regression test runs `runContractAudit(<repo root>)` and pins
the exact finding set (zero). It also asserts the calibrated allowlist size,
the single resolved-unresolved entry (`ShellID.ToolID`), and the absence of the
tool/command false positives: `write`, `bash`, `todowrite`, `question`,
`repo_clone`, `repo_overview`, `agent_manager`, `TuiThreadCommand`,
`AttachCommand`.

## Re-verification after audit #2 (2026-11-09)

Audit #2 re-opened this item for two independent reasons.

### (a) the command directive ran from the repo root

The directive was `bun test packages/opencode/test/…` executed with the
repository root as cwd, where bun's `[test] root` guard refuses to scan
(`Failed to scan non-existent root directory for tests: …/do-not-run-tests-from-root`).
Nothing about the rule was involved. The compiler now runs `{type:"cmd"}` verify
directives with the package as cwd and the roadmap carries
`cd packages/opencode && bun test test/nocowboy/audit/contract/contract.test.ts`.

### (b) the drift rule flagged the items the audit itself had returned

`contract/roadmap-task-drift` read `<root>/.nutausik/nutausik.db`, kept rows with
`archived_at IS NULL`, and considered a linked task "live" only when its status
was one of `planning | active | blocked | review`. An `in_progress` roadmap item
whose linked task sat in `done` was therefore reported as
"in_progress with no live NUTAUSIK task" — and the same pair also produced
"task is done, but roadmap item is not merged".

The state that produced the finding is created by the harness, not by drift:
`settleReviews()` returns a `merged` item that failed verification to
`in_progress` and attaches the repair plan (`remediation.at`, or
`review.failed_at`), but the task keeps the `done` stamp of the attempt that
failed. Nothing restarts it automatically — a restart would have to invent
goals nobody wrote (QG-0), so the audit cannot do it. Every later audit then
re-read the returned items as drift: verification could never pass again, which
is a deadlock, not a contract defect. Widening the allowlist is not the answer
either: the entries are per-target and per-rule, they carry written
justifications, the regression asserts one finding per entry, and suppressing
87 live roadmap items would have hidden real drift instead of modelling the
state the roadmap already records.

A second defect made the regression silent instead of red: `REPO` is the
worktree root, but `.nutausik/` is gitignored, so a linked worktree starts a
fresh database (0 tasks) while the project's task history stays in the main
checkout. The regression was green because it read no tasks at all.

### Fix

- `audit/contract/roadmap.ts` — `TrackedRoadmapFeature` now carries
  `reopenedAt`: the latest `remediation.at` / `review.failed_at` that no later
  `review.completed_at` superseded. That is the roadmap's own record that the
  item was returned by a failed verification.
- `audit/contract/task-drift.ts` — a reopened item is a work queue, not a claim
  of execution, so rule 1 skips it. Rule 2 keeps its teeth: a task completion
  *after* the reopen is still a second "done" board and is reported; a
  completion at or before the reopen is the attempt the verifier rejected.
  Task facts now carry `completed_at` for that comparison.
- `audit/rules/contract.ts` — `taskRoot` option names where the project board
  lives (default: the audited root). The regression passes the main checkout
  resolved via `git rev-parse --git-common-dir`, and asserts that a board which
  exists but reads as empty fails the test instead of passing vacuously.
- Fixture `fixtures/roadmap/task-drift-reopened` pins the three cases: the
  rejected attempt, the queued item with no task, the re-completion after the
  reopen, and an item nobody returned. Only the last two are findings.

### Evidence

Run from `packages/opencode`:

```
$ bun test test/nocowboy/audit/contract/contract.test.ts
 37 pass
 0 fail
 122 expect() calls
Ran 37 tests across 1 file. [4.72s]

$ bun run typecheck      # tsgo --noEmit
EXIT: 0
```

Before/after on a deterministic reproduction of the audit-#2-FAIL state (the
ten `merged` items that carry a live linked task in the project board, returned
to `in_progress` with `remediation.at = 2026-11-09T18:24:28.818Z` while their
tasks keep `status = done`):

| state | old rule | new rule |
|---|---|---|
| completions stamped before the reopen | 20 findings (10 × "no live task" + "done, but not merged") | 0 |
| completions stamped after the reopen | 20 findings | 10 findings ("done, but not merged" — the genuine second board) |

The real repository audit reads 259 tasks and reports no findings; the reported
35 pass / 1 fail run is reproduced by the table's first row.
