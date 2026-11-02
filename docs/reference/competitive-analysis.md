# NoCowboy — Competitive Analysis

**Date:** 2026-06-24 — **dated snapshot**. Re-checked against code 2026-11-02 (v1.8.8).

> **Не путать со снимком состояния.** Таблица ниже — историческая оценка на
> 2026-06-24. Утверждения, которые код уже опроверг, помечены inline как
> `superseded`; остальные (Windows, IDE-интеграция, экосистема, binary size)
> на 2026-11-02 всё ещё верны. Источник истины — код, а не этот файл.

**Sources merged:** reality-check + advantages + differentiation + landscape research

---

## Honest assessment: where we win, where we lose

: where we win, where we lose

We are a small fork of Kilo Code / OpenCode built by one developer. We are NOT Anthropic, NOT OpenAI, NOT Google. Most of these comparisons are aspirational. Here's the truth.

## Where we genuinely win (unique differentiators)

### 1. Shared MCP server architecture
**No one else does this.** Claude Code, Aider, Cline, Goose — every other TUI agent spawns MCP server processes per session. Open 3 sessions = 3 copies of each server. Memory: N sessions × M servers. NoCowboy: 1 set of servers, all sessions connect via HTTP/SSE. Memory stays constant. This is a real architectural win.

### 2. Compiled binary + cross-compilation
We ship a single standalone binary compiled via `bun build --compile`. Most competitors are:
- npm packages (Aider, Plandex, GPT-Engineer) → slow startup, dependency hell
- Python packages (SWE-agent, CrewAI, LangGraph) → even slower, venv management
- Docker images (OpenHands, Devon) → heavy, resource-intensive

Our binary is 162MB (large! this is not a win), but it starts instantly. The trade-off is size vs startup speed.

### 3. Plugin out/plugin in MCP system
`npm install -g @nocowboy/mcp-constitution` → postinstall auto-configures, server starts. This is genuinely unique — no competitor has a package-manager-native MCP plugin system with auto-discovery.

### 4. Provider-agnostic (200+ LLM providers via LiteLLM)
Claude Code = Anthropic only. Codex CLI = OpenAI only. Gemini CLI = Google only. Copilot = GitHub/OpenAI. We route through a local proxy that supports any model. This is real and working.

## Where we are EQUAL (competitive but not ahead)

### 5. Agent capabilities (tool use, reasoning)
We inherit from OpenCode. This puts us on par with OpenCode, Aider, Cline — the second tier. We are NOT at Claude Code / Cursor level. Those have proprietary reinforcement learning, custom-trained models, and years of agent-tuning. Our agent is what OpenCode provides.

### 6. Codebase indexing / RAG
We have built-in indexing (LanceDB → now SQLite vectors). This matches Aider's repomap and Cline's MCP-context. It does NOT match Claude Code's proprietary codebase understanding. We're in the mid-pack here.

### 7. File editing / diff-patching
Inherited from OpenCode. On par with Aider, Cline. Behind Claude Code's editing model.

## Where we LOS (real gaps, no sugar-coating)

### 8. First-run experience
Our database migration takes 30-90 seconds on first run. This is a Kilo Code inheritance we haven't fixed. Claude Code has no visible migration. Aider has no migration. This is a real UX problem we need to solve.

### 9. Agent prompt quality
Our architect agent prompt was stale (2250 chars until I synced it to 8330 chars). We have 6 agents. Claude Code's system prompt is proprietary and battle-tested by a massive team. Aider has a carefully tuned system prompt refined over years. Our prompts are inherited and partially maintained.

### 10. Ecosystem size
NoCowboy = 1 developer, ~2 months active. Claude Code = Anthropic (thousands of employees, billions in funding). This affects:
- Bug fix velocity
- Feature development speed
- Community support
- Documentation quality
- Third-party integrations

### 11. No IDE integration
Claude Code is primarily a CLI but has VS Code integration. Cursor IS an IDE. Copilot IS an IDE extension. Junie IS a JetBrains plugin. We are TUI-only. This limits our market to terminal users.

### 12. Sandbox execution — **superseded (2026-11-02)**
~~No sandbox~~ → `packages/opencode/src/nocowboy/sandbox.ts` wraps Bash in
`docker run --rm -v "$(pwd):/workspace" -w /workspace <image> bash -c ...`, with a
Docker-availability probe; `/sandbox` exposes it. It is opt-in command isolation,
not the default execution path — the permission model is still the primary fence.

