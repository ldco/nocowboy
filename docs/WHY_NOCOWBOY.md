# Why NoCowboy

**English** · [Русский](ru/WHY_NOCOWBOY.ru.md)

NoCowboy exists for developers who cannot depend on a single western vendor: it is a terminal harness that runs on any OpenAI-compatible or local endpoint, keeps its state on your machine, and puts a mechanical review loop around the agent instead of trusting it.

This page is the canonical answer to "why this harness and not another one". It is written the only way that answer can be honest:

- a NoCowboy claim is followed by a **code anchor** — a file in this repository, with a symbol or line;
- a competitor claim is followed by a **source and a date**;
- anything not verified in this checkout is marked **unknown** instead of asserted;
- performance and quality numbers come only from [the harness benchmark](analysis/harness-benchmark-2026-11-09.md), which publishes `not measured — reason` where no model-backed run exists.

## What NoCowboy is, in code

| Claim | Anchor | What the code does |
|---|---|---|
| One compiled binary, no Node runtime | `packages/opencode/script/build.ts:133`; `package.json` `packageManager` | Bun `build --compile` targets for Linux x64 and macOS arm64; the default release build filters out the other matrix entries (`nocowboy_change` block). |
| Fast `--version` and `--help` | `packages/opencode/src/cli/registry.ts:15` | Every command module is a dynamic `import()`; `--help` prints from the static registry. The file records the pre-fix cost: 1403 eagerly imported modules. |
| Reactive terminal UI | `packages/opencode/src/cli/cmd/tui/renderer.ts:12`; `packages/opencode/src/nocowboy/cli/cmd/tui/app.tsx:244` | SolidJS component tree over OpenTUI; the renderer diffs signals, and the same tree mounts headlessly in tests through `@opentui/core/testing`. |
| Permissions are enforced, not advisory | `packages/opencode/src/permission/evaluate.ts:9`; `packages/opencode/src/agent/agent.ts:145` | Wildcard `allow`, `ask` and `deny` rules per tool and pattern; built-in roles (`architect`, `planner`, `reviewer`) get permission sets, not prompts asking nicely. |
| Provider-agnostic | `packages/opencode/src/provider/models.ts:8`; `packages/opencode/script/nocowboy/models-snapshot.ts:64` | Model catalog from a bundled `models.dev` snapshot with a live refresh path; provider wiring through the AI SDK. |
| MCP servers are daemons with a build identity | `packages/opencode/src/nocowboy/mcp/lifecycle.ts:241`; [ADR-012](adr/012-mcp-daemon-build-identity.md) | A running daemon is reused only when its recorded build is not provably older; an upgrade replaces the daemon instead of leaving stale code in a deleted inode. |
| Every roadmap item runs in its own worktree | `packages/opencode/src/nocowboy/roadmap/task-worktree.ts:12` | Branch `task/<id>`, directory `.nocowboy/worktrees/<id>`, merge only after the item review. |
| The whole-roadmap gate is 0-LLM | `packages/opencode/src/nocowboy/roadmap/audit.ts:1187`; [audit terminology](reference/audit-terminology.md) | `completion-audit` verifies the merged trunk and is the only surface that promotes `merged` to `done`; `project-audit` measures and promotes nothing. |
| One audit run, one budget | `packages/opencode/src/nocowboy/audit/orchestrator.ts:896` | Domains share one governor (30 min, 2M tokens, 5 USD by default); cancellation writes no partial report; resume is keyed by a domain fingerprint. |
| Audit quality is measured, not claimed | `packages/opencode/src/nocowboy/audit/quality-gate/core.ts:135`; `packages/opencode/src/nocowboy/audit/routing/domains.ts:2`; `packages/opencode/src/nocowboy/audit/stacks/catalog.ts:2` | Precision, recall and FPSR against clean and defect corpora; `incomplete` is exit code 2, never a pass. 13 routing domains and 47 implemented StackPacks in the catalog. |
| Project memory survives the session | `packages/nutausik/src/mcp/index.ts:36`; [feature page](features/nutausik-memory-contract.md) | NUTAUSIK serves tasks, memory, decisions, handoffs and gates over MCP; an unavailable server is reported, not silently certified. |
| Russian is a first-class mode | `packages/opencode/src/config/config.ts:515` (`lang`); `packages/opencode/src/session/system.ts:49` | `lang: "ru"` selects Russian prompts and UI strings, and provider handling for YandexGPT and GigaChat. |
| A benchmark, not a ranking | `scripts/bench/cli.ts:12`; [report](analysis/harness-benchmark-2026-11-09.md) | A fixed task set, hidden graders, schema rules that reject a fabricated measured run, and a matrix whose unmeasured cells state the reason. |

## Honest weak spots

These are limits of the current code, not roadmap wishes.

