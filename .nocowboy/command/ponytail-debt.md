---
description: "Collect shortcut: markers into a debt ledger"
mode: all
---
Collect every `shortcut:` marker in the tree into a **debt ledger**, so "later" does not silently become "never".

A marker is a comment that begins with `shortcut:` (`// shortcut: ...`, `# shortcut: ...`, `/* shortcut: ... */`, `<!-- shortcut: ... -->`). Prose that merely mentions the convention is NOT a marker.

Process:
1. Search the source tree for `shortcut:` markers (respect `.gitignore`; skip vendored/generated code).
2. For each marker, record file, line and the note after `shortcut:`.
3. Render the ledger grouped by file, lines ascending.

The pure helpers live in `src/nocowboy/review/senior-review.ts`:
- `extractShortcuts(file, content)` → `{ file, line, note }[]`,
- `formatDebtLedger(entries)` → the file-grouped markdown report.

Report the ledger. Do not fix the shortcuts here — this command only makes the debt visible.
