# Harness audit scope (v1.26.5)

Audit #2 now has two shapes:

- **Full completion audit** — runs when the run has nothing actionable left (and
  for a manual `roadmap_audit` run). It verifies every done + merged feature and
  is the **only** mode that promotes `merged → done`.
- **Scoped boundary audit** — runs at a dependency boundary (merged work waits,
  but actionable work remains). It verifies only the merged features no passing
  audit covers yet plus their declared one-hop dependents. Its PASS is an early
  signal: it records the verdict and never promotes. A FAIL routes exactly the
  affected features back.

Before this change every drain ran the full `verify-roadmap --all` sweep, so a
run with several dependency boundaries paid the whole-roadmap price several
times.

## What changed

| File | Change |
|---|---|
| `packages/opencode/src/nocowboy/roadmap/audit-scope.ts` (new) | Pure, deterministic scope computation: full = all done+merged; scoped = merged-since-last-passing-audit + declared one-hop dependents that are done/merged. Also exports directive counting and audit-coverage checks. |
| `packages/opencode/src/nocowboy/roadmap/audit.ts` | `AuditInput.mode` (`full`/`scoped`); scoped runner that executes only the scope's directives in-process (no whole-project verifier, no code audit, no full report); scope + metrics (`scopeSize`, `directives`, `durationMs`, run counters) recorded on every verdict; a durable per-project metrics ledger under the harness data dir; explicit skipped-directive rendering; `formatResult` labels a scoped verdict as scoped/early-signal and never as a roadmap-wide PASS. |
| `packages/opencode/src/nocowboy/roadmap/archive.ts` | `ReviewAudit` carries `mode` + `scope`; `settleReviews` gained `only` and `promote`. With `promote: false` it records the scoped verdict on the in-scope merged rows without changing their status; only a promoting (full) PASS archives. |
| `packages/opencode/src/nocowboy/session/goal.ts` | A scoped verdict is stored on the goal (`mode`, `scope`) but does not clear `mergedSinceAudit`; `auditAttemptNeeded` is keyed by (HEAD, done, mode), so one verdict per HEAD per mode and an interrupted attempt is still retried. |
| `packages/opencode/src/nocowboy/session/autopilot.ts` | Readiness treats a merged item whose own proof passed an audit (full or scoped) as satisfying a dependency **for scheduling**; the status stays `merged` and `done` still requires the full sweep. Without this a boundary could never release after a scoped audit. New scoped PASS/FAIL texts. |
| `packages/opencode/src/nocowboy/tool/roadmap-audit.ts` | Optional `scope: "full" \| "scoped"` (default full). Refusal while `in_progress`/`in_review` stays and now lists the exact directives that would be skipped; the forced path renders the same list. Status shows the last audit's mode/scope and the recorded run counters. |
| `packages/opencode/test/nocowboy/roadmap-audit-scope.test.ts` (new) | Scope computation, full-vs-scoped promotion, scoped failure routing, skipped directives, metrics, boundary routing/readiness, one-verdict-per-HEAD tests. |
| `packages/opencode/test/nocowboy/roadmap-audit-tool.test.ts` | Updated for the intentional behavior change (pre-flight is scoped and does not promote) and extended to assert the explicit skipped-directive list on refusal. |

## Design notes

- **Scope is durable evidence.** A scoped PASS is written on each in-scope
  merged row (`review.audit.mode = "scoped"`). A later boundary does not
  re-verify that row; it re-verifies it only when a new merge pulls it in as a
  one-hop dependent. The full audit still checks all merged rows and overwrites
  the record with the completion verdict.
- **One verdict per HEAD.** `auditAttemptNeeded` compares `(head, done, mode)`.
  A scoped verdict does not block the completion audit at the same HEAD, and an
  interrupted attempt (cancel/timeout/signal) is retried because it proved
  nothing.