- **No model-backed benchmark result is published.** The committed run is a mocked validation of the runner; every real cell reads `not measured — reason` ([report](analysis/harness-benchmark-2026-11-09.md)). Any statement that NoCowboy "scores better" is unsupported.
- **Audit precision is measured on synthetic corpora.** Fixtures are curated clean and defect cases; a live project can produce a different picture (`docs/features/audit-quality-gate.md`, "Честные границы").
- **16 catalog StackPacks are declared, not implemented.** They are reported `unchecked`, not clean (`packages/opencode/src/nocowboy/audit/stacks/catalog.ts`; quality-gate coverage).
- **Native gates are not executed by the audit corpus.** They are listed as `not run` and skipped in measurements; the release path runs them.
- **No IDE integration.** The surfaces are the terminal TUI, a headless server and a web client (`packages/app`); there is no VS Code or JetBrains extension in this tree.
- **Ecosystem size is unknown.** The repository contains no external user or adoption data; any comparison to a vendor-backed harness on community size is `unknown` here.
- **Windows is not a shipped release target.** The build matrix defines it, the default release build filters it; source runs need `NOCOWBOY_GIT_BASH_PATH`.
- **The license is proprietary** (`LICENSE.md`), so third-party distribution and a plugin marketplace are not measured or promised.

## Comparison with popular harnesses (as of 2026-11-11)

Two independent columns:

- **Surface and source** — one narrow, checkable claim about the harness, with the project's own repository as the source. Two products have no public repository; their rows say so rather than guessing.
- **Result in the benchmark** — only what [harness-benchmark-2026-11-09](analysis/harness-benchmark-2026-11-09.md) contains. Every harness without a model-backed run states the reason.

| Harness | Surface (source, as of 2026-11-11) | Benchmark 2026-11-09 |
|---|---|---|
| **NoCowboy** | Terminal TUI, headless server and web client in one repository (`package.json`, `packages/app`); Bun runtime, compiled release binary (`packages/opencode/script/build.ts`) | runner validated with a mocked agent; **not measured with a model** |
| Codex (OpenAI) | "a coding agent from OpenAI that runs locally on your computer" (https://github.com/openai/codex README) | not measured — Codex CLI needs an OpenAI account, provider credentials and network egress |
| Claude Code | "an agentic coding tool that lives in your terminal ... use it in your terminal, IDE, or tag @claude on Github" (https://github.com/anthropics/claude-code README) | not measured — needs an Anthropic account and network egress |
| Cursor | proprietary desktop IDE; no public repository found, not re-checked in this checkout — last dated snapshot 2026-06-24 in [competitive-analysis](reference/competitive-analysis.md) | not measured — proprietary desktop IDE without a non-interactive CLI |
| Windsurf | proprietary IDE; no public repository found, not re-checked in this checkout — last dated snapshot 2026-06-24 in [competitive-analysis](reference/competitive-analysis.md) | not measured — not available in the benchmark environment; no run recorded |
| Cline | "the open source coding agent in your IDE, terminal, & desktop" (https://github.com/cline/cline README) | not measured — VS Code extension needing a GUI extension host |
| Roo Code | "your AI-powered dev team, right in your editor" (https://github.com/RooCodeInc/Roo-Code README) | not measured — editor extension; no headless run recorded |
| Aider | "AI pair programming in your terminal" (https://github.com/Aider-AI/aider README) | not measured — needs a provider API key and network egress |
| OpenHands | "the self-hosted developer control center for coding agents and automations" (https://github.com/All-Hands-AI/OpenHands README) | not measured — Docker-based runtime needing images, an API key and network egress |
| Traycer | hosted planning product; no public repository found; the benchmark matrix records it as a hosted product without a public non-interactive CLI (`scripts/bench/harnesses.ts`) | not measured — hosted product, no non-interactive CLI |
| Kilo Code | `main` "is not accepting new features"; new feature pull requests target `v2` (https://github.com/Kilo-Org/kilocode README); NoCowboy's fork base | not measured — VS Code/JetBrains extension needing a provider account and network egress |
| Continue | "pioneering open-source coding agent", Apache-2.0 (https://github.com/continuedev/continue README) | not measured — not available in the benchmark environment; no run recorded |
| Goose | "native open source AI agent — desktop app, CLI, and API", Apache-2.0 (https://github.com/block/goose README) | not measured — not available in the benchmark environment; no run recorded |
| Zed | "a high-performance, multiplayer code editor" (https://github.com/zed-industries/zed README) | not measured — editor, not a harness the benchmark can drive headlessly |
| Copilot CLI | "GitHub Copilot ... in your terminal" (https://github.com/github/copilot-cli README) | not measured — needs a GitHub Copilot account and network egress |
| Gemini CLI | Google's terminal agent, distributed on npm as `@google/gemini-cli` (https://github.com/google-gemini/gemini-cli README) | not measured — needs a Google account and network egress |

**No ranking is claimed.** The table has no scores, no "faster than" cells and no composite index. The only comparative statement the repository supports is the per-capability code anchors above; the only performance statement it supports is the benchmark report, which currently measures the runner.

## What the benchmark does not settle

- Tiny fixtures do not predict long-horizon work in a large repository.
- One run per harness is not a distribution.
- Harness defaults (permissions, retries, prompting) are part of what is compared and are normalised away by nothing.
- Audit and false-positive counts come from a synthetic corpus.

## How to verify this page

```bash
rg -n "LazyCommand" packages/opencode/src/cli/registry.ts
rg -n "startOne" packages/opencode/src/nocowboy/mcp/lifecycle.ts
rg -n "export const AUDIT_DOMAINS" packages/opencode/src/nocowboy/audit/routing/domains.ts
bun run --cwd packages/opencode test test/nocowboy/bench/harness-benchmark.test.ts
```

The documentation inventory and the freshness verdicts live in [docs-final-rewrite](features/docs-final-rewrite.md).
