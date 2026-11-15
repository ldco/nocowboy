# ADR-030: Two work modes, and a gate that refuses a backlog ticket for a shipped release

**Status:** Accepted
**Date:** 2026-11-15
**Supersedes:** —
**Related:** ADR-025 (verify at import), ADR-023 (audit demotion), ADR-024 (blocker classification), ADR-028 (no-grow gate)
**Files:** `scripts/backlog-provenance.ts`, `packages/opencode/src/nocowboy/roadmap/{backlog-scope,backlog-release-guard,backlog-inbox-report,backlog-new,backlog-import}.ts`, `docs/backlog/README.md`

## Context

NoCowboy has two ways to produce work, and they were never written down. A
**session fix** is a diagnosis plus a commit inside one session; it never enters
`docs/roadmap.json`. A **release plan** is a ticket in `docs/backlog/<release>/`
that a human imports into the roadmap. Both are legitimate. The failure mode is
mixing them — and that is what happened on 2026-11-15.

Release 1.27.8 shipped five defects found on PM4. The order was: fix, then
document. Commit `2f915b4d33` (`docs(backlog): release 1.27.8`) created five
tickets for v1.27.8 **after** the fixes were already in the trunk, then
`b9f46464f7` (`chore(release): 1.27.8`) shipped the release. The release commit
added only a release tag to `docs/roadmap.json` and created an empty
`docs/backlog/finished/1.27.8/.gitkeep`; the five tickets stayed in the inbox.

Every existing gate was green:

- `checkBacklogProvenance` validates feature → `source`, orphans in `working/`,
  and inbox ↔ `working/` duplicates. It counts inbox tickets but never compares
  their release folder to the release authority, so five outdated tickets were
  invisible.
- `checkActivePlanVersions` (`scripts/version-check.ts`) refuses a **feature**
  with a non-terminal status under a shipped version. It cannot see an
  unimported ticket: there is no feature.
- ADR-025 derive-verify refuses an unverifiable feature at import — but these
  tickets were never imported, and they have no `verify:` directive, so an
  import would have been refused anyway.

The visible symptom was a backlog that looked queued with work that was already
merged, and a manual copy of five files into `finished/` as the only cure.

## Decision

**D1. Two modes are the canon.**

| Mode | Input | Output | Backlog artifact |
|---|---|---|---|
| session fix | diagnosis in a session, direct commit | fix + changelog line | **none** |
| release plan | idea → ticket → human import | roadmap feature + pipeline | `docs/backlog/<release>/<ticket>.md` |

A ticket is created only for work that will be planned into a release (a
roadmap feature with runnable `verify`). A fix that is made, or will be made, by
a direct commit is documented by the commit and the changelog, not by a ticket.
A post-mortem ticket is therefore a category error: it is not queued work.

**D2. No ticket in the inbox for a shipped release.**

> A ticket in `docs/backlog/<release>/` is invalid when `release <= authority`.

`authority` is the last version row in `docs/roadmap.json` with non-empty prose
— a tag imported by tag only is not a release claim (the same boundary
`version-check.ts` uses). Three defence-in-depth points:

1. **Gate** — `checkBacklogProvenance` reports one issue per shipped-release
   ticket. It already runs in pre-commit, `check:backlog` and `docs:check`, so
   no new CI step is needed.
2. **Refuse at creation** — `createBacklogTicket` (`backlog new`) returns
   `{ok:false}` naming the next release and the `finished/` alternative.
3. **Refuse at import** — `importBacklog` returns `{ok:false}` **before** writing
   the roadmap, so the plan and the inbox cannot diverge.

**D3. Where a post-mortem record goes.** `docs/backlog/finished/<release>/<name>.md`
— the human archive (moved by a person, never by an agent, per
`backlog-human-import-only`), or nowhere. `backlog new` writes only to the inbox
of a future release; it never writes into `finished/`.

**D4. The "to finish" sidebar block is out of scope.** `roadmap-checklist-model.ts`
already models six mutually exclusive states; `merged` means "the code is in the
trunk, completion-audit has not promoted it" — that is "to finish". Its defects,
if any, are a separate diagnosis and a separate ticket. This ADR does not change
the checklist.

## Options considered

| Option | Pros | Cons | Verdict |
|---|---|---|---|
| Document the two modes only | no code | the same state can recur silently; documentation is not a gate | rejected |
| Gate only (no refusal at create/import) | one place to change | a human can still create the ticket and only learns at commit | rejected |
| Refuse at create only | early feedback | a file copied by hand, or created before the gate, still imports | rejected |
| **Both modes documented + gate + refuse at create + refuse at import** | the invalid state is unrepresentable at every entry; existing hooks do the work | three touch points share one authority reader | **chosen** |
| Auto-move shipped tickets to `finished/` | zero human work | `finished/` is the human archive; an agent that archives decides what history says | rejected |

## Consequences

- The gate reads the same authority as `version-check.ts` (last described tag).
  A project that never described a release has no authority and nothing is
  refused — a young project keeps working.
- Version primitives (`versionTag`, `releaseDirName`, `compareVersions`,
  `parseVersion`, `isIdeaFile`) move from `backlog-import.ts` to
  `backlog-scope.ts` so the new guard module does not create an import cycle
  (`backlog-import → guard → backlog-import`). `backlog-import` re-exports them;
  its public API is unchanged.
- `scripts/backlog-provenance.ts` shrinks: the inbox half moves out into
  `backlog-inbox-report.ts` (`inboxReport`) while the version rules stay in
  `backlog-release-guard.ts` (`releaseAuthority`, `isReleasedVersion`,
  `releasedTicketIssue`, `shippedInboxRefusal`). The dependency runs
  `backlog-inbox-report → backlog-release-guard → backlog-scope`, never back.
  The gate file was exactly at its structure baseline, so the extraction is what
  keeps growth at zero regressions (ADR-028), not a baseline update.
- `importBacklog` and `createBacklogTicket` gain a failure path. A caller that
  ignored `ok` now sees a readable message instead of a silent import of dead
  work.
- Existing v1.27.8 tickets are not moved by code. The human moves them to
  `docs/backlog/finished/1.27.8/`; the gate turns green and proves the state is
  repaired.

## Acceptance criteria

1. `checkBacklogProvenance` reports an issue for a ticket in a release folder
   whose version is at or below the authority; `renderBacklogProvenance` prints
   it and `main` exits 1.
2. A ticket in a release folder newer than the authority passes; a project with
   no described release refuses nothing.
3. `createBacklogTicket` refuses a shipped release with an error naming the next
   release and `docs/backlog/finished/<release>/`.
4. `importBacklog` refuses a shipped release before writing `docs/roadmap.json`;
   the file is byte-identical afterwards and the tickets stay in the inbox.
5. On the real tree, with five tickets in `docs/backlog/1.27.8/` and authority
   v1.27.8, `bun run scripts/backlog-provenance.ts --check` is red; after the
   human move to `finished/` it is green.
6. `scripts/audit-ci.ts --staged` reports `0 regression(s)` for structure and a
   PASS merge gate.
