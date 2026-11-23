# ADR-033: Zero Test Theater — a full suite run is a milestone event, proved per code tree

**Status:** Accepted
**Date:** 2026-11-24
**Supersedes:** —
**Related:** ADR-031 (proof cache keyed by code tree), ADR-010 (audit single-flight), PRINCIPLES P5/P6/P14
**Files:** `packages/opencode/script/test-runner.ts`, `packages/opencode/src/nocowboy/test-discipline.ts`, `packages/opencode/test/nocowboy/test-discipline.test.ts`, `.nocowboy/rules/test-discipline.md`, `docs/PRINCIPLES.md`

## Context

The failure is measured in a human sentence, not a table: "тесты которых больше чем сам код, на которые мы тратим НЕДЕЛИ". Two mechanical causes:

**1. The same full suite is paid for again on unchanged code.** The isolated runner executes 857 test files, each in its own process, minutes per full run. ADR-031 fixed this for the roadmap verifier (`verify-proof-cache.ts`): an `ok` proof is reused for the same code tree. The interactive full run (`bun run test`) never got that treatment — every call paid the whole suite, even when `HEAD`, working tree and the code were identical to the run five minutes ago.

**2. Frequency is a discipline, not a gate.** A full suite after every 5-line edit cannot be detected mechanically: every edit changes the tree, so "run again" is a legitimate request. Only the exact repeat of the same state is provable — and that is what a machine can refuse to pay for.

The root `bun run test` already refuses on purpose (`package.json`: `echo 'do not run tests from root' && exit 1`). The full suite lives in one place: `script/test-runner.ts`. The runner already distinguishes a full run from a targeted one by the presence of positional patterns (`patterns.length === 0`). That distinction is the basis of this decision.

## Decision

**D1. "Full suite" is the absence of a positional pattern, decided by the runner — not by a shell string.** `script/test-runner.ts` already computes `patterns` and `files`; a full run is `patterns.length === 0`. A shell-AST gate over command strings was rejected (see Options): it is intrusive, would have to re-derive the runner's own knowledge, and would break pre-commit/CI that legitimately run the suite.

**D2. A full-suite proof is keyed by the code tree and only served on a clean tree.** `src/nocowboy/test-discipline.ts` stores an `ok` proof under `.nocowboy/cache/test/<code-tree>/full-suite.json`, reusing `codeTree()` from `verify-proof-cache.ts` so there is one definition of "this code" in the harness (ADR-031 D2). The proof is read and written only when `git status --porcelain` is empty: a dirty tree means an edit is in progress, and a proof for `HEAD` would not describe the code that would run.

**D3. Reuse is visible, never silently green.** A served proof prints `⟳ full suite proved on this tree at <time>` and exits 0 without spawning `bun test`. A failure, a timeout and a signal kill are never stored — the next run on the same tree re-executes.

**D4. Milestone is an explicit, opt-out-by-default state.** `--ci` always runs the suite and never stores a proof (CI is a milestone by construction). `--force` re-runs and re-arms the proof. `NOCOWBOY_TEST_NO_CACHE=1` disables read and write for one run. The completion audit and `verify-roadmap` use a separate path (`scripts/verify-roadmap.ts`) and are unaffected.

**D5. The prompt states the cadence; the machine enforces the exact repeat.** `.nocowboy/rules/test-discipline.md` carries the three speeds (build without full runs → fast `typecheck`/targeted test once per task → full suite only at a milestone). `docs/PRINCIPLES.md` adds P14 (ENFORCED on deduplication) and records honestly, in "Честные дыры", that *frequency on a changing tree* stays ADVISORY.

## Options considered

| Option | Pros | Cons | Verdict |
|---|---|---|---|
| Shell-AST gate on "full suite" command strings (like `shell/background.ts`) | refuses before spawning | intrusive; re-derives the runner's own full/targeted split; breaks pre-commit/CI/`completion-audit`; must model milestone state in the shell | rejected |
| Cache every run, targeted ones included | removes all repeats | YAGNI: a targeted run is seconds; key grows to tree+file-set | rejected |
| Key by `HEAD` alone, ignore `git status` | simpler | a dirty tree yields a false proof for uncommitted code | rejected |
| In-process (wave-local) cache | one line | dies with the process — the ADR-031 lesson | rejected |
| Share the `verify` cache namespace | fewer paths | mixes roadmap proofs with a local suite verdict | rejected |
| **Full-suite proof by code tree + clean working tree, visible reuse, `--ci`/`--force`/env bypass** | fixes the measured cost; one definition of the tree; CI and the audit untouched | the only mechanically catchable failure is an exact repeat on an unchanged tree; frequency on a changing tree stays a rule | **chosen** |

## Consequences

- A second full run on an unchanged, clean tree prints `proved` and exits in milliseconds instead of minutes. A source change re-runs the whole suite — the tree key is precise by construction.
- A dirty working tree always re-runs and never stores a proof: safety is not traded for speed.
- CI (`--ci`) and the completion audit keep their full-suite behaviour; the proof is a developer-loop optimization, not a gate relaxation.
- The frequency rule (Speed 1/2/3) holds through `.nocowboy/rules/test-discipline.md`; the mechanism owns the exact repeat. The division of labour is written in P14 and the honest holes, not implied.
- `script/test-runner.ts` grows by a reuse branch and a write branch; the pure decisions live in `test-discipline.ts` (<200 lines, ADR-028) so they are testable without spawning.

## Acceptance criteria

1. `cleanWorkingTree` is true on a committed repo and false after an uncommitted edit.
2. `readFullSuiteProof` returns `undefined` before any write, an `ok` proof after `writeFullSuiteProof` on a clean tree, and `undefined` again after a commit that changes source.
3. `writeFullSuiteProof` is a no-op on a dirty tree.
4. `shouldReuseFullSuiteProof` is true only for `patterns=[] & !ci & !force & !testCacheDisabled & clean & ok`; every other case runs the suite.
5. `shouldWriteFullSuiteProof` is true only for `patterns=[] & !ci & failures=0 & clean & !testCacheDisabled`.
6. A second `bun run test` on the same clean tree prints `proved` and exits 0 without running files; `--ci` and `--force` bypass it; `NOCOWBOY_TEST_NO_CACHE=1` disables the proof.
7. `bun run test test/nocowboy/test-discipline` and `bun run typecheck` are green; structure has no new baseline entry.
