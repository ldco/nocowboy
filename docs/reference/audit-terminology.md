# Audit terminology (canonical)

One product surface, one word per thing. This file is the single source of truth
for the review, audit, scan and verify vocabulary. When a string, a command, a
label or a comment disagrees with this page, the page wins.

The problem it fixes: the word "audit" named a 0-LLM detector run, a per-merge
gate, a whole-roadmap gate and a menu button at the same time, and the word
"review" named both an LLM review and a status transition. Callers could not tell
whether a run costs tokens, and `merged` was read as "reviewed and finished".

## Dictionary

| Term | LLM | When | Scope | Consequence | Artifact |
|---|---:|---|---|---|---|
| **item-review** | yes | before merge, in the item worktree | the item against its AC/spec | APPROVED or REJECTED; no code edits | reviewer verdict in the chat and review trail |
| **merge-gate** (formerly "audit #1") | **0** | at merge | changed files + one-hop; post-merge level-A verify + merge integrity | the merge is allowed or rejected | review-trail entry; **no separate report** |
| **batch-review** | **yes** | after a batch merge (or on an integration branch before trunk) | combined diff of the batch + one-hop interaction zone + shared contracts (types, API, DB, i18n, permissions) | blocks the next batch/merge; re-opens the affected items | reviewer verdict + findings |
| **completion-audit** (formerly "audit #2", `roadmap-audit`) | **0** | when the roadmap run has drained | every merged/done feature + the recorded `batch-review` verdicts | `merged` -> `done`, or back to `in_progress`; single-flight | `docs/audit/<date>-completion-audit.md` (+ sidecars) |
| **project-audit** (the former "full audit") | yes (Codex-level); 0 today by default | any time, ad hoc | the whole project at the current HEAD | promotes nothing; findings go to triage | `docs/audit/<date>-project-audit.md` (+ JSON/SARIF) |
| **diff-review** (`local-review`, `local-review-uncommitted`) | yes | any time | the branch diff or uncommitted changes only | advisory; not a gate; a fix is a separate step | chat, no file |
| **scan** | **0** | before an agent, or on demand | rules, graph, packs, assets, coverage | findings and coverage | scan output |
| **verify** and **test** | **0** | before merge and inside `completion-audit` | tests, typecheck, lint, verify directives | pass or fail | command output |

## Roadmap statuses

| Status | Meaning | Who sets it |
|---|---|---|
| `in_progress` | the item is being worked | worker or conductor |
| `in_review` | **item-review is running**: the reviewer (LLM) is checking the item against its AC, before merge | `worktree(action="review")` |
| `merged` | the code is in the trunk and the item is **awaiting completion-audit** | harness `worktree finish` |
| `done` | the completion audit passed | only `completion-audit` |

`merged` is not "reviewed" and not "complete". The item review already happened
*before* the merge; what is missing is the 0-LLM whole-roadmap gate. The legacy
data value `review` (written by older roadmap files) is read as `merged` and is
never written again.

## Invariants

1. `audit` never names a bare 0-LLM run. The 0-LLM surfaces are `scan`,
   `verify` and `test`, `merge-gate` and `completion-audit` — each name says what
   it is. A command that only scans is called `scan`.
2. `review` only ever means an LLM pass. `worktree(action="review")` is **not** a
   review: it opens the item-review stage and writes `in_review`. The UI says
   "Item review started", never "worktree review".
3. `completion-audit` does not run per feature. It runs when `merged > 0`,
   `in_review = 0`, `in_progress = 0`, `ready = 0` (or at a boundary or in the
   preflight of a new run). A manual call — the `completion_audit` tool,
   `/completion-audit`, `nocowboy completion-audit`, the merge-queue drain —
   obeys the same rule through `resolveAuditMode`: while `actionable > 0` it
   downgrades to the scoped boundary check (which never promotes), and an
   explicit promoting scope (`completion`/`full`) is refused without `force`.
   `ready` decides when the audit is due; `actionable` decides whether it may
   promote, so a dependency boundary (ready = 0, actionable > 0) runs scoped.
4. `project-audit` never changes the roadmap. `completion-audit` is the only
   thing that promotes `merged` to `done`.
5. `completion-audit` makes no new LLM pass. The batch semantics come from
   `batch-review`; a full LLM pass over the project is `project-audit`.
6. `merge-gate` is not an LLM review. After an **item** merge there is no LLM
   pass; `batch-review` is the LLM pass after a **batch**, not after every item.
7. A report is never shared: the project and completion artifacts have different
   names and different paths, and neither overwrites the other. The merge gate
   writes no report at all.

