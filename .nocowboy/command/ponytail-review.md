---
description: "Senior review of a change or the whole repo: bugs, security, load, missing tests, over-engineering, and the shortcut: debt ledger"
when: "Before merging a change (default), when auditing the whole repo (`audit`), or when collecting shortcut: debt (`debt`)."
mode: all
---

# /ponytail-review [change|audit|debt]

Review as the **senior dev paged at 3am** — not only "what should we remove".
Read the code the change *touches* (the changed files plus their nearest
importers, e.g. via the knowledge-graph impact), not just the diff lines.

## Modes

- **default (no argument)** — review the current change.
- **`audit`** — review the whole repository, not a diff, and rank findings by
  criticality: the first finding is the one to fix first.
- **`debt`** — collect every `shortcut:` marker into a debt ledger.

## What to look for

For every touched area (default) or every module swept (`audit`):

- **Bugs / correctness** — off-by-one, wrong branch, unhandled case, broken
  invariant, dead end.
- **Security** — trust-boundary validation, injection, auth, secret handling,
  data loss.
- **Load / performance** — quadratic paths, N+1, unbounded work, blocking calls
  on a hot path.
- **Risk without a test** — logic with branching/loop/parser/money/security and
  no test.
- **Over-engineering** — duplication, needless abstraction, dead code,
  premature generalization, unneeded dependency, over-configuration.

For each finding state, in one line: what the code does, and in `<suggestion>`
what to do. Prefer the smallest honest fix.

## Output

ONE finding per line in the canonical format:

```
- [<priority>:<category>] <target> — <suggestion>
```

Rules:
- `<priority>` ∈ must-fix | should-fix | nit. `audit` ranks
  `must-fix` (correctness/safety) → `should-fix` (load, missing tests) → `nit`
  (over-engineering); within a rank, the highest-blast-radius first.
- `<category>` ∈ bug | security | correctness | performance | slow-path |
  missing-test | risk | duplication | unnecessary-abstraction | dead-code |
  premature-generalization | unneeded-dependency | over-configuration |
  over-engineering.
- A bare `- [<category>] ...` line is also accepted; the priority is inferred
  from the category.
- `<target>` is a file/symbol; `<suggestion>` says exactly what to change.
- In `audit` mode you may consult the knowledge graph (`codemap`/`impact`) to
  find hubs — a bug in a hub touches more code and ranks higher.
- **Never** propose cutting a safety invariant (trust-boundary validation,
  data-loss handling, security/auth, error handling, accessibility,
  atomicity/rollback) as "over-engineering" — those are bugs to keep, not money
  to save. `splitFindings` (`src/nocowboy/review/over-engineering.ts`) protects
  them automatically.
- Report findings only; do not modify files. Parsers: `parseSeniorFindings` /
  `reviewAsSenior` (`src/nocowboy/review/senior-review.ts`).

## Debt ledger (`debt`)

Collect every `shortcut:` marker in the tree so "later" does not silently
become "never". A marker is a comment that begins with `shortcut:`
(`// shortcut: ...`, `# shortcut: ...`, `/* shortcut: ... */`,
`<!-- shortcut: ... -->`). Prose that merely mentions the convention is NOT a
marker.

1. Search the source tree for `shortcut:` markers (respect `.gitignore`; skip
   vendored/generated code).
2. For each marker, record file, line and the note after `shortcut:`.
3. Render the ledger grouped by file, lines ascending.

The pure helpers live in `src/nocowboy/review/senior-review.ts`:
`extractShortcuts(file, content)` → `{ file, line, note }[]`, and
`formatDebtLedger(entries)` → the file-grouped markdown report.

Report the ledger. Do not fix the shortcuts here — this mode only makes the
debt visible.