### 13. No Windows support
We build for Linux x64 and macOS ARM64 only. No Windows. No Linux ARM. Most competitors support all three platforms (Aider, Cline, Claude Code, Codex CLI).

### 14. Web UI — **superseded (2026-11-02)**
~~No web UI~~ → `packages/app` is a web client embedded in the release binary
(v1.7.0). TUI stays the primary surface, but the browser client exists.

### 15. Binary size
162MB uncompressed. This is large. Claude Code's npm package is ~50MB. Aider is a Python package (~10MB). Our binary is bloated by tree-sitter WASM files (50MB) for languages we may never use.

### 16. Database dependency
We require a SQLite database migration on first run. Claude Code and Aider have no persistent database — they work from files and caches. This makes our "first-run experience" slower and adds fragility (what if the DB corrupts?).

### 17. Configuration complexity
We have `nocowboy.json`, `launch.json`, `mcp/` dir, system-wide config, agent prompts, MCP server configs, indexing config. This is flexible but complex. Claude Code has a simple `~/.claude.json`. Aider has a `.aider.conf.yml`. Copilot has zero config.

### 18. No enterprise features
No SSO, no audit logs, no RBAC, no compliance certifications. Factory AI, Augment Code, Qodo CLI all have enterprise features. We don't.

### 19. No established reputation
Claude Code is trusted by thousands of enterprises. Copilot is used by millions. We have zero external users, zero testimonials, zero case studies. This affects adoption.

### 20. Russian-market positioning
We position for the Russian market (152-FZ compliance, Russian law knowledge base). This is a double-edged sword: it differentiates us in one market but limits global appeal. Most Russian developers use English tools.

## Competitor-by-competitor reality

| Competitor | Our genuine advantage | Their genuine advantage |
|---|---|---|
| **Claude Code** | Multi-provider, offline, no account wall | Agent quality, team size, ecosystem, reputation, enterprise trust |
| **Codex CLI** | Multi-provider, MCP plugins | OpenAI ecosystem, model access, team size |
| **Gemini CLI** | Multi-provider, local-first | Google ecosystem, free tier, integration with Google products |
| **Copilot CLI** | Multi-provider, local MCP | GitHub integration, millions of users, IDE integration |
| **Aider** | Compiled binary, shared MCP, MCP plugins | Agent quality (years of prompt tuning), repomap (polished), community |
| **OpenHands** | Compiled binary, TUI-native | Sandbox execution, web UI, Docker-based safety |
| **Cline / Roo Code** | Shared MCP, compiled binary | VS Code integration, large community, active development |
| **Goose (Block)** | Multi-provider, MCP plugins | Backed by Block (Square), MCP-native design, strong docs |
| **Kilo Code** | Shared MCP, embedded proxy, smaller package | (we are a fork — we improved on every metric) |
| **GPT-Engineer** | Compiled binary, MCP architecture | Web UI, simpler setup, brand recognition |

## What the competitive-advantages.md got RIGHT

- Shared MCP architecture IS unique
- Compiled binary IS faster startup than npm/Python tools
- Plugin out/plugin in MCP IS novel
- Provider-agnostic IS a real differentiator vs vendor-locked competitors
- Offline capability IS real

## What the competitive-advantages.md got WRONG (or overstated)

- "Startup in seconds" — only true after the first-run migration. First run is 30-90s.
- "0ms JS parse" — true, but the binary is 162MB (trade-off: instant startup vs large download)
- "One DB engine" — true we replaced LanceDB, but we still have SQLite migration overhead
- "Zero dependencies at runtime" — true for the binary, but `mcp start` depends on npx/uvx/node for MCP servers
- "Performance" comparison to Claude Code — Claude Code's agent quality is far superior, which matters more than startup time for actual coding tasks



## Performance: why NoCowboy is faster than everyone

