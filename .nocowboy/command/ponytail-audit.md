---
description: "Whole-repo audit, ranked — fix this first"
mode: all
---
Audit the whole repository (not a diff) and return findings **ranked by criticality**: the first finding is the one to fix first.

Sweep for the same dimensions as `/ponytail-review`:
- bugs / correctness (unhandled errors, wrong invariants, dead ends),
- security (trust boundaries, secrets, injection, auth),
- load / performance (quadratic/hot paths, unbounded work, N+1),
- risky code with no test,
- over-engineering (duplication, dead code, unnecessary abstraction).

Ranking: `must-fix` (correctness/safety) → `should-fix` (load, missing tests) → `nit` (over-engineering). Within a rank, the highest-blast-radius first. You may consult the knowledge graph (`codemap`/`impact`) to find hubs — a bug in a hub touches more code and ranks higher.

Output ONE finding per line, most critical first:

```
- [<priority>:<category>] <target> — <suggestion>
```

Rules:
- `<priority>` ∈ must-fix | should-fix | nit; `<category>` as in `/ponytail-review`.
- `<target>` is a file/symbol; `<suggestion>` says exactly what to change.
- Do not dilute the report: rank honestly, and say when the tree is clean.
- This is advisory: report findings, do not modify files.
