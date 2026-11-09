# confinement-command-tools-mcp-build-id — Confinement командных инструментов и build-id демона MCP

> Generated from docs/roadmap.json and the merge proof. Do not edit manually.

- **Feature:** `confinement-command-tools-mcp-build-id`
- **Date:** 2026-11-09
- **Proof:** `docs/attestations/merge-audits/confinement-command-tools-mcp-build-id.json`
- **Proof status:** **complete**
- **Merge:** `379dd59b59af60568b06ee1c8f967de1d1efbe5a` — branch `task/confinement-command-tools-mcp-build-id`, tree `fa7a98ae8db4e24c569fb2a07ea68b0ee4ba7d55`
- **Reproduce:** `bun run scripts/generate-feature-docs.ts --feature confinement-command-tools-mcp-build-id --date 2026-11-09`

## Summary

- Verdict: **APPROVED** by `reviewer` (`openrouter/qwen/qwen3.8-flash`); author `worker` (`deepseek/deepseek-flash`)
- Proof status: **complete**
- Acceptance criteria: 5 pass, 0 n/a, 5 recorded
- Verify commands: 10/10 exited 0
- Changed files: 8 file(s), +647 / -122
- Reviewed at: 2026-11-09T20:42:50.652Z

## Changed files

| path | status | added | deleted |
| --- | --- | ---: | ---: |
| `docs/adr/011-command-tool-confinement.md` | M | 95 | 39 |
| `docs/adr/012-mcp-daemon-build-identity.md` | M | 79 | 33 |
| `packages/opencode/src/nocowboy/build-identity.ts` | M | 104 | 0 |
| `packages/opencode/src/nocowboy/mcp/lifecycle.ts` | M | 46 | 10 |
| `packages/opencode/src/nocowboy/workspace/lease.ts` | M | 126 | 18 |
| `packages/opencode/test/nocowboy/build-identity.test.ts` | M | 62 | 0 |
| `packages/opencode/test/nocowboy/mcp-build-id.test.ts` | M | 49 | 21 |
| `packages/opencode/test/nocowboy/workspace-lease.test.ts` | M | 86 | 1 |

Diff of `379dd59b59af60568b06ee1c8f967de1d1efbe5a` against its parent. Paths are sorted; renames are reported as a delete plus an add.

## Verify commands

Run by `finish` on tree `fa7a98ae8db4e24c569fb2a07ea68b0ee4ba7d55`.

| command | exit | duration (ms) |
| --- | ---: | ---: |
| `test -f 'docs/adr/011-command-tool-confinement.md'` | 0 | 7 |
| `test -f 'docs/adr/012-mcp-daemon-build-identity.md'` | 0 | 7 |
| `cd packages/opencode && bun test test/nocowboy/workspace-lease.test.ts` | 0 | 3404 |
| `cd packages/opencode && bun test test/nocowboy/background-process-tool.test.ts` | 0 | 831 |
| `cd packages/opencode && bun test test/nocowboy/background-process.test.ts` | 0 | 11393 |
| `cd packages/opencode && bun test test/nocowboy/mcp-lifecycle.test.ts` | 0 | 725 |
| `cd packages/opencode && bun test test/nocowboy/mcp-build-id.test.ts` | 0 | 1556 |
| `cd packages/opencode && bun test test/nocowboy/build-identity.test.ts` | 0 | 820 |
| `cd packages/opencode && bun test test/nocowboy/nutausik-mcp-inband.test.ts` | 0 | 1470 |
| `bun run typecheck` | 0 | 245 |

## Acceptance criteria

| criterion | status | evidence |
| --- | --- | --- |
| `AC1` | pass | assertToolAllowed gates background_process: action!=="start" passes, start takes requireLease with {root: commandRoot(args.workdir??directory), command}; tool registered via Tool.define so the generic gate in tool.ts applies. workspace-lease.test.ts proves trunk-workdir start refused and the five read-only actions pass from both dirs; re-run green via the queue-form command (cd packages/opencode && bun test test/nocowboy/workspace-lease.test.ts, exit 0). |
| `AC2` | pass | requireLease child branch proves root inside childDir + empty commandEscapes. Probe re-run this turn against the current classifier: worktree-internal rm/mkdir/git add pass (escapes []); absolute-outside, cd-outside, workdir-trunk refused; the first-review holes closed — find -exec/-execdir/-ok/-delete/-fprint mutating (escape when target absolute outside), 2>/abs, attached >/abs, >>, 2>>, &>, &>> all yield ['/tmp/outside'], git config --global/--system refused as scope escapes, git remote add/set-url/remove and reflog expire/delete mutating. Negative controls: 2>&1, quoted >, > /dev/null, find -print/-maxdepth, remote -v/show/get-url, reflog show, config --get, config --global --get all stay read-only; no false positive on cd round trips or worktree-internal absolute paths. |
| `AC3` | pass | Sidecar <name>.build written at doStart, removed by stopOne; startOne replaces only provably-older via BuildIdentity.order (version, then ISO build time for releases, then merge-base --is-ancestor for source builds, unknown never guessed): missing sidecar → replace once, older → replace under single-flight with waitForGone + waitForPort and a loud throw if the new proxy never binds, newer → keep + log.info, unknown → keep + log.warn. mcp-build-id.test.ts proves all four directions against a real proxy (old pid dead, no manual kill, no downgrade, no oscillation); build-identity.test.ts pins ordering incl. a real temp-repo ancestry case; nutausik-mcp-inband.test.ts reads serverInfo.version = BuildIdentity.id() from a live __nutausik handshake. All re-run green this turn (exit 0 each). |
| `AC4` | pass | Both ADRs re-read end to end against the code: ADR-011 classifier inventory matches FIND_WRITE_ACTIONS/redirectTargets/segmentReadOnly exactly (find action set identical, redirect forms incl. descriptor prefix/attached/fd-dup-skip/quote-literal, git query list matches READ_ONLY_GIT + branch/tag/stash/config/remote/reflog special cases, DEVICE_SINKS identical 8 paths); escape inventory matches commandEscapes incl. git config scope; the first-review false claims are gone and L30-34 names the four write-hiding forms as now-enforced; the 6-item residual list is honest (writes outside the trunk not caught, unparseable forms, shared .git metadata, reads unconfined, conservatism). ADR-012 order/replace table matches replacement()+startOne; 'never downgrade', missing-sidecar=provably-older, and residuals (unknown-order survival, cross-process race on first replace, sidecar local, advisory serverInfo) match the code. No ADR-vs-code contradiction remains. |
| `AC5` | pass | bun run typecheck: packages/opencode exit 0, packages/nutausik exit 0, full turbo 14/14 in pre-commit. Isolated runner: 7 files \| 7 passed \| 0 failed \| 0 flaky. Merge-queue blocker root-caused and fixed: the live harness process (started 21:04, binary 17:43) predates e50fc996fb which compiles test-type directives with the package as cwd, so the queue ran the old bare 'bun test <path>' from the worktree root and the root bunfig guard (do-not-run-tests-from-root) refused it — reproduced verbatim. Directives switched to pass-through cmd form (the sibling-ticket convention, identical in every compiler version): trunk commits 6d664ad422 + f6c41f7468; all ten queue-form commands re-proven exit 0 via bash -lc from the worktree root this turn. |

