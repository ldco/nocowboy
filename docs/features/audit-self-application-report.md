# Self-application: the audit on NoCowboy itself as a release artifact

**ID:** `audit-self-application-report`
**Status:** `merged`
**Version:** `v1.24.0`

## What it does

The audit platform now proves itself on its own repository at release time.
Instead of a private baseline and fixture-only confidence, every release ships
a public report generated from a full run on the trunk:

- **Findings by language and rule** — which rule fires where, with the
  confirmed/hypothesis split and the unchecked coverage zones.
- **Baseline shrink** — the tracked graph, workflow and boundary baselines
  against their budget: how many entries remain, what was fixed, and the top
  rules that still own entries.
- **Precision** — the clean-corpus result per blocking rule (hits, confirmed,
  false positives, downgrades).
- **Adversarial verification** — confirmed/rejected claims from an independent
  verifier when attestations are supplied.
- **Reproduction** — the exact command, version, date and baseline ref; the
  report reads no clock and no local seen-state.

The artifact is `docs/releases/<version>-audit.md`, written by one command and
generated during the release path, so a local run and the published report
cannot drift.

## Where it lives

| Path | Responsibility |
|------|----------------|
| `packages/opencode/src/nocowboy/audit/release-report.ts` | build the report model + markdown rendering |
| `packages/opencode/src/cli/cmd/audit.ts` | `audit release-report` subcommand |
| `scripts/audit-release-report.ts` | CLI entry point (`bun run audit:release-report`) |
| `docs/releases/<version>-audit.md` | the published artifact |
| `packaging/publish.sh` | generates the artifact during release |

## The repository-level fixes this item needed

Reaching the release budget was not a baseline edit. The shrink came from
fixing the audit's own false positives and real defects:

- **Dead exports / unreachable symbols.** The graph now knows a package's
  public surface (`package.json` `exports`, `main`, `types`; wildcard maps are
  deliberately ignored) and JSX elements are component calls. A value reference
  (callback, prop, array member, return value) is proof of reachability, so a
  component that is only rendered or forwarded is no longer "unreachable".
  Tests pin both directions: a public entry export is not dead, a genuinely
  unreachable internal symbol still is.
- **Language rules no longer flag their own documentation.** The matcher masks
  string/template text, comments and regex bodies before a rule runs, so quoted
  `bad`/`good` examples no longer count as code.
- **Real defects fixed** (not accepted into the baseline):
  `Bun.Transpiler` instead of `new Function` in the service-worker build,
  `replaceChildren()` instead of `innerHTML = ""`, typed globals instead of
  `@ts-ignore` for `AI_SDK_LOG_WARNINGS`, a typed `models-snapshot` import, a
  typed `@parcel/watcher/wrapper` import, a typed plugin publish exports map,
  and 56 Storybook `@ts-nocheck` suppressions removed with a clean typecheck.
  63 suppressions removed in total.

## Baseline after the shrink

| baseline | before | target (−10%) | after |
|---|---:|---:|---:|
| graph | 1658 | ≤1493 | **1359** |
| workflow | 1807 | ≤1627 | **1427** |
| boundary | 4 | ≤4 | **4** |

`bun run audit:budget --release-version 1.24.0` passes.

## Reproduce

```sh
bun run audit:release-report --version 1.24.0 --date 2026-11-07 --baseline-ref master
```

The command writes `docs/releases/1.24.0-audit.md`. `--json` prints the report
data without writing, `--attestations verdicts.json` fills the adversarial
section, `--output` overrides the artifact path.

## Verification

- `bun turbo typecheck --force` — 14/14 packages, 0 errors.
- `bun run test audit` — green, including the graph reachability tests.
- `bun run audit:budget --release-version 1.24.0` — OK.
- `bun scripts/audit-ci.ts --full` — PASS, no new confirmed finding.
- `bun run scripts/quality-ratchet.ts` — passed.

## Residual risks

- The reachability rules are stricter but still static: a symbol reached only
  through a runtime string dispatch is not seen. That is a deliberate boundary;
  a public entry export is the escape hatch.
- Removing `@ts-nocheck` from Storybook files was validated by the repository
  typecheck, not by rendering every story.
- Baselines were pruned only for ids whose finding no longer occurs; a finding
  that still fires stays in the baseline and in the report.