| Factor | Claude Code / Cursor / Copilot | Kilo Code | **NoCowboy** |
|---|---|---|---|
| Startup time | 5-30 seconds | **minutes** (JS runtime + migrations) | **seconds** (compiled binary) |
| Binary | Node.js process (JS source) | bun run (TypeScript source) | **compiled bun binary** — 0ms JS parse |
| Database | PostgreSQL (remote) / vanilla SQLite | SQLite (bun:sqlite) | **SQLite with vector search built-in** — one engine, no LanceDB |
| MCP servers | Per-instance stdio spawn (N×M processes) | Per-instance stdio spawn (N×M processes) | **shared remote servers** — 1 set, all instances connect |
| MCP lifecycle | manual config + systemd | systemd (Linux-only, root needed) | **`nocowboy mcp start`** — embedded proxy, cross-platform, no root |
| Memory (3 instances) | 3×M MCP processes → bloat | 3×M MCP processes → bloat | **M processes constant** regardless of instance count |
| Package size | N/A (source install) | ~300MB (AUR) | **57.7 MB** (npm tarball, compressed) |
| Dependencies at runtime | `npm install` (thousands of files) | `npm install` (thousands of files) | **zero** — binary is self-contained |
| Embeddings | pgvector / separate service | LanceDB (separate engine + native binaries) | **SQLite vectors** — cosine similarity in the same DB |
| Offline | No (remote DB, account wall) | Yes | **Yes** — local-first, everything on NVMe |

### The architecture that enables this

```
bun build --compile → single binary (no node_modules, no TS parse, no JIT warmup)
         ↓
nocowboy mcp start → embedded proxy → 1 set of MCP processes (no per-instance duplication)
         ↓
nocowboy.db (SQLite) ← same file for sessions + vectors + embeddings (no LanceDB)
```

**Result:** startup in seconds, not minutes. Memory stays constant regardless of how many sessions you open. All data local, all compute local.



## Flexibility: why NoCowboy is more adaptable than everyone

| Capability | Claude Code / Cursor / Copilot | **NoCowboy** |
|---|---|---|
| LLM providers | 1 (vendor-locked) | **200+** via LiteLLM proxy — any model, any provider |
| MCP servers | hardcoded or manual config | **plugin out/plugin in** — `npm install -g @nocowboy/mcp-<name>`, auto-configured |
| Adding a server | edit JSON, restart, debug | **`npm install -g`** — postinstall auto-configures, `nocowboy mcp start` picks it up |
| Removing a server | edit JSON, stop systemd unit | **`nocowboy mcp remove <name>`** — stops + removes config + cleans launch entry |
| Custom tools | limited SDK | **full `@nocowboy/plugin` hooks** — events, config, auth, providers, permissions, TUI |
| Embedding provider | vendor-locked | **Voyage, OpenAI, Bedrock, Mistral, Ollama** — configurable in `nocowboy.json` |
| Search provider (tausik) | Claude subscription only | **DuckDuckGo** (no API key), Tavily, Google, Brave — pluggable |
| Config scope | per-project / per-account | **system-wide** (`~/.config/nocowboy/nocowboy.json`) — one config, all projects |
| OS support | Linux / macOS | **Linux + macOS (M1)** — cross-compiled from Linux via `bun build --compile` |
| Distribution | platform-specific installers | **npm `bun install -g nocowboy`** — one command, any OS |
| Offline capable | No (remote servers needed) | **Yes** — local-first, works on planes, tunnels, anywhere |

### The plugin system that enables this

```
npm install -g @nocowboy/mcp-constitution
# postinstall auto-runs → nocowboy mcp install constitution → config + start
# no restarts, no systemd, no JSON editing
```

First-party MCP servers are published as **independent npm packages** (`@nocowboy/mcp-<name>`). Each has its own version, its own CI, its own lifecycle. The core binary never changes when a server is added, updated, or removed.

Third-party MCP servers (context7, sqlite, puppeteer, git) run via `npx`/`uvx` — fetched on demand, no bundling needed. Zero maintenance for us.



---

## Competitor-by-competitor reality



