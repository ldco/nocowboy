---
description: "Senior review of a change: bugs, security, load, missing tests, plus what to cut"
mode: all
---
Review the change as the **senior dev paged at 3am** — not only "what should we remove". Read the code the change *touches* (the changed files plus their nearest importers, e.g. via `/ponytail-review` scope or the knowledge-graph impact), not just the diff lines.

Ask, for every touched area:
- **Bugs / correctness** — off-by-one, wrong branch, unhandled case, broken invariant.
- **Security** — trust-boundary validation, injection, auth, secret handling, data loss.
- **Load / performance** — quadratic paths, N+1, unbounded work, blocking calls on a hot path.
- **Risk without a test** — logic with branching/loop/parser/money/security and no test.
- **Over-engineering** — duplication, needless abstraction, dead code, premature generalization, unneeded dependency, over-configuration.

For each finding state, in one line: what the code does, and in `<suggestion>` what to do. Prefer the smallest honest fix.

Output ONE finding per line in the canonical format:

```
- [<priority>:<category>] <target> — <suggestion>
```

Rules:
- `<priority>` ∈ must-fix | should-fix | nit.
- `<category>` ∈ bug | security | correctness | performance | slow-path | missing-test | risk | duplication | unnecessary-abstraction | dead-code | premature-generalization | unneeded-dependency | over-configuration | over-engineering.
- A bare `- [<category>] ...` line is also accepted; the priority is inferred from the category.
- `<target>` is a file/symbol; `<suggestion>` says exactly what to change.
- **Never** propose cutting a safety invariant (trust-boundary validation, data-loss handling, security/auth, error handling, accessibility, atomicity/rollback) as "over-engineering" — those are bugs to keep, not money to save. `splitFindings` (`src/nocowboy/review/over-engineering.ts`) protects them automatically.
- Report findings only; the caller decides what to act on. Parsers: `parseSeniorFindings` / `reviewAsSenior` (`src/nocowboy/review/senior-review.ts`).
