# Commands/skills catalog cleanup — one entry per meaning, description + when

**Status:** done
**Version:** v1.9.0
**Roadmap id:** commands-skills-cleanup

## Goal
The Templates tab mixed ~40 commands, skills and MCP prompts. Several entries
meant the same thing (sandbox start/apply/diff/abort + sandbox-docker;
ponytail-review/audit/debt; four ralph-tui tracker skills; frontend-design +
web-design-guidelines), and most descriptions said *what* the entry is but not
*when* to reach for it. The catalog must hold one entry per meaning and every
entry must explain both.

## Acceptance Criteria
- [x] No two commands/skills duplicate meaning: `/sandbox <mode>` is the only
      sandbox command, `/ponytail-review [change|audit|debt]` the only ponytail
      command, `ralph-tui-*` are removed, `web-design-guidelines` is folded into
      `frontend-design` (review mode).
- [x] Every remaining command and skill has frontmatter `description` (what it
      does) and `when` (one line: when to use it) — checked across
      `.nocowboy/command/`, `.nocowboy/skills/`, `packaging/config/command/`
      and `packaging/config/skills/`.
- [x] `bun run docs:check` and the roadmap verifier still pass after the
      frontmatter edits; verify directives of DONE features that referenced
      deleted files are repointed (`diff-sandbox`, `senior-review`,
      `sandbox-docker`).

## Files
- `packages/opencode/src/command/index.ts` — `Command.Info.when`.
- `packages/opencode/src/config/command.ts` — config command frontmatter `when`.
- `packages/opencode/src/skill/index.ts` — `Skill.Info.when` + frontmatter guard.
- `packages/opencode/src/cli/cmd/tui/routes/session/sidebar.tsx` — command entry
  carries `when`; the prompt dialog and the list render it.
- `.nocowboy/command/*.md`, `packaging/config/command/*.md` — consolidated
  commands with `description` + `when` frontmatter.
- `packaging/config/skills/*/SKILL.md` — consolidated skills with the same
  frontmatter.

## Tests
- `packages/opencode/test/nocowboy/commands-skills-catalog.test.ts` — asserts
  every catalog file has non-empty `description` and `when`, that the
  consolidated entries replaced the duplicates, and that `when` reaches
  `ConfigCommand.Info` / `Skill.Info`.
- `bun run typecheck`, `bun run docs:check`,
  `bun run script/test-runner.ts commands-skills-catalog builtin-skills skill/ nocowboy/command`.