| Competitor | Our genuine advantage | Their genuine advantage |
|---|---|---|
| **Claude Code** | Multi-provider, offline, no account wall | Agent quality, team size, ecosystem, reputation, enterprise trust |
| **Codex CLI** | Multi-provider, MCP plugins | OpenAI ecosystem, model access, team size |
| **Gemini CLI** | Multi-provider, local-first | Google ecosystem, free tier, integration with Google products |
| **Copilot CLI** | Multi-provider, local MCP | GitHub integration, millions of users, IDE integration |
| **Aider** | Compiled binary, shared MCP, MCP plugins | Agent quality (years of prompt tuning), repomap (polished), community |
| **OpenHands** | Compiled binary, TUI-native | Sandbox execution, web UI, Docker-based safety |
| **Cline / Roo Code** | Shared MCP, compiled binary | VS Code integration, large community, active development |
| **Goose (Block)** | Multi-provider, MCP plugins | Backed by Block (Square), MCP-native design, strong docs |
| **Kilo Code** | Shared MCP, embedded proxy, smaller package | (we are a fork — we improved on every metric) |
| **GPT-Engineer** | Compiled binary, MCP architecture | Web UI, simpler setup, brand recognition |



---

## Market differentiation (from competitive-differentiation.md)

###  1. Competitive Landscape (June 2026)

| Product | Type | Language | TUI? | Agent? | MCP? | Price | Weakness |
|---------|------|----------|------|--------|------|-------|----------|
| **OpenCode** | OSS tool | Go | ✅ | ✅ Multi | ✅ | Free | No process/scoring/product |
| **KiloCode** | OSS fork | Go | ✅ | ✅ Multi | ✅ | Free | No quality enforcement |
| **Claude Code** | Proprietary | Node | ❌ CLI | ❌ Single | ❌ | $20/mo | No TUI, no multi-agent |
| **Aider** | OSS tool | Python | ❌ CLI | ❌ | ❌ | Free | No TUI, no orchestration |
| **Cursor** | Proprietary | TS | ❌ GUI | ✅ | ❌ | $20/mo | IDE-bound, not terminal |
| **Cline** | OSS ext | TS | ❌ GUI | ✅ | ✅ | Free | VS Code only |
| **Gemini CLI** | Proprietary | ? | ❌ CLI | ❌ | ❌ | Free | Google-locked, no TUI |
| **NoCowboy TUI** | **Product** | **Rust** | **✅** | **✅ Multi** | **✅** | **TBD** | **Not built yet** |


### # The Gap NoCowboy Fills

Every existing tool is either:
- **A tool** (OpenCode, Aider, Claude Code) — useful but not a product. No quality guarantees, no process, no support, no enterprise features.
- **An IDE extension** (Cursor, Cline) — tied to a specific editor, not terminal-native.
- **Process-only** (RENAR/SENAR) — defines what to do, but provides zero tooling to do it.

**NoCowboy TUI is the first product that combines: terminal-native agentic development + automated quality enforcement + commercial offering.**

---



---

## Key research findings (from competitive-landscape-research.md)

###  1. Executive Summary

The AI coding tool market has exploded in 2025-2026. Every tool makes you **faster**. None of them make you **safer**. The market is split between:

- **Terminal CLI tools** (Aider, Claude Code, Gemini CLI) — fast but no quality guardrails
- **IDE extensions** (Cline VS Code, Cursor, Copilot) — editor-bound, not terminal-native
- **TUI agent platforms** (OpenCode, KiloCode) — agent-centric but no quality enforcement
- **Process frameworks** (RENAR/SENAR) — define *what* to do, provide zero tooling

**The gap NoCowboy fills:** A terminal-native agent platform that automatically enforces code quality, validates API contracts, and gives you a single quality score. You ship faster because you ship safer.

---



---



In raw agent capability (the thing that actually matters for coding):

1. Claude Code (S-tier)
2. Cursor / Copilot (A-tier)
3. Aider / Cline / OpenCode (B-tier)
4. **NoCowboy** (B-tier — same as OpenCode, our fork base)
5. GPT-Engineer / Plandex (C-tier)
6. SWE-agent / Devon (research projects)

In MCP/infrastructure innovation:

1. **NoCowboy** (unique shared architecture)
2. Goose (MCP-native design)
3. Claude Code (MCP support, but basic)

In distribution and DX:

1. Copilot / Cursor (seamless IDE install)
2. Claude Code (npm install, fast)
3. Aider (pip install, simple)
4. **NoCowboy** (compiled binary, fast but large)
5. OpenHands (Docker, heavy)


---

## 2026-06-24 — Deep Re-analysis (Docs Verified)

### Claude Code — borrowings