- **Metrics never dirty the repo.** Counters live in
  `NOCOWBOY_AUDIT_METRICS_DIR` (default: harness data dir), keyed by project
  root: total/full/scoped runs plus the last duration. Each `AuditRun` also
  carries `metrics` for the current run.
- **Refusals stay fail-closed.** `in_progress`/`in_review` still refuse
  (unless forced), and the refusal now names the directives that were not run,
  so a later PASS cannot imply coverage it did not have.

## Acceptance criteria — evidence

| AC | Status | Evidence |
|---|---|---|
| 1. Full sweep at run end; only it promotes merged→done. | met | `roadmap-audit-scope.test.ts` › "the full completion audit is the only mode that promotes": scoped run leaves `status: merged` and `promoted: []`; the following full run promotes it. `runIfDue` chooses `full` exactly when `summary.actionable.length === 0` ("the completion boundary runs the full sweep and promotes"). |
| 2. Boundary scoped audit covers only merged-since-last + dependents; scope recorded. | met | `computeAuditScope` tests assert `mergedSinceLast: ["m-new"]`, `dependents: ["dep-done"]`, feature set excludes unrelated/audited/planned rows, and the function is deterministic. `run()` writes `scope` into `ReviewAudit` and returns it on `AuditRun`; tests assert it lands on the row (`review.audit.scope.features`). |
| 3. No full `--all` on every boundary; measurement proves the reduction. | met | Scoped runs never spawn the project verifier (test asserts the `verifier-ran` marker does not exist). Directive measurement: 1 merged + 20 done rows → scoped `metrics.directives === 1` while `countDirectives(..., full scope) > 1` (21); the pure test asserts scoped count < full count strictly. |
| 4. `in_progress`/`in_review` still refuse; skipped directives listed; scoped PASS never reported as full PASS. | met | Tool refusal test asserts `metadata.ok === false` plus "Directives this audit would NOT run" with both skipped commands. `formatResult` emits "Scoped roadmap audit (audit #2, dependency boundary)" and "early signal"; tests assert the scoped FAIL output does not contain "Roadmap-wide audit". |
| 5. One verdict per HEAD; tests cover scope/full/promotion. | met | `auditAttemptNeeded` tests: scoped verdict at same HEAD/done is not replayed, full may still run, interrupted retries, changed HEAD re-arms. Integration: second `runIfDue` at the same HEAD returns `ran: false`; a new merge at a new HEAD re-arms with only the new merge in scope. |

## Verification (raw results)

Targeted tests, from `packages/opencode`:

```
$ bun test test/nocowboy/roadmap-audit-scope.test.ts test/nocowboy/roadmap-audit-tool.test.ts test/nocowboy/autopilot.test.ts test/nocowboy/goal.test.ts test/nocowboy/archive.test.ts test/nocowboy/roadmap-lifecycle.e2e.test.ts

 190 pass
 0 fail
 764 expect() calls
Ran 190 tests across 6 files. [7.90s]
```

New suite alone (`roadmap-audit-scope.test.ts`): 18 pass, 0 fail.

Typecheck, from the repo root:

```
$ bun run typecheck
 Tasks:    14 successful, 14 total
Cached:    13 cached, 14 total
  Time:    6.832s
```

## Residual notes

- The scoped audit executes directives in-process (compiled from the roadmap's
  `verify` forms). Directives the harness cannot run (`agent`/`overseer`/
  `reviewer` or malformed entries) are listed under `skipped directives`
  instead of being silently ignored or treated as passes.
- Scheduling now accepts a merged dependency whose proof passed an audit. This
  is a deliberate, narrow extension: the item is never `done`, cannot satisfy
  the run-completion gate (which requires `merged.length === 0`), and the full
  sweep still re-verifies it before promotion.
- `docs/roadmap.json`, `docs/ROADMAP.md`, `CHANGELOG.md` were not edited in this
  worktree, as required; the trunk owns derived roadmap docs.
