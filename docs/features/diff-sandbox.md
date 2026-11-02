# Diff Sandbox — изоляция AI-изменений до принятия (Plandex-style)

> Generated from docs/roadmap.json — part of NoCowboy verification system.

## Description
DiffSandbox namespace (sandbox-diff.ts) + одна команда `/sandbox` с режимами start / diff / apply / abort / docker. Git branch-based изоляция.

## Key files
- `packages/opencode/src/nocowboy/sandbox-diff.ts`
- `.nocowboy/command/sandbox.md`
- `packaging/config/command/sandbox.md`

## Verification
- File existence: ✅ tracked
- Attestation for overseer: ✅ required