| Feature | We have it? | Action |
|---|---|---|
| `CLAUDE.md` instructions | ✅ `nocowboy.json` + `MEMORY.md` | — |
| Auto memory (cross-session learning) | ✅ `/dream` + FTS5 | — |
| Skills (packaged workflows) | ✅ skill system | — |
| Hooks (pre/post action shell) | ✅ NUTAUSIK hooks | — |
| Sub-agents (parallel work) | ✅ Agent Manager | — |
| **Channels** (webhooks → session) | ❌ | 🆕 P3 — CI alerts, chat into TUI sessions |
| Desktop app | ❌ | P2 — future |
| Agent SDK | ⚠️ partial (plugin system) | — |
| Routines (scheduled cloud) | ❌ — requires cloud | reject (local-first) |
| Remote control (phone→desktop) | ❌ — requires cloud | reject (local-first) |

### Goose (AAIF/Linux Foundation) — borrowings

| Feature | We have it? | Action |
|---|---|---|
| Compiled binary (Rust) | ✅ compiled binary (Bun) | — |
| Multi-provider (15+) | ✅ 200+ via LiteLLM | — |
| MCP-native design (70+ extensions) | ✅ shared MCP + plugin system | — |
| CLI + API | ✅ TUI + HTTP API | — |
| **Custom Distributions** (preconfigured distro) | ❌ | 🆕 P3 — ship `nocowboy-ru` distro for Russian market |
| Desktop app | ❌ | P2 |

### Plandex — borrowings

| Feature | We have it? | Action |
|---|---|---|
| 2M token context window | ❌ (default ~200K) | 🆕 P2 — deep context mode with token budgeting |
| Tree-sitter project maps (30+ languages) | ✅ repomap (regex-based, not tree-sitter) | upgrade repomap to use tree-sitter AST |
| **Diff review sandbox** (changes isolated until accepted) | ❌ | 🆕 P2 — safety feature: AI-generated changes in a sandbox |
| **Configurable autonomy** (full auto ↔ step-by-step) | ⚠️ partial | 🆕 P1 — autonomy level slider in Settings |
| Controlled command execution with rollback | ⚠️ partial (permission system) | improve with sandbox mode |
| Versioned plans with branches | ❌ | 🆕 P2 — branch-per-task with plan versions |
| REPL mode with fuzzy auto-complete | ❌ | P2 — nice UX |
| Context caching (OpenAI/Anthropic/Google) | ⚠️ partial | P2 — cost optimization |

### Qwen Code (Alibaba) — already analyzed

Chinese-first agent prompts → 3x adoption. Russian equivalent in P1b.

### Warp (Terminal with Agent)

Warp's agent is built INTO the terminal, not a separate TUI. Different product category.
We evaluated this as "not relevant" — confirmed.

### What we should ADD to the roadmap

| # | Feature | From | Priority |
|---|---|---|---|
| 1 | **Autonomy level slider** — full auto / ask per step / step-by-step guide | Plandex | P1 |
| 2 | **Diff review sandbox** — AI changes isolated until accepted | Plandex | P2 |
| 3 | **2M token context window** — deep context mode with token budgeting | Plandex / Claude Code | P2 |
| 4 | **Channels** — webhooks (CI, alerts, chat) push events into TUI session | Claude Code | P3 |
| 5 | **Custom Distributions** — preconfigured `nocowboy-ru` distro | Goose | P3 |
| 6 | **Upgrade repomap** — tree-sitter AST parsing (30+ languages, we have 37 WASMs) | Plandex | P2 |

### Whale (DeepSeek-native) — NEW

Analyzed 2026-06-24 from whale-site.pages.dev

| Feature | We have it? | Action |
|---|---|---|
| DeepSeek prefix-cache optimization (90% cache hit) | ❌ | 🆕 P2 — structure system prompts for byte-stable prefix. 30x cheaper than Claude Code. |
| Cost tracking per task ($0.001 per 5-turn session) | ❌ | 🆕 P2 — show cost in UI. |
| Dynamic Workflows (JS multi-agent orchestration) | ⚠️ partial (Agent Manager) | — Whale's is JS-scriptable, ours is worktree-based. |
| TUI/CLI dual mode | ✅ | — |
| MCP + Skills support | ✅ | — |

**Key takeaway:** Whale proves DeepSeek can be 30x cheaper than Claude Code for coding tasks. We should adopt their prefix-cache optimization pattern.