## Command and UI surface

| Surface | Old | Canonical |
|---|---|---|
| CLI, 0 LLM | `audit scan` | `nocowboy scan full` or `nocowboy scan diff` |
| CLI, agent | `audit full` or `audit` | `nocowboy project-audit` |
| CLI, whole-roadmap gate | (was only a slash command) | `nocowboy completion-audit` |
| Slash command, project | `/audit` | `/project-audit` |
| Slash command, whole roadmap | `/roadmap-audit` | `/completion-audit` |
| Agent tool | `roadmap_audit` | `completion_audit` |
| TUI action | `audit.full`, "Full audit", "Run the full audit" | `project.audit`, "Project audit", "Run the project audit" |
| TUI section | "In review", "Merged" | "Item review", "Awaiting completion audit" |
| Reports | "Full audit report", `<date>-audit.md` for both | "Project audit report" and "Completion audit report"; `<date>-project-audit.md` and `<date>-completion-audit.md` |
| Code comments | `audit #1` and `audit #2` | `merge-gate` and `completion-audit` |
| `status.ts` legacy text | "review meant merged" | `merged` = awaiting completion-audit |

`local-review` and `local-review-uncommitted` keep their command names; in
documentation they are `diff-review`.

## Alias policy

Aliases exist for exactly one release, **v1.27.0**, and are removed in v1.28.0.
Every alias is deprecated, not silent:

| Alias | Canonical | Behaviour in v1.27.0 |
|---|---|---|
| `nocowboy audit scan` | `nocowboy scan` | prints a deprecation notice to stderr |
| `nocowboy audit project-audit` | `nocowboy project-audit` | prints a deprecation notice to stderr |
| `nocowboy audit full` | `nocowboy project-audit` | prints a deprecation notice to stderr |
| `/audit` | `/project-audit` | catalog entry says "Deprecated alias"; the run starts with a deprecation line |
| `/roadmap-audit` | `/completion-audit` | catalog entry says "Deprecated alias"; the run starts with a deprecation line |
| `roadmap_audit` tool | `completion_audit` tool | **not aliased**: tool names ship with the binary that references them, and two tools with the same effect would recreate the ambiguity this item removes |

The internal modules `roadmap/audit.ts` and `audit/full-report.ts` keep their
names: they are the whole-roadmap gate engine and the report writer for both
variants, not user-facing terms.

## Trunk metadata and drift

A roadmap stage merges into the human's trunk, so the harness must tell its own
metadata writes from a foreign writer.

| Term | Meaning |
|---|---|
| **trunk drift** | a trunk change since the run's last observed point that is not metadata |
| **roadmap metadata** | `docs/roadmap.json`, `docs/roadmap-finished.json`, `docs/ROADMAP.md`, `docs/CHANGELOG.md`, `docs/BACKLOG.md`, `docs/features`, `docs/attestations`, `docs/backlog` |
| **harness runtime state** | harness-owned folders inside the tree (`.nocowboy/worktrees`, `.nocowboy/audit`), excluded through `<git-common-dir>/info/exclude`, never a tracked `.gitignore` |
| **declared metadata** | extra paths from `nocowboy.json` → `roadmap.metadata_paths`, plus `roadmap.metadata_generate` for the regenerating command |
| **repeat stop** | the same `(item, reason, error)` stop reported again: a retry cannot help, so it is escalated instead of looped |

`trunk drift` is a TRUNK blocker, not a worktree blocker: `finish` reports it
with reason `drift`, separates committed from uncommitted paths, and the
conductor must not edit or reset the worktree, must not re-review code that did
not change, and must not retry the same merge until the trunk is fixed
(ADR-018).

## Verification

```
rg -n "audit #1|audit #2" packages/opencode/src packages/opencode/test packaging scripts
rg -n "Full audit|Run the full audit|roadmap_audit" packages/opencode/src packages/opencode/test
```

Both must be empty except for the historical rename tables in this page and in
the feature page. The suite that pins the labels is
`packages/opencode/test/nocowboy/audit/terminology.test.ts`.

## Backlog tickets

The roadmap item asked for three backlog tickets to be reworded
(`audit-orchestrator`, `audit-codex-level`, `audit-release-acceptance`). Two of
them are archived under `docs/backlog/finished/1.27.0/` and are historical
records of work already done; the third has no legacy vocabulary to correct.
The rule for this checkout is that an agent does not edit backlog history, so
the authoritative wording lives here and in
`docs/features/audit-terminology.md` (see its Deviations section).
