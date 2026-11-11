---
description: "Run the code audit, review the ratchet, and turn confirmed findings into work"
when: "When auditing the repository or a change before merge, or when a confirmed audit finding should become a roadmap/backlog item."
mode: all
---

# /audit [project-audit|diff|rules|report|promote] [arguments]

The audit has one finding model, one tracked baseline and one ratchet. Find the
mode that matches the question, run the real command, then report what it proved.

## Modes

- **`project-audit`** (default) — audit the whole repository:
  `nocowboy audit project-audit`
  Add `--language <lang|ext>` to limit the run (`python`, `py`, `ts`).
  Pass `--baseline <file>` to use a non-default baseline, or
  `--update-baseline` to accept the current tree as the new
  `scripts/audit-workflow-baseline.json`. Only an unfiltered full run may
  update the baseline: a filtered or diff run sees a subset and would prune
  entries it did not inspect.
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
- **`promote`** — create one backlog ticket per confirmed finding (the human
  inbox; nothing is imported into the roadmap):
  `nocowboy audit promote --input findings.json --release 1.23.0`
  Deduplication is by stable finding id; running it twice must not create a
  second ticket. `--release` is the ticket folder; the global `--version` flag
  belongs to the CLI itself.

## Semantic pass

`nocowboy audit project-audit --semantic --semantic-output verdicts.json` runs the
language-aware semantic pass over the knowledge-graph slice. The verdict file is
produced by the semantic agent; the CLI validates every claim and reports
unchecked zones instead of calling them clean.

## Procedure

1. Run the narrowest mode that answers the question (`diff` before merge,
   `project-audit` for the release audit).
2. Read the output:
   - `ratchet: …` — new findings block (exit 1), legacy findings are accepted
     and fixed ids are removable baseline entries.
   - `coverage: languages with rules: …` and
     `coverage: languages without rules: …` — never treat an unaudited language
     as clean.
3. A confirmed finding that should become work: save the findings JSON and run
   `nocowboy audit promote`. The ticket stays in the backlog inbox — importing
   it into the roadmap is a human decision. The marker
   `<!-- audit-finding: af_… -->` is the dedupe guard.
4. A hypothesis (semantic claim or unverified graph finding) is not work yet:
   it needs the adversarial verifier before promotion.
5. Report the raw command output, the exit code, and the created tickets or the
   blocking finding ids. No "done" without that evidence.

## Flags

- `--root <dir>` — project root (defaults to the current directory).
- `--json` — machine-readable output for `project-audit`, `diff`, `rules`, `report`,
  `promote`, `verify`.
- `--baseline <file>` — tracked workflow baseline for `project-audit`/`diff`.
- `--update-baseline` — accept the current findings into the workflow baseline
  (unfiltered `project-audit` only).
- `--language <lang|ext>` — language/extension filter for `project-audit`, `diff`,
  `report`.
- `--changed <a,b>` — explicit diff anchors.
- `--release <tag>` — release folder/tag for promoted tickets (not the CLI
  `--version` flag).