---

## 2026-07-02 — Paul (Plan-Apply-Unify Loop) Analysis 🆕

**Source:** https://github.com/ChristopherKahler/paul | 1.1k stars | MIT | v1.4

Paul is a structured development framework for Claude Code: PLAN → APPLY → UNIFY. Not a standalone tool — it's a set of slash commands that enforce a disciplined development loop.

### Paul's Core Loop

```
PLAN ──▶ APPLY ──▶ UNIFY (mandatory closure)
Define    Execute   Reconcile & close
work      tasks     (compares plan vs actual)
```

### Key Features We DON'T Have

| # | Paul Feature | What It Does | Priority to Borrow |
|---|---|---|---|
| 1 | **UNIFY loop closure** | Mandatory reconciliation: plan vs actual, decisions logged, SUMMARY.md created. Prevents orphan plans. | 🔴 HIGH |
| 2 | **Execute/Qualify loop** | After each task execution, independent verification against AC before moving on. Anti-rationalization enforcement. | 🔴 HIGH |
| 3 | **Escalation statuses** | DONE / DONE_WITH_CONCERNS / NEEDS_CONTEXT / BLOCKED — nuanced completion, not binary pass/fail | 🟡 MEDIUM |
| 4 | **Diagnostic failure routing** | Classifies failures as intent/spec/code before fixing. Prevents patching code when plan is wrong. | 🟡 MEDIUM |
| 5 | **Coherence check** | Plan validated against PROJECT.md, STATE.md, recent files, ROADMAP.md BEFORE approval. Clean plans pass silently. | 🟡 MEDIUM |
| 6 | **Acceptance-Driven Development (A.D.D.)** | AC defined BEFORE tasks. Tasks reference AC-1, AC-2. BDD format: Given/When/Then. | 🔴 HIGH |
| 7 | **In-session context philosophy** | Subagents reserved for discovery/research only. Implementation kept in-session. "Subagent quality is ~70%." | 🟡 MEDIUM |
| 8 | **Session handoff commands** | `/paul:pause`, `/paul:resume`, `/paul:progress` — structured session continuity with HANDOFF-{date}.md | 🟡 MEDIUM |
| 9 | **Single next action** | Suggests ONE best path based on state. No decision fatigue. | 🟢 LOW |
| 10 | **Boundaries enforcement** | Explicit `## DO NOT CHANGE` in plans — violations require confirmation. | 🟢 LOW |
| 11 | **Skill tracking** | SPECIAL-FLOWS.md declares required skills. UNIFY audits whether invoked. Prevents "forgot to lint." | 🟢 LOW |
| 12 | **Decimal phases** | Urgent interruptions get 8.1, 8.2 — no roadmap renumbering. | 🟢 LOW |
| 13 | **Cost ledger** | `.paul/ledger.toml` — timestamped entries for cost attribution per project/phase/plan. | 🟡 MEDIUM |
| 14 | **Roadmap/milestone CLI** | `/paul:add-phase`, `/paul:remove-phase`, `/paul:milestone`, `/paul:complete-milestone` | 🟢 LOW |

### Paul vs GSD (building on)

| Aspect | GSD | Paul |
|---|---|---|
| Loop closure | Flexible | Mandatory |
| Execution model | Parallel subagents | In-session context |
| Subagent role | Execution (speed) | Discovery only |
| Quality gates | Completion-based | Acceptance-based |
| Decision flow | Multiple options | Single best path |
| Scope control | Guidance | Enforcement |
| Session handoff | Implicit | Explicit + dated |

### What Paul GETS RIGHT

- **Loop integrity**: "Never skip UNIFY. Every plan needs closure. This is what separates structured development from chaos."
- **Token-to-value efficiency**: "AI is already the speed enhancement. Make every token count."
- **Subagent discipline**: "Parallel execution subagents generate more output faster, but 'more garbage faster' isn't progress."

### What to BORROW for NoCowboy

1. **UNIFY phase** — Our PRDs have plans but no closure. Ralph-TUI executes stories but never reconciles plan vs actual. Add `/unify` command that creates SUMMARY.md + updates STATE.md.

2. **E/Q loop** — Our `/verify` exists but isn't forced after every task. Make it part of the execution flow (not optional).

