# Commands & skills cleanup — one entry per meaning, `description` + `when`

## What

The templates tab mixed commands, skills, and MCP prompts; several entries
duplicated each other or were legacy, and descriptions explained *what* a
command does but never *when* to reach for it. This change consolidates the
duplicates and makes the catalog self-explanatory.

- **Sandbox — one entry with modes.** `.nocowboy/command/sandbox-{start,apply,diff,abort}.md`,
  `packaging/config/command/sandbox.md`, and `packaging/config/command/sandbox-docker.md`
  became a single `/sandbox` command with `start`, `diff`, `apply`, `abort`, and
  `docker` modes.
- **Ponytail — one entry with modes.** `/ponytail-audit` and `/ponytail-debt`
  were folded into `/ponytail-review`: default change review, `audit`
  (whole repo, ranked), and `debt` (the `shortcut:` ledger).
- **Ralph TUI skills dropped.** `ralph-tui-prd`, `ralph-tui-create-json`,
  `ralph-tui-create-beads`, and `ralph-tui-create-beads-rust` only served
  ralph-tui tracker plugins, overlapped each other, and were not part of the
  NoCowboy workflow.
- **Design skills merged.** `web-design-guidelines` (a thin remote-fetch UI
  review) was folded into `frontend-design` as a Review Mode; `frontend-design`
  keeps its stronger build workflow.

Every remaining command and skill now has frontmatter with:

- `description` — a human "what it does";
- `when` — one line "when to use it".

## Why

A catalog is only useful if the reader can choose without opening every entry.
Duplicates made the list longer and the choice ambiguous; short descriptions
made every entry look interchangeable. One entry per meaning plus a `when` line
turns the templates tab into a decision list.

## Loader changes

- `packages/opencode/src/config/command.ts` — `ConfigCommand.Info` carries
  `when` from frontmatter.
- `packages/opencode/src/command/index.ts` — `Command.Info` exposes `when` for
  commands and skills; `fromSkill` and the project/shipped command path pass it
  through.
- `packages/opencode/src/skill/index.ts` — `Skill.Info` carries `when`,
  `isSkillFrontmatter` accepts it, and the skill prompt (`fmt`) prints it.
- `packages/sdk/js/src/gen/types.gen.ts`,
  `packages/sdk/js/src/v2/gen/types.gen.ts` — the SDK `Command` type carries the
  new optional field.
- `packages/opencode/src/cli/cmd/tui/routes/session/sidebar.tsx` — the templates
  tab and its run dialog show `when` under the description.

`when` is optional in every schema so third-party or older global files without
the field keep loading.

## Key files

- `.nocowboy/command/sandbox.md` — consolidated sandbox command.
- `.nocowboy/command/ponytail-review.md` — consolidated review command.
- `.nocowboy/command/*.md`, `packaging/config/command/*.md` — frontmatter
  normalized with `when`.
- `packaging/config/skills/frontend-design/SKILL.md` — merged design skill.
- `packaging/config/skills/{memory-manager,russian-it-law,skill-evaluator}/SKILL.md`
  — frontmatter normalized with `when`.
- `packages/opencode/test/nocowboy/commands-skills-catalog.test.ts` — invariant
  test: every command/skill has `description` and `when`, the legacy names are
  gone, and the loader carries `when`.

## Removed / merged

| Removed | Replaced by |
|---------|-------------|
| `sandbox-start`, `sandbox-apply`, `sandbox-diff`, `sandbox-abort`, `sandbox-docker` | `/sandbox <mode>` |
| `ponytail-audit`, `ponytail-debt` | `/ponytail-review audit`, `/ponytail-review debt` |
| `ralph-tui-prd`, `ralph-tui-create-json`, `ralph-tui-create-beads`, `ralph-tui-create-beads-rust` | dropped (no NoCowboy workflow use) |
| `web-design-guidelines` | `frontend-design` Review Mode |

Live references were updated (`README.md`, `docs/features/diff-sandbox.md`,
`docs/features/senior-review.md`, `docs/reference/kilocode-fork-playbook.md`).
The finished-roadmap archive was repointed so the post-merge audit keeps
running real directives, then the generated docs were refreshed:

- `diff-sandbox`: `.nocowboy/command/sandbox-start.md` → `.nocowboy/command/sandbox.md`
- `senior-review`: `.nocowboy/command/ponytail-audit.md` → `.nocowboy/command/ponytail-review.md`
- `senior-review`: `.nocowboy/command/ponytail-debt.md` → `.nocowboy/command/ponytail-review.md`
- `bun run scripts/generate-docs.ts` regenerated `docs/CHANGELOG.md` (3 verify lines); `docs/ROADMAP.md` was unchanged.

`.nocowboy/command/sandbox.md` was force-added (`git add -f`) because
`.nocowboy/` is gitignored; without it the merge would delete the four sandbox
files and add nothing at project scope.

## Verification

- `bun run --cwd packages/opencode typecheck` — clean (`tsgo --noEmit`).
- `cd packages/opencode && bun run script/test-runner.ts commands-skills-catalog builtin-skills skill/ nocowboy/command`
  — 6 files, 6 passed, 0 failed.
- `bun run docs:check` — `✅ Generated docs are in sync with docs/roadmap.json`.
- `bun run scripts/verify-roadmap.ts --changed=<deleted sandbox/ponytail paths>,<consolidated sandbox/ponytail paths>`
  — `2/2 features passed (3/3 directives)`, exit 0. Both archived features now
  resolve the consolidated files:

  ```
  📌 Diff Sandbox ... [v0.10.0]
    ✅ file .nocowboy/command/sandbox.md
  📌 Senior Review v5 ... [v1.3.1]
    ✅ file .nocowboy/command/ponytail-review.md
    ✅ file .nocowboy/command/ponytail-review.md

  📊 2/2 features passed (3/3 directives)
  ✅ Targeted audit passed (2 features).
  ```