## Reviewer verdict

- Verdict: **APPROVED**
- Reviewer: `reviewer` on `openrouter/qwen/qwen3.8-flash`
- Author: `worker` on `deepseek/deepseek-flash`
- Reviewed tree: `fa7a98ae8db4e24c569fb2a07ea68b0ee4ba7d55`
- Reviewed at: 2026-11-09T20:42:50.652Z

Domain checks recorded by the reviewer:

| check | status | evidence |
| --- | --- | --- |
| `security` | pass | All six first-review findings resolved with probe evidence re-run this turn; owner/subagent split sound (harness-registered children map keyed by harness-created sessionIDs, ctx.sessionID not spoofable, nested unregistered sessions fail closed). Residual risk stated honestly in ADR-011; the gate's claim is 'no provable write outside the worktree', which the code delivers. |
| `data` | n/a | No schema changes; sidecar/pid/ports files lifecycle-managed. |
| `deps` | n/a | No package.json/lockfile touched; no new dependency. |
| `ui` | n/a | No UI files in the diff. |
| `architect_signoff` | pass | Additive internal API: BuildIdentity gains order/parseBuildId/compareVersion; lifecycle buildMismatch→replacement with sole consumer updated. Alternatives considered: directionless equality (rejected — enables downgrade and oscillation), daemon self-verdict via control channel (rejected — a deleted-inode process answers with its own stale verdict), refusing unknown (rejected — breaks multi-build hosts). Rollback: revert f9f9106f74 + roadmap metadata commits f6c41f7468/6d664ad422; sidecar format unchanged, no persisted state depends on order(). |

Merge checks recorded by `finish`:

| check | ok | detail |
| --- | --- | --- |
| `head-is-branch-tip` | yes | 379dd59b59af vs 379dd59b59af |
| `branch-in-trunk-history` | yes |  |
| `tree-matches-branch` | yes |  |
| `trunk-clean-after-merge` | yes |  |

Required by the changed paths: no domain-specific check.

## Risks

- Domain check `data` is marked n/a: No schema changes; sidecar/pid/ports files lifecycle-managed.
- Domain check `deps` is marked n/a: No package.json/lockfile touched; no new dependency.
- Domain check `ui` is marked n/a: No UI files in the diff.
- The proof describes tree `fa7a98ae8db4`; commits after `379dd59b59af` are outside this report.
- The verify commands were recorded by `finish`; this report cites their exit codes and does not re-run them.

## Rollback

- `git revert --no-edit 379dd59b59af60568b06ee1c8f967de1d1efbe5a` — records the inverse as a new commit. Later commits that touched the same files can conflict; resolve them forward and never force-push the trunk.
- `git diff 379dd59b59af60568b06ee1c8f967de1d1efbe5a^ 379dd59b59af60568b06ee1c8f967de1d1efbe5a > .rollback/379dd59b59af.patch && git apply -R .rollback/379dd59b59af.patch` — inspect the inverse in an uncommitted tree before deciding.
- Branch `task/confinement-command-tools-mcp-build-id` was deleted after the merge; re-create it from `379dd59b59af60568b06ee1c8f967de1d1efbe5a` to rework the change.

## Unchecked zones

- Domain `data`: No schema changes; sidecar/pid/ports files lifecycle-managed.
- Domain `deps`: No package.json/lockfile touched; no new dependency.
- Domain `ui`: No UI files in the diff.
- Paths outside the Changed files table are not covered by this report.
- Changed files are the proven commit against its parent. `finish` commits a stage as one commit; a branch that carried commits of its own before that would report only the final one, because the proof does not record the branch base.
- Runtime behaviour that the verify commands above do not exercise is not covered.
- Production telemetry, load behaviour and user-facing rendering are outside a static merge proof.