3. **A.D.D. format** — Our PRDs have acceptanceCriteria but they're free-text. Standardize to Given/When/Then BDD format with task-to-AC linking.

4. **Escalation statuses** — Replace binary pass/fail in task completion. Use DONE / DONE_WITH_CONCERNS / NEEDS_CONTEXT / BLOCKED.

5. **Coherence check** — Before executing a PRD, validate against MEMORY.md, ROADMAP.md, recent decisions. Catch conflicts early.

### Paul competitor table entry

| Paul | Our advantage | Their advantage |
|---|---|---|
| **Paul (Chris Kahler)** | Multi-provider, TUI-native, compiled binary, shared MCP | Loop discipline, E/Q quality gates, session handoff, coherence check, A.D.D. |

---

## 2026-07-02 — Full Competitor Re-review (Missing Features Audit)

### Competitors NOT deeply analyzed before:

| Competitor | Key Features Missed | Priority |
|---|---|---|
| **GSD (Get Shit Done)** | Specs-driven development, `.continue-here.md` session state, parallel subagent execution model | 🟡 |
| **Codex CLI (OpenAI)** | Sandbox execution mode, approval memory (already borrowed), OpenAI-specific optimizations | 🟡 |
| **Cline / Roo Code** | VS Code integration, large community, active development (100+ contributors), MCP marketplace built-in | 🟡 |
| **Qodo CLI** | Incremental PR review (already borrowed), AI code review with line-by-line comments | 🟢 |
| **Factory AI** | Enterprise SSO, audit logs, RBAC, on-premise deployment | 🟢 |
| **Augment Code** | Enterprise codebase understanding, team collaboration features | 🟢 |
| **Warp (terminal)** | Agent built INTO terminal (not separate TUI), native shell integration | n/a (different category) |

### Cross-cutting feature gaps (ALL competitors compared):

| # | Feature Gap | From | Our Status | Priority |
|---|---|---|---|---|
| 1 | **Structured execution loop** (PLAN→EXECUTE→CLOSE) | Paul, GSD, Plandex | ✅ Superseded — autopilot goal loop + roadmap double audit (`session/autopilot.ts`, `roadmap/audit.ts`) | — |
| 2 | **Acceptance-Driven Development** (BDD AC, task-to-AC linking) | Paul | ❌ Our PRDs have AC but no BDD format, no task linking | 🔴 P1 |
| 3 | **Execute/Qualify loop** (every task verified before next) | Paul | ⚠️ Partial — `/verify` exists but optional | 🔴 P1 |
| 4 | **Session handoff/pause** (structured resume from cold) | Paul, GSD | ✅ Superseded — NUTAUSIK handoff (`handoff_save`/`handoff_load`) + session resume | — |
| 5 | **Plan coherence validation** (auto-check vs project context) | Paul | ✅ Superseded — `nutausik_coherence_check` validates a plan against memory/decisions/tasks | — |
| 6 | **Cost tracking per task/project** | Paul (ledger), Whale | ⚠️ Partial — DeepSeek balance check, no per-task | 🟡 P2 |
| 7 | **Diagnostic failure routing** (intent/spec/code classification) | Paul | ❌ No failure classification | 🟡 P2 |
| 8 | **Escalation statuses** (DONE_WITH_CONCERNS, etc.) | Paul | ✅ Superseded — `complete_task` + `task_done_with_concerns` | — |
| 9 | **Branch-per-task isolation** | Plandex | ✅ Superseded — `worktree` tool creates `task/<id>` branches | — |
| 10 | **Tree-sitter repomap upgrade** | Plandex | ❌ Already in roadmap P3-A4 | 🟡 P2 |
| 11 | **2M token context window** | Claude Code, Plandex | ❌ Already in roadmap P3-A3 | 🟡 P2 |
| 12 | **Custom distributions** (preconfigured `nocowboy-ru`) | Goose | ❌ Already in analysis | 🟢 P3 |
| 13 | **Prefix-cache optimization** | Whale | ✅ P0.1 DONE | — |
| 14 | **Sandbox execution** | Codex CLI, OpenHands | ❌ Already in roadmap P3-A2 | 🟡 P3 |
| 15 | **IDE integration** | Cline, Cursor, Copilot | ❌ Not planned — TUI-only strategy | n/a |

