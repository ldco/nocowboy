---
description: "Run the code audit, review the ratchet, and turn confirmed findings into work"
when: "When auditing the repository or a change before merge, or when a confirmed audit finding should become a roadmap/backlog item."
mode: all
---

# /audit [full|diff|rules|report|promote] [arguments]

The audit has one finding model, one tracked baseline and one ratchet. Find the
mode that matches the question, run the real command, then report what it proved.

## Modes

- **`full`** (default) — audit the whole repository:
  `nocowboy audit full`
  Add `--language <lang|ext>` to limit the run (`python`, `py`, `ts`).
  Pass `--baseline <file>` to use a non-default baseline.
- **`diff`** — audit the changed files plus their one-hop graph zone:
  `nocowboy audit diff`
  `nocowboy audit diff --changed path/a.ts,path/b.ts`
  Omitting `--changed` reads the git working tree.
- **`rules`** — print the versioned rule catalog:
  `nocowboy audit rules` (or `--json`).
- **`report`** — render findings from a JSON file, grouped by language:
  `nocowboy audit report --input findings.json`
  `nocowboy audit report --input findings.json --language py`
  `--json` emits SARIF 2.1.0.
- **`promote`** — create one backlog/roadmap ticket per confirmed finding:
  `nocowboy audit promote --input findings.json --version 1.23.0`
  Deduplication is by stable finding id; running it twice must not create a
  second ticket.

## Semantic pass

`nocowboy audit full --semantic --semantic-output verdicts.json` runs the
language-aware semantic pass over the knowledge-graph slice. The verdict file is
produced by the semantic agent; the CLI validates every claim and reports
unchecked zones instead of calling them clean.

## Procedure

1. Run the narrowest mode that answers the question (`diff` before merge,
   `full` for the release audit).
2. Read the output:
   - `ratchet: …` — new findings block (exit 1), legacy findings are accepted
     and fixed ids are removable baseline entries.
   - `coverage: languages with rules: …` and
     `coverage: languages without rules: …` — never treat an unaudited language
     as clean.
3. A confirmed finding that should become work: save the findings JSON and run
   `nocowboy audit promote`. Do not hand-write a roadmap item: the marker
   `<!-- audit-finding: af_… -->` is the dedupe guard.
4. A hypothesis (semantic claim or unverified graph finding) is not work yet:
   it needs the adversarial verifier before promotion.
5. Report the raw command output, the exit code, and the created tickets or the
   blocking finding ids. No "done" without that evidence.

## Flags

- `--root <dir>` — project root (defaults to the current directory).
- `--json` — machine-readable output for `full`, `diff`, `rules`, `report`,
  `promote`, `verify`.
- `--baseline <file>` — tracked baseline for `full`/`diff`.
- `--language <lang|ext>` — language/extension filter for `full`, `diff`,
  `report`.
- `--changed <a,b>` — explicit diff anchors.
- `--version <tag>` — release folder/tag for promoted tickets.
