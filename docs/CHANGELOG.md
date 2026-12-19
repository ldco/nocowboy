# NoCowboy — Changelog

<!-- AUTO-GENERATED from docs/roadmap.json. Do not edit manually. -->

## v0.6.1 — Fork & Foundation (2026-06-24)

### Core Infrastructure

- **DONE** Форк от Kilo Code (TypeScript + Bun + SolidJS + OpenTUI)
  `verify:file docs/features/fork-from-kilocode.md`
- **DONE** Компиляция в single binary — `bun build --compile`
  `verify:grep package.json release`
  `verify:file docs/features/compiled-binary.md`
- **DONE** Repomap — `nocowboy repomap`, авто-инжекция в system prompt
  `verify:file packages/opencode/src/nocowboy/repomap.ts`
  `verify:grep packages/opencode/src/nocowboy/system-prompt.ts RepoMap`
  `verify:file docs/features/repomap.md`
- **DONE** Goal judge — `/goal` команда с subagent-оценкой
  `verify:file packages/opencode/src/nocowboy/session/goal.ts`
  `verify:file docs/features/goal-judge.md`
- **DONE** Voice input — FFmpeg + транскрипция
  `verify:grep packages/opencode/src/cli/cmd/tui voice`
  `verify:file docs/features/voice-input.md`
- **DONE** Multi-turn approval memory — Allow once per session (Codex CLI style)
  `verify:file packages/opencode/src/permission/index.ts`
  `verify:file docs/features/approval-memory.md`
- **DONE** Deep context — repomap + memory в system prompt
  `verify:file docs/features/deep-context.md`
- **DONE** Global config — `~/.config/nocowboy/nocowboy.json`
  `verify:file packages/opencode/src/config/config.ts`
  `verify:file docs/features/global-config.md`
- **DONE** Indexing — first-class (не плагин)
  `verify:file packages/opencode/src/nocowboy/indexing.ts`
  `verify:file docs/features/indexing.md`
- **DONE** Russian system prompts — `code.ru.txt`, `debug.ru.txt`
  `verify:file packages/opencode/src/agent/prompt/worker.ru.txt`
  `verify:file packages/opencode/src/agent/prompt/auto.ru.txt`
  `verify:file docs/features/russian-system-prompts.md`
- **DONE** ADR: Turso Database adoption (Phase 1 blocked, Phase 2 done)
  `verify:file docs/reference/turso-database-adoption.md`
  `verify:file docs/features/turso-adr.md`
- **DONE** Поле `lang` в схеме конфига
  `verify:file packages/opencode/src/nocowboy/config/config.ts`
  `verify:file docs/features/lang-config-field.md`

- **DONE** SQLite vector store (LanceDB replacement, -15MB)
  `verify:file docs/features/sqlite-vector-store.md`
- **DONE** Zero-config wizard — nocowboy init
  `verify:file docs/features/zero-config-wizard.md`
- **DONE** Provider-agnostic — 200+ models via LiteLLM
  `verify:file docs/features/provider-agnostic.md`
- **DONE** Embedded MCP proxy — zero external deps, cross-platform
  `verify:file docs/features/embedded-mcp-proxy.md`
- **DONE** Plugin out/plugin in MCP — auto-detect, npm install
  `verify:file docs/features/plugin-mcp.md`
- **DONE** Launch spec registry (~/.nocowboy/mcp/launch.json)
  `verify:file docs/features/launch-spec-registry.md`
- **DONE** npm publishing pipeline — platform packages + meta-package
  `verify:file docs/features/npm-publishing-pipeline.md`
- **DONE** Incremental PR review — code-reviewer checks only git diff
  `verify:file docs/features/incremental-pr-review.md`

## v0.7.0 — LSP/UI Polish (2026-06-27)

_No roadmap items in this release._

---

## v0.7.3 — Dogfooding Release (2026-07-02)

_No roadmap items in this release._

---

## v0.7.4 — P3 Agent Refactor (2026-07-03)

- **DONE** Agent reduction: 15 → 5
  `verify:grep packages/opencode/src/nocowboy/agent code`
  `verify:file docs/features/agent-refactor-15to5.md`
- **DONE** Tool groups — `groups` field in ConfigAgent
  `verify:file docs/features/tool-groups.md`
- **DONE** Tool groups for agents (read/edit/command/mcp)
  `verify:file docs/features/tool-groups-agents.md`
- **DONE** Agent descriptions — короткие, readable (v0.7.4)
  `verify:file docs/features/agent-descriptions-short.md`

## v0.7.5 — P2 UX & Safety + NUTAUSIK Auto-Wiring (2026-07-04)

- **DONE** P2-A2: Search/Replace edit format (Aider-style)
  `verify:file docs/features/search-replace.md`
- **DONE** P2-A3: Branch-per-task
  `verify:file docs/features/branch-per-task.md`
- **DONE** P2-A4: Permission timeout (auto-deny)
  `verify:file docs/features/permission-timeout.md`
- **DONE** P2-A5: Yolo mode toggle
  `verify:file docs/features/yolo-mode.md`
- **DONE** AGENTS.md + code.txt + debug.txt — укреплённые инструкции
  `verify:file docs/features/agent-instructions.md`
- **DONE** NUTAUSIK Phase 1 — hooks, NutausikDot, fix port + SQLite
  `verify:file docs/features/nutausik-phase1.md`
- **DONE** NUTAUSIK v0.2.0 — context_inject, handoff, coherence, loop_close
  `verify:file docs/features/nutausik-v020-tools.md`
- **DONE** NutausikDot — 3-state TopBar indicator (v0.7.5)
  `verify:file docs/features/nutausik-dot.md`
- **DONE** Todo injection — NUTAUSIK context block в system prompt (v0.7.5)
  `verify:file docs/features/todo-injection.md`

## v0.7.6 — Token Cost Optimization + Identity Scoping (2026-07-04)

- **DONE** Token cost investigation + repomap watcher cache
  `verify:file docs/features/token-cost-optimization.md`
- **DONE** soul.txt — 71% reduction (3449→980 chars)
  `verify:file docs/features/soul-reduction.md`
- **DONE** Soul + identity only for nocowboy agent
  `verify:file docs/features/soul-scoping.md`
- **DONE** Auto-dream: critical rules enforce nutausik_memory_add
  `verify:file docs/features/auto-dream-rule.md`
- **DONE** MEMORY.md → NUTAUSIK memory migration
  `verify:file docs/features/memory-migration.md`

## v0.7.7 — Template System Overhaul + Russian Language (2026-07-05)

- **DONE** Template system: 18→7 built-in templates, /continue
  `verify:file docs/features/template-overhaul.md`
- **DONE** Skills: 12→5, kilo-config→nocowboy-config
  `verify:file docs/features/skills-cleanup.md`
- **DONE** PuppetMaster MCP: pm_git_commit removed, 5 prompts capability
  `verify:file docs/features/puppetmaster-mcp-refactor.md`
- **DONE** Git MCP wrapper — packaging/mcp-servers/git/
  `verify:file docs/features/git-mcp-wrapper.md`
- **DONE** Three-dimensional doc system: ROADMAP/CHANGELOG/BACKLOG
  `verify:file docs/features/three-doc-system.md`
- **DONE** MEMORY.md + Kilo references removed from instructions
  `verify:file docs/features/backward-compat-removal.md`

## v0.7.8 — Ecosystem & Compliance (2026-07-05)

- **DONE** /sandbox — built-in template: checkpoint, diff, confirm, apply
  `verify:file .nocowboy/command/sandbox.md`
  `verify:file packaging/config/command/sandbox.md`
  `verify:file docs/features/sandbox-template.md`
- **DONE** /mcp — built-in template: search, install, list, remove MCP servers
  `verify:grep packages/opencode/src/server/routes/instance/httpapi/groups mcp`
  `verify:file docs/features/mcp-marketplace.md`
- **DONE** /ollama — built-in template: auto-detect, configure, switch to local Ollama models
  `verify:grep packages/opencode/src/nocowboy/config/overlay.ts ollama`
  `verify:file docs/features/ollama-template.md`
- **DONE** P3-B1: LICENSE.md — Chapter 69 Civil Code РФ
  `verify:file LICENSE.md`
  `verify:file docs/features/license-rf.md`
- **DONE** P3-B2: Consent dialog на первом запуске TUI
  `verify:file docs/legal/152FZ-COMPLIANCE.md`
  `verify:file docs/features/consent-152fz.md`
- **DONE** P3-B4: /forget — команда очистки всех данных
  `verify:grep packages/opencode/src/nocowboy/server/httpapi/groups/background-process.ts forget`
  `verify:file docs/features/forget-template.md`
- **DONE** P3-B3: Локализация данных — SQLite в .nocowboy/storage/
  `verify:grep packages/opencode/src/nocowboy/session/checkpoint-paths.ts nocowboy/storage`
  `verify:file docs/features/data-localization.md`
- **DONE** P3-B5/B6: Правовое обоснование + полный анализ 152-ФЗ
  `verify:file docs/legal/152FZ-COMPLIANCE.md`
  `verify:file docs/features/legal-152fz.md`
- **DONE** scripts/publish-all.sh — скрипт публикации 9 MCP-пакетов
  `verify:file scripts/publish-all.sh`
  `verify:file docs/features/publish-all-script.md`

## v0.7.9 — Sandbox + Share (2026-07-06)

- **DONE** /sandbox-docker — Docker sandbox isolation template
  `verify:file .nocowboy/command/sandbox.md`
  `verify:grep .nocowboy/command/sandbox.md docker`
  `verify:file docs/features/sandbox-docker.md`
- **DONE** /share — session sharing template
  `verify:file packages/opencode/src/share/share-next.ts`
  `verify:file packages/opencode/src/share/session.ts`
  `verify:file docs/features/share-template.md`
- **DONE** MCP marketplace — mcp search template
  `verify:grep packages/opencode/src/nocowboy/cli/cmd/tui/feature-plugins/home/tips-data.ts Run {highlight}/share`
  `verify:file docs/features/mcp-marketplace-template.md`

## v0.8.0 — Full Auto-Wiring (2026-07-08)

- **DONE** NUTAUSIK Auto-Wiring: fetchContext, onSessionCreated, fetchCoherenceCheck
  `verify:grep packages/opencode/src/nocowboy/nutausik-client.ts fetchContext`
  `verify:grep packages/opencode/src/session/session.ts onSessionCreated`
  `verify:file docs/features/nutausik-auto-wiring.md`
- **DONE** Session Handoff: auto-save/load HANDOFF через nutausik-client
  `verify:grep packages/opencode/src/nocowboy/nutausik-client.ts handoff_save`
  `verify:file docs/features/handoff-auto.md`
- **DONE** Escalation Statuses: DONE/DONE_WITH_CONCERNS/BLOCKED в critical rules
  `verify:grep packages/opencode/src/session/system.ts DONE_WITH_CONCERNS`
  `verify:file docs/features/escalation-statuses.md`
- **DONE** verify-roadmap.ts + pre-commit hook — механический страж false positive
  `verify:file scripts/verify-roadmap.ts`
  `verify:file scripts/lib/roadmap-types.ts`
  `verify:file docs/features/verify-system.md`
- **DONE** Single-source-of-truth: roadmap.json → generate .md docs
  `verify:file docs/roadmap.json`
  `verify:file scripts/generate-docs.ts`
  `verify:file docs/features/roadmap-json-system.md`

## v0.9.0 — Ecosystem (2026-07-09)

### Agent Behavior Hardening

- **DONE** Ponytail 7-rung ladder — lazy-senior.md rule file for code agent
  `verify:file .nocowboy/rules/lazy-senior.md`
  `verify:file docs/features/ponytail-ladder.md`
- **DONE** Auto-grill — context check before work (auto-grill.md)
  `verify:file .nocowboy/rules/auto-grill.md`
  `verify:file docs/features/auto-grill.md`
- **DONE** Debug loop — 6-step disciplined diagnosis (debug-loop.md)
  `verify:file .nocowboy/rules/debug-loop.md`
  `verify:file docs/features/debug-loop.md`

### Quality

- **DONE** Spec-compliance verify axis — spec-compliance.md + score-engine dimension
  `verify:file .nocowboy/rules/spec-compliance.md`
  `verify:file docs/features/spec-compliance-verify-axis.md`

### Commands

- **DONE** /to-spec command — conversation to structured NUTAUSIK task
  `verify:file .nocowboy/command/to-spec.md`
  `verify:file docs/features/to-spec-command.md`
- **DONE** /wayfinder command — investigation tickets for multi-session work
  `verify:file .nocowboy/command/wayfinder.md`
  `verify:file docs/features/wayfinder-command.md`

## v0.10.0 — Russian Language & Localization

- **DONE** Russian system prompts для ВСЕХ агентов (сейчас только code.ru + debug.ru)
  `verify:file packages/opencode/src/agent/prompt/worker.ru.txt`
  `verify:file packages/opencode/src/agent/prompt/reviewer.ru.txt`
  `verify:file packages/opencode/src/agent/prompt/compaction.ru.txt`
  `verify:file docs/features/russian-system-prompts-all.md`
- **DONE** Russian instruction files — instructions/ru/
  `verify:file packaging/config/instructions/ru/auto-memory.md`
  `verify:file packaging/config/instructions/ru/aider-features.md`
  `verify:file packaging/config/instructions/ru/sandbox.md`
  `verify:file docs/features/russian-instructions.md`
- **DONE** YandexGPT / GigaChat провайдеры
  `verify:file packages/llm/src/providers/gigachat.ts`
  `verify:file packages/llm/src/providers/gigachat.ts`
  `verify:grep packages/llm/test/provider/openai-compatible-chat.test.ts yandexgpt`
  `verify:grep packages/llm/test/provider/gigachat.test.ts GigaChat`
  
  `verify:file docs/features/yandex-gigachat.md`
- **DONE** UI Локализация (русские метки + переключатель языка)
  `verify:file packages/opencode/src/cli/cmd/tui/context/i18n-catalog.ts`
  `verify:file packages/opencode/src/cli/cmd/tui/context/i18n.tsx`
  
  `verify:file docs/features/ui-localization.md`
- **DONE** Diff Sandbox — изоляция AI-изменений до принятия (Plandex-style)
  `verify:file .nocowboy/command/sandbox.md`
  `verify:grep .nocowboy/command/sandbox.md nocowboy-sandbox/`
  
  `verify:file docs/features/diff-sandbox.md`
- **DONE** Переключатель языка в настройках TUI (Settings → Language)
  `verify:file packages/opencode/src/cli/cmd/tui/context/i18n-catalog.ts`
  
  `verify:file docs/features/lang-switcher-settings.md`

## v0.11.0 — Quality & Infrastructure — verification loop как DEFAULT behavior

- **DONE** Publish: npm org @nocowboy + npm run publish-all
  `verify:file scripts/publish-all.sh`
  `verify:file docs/features/publish-npm.md`
- **DONE** Permission timeout — доработка (из P2-A4)
  `verify:file docs/features/permission-timeout-feature.md`
- **DONE** Agent Audit (P2-C1): inventory 21 агентов, name collisions
  `verify:file docs/features/agent-audit.md`
- **DONE** Deep Context (2M tokens с бюджетированием)
  `verify:file packages/opencode/src/nocowboy/session/context-profile.ts`
  `verify:grep packages/opencode/src/config/config.ts context_profile`
  `verify:grep packages/opencode/src/nocowboy/session/overflow.ts resolveContextProfile`
  `verify:grep packages/opencode/src/nocowboy/cli/cmd/tui/feature-plugins/sidebar/context.tsx profileLabel`
  `verify:test packages/opencode/test/nocowboy/context-profile.test.ts`
  `verify:test packages/opencode/test/nocowboy/session/overflow.test.ts`
  `verify:file docs/features/deep-context-2m.md`
  `verify:test packages/opencode/test/nocowboy/config/config.test.ts`
- **DONE** MCP Framework — merge plugin-registry в NUTAUSIK
  `verify:test packages/opencode/test/nocowboy/mcp-launcher.test.ts`
  `verify:file packages/opencode/src/nocowboy/mcp/launcher.ts`
  `verify:file docs/reference/mcp-first-party.md`
  `verify:file docs/features/mcp-framework-merge.md`
- **DONE** Command deduplication (P2-C3)
  `verify:file docs/features/command-dedup.md`
- **DONE** Goal judge — интегрировать в agent stop loop (Effect-native)
  `verify:file docs/features/goal-judge-native.md`
- **DONE** Test harness — исправить 39 flaky тестов под параллельной нагрузкой
  `verify:file docs/features/test-harness.md`
- **DONE** Distill command — сканировать сессии → генерировать skills/commands
  `verify:file docs/features/distill-command.md`
- **DONE** Self-Being Meta-Cognitive Architecture (P3-SELF)
  `verify:file docs/features/self-being.md`
- **DONE** NUTAUSIK MCP Prompt Support (dream, memory, context_inject prompt templates)
  `verify:test packages/opencode/test/mcp/prompt-template.test.ts`
  `verify:test packages/opencode/test/mcp/lifecycle.test.ts`
  `verify:file docs/features/mcp-prompt-support.md`
- **DONE** Instruction Files Analysis (P2-C2): починить пути, смержить no-shortcuts
  `verify:file docs/features/instructions-analysis.md`
- **DONE** Per-task cost tracking с леджером
  `verify:file docs/features/per-task-cost.md`
- **DONE** DeepSeek prefix-cache optimization
  `verify:file docs/features/deepseek-prefix-cache.md`
- **DONE** Lazy-load tree-sitter WASMs (40MB savings)
  `verify:file docs/features/lazy-treesitter.md`
- **DONE** FTS5 query builder (fts-query.ts)
  `verify:file docs/features/fts5-query-builder.md`
- **DONE** FTS5 schema + migration
  `verify:file docs/features/fts5-schema-migration.md`
- **DONE** Memory reconcile — index MEMORY.md, prune dead
  `verify:file docs/features/memory-reconcile.md`
- **DONE** Channels (webhooks MCP)
  `verify:file docs/features/channels-webhooks.md`
- **DONE** Bash firewall hook — блокировать опасные команды
  `verify:file docs/features/bash-firewall-hook.md`
- **DONE** Task-gate hook — блокировать code tool calls без активного task
  `verify:file docs/features/task-gate-hook.md`
- **DONE** Secret-scan hook — сканировать на секреты перед записью
  `verify:file docs/features/secret-scan-hook.md`
- **DONE** Activity logging hook — PostToolUse для Write/Edit/Bash
  `verify:file docs/features/activity-log-hook.md`
- **DONE** Memory-audit hook — проверка дубликатов
  `verify:file docs/features/memory-audit-hook.md`
- **DONE** Session-metrics hook — сбор метрик сессии
  `verify:file docs/features/session-metrics-hook.md`
- **DONE** Auto-dream programmatic — программаторное сканирование сессий
  `verify:file docs/features/auto-dream-prog.md`
- **DONE** UI для выбора модели каждого агента в Settings TUI
  `verify:file docs/features/agent-model-settings-ui.md`
- **DONE** Lang switcher — переключатель ru/en в TUI Settings
  `verify:test packages/opencode/test/nocowboy/tui-language.test.ts`
  `verify:test packages/opencode/test/nocowboy/i18n.test.ts`
  `verify:file docs/features/lang-switcher-ui.md`

### Quality — Verification Loop (check tool + auto-verify + prompt enforcement done)

- **DONE** Verification Loop — LSP diagnostics check DEFAULT (✅ check tool + auto-verify + prompt enforcement)
  `verify:file docs/features/quality-enforcement.md`

### Quality — Verification Loop (complete_task tool + LSP gate + Constitution)

- **DONE** Programmatic gate в task done — complete_task отклоняет если check не прошёл (✅ done)
  `verify:file docs/features/task-verify-hook.md`

### Quality — Verification Loop

- **DONE** Tool `check` для агента — явный вызов LSP diagnostics (language-agnostic)
  `verify:file docs/features/check-tool.md`
- **DONE** Auto-verify после edit/write/apply_patch — если ошибки, блокировать продолжение
  `verify:file docs/features/auto-verify-after-edit.md`
- **DONE** Prompt enforcement — агент ОБЯЗАН вызвать check перед task_done (записано в code.ru.txt)
  `verify:file docs/features/verify-prompt-enforcement.md`

### Quality — Integrity

- **DONE** todowrite: блокировать status=completed — удалять пункты вместо completed
  `verify:file docs/features/todowrite-completed-block.md`

## v0.12.0 — Autonomous Agent Loop + Subagent Reliability — Goal Agent, Agent Teams, subagent watchdog, TUI polish (2026-09-14)

### UI/UX — TUI Improvements

- **DONE** Inline diff в permission dialog — показывать diff прямо в диалоге подтверждения
  `verify:file docs/features/tui-inline-diff-permission.md`
- **DONE** Smart cost display — цветной индикатор остатка запросов до лимита (🟢🟡🔴)
  `verify:file docs/features/tui-smart-cost.md`
- **DONE** Context mention (@file, @folder) в prompt — автодополнение из repomap
  `verify:file docs/features/tui-context-mention.md`
- **DONE** Timeline view — /timeline — хронология изменений с diff по точкам
  `verify:file docs/features/tui-timeline-view.md`
- **DONE** Markdown превью — таблицы, ссылки, подсветка кода в TUI
  `verify:file docs/features/tui-markdown-preview.md`
- **DONE** Collapse tool output по умолчанию — сворачивать bash/edit результаты
  `verify:file docs/features/tui-collapse-tool-default.md`

- **DONE** Goal Evaluator — быстрая модель для проверки условия после каждого turn
  `verify:file docs/features/goal-evaluator.md`
- **DONE** Goal Loop Controller — автономный цикл agent turn → evaluate → repeat
  `verify:file docs/features/goal-loop-controller.md`
- **DONE** Auto-Permission Classifier — трёхуровневая система авто-одобрения tool calls
  `verify:file docs/features/auto-permission-classifier.md`
- **DONE** Turn-level Stop Hooks — блокировка завершения turn до проверки
  `verify:file docs/features/stop-hooks-turn-level.md`
- **DONE** Built-in AC Verification Stop Hook
  `verify:file docs/features/ac-verification-hook.md`
- **DONE** Async Task Spawning — асинхронные под-агенты
  `verify:file docs/features/async-task-spawn.md`
- **DONE** Task Dependency Chain — авто-запуск задач по зависимостям
  `verify:file docs/features/task-dependency-chain.md`
- **DONE** Shared Task List для Agent Teams
  `verify:file docs/features/shared-task-list.md`
- **DONE** Inter-Agent Mailbox — сообщения между агентами
  `verify:file docs/features/agent-mailbox.md`
- **DONE** Team Lead — мульти-агентный оркестратор
  `verify:file docs/features/team-lead.md`
- **DONE** Goal Agent — автономный режим в TUI (/autopilot, agent auto)
  `verify:file src/nocowboy/autopilot/command.ts`
  `verify:grep src/command/index.ts autopilotCommand`
- **DONE** TUI Goal UX — индикатор, /goal команды, визуализация прогресса
  `verify:file docs/features/tui-goal-ux.md`
- **DONE** Goal Headless — CLI режим для CI/CD: nocowboy run --autopilot '...'
  `verify:file src/nocowboy/cli/cmd/run-autopilot.ts`
  `verify:grep src/cli/cmd/run.ts resolveRunCommand`
- **DONE** Tree-sitter Integration — детерминированный парсинг AST (функции, классы, импорты)
  `verify:file docs/features/tree-sitter-parsing.md`
- **DONE** Cost-Routing Doctrine — формализованный роутинг по стоимости модели
  `verify:file docs/features/cost-routing-doctrine.md`

### Agent Behavior Hardening

- **DONE** Subagent Hang Watchdog — детект зависших субагентов, idle-таймаут стрима, уведомление родителя
  `verify:file packages/opencode/test/tool/task-watchdog.test.ts`
  `verify:file docs/features/subagent-hang-watchdog.md`
- **DONE** Model Fallback — резервная модель агента при сбое провайдера
  `verify:file packages/opencode/test/nocowboy/tool-task-model.test.ts`
  `verify:file docs/features/agent-model-fallback.md`

### Core Infrastructure

- **DONE** Indexing — автоматический failover voyage → ollama для эмбеддера
  `verify:file packages/opencode/src/nocowboy/indexing.ts`
  `verify:file docs/features/embedder-autofailover.md`

## v0.12.1 — Stream-stall hotfix — раздельные бюджеты TTFT/межсобытиечного idle + авто-ретрай сталла провайдера (2026-09-15)

### Core Infrastructure

- **DONE** Stream-stall watchdog fix — TTFT не убивает здоровые запросы, stall ретраится
  `verify:file docs/features/stream-stall-idle-timeout-fix.md`

## v0.12.2 — Stream-stall UX — индикатор тишины провайдера с обратным отсчётом до аборта (2026-09-15)

### UI/UX — TUI Improvements

- **DONE** Индикатор provider stall в TUI — «Provider stalled… aborting in Ns» вместо замороженного спиннера
  `verify:file docs/features/stream-stall-ui-indicator.md`

## v0.13.0 — Alpha hardening — stream-stall watchdog (0.12.1/0.12.2) + API-эмбеддер OpenRouter для индексации (2026-09-15)

### Core Infrastructure

- **DONE** Индексация через API-эмбеддер OpenRouter вместо заблокированного Voyage и CPU-Ollama
  `verify:file docs/features/embedder-openrouter-api.md`

## v0.13.1 — Indexing hardening — provider-aware batch + shrink-on-timeout для медленных локальных эмбеддеров, реестр эмбеддингов расширен (gemini-embedding-001/qwen3-embedding-8b), легаси-идентификаторы kilo-indexing снова распознаются (2026-09-15)

### Core Infrastructure

- **DONE** Индексация — provider-aware batch и shrink-on-timeout для медленных локальных эмбеддеров
  `verify:file docs/features/indexing-slow-embedder-hardening.md`
- **DONE** Реестр эмбеддингов — google/gemini-embedding-001 и qwen/qwen3-embedding-8b в профиле openrouter
  `verify:file docs/features/embedding-registry-upgrade.md`
- **DONE** Индексация — легаси-идентификаторы kilo-indexing канонизируются, KiloEmbedder уважает explicit baseUrl
  `verify:file docs/features/indexing-legacy-plugin-compat.md`

## v0.14.0 — Security Hardening & Upstream Harvest (2026-09-15)

### Security

- **DONE** Безопасность — доверительная граница конфигов: untrusted project config не резолвит {env:}/{file:}
  `verify:file packages/opencode/src/nocowboy/config/variable.ts`
  `verify:grep packages/opencode/src/config/variable.ts trusted`
  `verify:test packages/opencode/test/nocowboy/config/config.test.ts`
  `verify:file docs/features/config-trust-boundary.md`
- **DONE** Надёжность — финальные сообщения сессии не теряются при выходе (flush ingest на shutdown)
  `verify:grep packages/opencode/src/nocowboy-sessions/ingest-queue.ts drain`
  `verify:test packages/opencode/test/nocowboy/sessions/ingest-queue.test.ts`
  `verify:file docs/features/session-ingest-shutdown-flush.md`
- **DONE** Безопасность — read-only bash-запреты родителя не блокируют делегированных субагентов
  `verify:file packages/opencode/src/nocowboy/tool/task.ts`
  `verify:test packages/opencode/test/nocowboy/tool/task-inherited.test.ts`
  `verify:file docs/features/subagent-bash-permission-inheritance.md`
- **DONE** Процесс — hard fork Kilo Code: аудит релизов v7.4–v7.7 и дисциплина точечного порта
  `verify:file docs/adr/002-upstream-sync-strategy.md`
  `verify:file docs/reference/upstream-port-list.md`
  `verify:file docs/features/upstream-hard-fork-harvest.md`
- **DONE** Безопасность — ресинк зависимостей: 29 уязвимостей → 1 low
  `verify:grep package.json brace-expansion`
  `verify:file bun.lock`
  `verify:file docs/features/dependency-security-resync.md`
- **DONE** Надёжность — task-инструмент возвращает реальный ответ субагента вместо пустого результата
  `verify:grep packages/opencode/src/tool/task.ts synthetic`
  `verify:file docs/features/empty-task-result-return.md`
- **DONE** Надёжность — откат сессии атомарен: нет половинчатого состояния при неудачном checkpoint
  `verify:file packages/opencode/src/nocowboy/session/revert.ts`
  `verify:grep packages/opencode/src/snapshot/index.ts is unavailable`
  `verify:file docs/features/atomic-session-revert.md`
- **DONE** Надёжность — восстановление после read-only файлов БД на старте
  `verify:file packages/core/src/nocowboy/db-preflight.ts`
  `verify:test packages/core/test/nocowboy/db-preflight.test.ts`
  `verify:file docs/features/db-readonly-recovery.md`
- **DONE** Надёжность — инъекция $schema через jsonc-parser: без перезаписи файла на каждом чтении
  `verify:grep packages/opencode/src/config/config.ts getInsertionIndex`
  `verify:file docs/features/config-schema-injection-jsonc.md`
- **DONE** Производительность — компактификация контекста на 80% окна по умолчанию (снижение token burn)
  `verify:grep packages/opencode/src/nocowboy/session/overflow.ts DEFAULT_THRESHOLD_PERCENT`
  `verify:test packages/opencode/test/nocowboy/session/overflow.test.ts`
  `verify:file docs/features/context-compaction-default-threshold.md`

## v1.0.0-alpha — Alpha Release — internal testing, all features done, no critical bugs (2026-09)

- **DONE** v0.10.0 + v0.11.0 — все фичи реализованы
  `verify:typecheck`
  `verify:file docs/features/alpha-all-features-done.md`
- **DONE** Все тесты проходят — bun test
  `verify:cmd bun run test 2>&1 | tail -5`
  `verify:file docs/features/alpha-tests-pass.md`
- **DONE** Нет критических багов — known issues документированы
  `verify:file docs/features/alpha-no-critical-bugs.md`

## v1.0.0-rc — Release Candidate — user testing, performance, docs complete (2026-10)

_No roadmap items in this release._

---

## v1.0.0 — Production Release — all tests green, npm published, roadmap verified (2026-11)

- **DONE** Typecheck clean — 0 errors
  `verify:typecheck`
  `verify:file docs/features/release-typecheck-clean.md`

## v1.0.1-alpha — Health fixes — NUTAUSIK MCP proxy starts before the client connects; Wayland text paste via wl-paste (2026-09-18)

_No roadmap items in this release._

---

## v1.0.2-alpha — Routing and agent models — #route switches to the routed agent; per-agent model picker in the palette and sidebar; the prompt-footer pick persists to the agent config (2026-09-23)

_No roadmap items in this release._

---

## v1.0.3-alpha — Autopilot — unattended roadmap runner: harness auto-continue (no human continue), /autopilot conductor with a reviewer gate (feature + tests + roadmap currency), deterministic roadmap stage gate, goal turn budget, stall guard, and headless run --autopilot / --agent goal with zero-input resume (2026-09-24)

_No roadmap items in this release._

---

## v1.0.4-alpha — Autopilot in the UI — launch button in the sidebar and command palette, a live [AUTOPILOT] toggle next to YOLO (driven by the server's session.goal event and seeded on connect), and monochrome Attach/Paste icons in the prompt toolbar (2026-09-24)

_No roadmap items in this release._

---

## v1.0.5-alpha — Autopilot mode — [AUTOPILOT] works from a brand-new chat (creates the session), no scope dialog (one-click toggle), and the run is an unbounded roadmap goal that ends deterministically from docs/roadmap.json (done/blocked/abandoned are terminal) instead of a fixed 20-turn budget or a transcript-only judge verdict (2026-09-25)

_No roadmap items in this release._

---

## v1.0.6-alpha — Autopilot is a mode, the roadmap is a target — /roadmap owns the finish-the-roadmap goal and is idempotent (an active run is never reset), /autopilot is a non-destructive mode toggle (no-arg arms the active goal, off/pause keeps it), one visible roadmap launcher ([FINISH ROADMAP ▶] on home + palette; the sidebar duplicate that overlapped the session title was removed), restored the run --interactive guard, and user/DX docs (2026-09-25)

- **DONE** Autopilot — режим, roadmap — цель: разведение кнопки и безопасный ре-арм
  `verify:grep packages/opencode/src/nocowboy/session/prompt.ts handleRoadmapCommand`
  `verify:grep packages/opencode/src/nocowboy/session/goal.ts setAuto`
  `verify:test packages/opencode/test/nocowboy/goal-command.test.ts`
  `verify:test packages/opencode/test/nocowboy/run-autopilot.test.ts`
  `verify:file docs/features/autopilot-mode-vs-roadmap-target.md`
  `verify:file docs/guides/autopilot.md`

## v1.0.7-alpha — Live run indicator — the prompt-bar badge is a short mode toggle ([AUTOPILOT ▶/⏸] / [ROADMAP ▶/⏸]) and a new sidebar Roadmap section shows done/total, the current step and the remaining actionable checklist, fed from the session.goal event (stage/done/total/items) rather than the agent's todo table; a bump no longer resurrects a concurrently cleared goal (2026-09-25)

- **DONE** Live run indicator — режим в бейдже, шаги прогона в сайдбаре
  `verify:grep packages/opencode/src/nocowboy/components/prompt-toolbar.tsx export function NocowboyToolbar`
  `verify:grep packages/opencode/src/nocowboy/components/run-control.ts export function isRunActive`
  `verify:grep packages/opencode/src/nocowboy/session/autopilot/items.ts export function actionItems`
  `verify:grep packages/opencode/src/nocowboy/session/index.ts stage: Schema.optional`
  `verify:test packages/opencode/test/nocowboy/run-control.test.ts`
  `verify:test packages/opencode/test/nocowboy/autopilot.test.ts`
  `verify:file packages/opencode/src/nocowboy/plugins/sidebar-roadmap.tsx`
  `verify:file docs/features/roadmap-run-indicator.md`
- **DONE** Сгенерированные доки не рассинхронизируются: --check + git add в pre-commit
  `verify:grep scripts/generate-docs.ts includes("--check")`
  `verify:cmd bun run scripts/generate-docs.ts --check`
  `verify:grep .husky/pre-commit git add -- docs/ROADMAP.md`
  `verify:file docs/features/docs-sync-guard.md`

## v1.0.8-alpha — Reviewer no longer receives planner boilerplate — the reviewer agent was misclassified as a plan-like agent, so its prompt got the plan-file / plan_exit system-reminder meant for the planning stage; planning() now matches only architect/planner, and reviewer lost its plan_enter/plan_exit permissions (2026-10-01)

- **DONE** Reviewer больше не получает boilerplate планировщика
  `verify:grep packages/opencode/src/nocowboy/session/prompt.ts return isPlanningAgent(mode(input.name))`
  `verify:grep packages/opencode/src/nocowboy/agent/roles.ts export function isPlanningAgent`
  `verify:grep packages/opencode/src/tool/registry.ts if (tool.id === PlanExitTool.id) return isPlanningAgent(input.agent.name)`
  `verify:file packages/opencode/test/nocowboy/plan-exit-detection.test.ts`
  `verify:test packages/opencode/test/nocowboy/plan-exit-detection.test.ts`
  `verify:test packages/opencode/test/nocowboy/plan-tool-exposure.test.ts`
  `verify:file docs/features/reviewer-planning-boilerplate.md`

## v1.0.9-alpha — Autonomous work no longer dead-ends — suggest/question never block in a subagent or an autopilot/roadmap session (no human at the other end), YOLO now lifts the built-in read-only agent ceilings (architect/planner/reviewer) while external-directory safety, config protection and explicit top-level config denies stay absolute, and the built-in auto prompt tells Auto to work itself and delegate only for real parallelism (2026-10-02)

- **DONE** Автономная работа больше не упирается в человека: suggest/question, YOLO и Auto
  `verify:grep packages/opencode/src/nocowboy/session/index.ts export function noHumanReason`
  `verify:grep packages/opencode/src/nocowboy/suggestion/tool.ts noHumanReason`
  `verify:grep packages/opencode/src/tool/question.ts noHumanReason`
  `verify:grep packages/opencode/src/permission/index.ts yoloAllows`
  `verify:grep packages/opencode/src/agent/prompt/auto.ru.txt управляй, а не реализуй`
  `verify:file packages/opencode/test/nocowboy/suggestion/tool.test.ts`
  `verify:test packages/opencode/test/nocowboy/suggestion/tool.test.ts`
  `verify:test packages/opencode/test/nocowboy/server/permission-allow-everything.test.ts`
  `verify:test packages/opencode/test/tool/question.test.ts`
  `verify:file docs/features/autonomous-harness-hardening.md`

## v1.1.0 — Engine Isolation & Fork Management — pinned core + selective backport, runtime/port isolation so the engine can be swapped while preserving measurable rights, lifecycle, edit methods and user scenarios (audit: docs/analysis/fork-management-audit-2026-10-05.md) (2026-10)

- **DONE** Deep Context Selection — сигнал затронутых файлов для контекста
  `verify:file packages/opencode/src/nocowboy/session/deep-context-selection.ts`
  `verify:test packages/opencode/test/nocowboy/deep-context-selection.test.ts`
  `verify:file docs/features/deep-context-selection.md`
- **DONE** Knowledge Graph — стаб-контракт GraphProvider (in-memory fallback)
  `verify:file packages/opencode/src/nocowboy/knowledge-graph/provider.ts`
  `verify:file packages/opencode/src/nocowboy/knowledge-graph/memory.ts`
  `verify:test packages/opencode/test/nocowboy/knowledge-graph-stub.test.ts`
  `verify:file docs/features/knowledge-graph-stub.md`
- **DONE** Knowledge Graph AST engine — tree-sitter символы/call edges + LLM-сводка
  `verify:test packages/opencode/test/nocowboy/knowledge-graph-ast.test.ts`
  `verify:test packages/opencode/test/nocowboy/knowledge-graph-stub.test.ts`
  `verify:file packages/nocowboy-indexing/src/tree-sitter/ast.ts`
  `verify:file packages/opencode/src/nocowboy/knowledge-graph/ast.ts`
  `verify:file docs/features/knowledge-graph-ast-engine.md`
- **DONE** Манифест движка — SHA, provenance, версии зависимостей, ledger портов
  `verify:cmd bun run scripts/engine-manifest.ts --check`
  `verify:test packages/opencode/test/nocowboy/engine-manifest.test.ts`
  `verify:file docs/reference/engine-manifest.md`
- **DONE** Профиль merge/backport — upstream read-only reference, без legacy OpenCode→Kilo transforms
  `verify:test script/upstream/utils/config.test.ts`
  `verify:test script/upstream/utils/normalize.test.ts`
  `verify:cmd bun run script/upstream/compare.ts --profile nocowboy --report`
  `verify:file docs/features/fork-merge-profile.md`
- **DONE** Ownership-манифест: owned / adapted / generated
  `verify:cmd bun run scripts/ownership-manifest.ts --check`
  `verify:test packages/opencode/test/nocowboy/ownership-manifest.test.ts`
  `verify:file ownership-manifest.json`
  `verify:file docs/reference/ownership-manifest.md`
- **DONE** Контракт read-only planner/reviewer — реальное ограничение, а не декларация
  `verify:test packages/opencode/test/nocowboy/agent-readonly.test.ts`
  `verify:test packages/opencode/test/nocowboy/server/permission-allow-everything.test.ts`
  `verify:file docs/features/planner-reviewer-readonly-contract.md`
- **DONE** AgentCatalog и единая политика spawnable agents
  `verify:test packages/opencode/test/nocowboy/agent-catalog.test.ts`
  `verify:test packages/opencode/test/tool/task.test.ts`
  `verify:file docs/features/agent-catalog-spawn-policy.md`
- **DONE** Политика независимости модели reviewer
  `verify:test packages/opencode/test/nocowboy/review-cascade.test.ts`
  `verify:file docs/features/review-model-independence.md`
- **DONE** @nocowboy/runtime — портовое ядро (AgentCatalog/PolicyPort/SessionPort/EditPort/ModelPort/MemoryPort/TelemetryPort)
  `verify:test packages/opencode/test/nocowboy/runtime/ports.test.ts`
  `verify:test packages/opencode/test/nocowboy/runtime/agent-catalog.test.ts`
  `verify:test packages/opencode/test/nocowboy/runtime/no-forbidden-imports.test.ts`
  `verify:file docs/features/nocowboy-runtime-ports.md`
- **DONE** @nocowboy/engine-adapter — привязка портов к Effect layers/InstanceState
  `verify:test packages/opencode/test/nocowboy/engine-adapter/adapter.test.ts`
  `verify:test packages/opencode/test/nocowboy/engine-adapter/binding.test.ts`
  `verify:test packages/opencode/test/tool/task.test.ts`
  `verify:file docs/features/engine-adapter-package.md`
- **DONE** Структурированный Handoff вместо текстового #route
  `verify:test packages/opencode/test/nocowboy/session-router.test.ts`
  `verify:file docs/features/structured-handoff.md`
- **DONE** Детерминированный stage machine: design → plan → implement → verify → accept/fix
  `verify:file packages/opencode/src/nocowboy/session/stage-machine.ts`
  `verify:test packages/opencode/test/nocowboy/stage-machine.test.ts`
  `verify:test packages/opencode/test/nocowboy/autopilot.test.ts`
  `verify:file docs/features/stage-machine.md`
- **DONE** EditPort — семантика match/batch/stale-read/partial-failure
  `verify:test packages/opencode/test/tool/search_replace.test.ts`
  `verify:test packages/opencode/test/nocowboy/edit-port.test.ts`
  `verify:file docs/features/edit-port-batch-safety.md`
- **DONE** Versioned facade + contract tests для experimental hooks
  `verify:test packages/opencode/test/plugin/hook-facade.test.ts`
  `verify:file packages/plugin/src/facade.ts`
  `verify:file docs/features/plugin-hook-facade.md`
- **DONE** @nocowboy/i18n — стабильные ключи, locale context, отказ от phrase fallback
  `verify:test packages/opencode/test/nocowboy/i18n.test.ts`
  `verify:test packages/opencode/test/nocowboy/tui-language.test.ts`
  `verify:file packages/opencode/src/cli/cmd/tui/context/language.ts`
  `verify:file docs/features/nocowboy-i18n-package.md`
- **DONE** @nocowboy/ui — виджеты через slots + facade view models
  `verify:test packages/opencode/test/nocowboy/plugin-view-models.test.ts`
  `verify:file packages/opencode/src/nocowboy/plugin-view-models.ts`
  `verify:file packages/plugin/src/tui.ts`
  `verify:file docs/features/nocowboy-ui-package.md`
- **DONE** InputPort/UI facade — контракт mouse/focus/selection
  `verify:test packages/opencode/test/nocowboy/input-port.test.ts`
  `verify:file packages/opencode/src/nocowboy/ui/input-port.ts`
  `verify:file packages/opencode/src/nocowboy/components/nocowboy-bars.tsx`
  `verify:file docs/features/input-port.md`
- **DONE** Git/Balance — асинхронные сервисы, unknown ≠ 0
  `verify:test packages/opencode/test/nocowboy/git-port.test.ts`
  `verify:test packages/opencode/test/nocowboy/provider-balance.test.ts`
  `verify:file packages/opencode/src/nocowboy/git/git-port.ts`
  `verify:file packages/opencode/src/nocowboy/components/nocowboy-bars.tsx`
  `verify:file docs/features/git-balance-async-services.md`
- **DONE** Единый MemoryAdapter — статусы, explicit namespace, shutdown flush
  `verify:test packages/opencode/test/nocowboy/memory-adapter.test.ts`
  `verify:test packages/opencode/test/nocowboy/nutausik-client.test.ts`
  `verify:file docs/features/memory-adapter-unified.md`
- **DONE** ProviderPort/ProviderAdapters — baseURL/proxy и schema на границе
  `verify:test packages/opencode/test/nocowboy/provider/port.test.ts`
  `verify:test packages/opencode/test/nocowboy/provider-balance.test.ts`
  `verify:test packages/opencode/test/nocowboy/provider/models-snapshot.test.ts`
  `verify:file packages/opencode/src/nocowboy/provider/port.ts`
  `verify:file docs/features/provider-adapters-port.md`
- **DONE** Семантика стоимости: usage-токены ≠ расчётная стоимость ≠ billing-баланс
  `verify:test packages/opencode/test/nocowboy/provider-balance.test.ts`
  `verify:test packages/opencode/test/nocowboy/cost-propagation.test.ts`
  `verify:test packages/opencode/test/tool/task.test.ts`
  `verify:file docs/features/cost-balance-semantics.md`
- **DONE** Ledger upstream-backport: SHA → потребность → контракт → adaptation diff → verify
  `verify:file packages/opencode/src/nocowboy/backport/ledger.ts`
  `verify:file backport-ledger.json`
  `verify:cmd bun run scripts/backport-ledger.ts --check`
  `verify:file docs/features/upstream-backport-ledger.md`
- **DONE** Контрактные тесты миграции движка (минимальный набор сценариев)
  `verify:test packages/opencode/test/nocowboy/contracts`
  `verify:file docs/features/migration-contract-tests.md`
- **DONE** Backport: сохранение recent tail при compaction + token budgeting/pruning
  `verify:test packages/opencode/test/session/compaction.test.ts`
  `verify:test packages/opencode/test/nocowboy/session-compaction-safety.test.ts`
  `verify:test packages/opencode/test/nocowboy/compaction-payload-recovery.test.ts`
  `verify:file docs/features/backport-compaction-tail.md`
  `verify:test packages/opencode/test/nocowboy/contracts/07-compaction-goal.contract.test.ts`
- **DONE** Backport: subagent depth limit + resume diagnostics
  `verify:test packages/opencode/test/nocowboy/resume-diagnostic.test.ts`
  `verify:test packages/opencode/test/nocowboy/subagent-depth.test.ts`
  `verify:test packages/opencode/test/tool/task.test.ts`
  `verify:file packages/opencode/src/nocowboy/tool/resume.ts`
  `verify:file docs/features/backport-subagent-depth-resume.md`
- **DONE** Backport: терпимость provider config к malformed model entry
  `verify:test packages/opencode/test/nocowboy/provider-models.test.ts`
  `verify:test packages/opencode/test/nocowboy/config/config.test.ts`
  `verify:file packages/opencode/src/nocowboy/config/provider-models.ts`
  `verify:file docs/features/backport-provider-malformed-config.md`
- **DONE** Capability-конфиг выбора инструментов вместо проверки имени модели
  `verify:test packages/opencode/test/nocowboy/tool-capabilities.test.ts`
  `verify:test packages/opencode/test/tool/registry.test.ts`
  `verify:file docs/features/tool-capability-config.md`
- **DONE** LLM-сводка архитектуры по AST-графу
  `verify:test packages/opencode/test/nocowboy/knowledge-graph-summary.test.ts`
  `verify:file packages/opencode/src/nocowboy/knowledge-graph/summary.ts`
  `verify:file docs/features/knowledge-graph-llm-summary.md`

## v1.2.0 — Frontend harness — Svelte 5 Runes & SvelteKit conditional directive; PMSHOPS architecture audit (pure domain isolation, framework-agnostic dependencies, strict zod/drizzle boundary contracts) (2026-10)

- **DONE** Svelte 5 Runes conditional directive — запрет legacy Svelte 3/4 в Svelte/SvelteKit workspace
  `verify:test packages/opencode/test/nocowboy/svelte-runes.test.ts`
  `verify:grep packages/opencode/src/nocowboy/svelte-runes.ts createEventDispatcher`
  `verify:file packages/opencode/src/nocowboy/svelte-runes.ts`
  `verify:file docs/features/svelte5-runes-enforcement.md`
- **DONE** PMSHOPS архитектурный аудит — доменная изоляция, framework-agnostic зависимости, строгие границы (Drizzle↔zod)
  `verify:file docs/features/pmshops-architecture-audit.md`

## v1.3.0 — Agent identity scoping — the soul engine (identity rules, 127.0.0.1:9339) belongs to the `nocowboy` agent ONLY; auto/worker/architect/reviewer/planner must never invoke it (2026-10)

- **DONE** Soul-движок только для агента `nocowboy` — auto/worker/architect/reviewer/planner душу не вызывают
  `verify:file docs/features/soul-engine-agent-scoping.md`

## v1.3.1 — External patterns — senior review + sandbox orchestration (2026-10-14)

- **DONE** Sandbox orchestration — branch strategy + merge-back + iteration loop (идея Sandcastle)
  `verify:test packages/opencode/test/nocowboy/orchestration.test.ts`
  `verify:file packages/opencode/src/nocowboy/orchestration.ts`
  `verify:grep packages/opencode/src/nocowboy/orchestration.ts planMergeBack`
  `verify:file docs/features/sandbox-merge-back-orchestration.md`
- **DONE** Senior Review v5 — /ponytail-review читает затронутый код, + /ponytail-audit и /ponytail-debt
  `verify:test packages/opencode/test/nocowboy/senior-review.test.ts`
  `verify:file packages/opencode/src/nocowboy/review/senior-review.ts`
  `verify:grep packages/opencode/src/nocowboy/review/senior-review.ts extractShortcuts`
  `verify:file .nocowboy/command/ponytail-review.md`
  `verify:file .nocowboy/command/ponytail-review.md`
  `verify:file docs/features/senior-review.md`

## v1.4.0 — Documentation consolidation — code-verified English README, repaired docs index, refreshed known-issues (2026-10-16)

- **DONE** Documentation consolidation — code-verified English README, repaired docs index, refreshed known-issues
  `verify:file README.md`
  `verify:file docs/README.md`
  `verify:file docs/known-issues.md`
  `verify:file docs/features/docs-overhaul.md`
  `verify:file docs/releases/1.4.0.md`

## v1.4.1 — MCP launch resilience — a launch.json command pointing at a moved repository is rejected with a warning instead of silently spawning a dead proxy (2026-10-21)

### Reliability

- **DONE** MCP launch resilience — stale launch.json paths fall through with a warning
  `verify:test packages/opencode/test/nocowboy/mcp-launcher.test.ts`
  `verify:file packages/opencode/src/nocowboy/mcp/launcher.ts`
  `verify:file docs/features/mcp-launch-path-validation.md`
  `verify:file docs/releases/1.4.1.md`

## v1.4.2 — PuppetMaster MCP aligned with PuppetMaster 4 — one detection point, typed config, project-scoped enable (2026-10-21)

### Fixes

- **DONE** PuppetMaster MCP alignment — PM4 detection, typed config tools and project-scoped enable
  `verify:test packages/opencode/test/nocowboy/puppetmaster-detect.test.ts`
  `verify:file packages/opencode/src/nocowboy/puppetmaster.ts`
  `verify:file docs/features/puppetmaster-mcp-pm4-alignment.md`
  `verify:file docs/releases/1.4.2.md`

## v1.4.3 — PM3 validator names purged — PM4 validator, canonical rulebook and knowledge cache aligned (2026-10-22)

_No roadmap items in this release._

---

## v1.4.4 — PuppetMaster MCP stops injecting a drifting rule cache — the PM4 system prompt carries only project name, mode and module switches; AGENTS.md is the sole rule authority (2026-10-22)

_No roadmap items in this release._

---

## v1.5.0 — Roadmap isolation — every item runs on its own task branch/worktree, passes a merge-integrity audit and a whole-roadmap functional audit, and is fast-forward merged before it can be marked done (2026-10-25)

### Features

- **DONE** Roadmap isolation — branch/worktree per item with merge-integrity and whole-roadmap audits
  `verify:test packages/opencode/test/nocowboy/task-worktree.test.ts`
  `verify:test packages/opencode/test/nocowboy/worktree-tool.test.ts`
  `verify:file packages/opencode/src/nocowboy/roadmap/task-worktree.ts`
  `verify:file packages/opencode/src/nocowboy/tool/worktree.ts`
  `verify:file packages/opencode/src/nocowboy/autopilot/autopilot.txt`
  `verify:file docs/features/roadmap-isolated-worktrees.md`
  `verify:test packages/opencode/test/nocowboy/roadmap-audit-tool.test.ts`
  `verify:test packages/opencode/test/nocowboy/goal.test.ts`
  `verify:test packages/opencode/test/nocowboy/autopilot.test.ts`

## v1.5.1 — Roadmap finish safety — /roadmap refuses projects without a roadmap, never relocates the human's uncommitted work into a stage, and a missing whole-roadmap verifier fails closed with an actionable instruction (2026-10-25)

### Fixes

- **DONE** Roadmap finish entry safety — no roadmap, no run; human WIP stays untouched; a missing verifier fails closed with a path forward
  `verify:test packages/opencode/test/nocowboy/goal-command.test.ts`
  `verify:test packages/opencode/test/nocowboy/autopilot.test.ts`
  `verify:test packages/opencode/test/nocowboy/roadmap-audit-tool.test.ts`
  `verify:file docs/features/roadmap-finish-entry-safety.md`
  `verify:file docs/releases/1.5.1.md`

## v1.5.2 — Roadmap parallel batches — finish roadmap dispatches one isolated worker per ready item in a single assistant message (default width 4), keeps in-flight worktree paths across the pending audit, and forces sequential under --no-isolate (2026-10-25)

### Fixes

- **DONE** Roadmap parallel batches — the conductor dispatches one isolated worker per ready item in ONE message
  `verify:test packages/opencode/test/nocowboy/goal-command.test.ts`
  `verify:test packages/opencode/test/nocowboy/autopilot.test.ts`
  `verify:test packages/opencode/test/nocowboy/goal.test.ts`
  `verify:file docs/features/roadmap-parallel-batch-dispatch.md`
  `verify:file docs/releases/1.5.2.md`

## v1.5.3 — Roadmap run economy — batches are built from depends_on (a chain runs sequentially and says so, `removed` is terminal), and one item is one worker end to end: no stage splitting, scoped re-reviews resumed with task_id, no sleeping reviewers (2026-10-27)

### Fixes

- **DONE** Roadmap run economy — one worker per item, scoped re-reviews, no dead waits
  `verify:test packages/opencode/test/agent/prompt-contracts.test.ts`
  `verify:test packages/opencode/test/nocowboy/autopilot.test.ts`
  `verify:file packages/opencode/src/nocowboy/autopilot/autopilot.txt`
  `verify:file docs/features/roadmap-stage-discipline.md`
  `verify:file docs/releases/1.5.3.md`
- **DONE** Roadmap batches honour depends_on — a chain runs sequentially and says so
  `verify:test packages/opencode/test/nocowboy/autopilot.test.ts`
  `verify:file docs/features/roadmap-batch-dependencies.md`
  `verify:file docs/releases/1.5.3.md`

## v1.6.1 — NUTAUSIK lives in the monorepo and ships inside the release binary; web search works for every model provider (2026-10-27)

### Features

- **DONE** NUTAUSIK lives in the monorepo and the release binary serves it
  `verify:test packages/opencode/test/nocowboy/nutausik-sqlite.test.ts`
  `verify:test packages/opencode/test/nocowboy/mcp-launcher.test.ts`
  `verify:file packages/nutausik/package.json`
  `verify:file packages/nutausik/src/backend/sqlite.ts`
  `verify:file packages/opencode/src/nocowboy/mcp/launcher.ts`
  `verify:file packages/opencode/src/index.ts`
  `verify:file docs/features/nutausik-monorepo.md`
  `verify:file docs/releases/1.6.1.md`
- **DONE** NUTAUSIK serves only the tools that are used
  `verify:test packages/opencode/test/nocowboy/nutausik-surface.test.ts`
  `verify:file packages/nutausik/src/mcp/tools.ts`
  `verify:file docs/features/nutausik-purge.md`
  `verify:file docs/releases/1.6.1.md`

### Fixes

- **DONE** Web search works for every model provider
  `verify:test packages/opencode/test/tool/websearch.test.ts`
  `verify:test packages/opencode/test/tool/registry.test.ts`
  `verify:file packages/opencode/src/tool/websearch.ts`
  `verify:file packages/opencode/src/tool/registry.ts`
  `verify:file docs/features/websearch-all-providers.md`
  `verify:file docs/releases/1.6.1.md`

## v1.6.2 — MCP defaults: Chrome DevTools is a known opt-in server with privacy flags, the shipped config stops binding nutausik and contract-guard to one port, and complete_task resolves the constitution server from the live port map (2026-10-28)

### Features

- **DONE** Chrome DevTools MCP is a known opt-in server, never an auto-start
  `verify:test packages/opencode/test/nocowboy/mcp-launcher.test.ts`
  `verify:test packages/opencode/test/nocowboy/config/shipped-mcp-ports.test.ts`
  `verify:file docs/features/chrome-devtools-mcp-optin.md`

## v1.7.0 — Mobile: NoCowboy is operable from a phone — an embedded responsive client with typed and dictated prompts, an installable PWA shell, safe non-local access over a tailnet, and a resumable event stream

- **DONE** Embedded web UI bundle: the binary serves a real SPA at /
  `verify:file packages/app/package.json`
  `verify:grep packages/opencode/script/build.ts buildWebConsole`
  `verify:test packages/opencode/test/nocowboy/web-ui-embed.test.ts`
- **DONE** Responsive web client: run and approve sessions from a phone
  `verify:file packages/app/src/app.tsx`
  `verify:test packages/app/test/session-flow.test.ts`
- **DONE** Non-local server access is safe by default
  `verify:file packages/opencode/src/server/auth.ts`
  `verify:test packages/opencode/test/nocowboy/server-auth-hardening.test.ts`
- **DONE** Phone access without opening a port: tailnet detection and QR handoff
  `verify:file packages/opencode/src/cli/cmd/web.ts`
  `verify:test packages/opencode/test/nocowboy/web-access-tailnet.test.ts`
- **DONE** Installable PWA shell for the mobile client
  `verify:file packages/app/public/manifest.webmanifest`
  `verify:file packages/app/public/sw.js`
  `verify:test packages/app/test/pwa.test.ts`
- **DONE** Push notifications when a session needs a human
  `verify:file packages/opencode/src/nocowboy/webpush.ts`
  `verify:test packages/opencode/test/nocowboy/web-push.test.ts`
- **DONE** Event stream survives mobile reconnects (Last-Event-ID)
  `verify:test packages/opencode/test/nocowboy/event-resume.test.ts`
- **DONE** Remote relay fails loudly and has a real default gateway
  `verify:file packages/opencode/src/nocowboy-sessions/sessions.ts`
  `verify:test packages/opencode/test/nocowboy/remote-gateway.test.ts`
- **DONE** Wake the workstation from the phone (WoL sidecar)
  `verify:file packages/wol-agent/src/index.ts`
  `verify:test packages/wol-agent/test/wake.test.ts`
- **DONE** Voice prompts from the phone: record, transcribe, edit, send
  `verify:file packages/opencode/src/server/routes/instance/httpapi/handlers/voice.ts`
  `verify:test packages/opencode/test/nocowboy/voice-transcribe.test.ts`
  `verify:test packages/app/test/voice-input.test.ts`
- **DONE** Type a task from the phone: compose, keep the draft, send and walk away
  `verify:file packages/app/src/routes/composer.tsx`
  `verify:test packages/app/test/prompt-composer.test.ts`

## v1.7.4 — Desktop notifications: a finished turn, a question, a permission prompt or an error reaches the OS notification daemon (KDE/GNOME/XFCE/...), with the terminal as fallback (2026-10-29)

- **DONE** Desktop (system) notifications — KDE first, all Linux distros
  `verify:test packages/opencode/test/cli/cmd/tui/desktop-notification.test.ts`
  `verify:file docs/features/desktop-notifications-linux.md`

## v1.8.7 — Autonomous-run reliability — silent reasoning (think in tool calls, not in the response) and roadmap run scope/resume of interrupted work (2026-11-02)

### Fixes

- **DONE** Roadmap run: the backlog is not the roadmap, and interrupted work resumes
  `verify:test packages/opencode/test/nocowboy/autopilot.test.ts`
  `verify:test packages/opencode/test/nocowboy/goal-command.test.ts`
  `verify:file packages/opencode/src/nocowboy/autopilot/autopilot.txt`
  `verify:file packages/opencode/src/nocowboy/session/autopilot.ts`
  `verify:file docs/features/roadmap-resume-and-backlog-scope.md`
- **DONE** Silent reasoning — think in tool calls, not in the response
  `verify:test packages/opencode/test/agent/prompt-contracts.test.ts`
  `verify:file packages/opencode/src/nocowboy/soul.txt`
  `verify:file packages/opencode/src/agent/prompt/auto.txt`
  `verify:file packages/opencode/src/agent/prompt/auto.ru.txt`
  `verify:file .nocowboy/rules/silent-reasoning.md`
  `verify:file docs/features/silent-reasoning.md`

## v1.9.0 — TUI feature layer, scale and autonomy — variant-A feature assembly, direct config editor, Changed tab and command/skill catalog, perf gate, multi-instance RSS budget, scheduled runs, reliable tool-calling for Chinese models, SQLite vector store (2026-11-03)

- **DONE** Architect предлагает опции, а не действует сразу
  `verify:file docs/features/architect-offers-options.md`
  `verify:file packages/opencode/src/agent/prompt/architect.txt`
  `verify:test packages/opencode/test/nocowboy/architect-offers-options.test.ts`
- **DONE** auto рутится через #route, а не через task
  `verify:file docs/features/auto-routes-not-task.md`
  `verify:grep packages/opencode/src/agent/prompt/auto.txt route`
- **DONE** Baseline и заморозка грязного рабочего дерева
  `verify:file docs/features/baseline-freeze.md`
- **DONE** blockWritesOutsideWorkingDirectories — запрет записи вне рабочего каталога
  `verify:file docs/features/block-writes-outside-working-dir.md`
  `verify:file packages/opencode/src/nocowboy/permission/config-paths.ts`
  `verify:grep packages/opencode/src/permission/index.ts WriteOutside`
- **DONE** Изменённые файлы — в отдельный таб Changed
  `verify:file docs/features/changed-files-tab.md`
  `verify:file packages/opencode/src/nocowboy/cli/cmd/tui/component/changed-files.tsx`
  `verify:test packages/opencode/test/cli/tui/changed-files-tab.test.tsx`
- **DONE** Модал-каталог команд и скилов с полной карточкой
  `verify:file docs/features/commands-skills-catalog-modal.md`
  `verify:file packages/opencode/src/nocowboy/cli/cmd/tui/routes/session/sidebar.tsx`
- **DONE** Dev mode — сбор статистики исходов tool-call, UI-панель и JSON-файл
  `verify:file docs/features/dev-mode.md`
  `verify:file packages/opencode/src/effect/runtime-flags.ts`
  `verify:file packages/nocowboy-telemetry/src/events.ts`
  `verify:test packages/opencode/test/nocowboy/dev-mode.test.ts`
- **DONE** Вычистить дубли/легаси команд и скилов, нормализовать description + when
  `verify:file docs/features/commands-skills-cleanup.md`
  `verify:file packaging/config/command`
- **DONE** Надёжность tool-calling на китайских моделях (DeepSeek/Kimi/Qwen/GLM)
  `verify:file docs/features/chinese-model-toolcalling.md`
  `verify:file packages/opencode/src/provider/transform.ts`
- **DONE** Привести документацию в синхрон с кодом (v1.8.1)
  `verify:file docs/features/docs-sync-with-code.md`
  `verify:file scripts/generate-docs.ts`
- **DONE** Headless TUI-тест-харнесс — двухъярусный контракт + seam
  `verify:file docs/features/headless-tui-test-harness.md`
  `verify:file packages/opencode/src/pty/pty.node.ts`
- **DONE** Idle compaction — свёртка простаивающего длинного контекста
  `verify:file docs/features/idle-compaction.md`
  `verify:file packages/opencode/src/session/compaction.ts`
  `verify:test packages/opencode/test/nocowboy/idle-compaction.test.ts`
- **DONE** Миграция lancedb → SQLite
  `verify:file docs/features/lancedb-migration.md`
  `verify:file packages/opencode/src/nocowboy/vector-store-migration.ts`
- **DONE** MCP cross-origin redirect protection
  `verify:file docs/features/mcp-cross-origin-redirect-protection.md`
  `verify:grep packages/opencode/src/mcp/index.ts redirect`
- **DONE** Свернуть MCP к минимуму: nutausik ядром, легаси убрать, community → opt-in
  `verify:file docs/features/mcp-minimize.md`
  `verify:file packaging/config/nocowboy.json`
  `verify:file packages/opencode/src/nocowboy/mcp/launcher.ts`
- **DONE** Perf-гейт: cold-start, RSS, первый кадр TUI — воспроизводимый протокол с baseline
  `verify:file scripts/perf-check.ts`
  `verify:file scripts/perf-baseline.json`
  `verify:file packages/opencode/src/nocowboy/perf/ready-marker.ts`
  `verify:test packages/opencode/test/nocowboy/perf/perf-metrics.test.ts`
  `verify:file docs/features/perf-gate.md`
- **DONE** Roadmap-чеклист — скрывать done, mark-done, живой source
  `verify:file packages/opencode/src/nocowboy/plugins/roadmap-checklist-model.ts`
  `verify:file packages/opencode/src/nocowboy/plugins/roadmap-checklist-source.ts`
  `verify:file packages/opencode/src/nocowboy/plugins/sidebar-roadmap.tsx`
  `verify:test packages/opencode/test/nocowboy/roadmap-checklist.test.ts`
  `verify:test packages/opencode/test/cli/tui/roadmap-sidebar.test.tsx`
  `verify:file docs/features/roadmap-checklist.md`
- **DONE** Scheduled / cron задачи — автономный запуск по расписанию
  `verify:file packages/opencode/src/nocowboy/scheduler/index.ts`
  `verify:file packages/opencode/src/nocowboy/scheduler/store.ts`
  `verify:file packages/opencode/src/nocowboy/scheduler/cron.ts`
  `verify:file packages/opencode/src/nocowboy/cli/cmd/schedule.ts`
  `verify:test packages/opencode/test/nocowboy/scheduler/scheduler.test.ts`
  `verify:test packages/opencode/test/nocowboy/scheduler/command.test.ts`
  `verify:file docs/features/scheduled-cron-tasks.md`
- **DONE** Go/Rust offload рендер-ядра и индексации (по профилю)
  `verify:file docs/adr/007-go-runtime-offload.md`
  `verify:file docs/adr/spikes/007-go-runtime-offload/README.md`
  `verify:file docs/features/go-runtime-offload.md`
- **DONE** Settings — полноценный редактор конфига без дубля с Info
  `verify:file packages/opencode/src/nocowboy/cli/cmd/tui/component/settings-config-model.ts`
  `verify:file packages/opencode/src/nocowboy/cli/cmd/tui/component/settings-field-row.tsx`
  `verify:test packages/opencode/test/nocowboy/settings-config-model.test.ts`
  `verify:test packages/opencode/test/nocowboy/project-config-update.test.ts`
  `verify:file docs/features/settings-config-editor.md`
- **DONE** Живой индикатор текущего агента в TUI
  `verify:file packages/opencode/src/nocowboy/cli/cmd/tui/component/prompt/active-agent.ts`
  `verify:test packages/opencode/test/cli/tui/active-agent.test.ts`
  `verify:test packages/opencode/test/cli/tui/active-agent-indicator.test.tsx`
  `verify:file docs/features/tui-active-agent-indicator.md`
- **DONE** Вычистка подтверждённо-unreachable кода
  `verify:file docs/features/unreachable-cleanup.md`
  `verify:typecheck`
  `verify:test packages/opencode/test/cli/tui/headless-render.test.tsx`
- **DONE** Сборка TUI: platform общая, feature — свой (вариант А)
  `verify:file packages/opencode/src/nocowboy/cli/cmd/tui/app.tsx`
  `verify:file packages/opencode/src/nocowboy/cli/cmd/tui/routes/session/sidebar.tsx`
  `verify:file packages/opencode/src/cli/cmd/tui/renderer.ts`
  `verify:test packages/opencode/test/cli/tui/headless-render.test.tsx`
  `verify:file docs/features/tui-assembly.md`
- **DONE** ADR: независимость + ownership-политика
  `verify:file docs/adr/008-independent-harness.md`
  `verify:file docs/features/adr-independent-harness.md`
  `verify:cmd bun run scripts/ownership-manifest.ts --check`
  `verify:cmd bun run scripts/engine-manifest.ts --check`
- **DONE** Мульти-инстанс: максимум проектов на одном лэптопе без фриза
  `verify:file docs/features/multi-instance-low-rss.md`
  `verify:file packages/opencode/src/nocowboy/budget.ts`
  `verify:test packages/opencode/test/nocowboy/multi-instance-rss.test.ts`

## v1.10.0 — Product-quality TUI pass — model/agent configuration hierarchy with real selectors, readable permissions, complete RU/EN localization, and independent resumable indexing memory budget (2026-11-03)

### Indexing

- **DONE** Code indexing — independent memory admission and resumable scan
  `verify:file docs/features/indexing-memory-admission.md`
  `verify:test packages/opencode/test/nocowboy/memory-budget.test.ts`
  `verify:cmd cd packages/nocowboy-indexing && bun test test/nocowboy/indexing/processors/scanner.test.ts`

### Settings UX

- **DONE** Settings — model/agent hierarchy, real selectors, responsive permissions
  `verify:file docs/features/settings-config-editor.md`
  `verify:test packages/opencode/test/nocowboy/settings-config-model.test.ts`
  `verify:test packages/opencode/test/cli/tui/tui-structure.test.ts`

### Localization

- **DONE** UI localization — complete RU/EN coverage and missing-key detection
  `verify:file docs/features/ui-localization-coverage.md`
  `verify:cmd cd packages/opencode && bun test test/nocowboy/i18n.test.ts`
  `verify:cmd cd packages/opencode && bun test test/nocowboy/i18n-coverage.test.ts`

## v1.11.0 — Roadmap tab: dedicated live view, every pending item visible, blocked work separated from active, and a readable row layout (2026-11-03)

### Roadmap

- **DONE** Roadmap — отдельная живая вкладка и корректный список pending/blocked
  `verify:file docs/features/roadmap-checklist.md`
  `verify:test packages/opencode/test/nocowboy/roadmap-checklist.test.ts`
  `verify:test packages/opencode/test/cli/tui/roadmap-sidebar.test.tsx`

## v1.17.0 — Roadmap split: active plan + finished archive, scoped verification

- **DONE** Roadmap split: активный план + архив roadmap-finished.json, проверки по scope
  `verify:file docs/features/roadmap-active-split.md`
  `verify:test packages/opencode/test/nocowboy/roadmap-split.test.ts`
  `verify:grep scripts/verify-roadmap.ts --all`
  `verify:grep scripts/lib/roadmap-types.ts selectVerification`

## v1.21.0 — TUI interaction fixes: readable shortcut tooltips, mouse-resizable sidebar, permanent system status row

- **DONE** Тултипы: шорткаты форматируются, а не печатаются как [object Object]
  `verify:file packages/opencode/src/nocowboy/util/shortcut-format.ts`
  `verify:test packages/opencode/test/nocowboy/shortcut-format.test.ts`
  `verify:test packages/opencode/test/nocowboy/hover-tip.test.tsx`
  `verify:file docs/features/shortcut-tooltip-format.md`
- **DONE** Сайдбар: ресайз мышью в одну сторону (только расширение)
  `verify:file packages/opencode/src/nocowboy/cli/cmd/tui/routes/session/sidebar.tsx`
  `verify:file packages/opencode/src/nocowboy/cli/cmd/tui/context/sidebar-state.tsx`
  `verify:test packages/opencode/test/nocowboy/cli/cmd/tui/sidebar-resize.test.tsx`
  `verify:file docs/features/sidebar-mouse-resize.md`
- **DONE** Системная информационная строка: постоянный ряд статуса внизу
  `verify:file packages/opencode/src/nocowboy/cli/cmd/tui/component/prompt/index.tsx`
  `verify:test packages/opencode/test/nocowboy/cli/cmd/tui/system-information-row.test.tsx`
  `verify:file docs/features/system-information-row.md`

## v1.22.0 — Автономный прогон — бисекция пакета worktree-мержей, детект прогресс-застоя агента с problems-видом, severity-маршрутизация эскалаций блокеров и гейт согласованности версии релиза

- **DONE** Бисекция пакета worktree-мержей (условный)
  `verify:test packages/opencode/test/nocowboy/roadmap-merge-queue.test.ts`
  `verify:file packages/opencode/src/nocowboy/roadmap/merge-queue.ts`
  `verify:file docs/features/merge-queue-bisect.md`
- **DONE** Детект прогресс-застоя агента и problems-представление
  `verify:test packages/opencode/test/nocowboy/progress-stall.test.ts`
  `verify:test packages/opencode/test/nocowboy/progress-actions.test.ts`
  `verify:test packages/opencode/test/nocowboy/cli/cmd/tui/problems-view.test.tsx`
  `verify:file docs/features/progress-stall-detection.md`
- **DONE** Severity-маршрутизация эскалации блокеров
  `verify:test packages/opencode/test/nocowboy/escalation.test.ts`
  `verify:test packages/opencode/test/nocowboy/handoff-escalation.test.ts`
  `verify:file docs/features/severity-escalation-routing.md`
- **DONE** Гейт согласованности версии релиза
  `verify:cmd bun scripts/version-check.ts --check`
  `verify:test packages/opencode/test/nocowboy/version-consistency-gate.test.ts`
  `verify:file docs/features/version-consistency-gate.md`

## v1.23.0

- **DONE** Аудит-находка: единая модель и реестр правил
  `verify:test packages/opencode/test/nocowboy/audit/finding.test.ts`
  `verify:test packages/opencode/test/nocowboy/audit/registry.test.ts`
  `verify:test packages/opencode/test/nocowboy/audit/report.test.ts`
  `verify:test packages/opencode/test/nocowboy/audit/cli.test.ts`
  `verify:file packages/opencode/src/nocowboy/audit/finding.ts`
  `verify:file packages/opencode/src/nocowboy/audit/registry.ts`
  `verify:file packages/opencode/src/nocowboy/audit/report.ts`
  `verify:file docs/features/audit-finding-model.md`
- **DONE** Adversarial-верификация находок
  `verify:test packages/opencode/test/nocowboy/audit/verify/verifier.test.ts`
  `verify:test packages/opencode/test/nocowboy/audit/verify/repro.test.ts`
  `verify:test packages/opencode/test/nocowboy/audit/verify/cli.test.ts`
  `verify:file packages/opencode/src/nocowboy/audit/verify/verifier.ts`
  `verify:file packages/opencode/src/nocowboy/audit/verify/repro.ts`
  `verify:file docs/features/audit-adversarial-verifier.md`
- **DONE** Детектор дубликатов по нормализованному AST
  `verify:test packages/opencode/test/nocowboy/audit/duplication/duplication.test.ts`
  `verify:file packages/opencode/src/nocowboy/audit/rules/duplication.ts`
  `verify:file packages/nocowboy-indexing/src/tree-sitter/tokens.ts`
  `verify:file docs/features/audit-duplication.md`
- **DONE** RENAR/SENAR-инварианты и метрики качества аудита
  `verify:test packages/opencode/test/nocowboy/audit/metrics/renar.test.ts`
  `verify:test packages/opencode/test/nocowboy/audit/metrics/metrics.test.ts`
  `verify:file packages/opencode/src/nocowboy/audit/rules/renar.ts`
  `verify:file packages/opencode/src/nocowboy/audit/metrics/compute.ts`
  `verify:file docs/features/audit-renar-metrics.md`
- **DONE** Правила unsafe-паттернов и утечек ресурсов
  `verify:test packages/opencode/test/nocowboy/audit/unsafe/unsafe.test.ts`
  `verify:test packages/opencode/test/nocowboy/audit/unsafe/quality-ratchet.test.ts`
  `verify:file packages/opencode/src/nocowboy/audit/rules/unsafe.ts`
  `verify:file scripts/quality-ratchet.ts`
  `verify:file docs/features/audit-unsafe-leaks.md`
- **DONE** Детерминированные правила на knowledge-graph: циклы, слои, мёртвый код
  `verify:cmd cd packages/opencode && bun test test/nocowboy/audit/graph/graph.test.ts`
  `verify:cmd cd packages/opencode && bun test test/nocowboy/audit/graph/capability.test.ts`
  `verify:cmd cd packages/opencode && bun test test/nocowboy/audit/graph/baseline.test.ts`
  `verify:file packages/opencode/src/nocowboy/audit/rules/graph.ts`
  `verify:file packages/opencode/src/nocowboy/audit/capability.ts`
  `verify:file packages/opencode/src/nocowboy/audit/baseline.ts`
  `verify:file scripts/audit-baseline.json`
  `verify:file scripts/graph-audit.ts`
  `verify:file docs/features/audit-graph-core-rules.md`
- **DONE** Инкрементальность, кэш и бюджет токенов
  `verify:cmd cd packages/opencode && bun test test/nocowboy/audit/incremental/incremental.test.ts`
  `verify:file packages/opencode/src/nocowboy/audit/cache.ts`
  `verify:file packages/opencode/src/nocowboy/audit/incremental.ts`
  `verify:file packages/opencode/src/nocowboy/audit/incremental-run.ts`
  `verify:file docs/features/audit-incremental-budget.md`
- **DONE** Language packs — правила аудита по языкам
  `verify:cmd cd packages/opencode && bun test test/nocowboy/audit/languages/detect.test.ts`
  `verify:cmd cd packages/opencode && bun test test/nocowboy/audit/languages/language-packs.test.ts`
  `verify:file packages/opencode/src/nocowboy/audit/languages/registry.ts`
  `verify:file packages/opencode/src/nocowboy/audit/languages/detect.ts`
  `verify:file packages/opencode/src/nocowboy/audit/languages/typescript/pack.ts`
  `verify:file packages/opencode/src/nocowboy/audit/languages/python/pack.ts`
  `verify:file packages/opencode/src/nocowboy/audit/languages/go/pack.ts`
  `verify:file docs/features/audit-language-packs.md`
- **DONE** Проверка валидации на границах доверия
  `verify:cmd cd packages/opencode && bun test test/nocowboy/audit/boundary/boundary.test.ts`
  `verify:file packages/opencode/src/nocowboy/audit/rules/boundary.ts`
  `verify:file packages/opencode/src/nocowboy/audit/languages/boundary/catalog.ts`
  `verify:file packages/opencode/src/nocowboy/audit/languages/boundary/typescript.ts`
  `verify:file packages/opencode/src/nocowboy/audit/languages/boundary/python.ts`
  `verify:file scripts/audit-boundary-allowlist.json`
  `verify:file scripts/audit-boundary-baseline.json`
  `verify:file docs/features/audit-boundary-validation.md`
- **DONE** Семантический LLM-аудит по подсистемам на срезах графа
  `verify:cmd cd packages/opencode && bun test test/nocowboy/audit/semantic/semantic.test.ts`
  `verify:cmd cd packages/opencode && bun test test/nocowboy/audit/semantic/prompt.test.ts`
  `verify:cmd cd packages/opencode && bun test test/nocowboy/audit/semantic/ledger.test.ts`
  `verify:file packages/opencode/src/nocowboy/audit/semantic/slice.ts`
  `verify:file packages/opencode/src/nocowboy/audit/semantic/prompt.ts`
  `verify:file packages/opencode/src/nocowboy/audit/semantic/runner.ts`
  `verify:file packages/opencode/src/nocowboy/audit/semantic/validator.ts`
  `verify:file packages/opencode/src/nocowboy/audit/semantic/ledger.ts`
  `verify:file docs/features/audit-semantic-subsystems.md`
- **DONE** Findings → roadmap, ratchet и команда /audit
  `verify:cmd cd packages/opencode && bun test test/nocowboy/audit/workflow/workflow.test.ts`
  `verify:cmd cd packages/opencode && bun test test/nocowboy/audit/workflow/cli.test.ts`
  `verify:file packages/opencode/src/nocowboy/audit/workflow.ts`
  `verify:file packages/opencode/src/nocowboy/audit/ratchet.ts`
  `verify:file packages/opencode/src/nocowboy/audit/tickets.ts`
  `verify:file packages/opencode/src/nocowboy/audit/seen.ts`
  `verify:file packages/opencode/src/nocowboy/audit/semantic/pipeline.ts`
  `verify:file packages/opencode/src/cli/cmd/audit.ts`
  `verify:file .nocowboy/command/audit.md`
  `verify:file scripts/audit-workflow-baseline.json`
  `verify:file docs/features/audit-workflow.md`
- **DONE** Contract drift: tools, events, permissions, roadmap verify
  `verify:cmd cd packages/opencode && bun test test/nocowboy/audit/contract/contract.test.ts`
  `verify:file packages/opencode/src/nocowboy/audit/rules/contract.ts`
  `verify:file packages/opencode/src/nocowboy/audit/contract/typescript.ts`
  `verify:file packages/opencode/src/nocowboy/audit/contract/roadmap.ts`
  `verify:file packages/opencode/src/nocowboy/audit/contract/python.ts`
  `verify:file packages/opencode/src/nocowboy/audit/contract/go.ts`
  `verify:file scripts/contract-audit.ts`
  `verify:file docs/features/audit-contract-drift.md`
- **DONE** Единый источник истины: roadmap item ↔ NUTAUSIK task, без второй доски
  `verify:cmd cd packages/opencode && bun test test/nocowboy/roadmap/roadmap-task-link.test.ts`
  `verify:cmd bun run --cwd packages/nutausik test --run tests/unit/backend/task-link.test.ts`
  `verify:file packages/nutausik/src/service/task-link.ts`
  `verify:file packages/nutausik/src/backend/migrations/index.ts`
  `verify:file packages/opencode/src/nocowboy/roadmap/task-link.ts`
  `verify:file packages/opencode/src/nocowboy/audit/contract/task-drift.ts`
  `verify:file docs/features/unify-roadmap-nutausik-task-link.md`

## v1.24.0

- **DONE** Adapter conformance: один каталог и обязательный conformance suite
  `verify:test packages/opencode/test/nocowboy/audit/languages/conformance.test.ts`
  `verify:test packages/opencode/test/nocowboy/audit/languages/lint.test.ts`
  `verify:file packages/opencode/src/nocowboy/audit/languages/conformance.ts`
  `verify:file packages/opencode/src/nocowboy/audit/languages/conformance-report.ts`
  `verify:file packages/opencode/src/nocowboy/audit/languages/lint.ts`
  `verify:file packages/opencode/src/nocowboy/audit/languages/catalog.ts`
  `verify:file scripts/audit-conformance.ts`
  `verify:file docs/features/audit-adapter-conformance.md`
- **DONE** Baseline: единственный источник — транк, union по умолчанию
  `verify:test packages/opencode/test/nocowboy/audit/baseline-control.test.ts`
  `verify:test packages/opencode/test/nocowboy/audit/baseline-guard.test.ts`
  `verify:test packages/opencode/test/nocowboy/audit/graph/baseline.test.ts`
  `verify:file packages/opencode/src/nocowboy/audit/baseline.ts`
  `verify:file packages/opencode/src/nocowboy/audit/baseline-command.ts`
  `verify:file packages/opencode/src/nocowboy/audit/baseline-guard.ts`
  `verify:file packages/opencode/src/nocowboy/audit/repository.ts`
  `verify:file scripts/audit-baseline-guard.ts`
  `verify:file docs/features/audit-baseline-trunk-authority.md`
- **DONE** False-positive containment: правило не блокирует без clean corpus
  `verify:test packages/opencode/test/nocowboy/audit/precision/corpus.test.ts`
  `verify:test packages/opencode/test/nocowboy/audit/precision/report.test.ts`
  `verify:test packages/opencode/test/nocowboy/audit/precision/registration.test.ts`
  `verify:file packages/opencode/src/nocowboy/audit/precision/corpus.ts`
  `verify:file packages/opencode/src/nocowboy/audit/precision/report.ts`
  `verify:file packages/opencode/src/nocowboy/audit/precision/policy.ts`
  `verify:file packages/opencode/src/nocowboy/audit/precision/containment.ts`
  `verify:file packages/opencode/src/nocowboy/audit/precision/registration.ts`
  `verify:file docs/features/audit-false-positive-containment.md`
- **DONE** Baseline budget: владелец, причина и обязательное сокращение
  `verify:test packages/opencode/test/nocowboy/audit/graph/baseline-budget.test.ts`
  `verify:test packages/opencode/test/nocowboy/audit/baseline-control.test.ts`
  `verify:test packages/opencode/test/nocowboy/audit/workflow/workflow.test.ts`
  `verify:file packages/opencode/src/nocowboy/audit/baseline-notes.ts`
  `verify:file packages/opencode/src/nocowboy/audit/shrink-report.ts`
  `verify:file packages/opencode/src/nocowboy/audit/baseline-command.ts`
  `verify:file scripts/audit-baseline-notes.json`
  `verify:file docs/features/audit-baseline-budget-shrink.md`
- **DONE** Confidence gating: hypothesis никогда не блокирует и не создаёт тикет
  `verify:test packages/opencode/test/nocowboy/audit/confidence.test.ts`
  `verify:test packages/opencode/test/nocowboy/audit/verify/verifier.test.ts`
  `verify:test packages/opencode/test/nocowboy/audit/precision/report.test.ts`
  `verify:file packages/opencode/src/nocowboy/audit/confidence.ts`
  `verify:file packages/opencode/src/nocowboy/audit/ratchet.ts`
  `verify:file packages/opencode/src/nocowboy/audit/tickets.ts`
  `verify:file packages/opencode/src/nocowboy/audit/verify/verifier.ts`
  `verify:file docs/features/audit-confidence-gating.md`
- **DONE** Audit merge gate: audit diff обязателен на каждом merge
  `verify:test packages/opencode/test/nocowboy/audit/workflow/merge-gate.test.ts`
  `verify:test packages/opencode/test/nocowboy/task-worktree.test.ts`
  `verify:test packages/opencode/test/nocowboy/roadmap-audit-tool.test.ts`
  `verify:file packages/opencode/src/nocowboy/audit/merge-gate.ts`
  `verify:file scripts/audit-ci.ts`
  `verify:file .github/workflows/audit-merge-gate.yml`
  `verify:file packages/opencode/src/nocowboy/roadmap/task-worktree.ts`
  `verify:file packages/opencode/src/nocowboy/roadmap/audit.ts`
  `verify:file docs/features/audit-ci-merge-gate.md`
  `verify:file docs/guides/audit-merge-gate.md`
- **DONE** Self-application: аудит на самом NoCowboy как release-артефакт
  `verify:cmd cd packages/opencode && bun test test/nocowboy/audit/release-report.test.ts`
  `verify:cmd cd packages/opencode && bun test test/nocowboy/audit/graph/graph.test.ts`
  `verify:cmd cd packages/opencode && bun test test/nocowboy/audit/languages/matcher.test.ts`
  `verify:file packages/opencode/src/nocowboy/audit/release-report.ts`
  `verify:file scripts/audit-release-report.ts`
  `verify:file docs/releases/1.24.0-audit.md`
  `verify:file docs/features/audit-self-application-report.md`
  `verify:file scripts/audit-baseline.json`
  `verify:file scripts/audit-workflow-baseline.json`
  `verify:file scripts/audit-baseline-notes.json`

## v1.25.0 — Аудит-программа, финальная волна — полный self-application отчёт с adversarial-верификацией, release-budget scope и verifier wiring, god-files, import-cycles и non-code assets, MCP-гигиена, инкрементальный merge-gate и целостность merge-state

- **DONE** Audit button
  `verify:file docs/features/audit-button.md`
  `verify:test packages/opencode/test/nocowboy/audit/full-report.test.ts`
  `verify:test packages/opencode/test/nocowboy/audit-command.test.ts`
  `verify:test packages/opencode/test/cli/tui/audit-button.test.tsx`
- **DONE** Audit full report
  `verify:file docs/features/audit-full-report.md`
  `verify:test packages/opencode/test/nocowboy/audit/audit-full-report.test.ts`
  `verify:test packages/opencode/test/nocowboy/audit/cli.test.ts`
- **DONE** Audit god files
  `verify:file docs/features/audit-god-files.md`
  `verify:test packages/opencode/test/nocowboy/audit/structure/structure-files.test.ts`
  `verify:test packages/opencode/test/nocowboy/audit/structure/structure-functions.test.ts`
- **DONE** Audit mcp hygiene
  `verify:file docs/features/audit-mcp-hygiene.md`
  `verify:test packages/opencode/test/nocowboy/mcp-audit.test.ts`
  `verify:test packages/opencode/test/nocowboy/mcp-audit-fix.test.ts`
  `verify:test packages/opencode/test/nocowboy/config/shipped-mcp-defaults.test.ts`
- **DONE** Audit merge gate incremental cache
  `verify:file docs/features/audit-merge-gate-incremental-cache.md`
  `verify:test packages/opencode/test/nocowboy/audit/workflow/workflow-cache.test.ts`
  `verify:test packages/opencode/test/nocowboy/audit/workflow/merge-gate.test.ts`
- **DONE** Audit release budget scope
  `verify:file docs/features/audit-release-budget-scope.md`
  `verify:test packages/opencode/test/nocowboy/audit/graph/baseline-budget.test.ts`
  `verify:test packages/opencode/test/nocowboy/audit/workflow/merge-gate.test.ts`
  `verify:cmd bun run audit:budget:enforce -- --release-version 1.25.0`
- **DONE** Audit release verifier wiring
  `verify:file docs/features/audit-release-verifier-wiring.md`
  `verify:test packages/opencode/test/nocowboy/audit/release-verify.test.ts`
  `verify:test packages/opencode/test/nocowboy/audit/release-report.test.ts`
- **DONE** Audit scope non-code assets
  `verify:file docs/features/audit-scope-noncode-assets.md`
  `verify:test packages/opencode/test/nocowboy/audit/assets/assets-scope.test.ts`
  `verify:test packages/opencode/test/nocowboy/audit/assets/assets-detectors.test.ts`
- **DONE** Harness merge state integrity
  `verify:file docs/features/harness-merge-state-integrity.md`
  `verify:test packages/opencode/test/nocowboy/task-worktree.test.ts`
  `verify:test packages/opencode/test/nocowboy/archive.test.ts`
- **DONE** Audit dead code shrink continuation
  `verify:file docs/features/audit-dead-code-shrink-continuation.md`
  `verify:cmd cd packages/opencode && bun test test/nocowboy/audit/graph/graph.test.ts`
  `verify:cmd cd packages/opencode && bun test test/nocowboy/audit/graph/baseline-budget.test.ts`
  `verify:cmd bun run audit:budget -- --release-version 1.25.0`
- **DONE** Audit import cycles self-reexport policy
  `verify:file docs/features/audit-import-cycles-self-reexport-policy.md`
  `verify:cmd cd packages/opencode && bun test test/nocowboy/audit/graph/graph.test.ts`
  `verify:cmd cd packages/opencode && bun test test/nocowboy/audit/graph/baseline.test.ts`
  `verify:cmd cd packages/opencode && bun test test/nocowboy/audit/release-report.test.ts`

## v1.26.0

- **DONE** Audit context engine
  `verify:file docs/features/audit-context-engine.md`
  `verify:test packages/opencode/test/nocowboy/audit/context/context.test.ts`
- **DONE** Audit deps vulns
  `verify:file docs/features/audit-deps-vulns.md`
  `verify:test packages/opencode/test/nocowboy/audit/deps/offline-clean.test.ts`
  `verify:test packages/opencode/test/nocowboy/audit/deps/parsers.test.ts`
  `verify:test packages/opencode/test/nocowboy/audit/deps/checks.test.ts`
  `verify:test packages/opencode/test/nocowboy/audit/deps/report-baseline.test.ts`
- **DONE** Audit domain api db
  `verify:file docs/features/audit-domain-api-db.md`
  `verify:test packages/opencode/test/nocowboy/audit/api-db/api-db.test.ts`
- **DONE** Audit domain code quality
  `verify:file docs/features/audit-domain-code-quality.md`
  `verify:test packages/opencode/test/nocowboy/audit/code-quality/code-quality.test.ts`
- **DONE** Audit domain devops
  `verify:file docs/features/audit-domain-devops.md`
  `verify:test packages/opencode/test/nocowboy/audit/devops/devops.test.ts`
- **DONE** Audit domain legal fz152
  `verify:file docs/features/audit-domain-legal-fz152.md`
  `verify:test packages/opencode/test/nocowboy/audit/precision/legal/legal.test.ts`
- **DONE** Audit domain rise architecture
  `verify:file docs/features/audit-domain-rise-architecture.md`
  `verify:test packages/opencode/test/nocowboy/audit/rise/rise.test.ts`
- **DONE** Audit domain security
  `verify:file docs/features/audit-domain-security.md`
  `verify:test packages/opencode/test/nocowboy/audit/security/security.test.ts`
- **DONE** Audit no cowboy profile
  `verify:file docs/features/audit-no-cowboy-profile.md`
  `verify:test packages/opencode/test/nocowboy/audit/nocowboy-profile.test.ts`
- **DONE** Audit puppetmaster profile
  `verify:file docs/features/audit-puppetmaster-profile.md`
  `verify:test packages/opencode/test/nocowboy/audit/puppetmaster-profile.test.ts`
- **DONE** Audit semantic corpus
  `verify:file docs/features/audit-semantic-corpus.md`
  `verify:test packages/opencode/test/nocowboy/audit/semantic/corpus.test.ts`
- **DONE** Audit semantic live agent
  `verify:file docs/features/audit-semantic-live-agent.md`
  `verify:test packages/opencode/test/nocowboy/audit/semantic/live.test.ts`
- **DONE** Audit semantic live verifier
  `verify:file docs/features/audit-semantic-live-verifier.md`
  `verify:test packages/opencode/test/nocowboy/audit/verify/live.test.ts`
  `verify:test packages/opencode/test/nocowboy/audit/verify/cli.test.ts`
- **DONE** Audit stack packs
  `verify:file docs/features/audit-stack-packs.md`
  `verify:test packages/opencode/test/nocowboy/audit/stacks/stack-packs.test.ts`
- **DONE** Audit stack js ts frameworks
  `verify:file docs/features/audit-stack-js-ts-frameworks.md`
  `verify:test packages/opencode/test/nocowboy/audit/stacks/stack-packs.test.ts`
- **DONE** Audit stack python go rust
  `verify:file docs/features/audit-stack-python-go-rust.md`
  `verify:test packages/opencode/test/nocowboy/audit/stacks/stack-packs-python-go-rust.test.ts`
- **DONE** Harness merge proof
  `verify:file docs/features/harness-merge-proof.md`
  `verify:test packages/opencode/test/nocowboy/merge-artifact.test.ts`
  `verify:test packages/opencode/test/nocowboy/task-worktree.test.ts`
- **DONE** Harness feature evidence report
  `verify:file docs/features/harness-feature-evidence-report.md`
  `verify:test packages/opencode/test/nocowboy/feature-evidence-report.test.ts`
  `verify:test packages/opencode/test/nocowboy/docs-gen.test.ts`
- **DONE** Harness worker sandbox
  `verify:file docs/features/harness-worker-sandbox.md`
  `verify:test packages/opencode/test/nocowboy/worker-sandbox.test.ts`
- **DONE** Prompt eval and token budget
  `verify:file docs/features/prompt-eval-and-token-budget.md`
  `verify:test packages/opencode/test/nocowboy/prompt-eval/gate.test.ts`
  `verify:test packages/opencode/test/nocowboy/prompt-eval/inventory.test.ts`

## v1.26.5 — Harness: multi-runner и durable slot pool, merge-queue по умолчанию, auto-merge по PASS, конвейер ревью на item, workspace lease, метрики item'ов, resource governor, review-quality guard, width-8 benchmark, batch touch map, audit scope

- **DONE** Harness audit scope
  `verify:test packages/opencode/test/nocowboy/roadmap-audit-scope.test.ts`
  `verify:file packages/opencode/src/nocowboy/roadmap/audit-scope.ts`
  `verify:file docs/features/harness-audit-scope.md`
- **DONE** Harness auto merge on PASS
  `verify:test packages/opencode/test/nocowboy/auto-merge-on-pass.test.ts`
  `verify:file packages/opencode/src/nocowboy/roadmap/auto-merge.ts`
  `verify:file docs/features/harness-auto-merge-on-pass.md`
- **DONE** Harness batch touch map
  `verify:test packages/opencode/test/nocowboy/touch-map.test.ts`
  `verify:file packages/opencode/src/nocowboy/roadmap/touch-map.ts`
  `verify:file docs/features/harness-batch-touch-map.md`
- **DONE** Harness item metrics
  `verify:test packages/opencode/test/nocowboy/roadmap/item-metrics.test.ts`
  `verify:file packages/opencode/src/nocowboy/roadmap/metrics.ts`
  `verify:file docs/features/harness-item-metrics.md`
- **DONE** Harness merge queue default
  `verify:test packages/opencode/test/nocowboy/roadmap-merge-queue.test.ts`
  `verify:test packages/opencode/test/nocowboy/auto-merge-on-pass.test.ts`
  `verify:file packages/opencode/src/nocowboy/roadmap/merge-queue.ts`
  `verify:file docs/features/harness-merge-queue-default.md`
- **DONE** Harness resource governor
  `verify:test packages/opencode/test/nocowboy/governor/semaphore.test.ts`
  `verify:test packages/opencode/test/nocowboy/governor/provider.test.ts`
  `verify:test packages/opencode/test/nocowboy/governor/status.test.ts`
  `verify:file packages/opencode/src/nocowboy/governor/heavy.ts`
  `verify:file docs/features/harness-resource-governor.md`
- **DONE** Harness review quality guard
  `verify:test packages/opencode/test/nocowboy/roadmap/review-quality.test.ts`
  `verify:test packages/opencode/test/nocowboy/roadmap/review-quality-audit.test.ts`
  `verify:file packages/opencode/src/nocowboy/roadmap/review-quality.ts`
  `verify:file docs/features/harness-review-quality-guard.md`
- **DONE** Harness width 8 benchmark
  `verify:test packages/opencode/test/nocowboy/roadmap/width-benchmark.test.ts`
  `verify:file packages/opencode/src/nocowboy/roadmap/width-benchmark.ts`
  `verify:file docs/analysis/harness-width-8-benchmark.md`
  `verify:file docs/features/harness-width-8-benchmark.md`
- **DONE** Harness workspace lease
  `verify:test packages/opencode/test/nocowboy/workspace-lease.test.ts`
  `verify:file packages/opencode/src/nocowboy/workspace/lease.ts`
  `verify:file docs/features/harness-workspace-lease.md`
- **DONE** Harness item pipeline
  `verify:test packages/opencode/test/nocowboy/item-pipeline.test.ts`
  `verify:test packages/opencode/test/nocowboy/item-pipeline-contract.test.ts`
  `verify:file packages/opencode/src/nocowboy/roadmap/item-pipeline.ts`
  `verify:file docs/features/harness-item-pipeline.md`
- **DONE** Harness multi runner
  `verify:test packages/opencode/test/nocowboy/multi-runner.test.ts`
  `verify:file packages/opencode/src/nocowboy/roadmap/runner-queue.ts`
  `verify:file packages/opencode/src/nocowboy/roadmap/multi-runner.ts`
  `verify:file docs/features/harness-multi-runner.md`
- **DONE** Harness slot pool
  `verify:test packages/opencode/test/nocowboy/slot-pool.test.ts`
  `verify:file packages/opencode/src/nocowboy/roadmap/slot-pool.ts`
  `verify:file docs/features/harness-slot-pool.md`

## v1.26.6 — Harness: самовосстанавливающиеся stale-локи, типизированный busy-транк, видимое ожидание trunk-лока

- **DONE** Harness: восстановление stale-локов, busy-транк как результат, видимое ожидание
  `verify:test packages/opencode/test/nocowboy/file-lock.test.ts`
  `verify:file packages/opencode/src/nocowboy/workspace/file-lock.ts`
  `verify:file docs/features/harness-stale-lock-recovery.md`

## v1.26.8 — Harness: routed-ход доставляет задание один раз — бесконечный повтор worker'а устранён

### Fixes

- **DONE** Harness: routed-ход доставляет задание один раз — бесконечный повтор worker'а
  `verify:test packages/opencode/test/session/prompt-queue.test.ts`
  `verify:file packages/opencode/src/session/prompt.ts`
  `verify:file docs/features/session-routed-turn-once.md`

## v1.26.10 — Harness: terminal OOM protection — PSI-вотчер и root guard вместо убийства процессов, memory admission на чекпоинтах аллокации (ADR-013/014)

_No roadmap items in this release._

---

## v1.27.0 — Audit: sandbox и trust boundary, triage, batch review, codex-level, домены и стеки, model policy, orchestrator, quality gate, market report, терминология и release acceptance; docs final rewrite, harness benchmark, контракт NUTAUSIK, config single source of truth

- **DONE** Audit agent sandbox & trust boundary
  `verify:cmd cd packages/opencode && bun run test test/nocowboy/audit/sandbox.test.ts`
  `verify:file docs/features/audit-agent-sandbox.md`
  `verify:typecheck`
- **DONE** Audit triage
  `verify:cmd cd packages/opencode && bun run test test/nocowboy/audit/triage.test.ts`
  `verify:file docs/features/audit-triage.md`
  `verify:typecheck`
- **DONE** Config single source of truth — models global by default
  `verify:cmd cd packages/opencode && bun run test test/nocowboy/config-single-source.test.ts`
  `verify:file docs/features/config-single-source-of-truth.md`
  `verify:typecheck`
- **DONE** Docs harness benchmark
  `verify:cmd cd packages/opencode && bun run test test/nocowboy/bench/harness-benchmark.test.ts`
  `verify:file docs/analysis/harness-benchmark-2026-11-09.md`
  `verify:file docs/features/docs-harness-benchmark.md`
- **DONE** NUTAUSIK: углубить контракт, не процесс
  `verify:cmd cd packages/opencode && bun run test test/nocowboy/nutausik-certification.test.ts`
  `verify:cmd cd packages/nutausik && bun run test tests/unit/certification-contract.test.ts`
  `verify:cmd cd packages/nutausik && bun run typecheck`
  `verify:file docs/features/nutausik-memory-contract.md`
- **DONE** Codex-level audit
  `verify:file packages/opencode/src/nocowboy/audit/context/index.ts`
  `verify:file packages/opencode/src/nocowboy/audit/requirements/index.ts`
  `verify:file packages/opencode/src/nocowboy/audit/routing/index.ts`
  `verify:file packages/opencode/src/nocowboy/audit/workflow.ts`
  `verify:file docs/features/audit-codex-level.md`
  `verify:cmd cd packages/opencode && bun test test/nocowboy/audit/requirements/requirements.test.ts`
  `verify:cmd cd packages/opencode && bun test test/nocowboy/audit/routing/routing.test.ts`
  `verify:cmd cd packages/opencode && bun test test/nocowboy/audit/codex-level.test.ts`
  `verify:typecheck`
- **DONE** Batch integration review (LLM)
  `verify:file packages/opencode/src/nocowboy/audit/batch-review/index.ts`
  `verify:file docs/features/audit-batch-review.md`
  `verify:cmd cd packages/opencode && bun test test/nocowboy/audit/batch-review/batch-review.test.ts`
  `verify:cmd cd packages/opencode && bun test test/nocowboy/audit/batch-review/interaction.test.ts`
  `verify:typecheck`
- **DONE** Audit domain design styles
  `verify:file packages/opencode/src/nocowboy/audit/design/index.ts`
  `verify:file docs/features/audit-domain-design-styles.md`
  `verify:cmd cd packages/opencode && bun test test/nocowboy/audit/design/design-styles.test.ts`
  `verify:typecheck`
- **DONE** Audit domain performance
  `verify:file packages/opencode/src/nocowboy/audit/perf/index.ts`
  `verify:file docs/features/audit-domain-performance.md`
  `verify:cmd cd packages/opencode && bun test test/nocowboy/audit/perf/performance.test.ts`
  `verify:typecheck`
- **DONE** Audit domain ui ux
  `verify:file packages/opencode/src/nocowboy/audit/ui/index.ts`
  `verify:file docs/features/audit-domain-ui-ux.md`
  `verify:cmd cd packages/opencode && bun test test/nocowboy/audit/ui/ui-ux.test.ts`
  `verify:typecheck`
- **DONE** Audit model policy
  `verify:file packages/opencode/src/nocowboy/audit/policy/index.ts`
  `verify:file docs/features/audit-model-policy.md`
  `verify:cmd cd packages/opencode && bun test test/nocowboy/audit/policy/model-policy.test.ts`
  `verify:cmd cd packages/opencode && bun test test/nocowboy/audit/policy/egress.test.ts`
  `verify:typecheck`
- **DONE** Audit orchestrator
  `verify:file packages/opencode/src/nocowboy/audit/orchestrator.ts`
  `verify:file docs/features/audit-orchestrator.md`
  `verify:cmd cd packages/opencode && bun test test/nocowboy/audit/orchestrator.test.ts`
  `verify:typecheck`
- **DONE** Audit stack jvm php ruby dotnet
  `verify:file packages/opencode/src/nocowboy/audit/stacks/packs/spring.ts`
  `verify:file packages/opencode/src/nocowboy/audit/stacks/packs/laravel.ts`
  `verify:file packages/opencode/src/nocowboy/audit/stacks/packs/rails.ts`
  `verify:file packages/opencode/src/nocowboy/audit/stacks/packs/dotnet.ts`
  `verify:file packages/opencode/src/nocowboy/audit/stacks/packs/php-runtime.ts`
  `verify:file docs/features/audit-stack-jvm-php-ruby-dotnet.md`
  `verify:cmd cd packages/opencode && bun test test/nocowboy/audit/stacks/jvm-php-ruby-dotnet.test.ts`
  `verify:typecheck`
- **DONE** Audit stack mobile
  `verify:file packages/opencode/src/nocowboy/audit/stacks/packs/capacitor.ts`
  `verify:file packages/opencode/src/nocowboy/audit/stacks/packs/flutter.ts`
  `verify:file packages/opencode/src/nocowboy/audit/stacks/packs/react-native.ts`
  `verify:file docs/features/audit-stack-mobile.md`
  `verify:cmd cd packages/opencode && bun test test/nocowboy/audit/stacks/mobile.test.ts`
  `verify:typecheck`
- **DONE** Audit stack rust gui
  `verify:file packages/opencode/src/nocowboy/audit/stacks/packs/egui.ts`
  `verify:file packages/opencode/src/nocowboy/audit/stacks/packs/iced.ts`
  `verify:file packages/opencode/src/nocowboy/audit/stacks/packs/slint.ts`
  `verify:file packages/opencode/src/nocowboy/audit/stacks/packs/dioxus.ts`
  `verify:file packages/opencode/src/nocowboy/audit/stacks/packs/leptos.ts`
  `verify:file packages/opencode/src/nocowboy/audit/stacks/packs/rust-gui.ts`
  `verify:file docs/features/audit-stack-rust-gui.md`
  `verify:cmd cd packages/opencode && bun test test/nocowboy/audit/stacks/rust-gui.test.ts`
  `verify:typecheck`
- **DONE** Audit stack tauri elixir phoenix
  `verify:file packages/opencode/src/nocowboy/audit/stacks/packs/tauri.ts`
  `verify:file packages/opencode/src/nocowboy/audit/stacks/packs/phoenix.ts`
  `verify:file docs/features/audit-stack-tauri-elixir-phoenix.md`
  `verify:cmd cd packages/opencode && bun test test/nocowboy/audit/stacks/tauri-elixir-phoenix.test.ts`
  `verify:typecheck`
- **DONE** Audit quality gate
  `verify:file packages/opencode/src/nocowboy/audit/quality-gate/index.ts`
  `verify:file docs/features/audit-quality-gate.md`
  `verify:cmd cd packages/opencode && bun test test/nocowboy/audit/quality-gate/`
  `verify:cmd cd packages/opencode && bun run audit:quality-gate --no-gate`
  `verify:typecheck`
- **DONE** Audit market report
  `verify:file packages/opencode/src/nocowboy/audit/market-report.ts`
  `verify:file docs/features/audit-market-report.md`
  `verify:cmd cd packages/opencode && bun run test test/nocowboy/audit/market-report.test.ts`
  `verify:cmd cd packages/opencode && bun run test test/nocowboy/audit/graph/`
  `verify:typecheck`
- **DONE** Audit terminology
  `verify:file docs/reference/audit-terminology.md`
  `verify:cmd cd packages/opencode && bun run test test/nocowboy/roadmap/`
  `verify:cmd cd packages/opencode && bun run test test/nocowboy/audit/`
  `verify:typecheck`
- **DONE** Docs final rewrite
  `verify:file README.ru.md`
  `verify:file docs/ru/WHY_NOCOWBOY.ru.md`
  `verify:file docs/features/docs-final-rewrite.md`
  `verify:cmd bun run docs:check`
- **DONE** Audit release acceptance
  `verify:file packages/opencode/src/nocowboy/audit/acceptance/index.ts`
  `verify:file docs/features/audit-release-acceptance.md`
  `verify:cmd cd packages/opencode && bun test test/nocowboy/audit/acceptance/release-acceptance.test.ts`
  `verify:typecheck`

## v1.27.1 — Confinement командных инструментов и build-id демона MCP — демон не переживает апгрейд бинаря, lease закрывает background_process

- **DONE** Confinement командных инструментов и build-id демона MCP
  `verify:file docs/adr/011-command-tool-confinement.md`
  `verify:file docs/adr/012-mcp-daemon-build-identity.md`
  `verify:cmd cd packages/opencode && bun test test/nocowboy/workspace-lease.test.ts`
  `verify:cmd cd packages/opencode && bun test test/nocowboy/background-process-tool.test.ts`
  `verify:cmd cd packages/opencode && bun test test/nocowboy/background-process.test.ts`
  `verify:cmd cd packages/opencode && bun test test/nocowboy/mcp-lifecycle.test.ts`
  `verify:cmd cd packages/opencode && bun test test/nocowboy/mcp-build-id.test.ts`
  `verify:cmd cd packages/opencode && bun test test/nocowboy/build-identity.test.ts`
  `verify:cmd cd packages/opencode && bun test test/nocowboy/nutausik-mcp-inband.test.ts`
  `verify:typecheck`

## v1.27.5 — Harness: импорт бэклога только человеком (press-ownership, одноразовый approval-токен, CLI закрыт); самовосстанавливающийся ран (ADR-024: machine/human, три стратегии, структурная эскалация, исход human-blocked); точность аудита (Drizzle/W3 без ложных срабатываний, warning не блокирует merge, архивный drift, graph/self-reexport); worktree не теряет staged-работу и не считается «в работе» без запущенного агента

_No roadmap items in this release._

---

## v1.27.6 — Harness: фича без runnable verify больше не получает слот — импортёр выводит verify из тикета, verify-stop даёт одну эскалацию без ретрая, добавлен human-triggered `roadmap backfill-verify` (ADR-025); per-item pipeline активируется конфигом `roadmap.pipeline` вместо содержимого чужой карты, drift стал детерминированным stop, health-гейт до claim (ADR-026)

_No roadmap items in this release._

---

## v1.27.7 — Harness: работающий инструмент больше не считается зависшим — heartbeat ограничен deadline инструмента, вердикт ревьюера ставится в очередь и мержится на границе хода (с cross-item batch-review), watchdog-отмена списывает попытку (ADR-027); синхронные дочерние процессы (spawnSync/execSync/execFileSync) ограничены timeout + SIGKILL, класс закрыт правилом sync-child-unbounded

_No roadmap items in this release._

---

## v1.27.8 — Harness: контекстный потолок стал абсолютным — compaction.max_context_tokens (дефолт 160k) вместо 80% окна 1M-модели, deep берёт budget.max_tokens; completion-audit не промоутит merged-строки при startable-работе (гейт внутри runLocked), незаконный промоут возвращается командой roadmap reinstate-promoted с proof и обязательным окном аудита; зона тикета читается только из явных полей (секция «Точки кода», zone:/files:, YAML related_files), слот-пул заполняет все свободные слоты по конфликтам с живыми claims (ADR-029)

_No roadmap items in this release._

---

## v1.27.9 — Harness: verify-директивы разделены на тиры stage/release — release-union гоняется один раз за аудит, ok-доказательство кэшируется по git-код-дереву (metadata-коммиты его не инвалидируют, правка исходника инвалидирует), timeout/cancel не кэшируются; сбой машины и флейк (db:seed, IndexedDB, EADDRINUSE) классифицируются как environment/flake — одна эскалация без лестницы агентов; verify-lint (release-in-stage, duplicate-command, no-stage-proof) печатается в пре-флайте; notes ограничены 4000 символов с кумулятивным маркером (ADR-031). PTY: установка релиза гейтится смоуком pty, а не только --version; bun-pty .so материализуется из bunfs, бинарь открывает pty. Backlog: две рабочие модели и гейт против тикета для вышедшего релиза; approval импорта чеканится в потребляющем realm; закрытие диалога не отменяет выбранный импорт; тикеты создаются в корне проекта. Roadmap: потраченный verify-бюджет блокирует пункт для человека; отказ мержа возвращает пункт воркеру; пре-флайт несёт ширину пула и стартует claimed-но-простаивающие; hop-бюджет и pair-guard закреплены тестом. Session/worktree: turn-boundary с дедлайном, прогресс верификатора вместо замороженного чата, routed-цепочка вынесена в модуль, tool-слой в tool-runtime, autopilot разделён. Structure-gate: разбиты модули >200 строк (roadmap/audit, release-report, provider, lsp, acp, tui i18n, task-worktree, finish, message-part, session/index, prompt).

_No roadmap items in this release._

---

## v1.27.10 — Shell: фоновый запуск через shell-тул отвергается по AST — `&`, `&!` (включая `( … )` и `$( … )`), `nohup`, `setsid`, `disown`, `systemd-run --scope`, PowerShell `Start-Process`/`Start-Job` — отказ называет `background_process`, единственный транспорт с id/командой/статусом в sidebar; `&&`, `>&`, `echo "a & b"`, `grep '&'`, heredoc и sed-regex фоном не считаются. Правило `long-run-output` получил раздел 3a с таблицей отвергаемых форм и тестом `background-visibility` (8 отказов, 6 проходов).

_No roadmap items in this release._

---

## v1.27.11 — Тесты перестали гнить от календаря: полный сьют не оплачивается дважды на неизменном коде (ADR-033) — зелёный прогон на чистом общем дереве пишет proof по код-дереву и второй запуск печатает `⟳ full suite proved on this tree` вместо повторного прогона, а провал, таймаут, signal-kill и грязное дерево не кэшируются никогда; `--ci` всегда гоняет сьют и не пишет proof, `--force` перевооружает, `NOCOWBOY_TEST_NO_CACHE=1` отключает чтение и запись (правило `test-discipline`, P14 ENFORCED, честная дыра — частота test-after-every-edit остаётся ADVISORY). Тест истории баланса больше не ротится по wall-clock: записанный день и prune-отсечка берутся из одного явного `now` (`historyDay(now)` + тот же `now` в `recordHistory`/`recordHistoryBatch` при `HISTORY_DAYS = 14`). Мёртвые verify- и док-ссылки после сплита prompt-сьюта переведены на реальные файлы: архивная директива `session-routed-turn-once` указывает на `prompt-queue.test.ts` (доставка задания ровно один раз), живые доки — на `prompt-routing`/`prompt-loop-routing`/`prompt-autopilot`/`prompt-concurrent`/`prompt-tools`/`prompt-routing-fence`; исторические записи (backlog, CHANGELOG, releases, audit) не тронуты. graph/dead-exports закрыт как класс: 16 экспортов без потребителя вне модуля де-экспортированы (`ReleaseGate`, `Verdict`, `HUMAN_CAUSES`, `ENVIRONMENT_CAUSES`, `VerifyLintRule`, `VerifyLintFinding`, `ReleaseProof`, `PartRef`, `Diagnostic`, константы кэша), а два живых символа, рендерящихся через `render()`-метод `ToolRegistry.register` без статического call-edge (`ShellSubmessage`, `ExaOutput`), вынесены в узкий `path#symbol`-алловлист `graph-reachability.ts` с тестом, доказывающим, что соседний неиспользуемый символ в том же файле по-прежнему репортится. Полный сьют: 994 файла, 994 pass, 0 fail; `structure-audit new=0`, `graph-audit new=0`, typecheck 14 пакетов чист.

_No roadmap items in this release._

---

## v1.27.12 — Конвейер перестал тратить прогон на то, чего в нём нет: строка с `executable: false` (реестр, эпик, решенческий тикет) отвергается на стыке start/frontier с названной причиной (`refuseNonExecutable`), а не «чинится» кондуктором (наблюдение run 20261126-084319). Автономная goal-сессия получила бюджет свежих субагентов (NC-1): не более `MAX_FRESH_SUBAGENTS = 3` не-resume диспатчей с одной родительской сессии (`autopilot/dispatch-budget.ts`, `freshSubagentGate` в `tool/task.ts`), дальше — терминальный результат «finish with the results at hand» вместо карусели worker → reviewer; счётчик виден в мете (`freshDispatches`). Импорт backlog закрыт человеческим намерением (NC-4): одноразовый токен на 32 случайных байта, привязанный к выбранному пункту, живёт в памяти серверного процесса, истекает и гасится один раз, а `workspace.import-backlog` без него отказывает — ни агент, ни SDK не импортируют (`roadmap/backlog-import-guard.ts`, `cli/cmd/roadmap-import-command.ts`). Стрим LLM получил потолок общего времени: `maxRuntimeMs` (`NOCOWBOY_STREAM_MAX_RUNTIME_MS`) отменяет ход, в котором провайдер шлёт редкие keep-alive события и не присылает ответа (наблюдение run 20261130-043347: 16 минут пустого тикания). Отчёт прогона перестал противоречить артефактам: `verdictPhaseUpdates` пишет фазы review/approve в `metrics/run-*` при каждом `review_verdict` — APPROVED ставит review+approve done, REJECTED — review failed и in_progress (до этого 8 слитых пунктов показывались как `approve 0`). Тесты: dispatch-budget 5/5, backlog-import-guard 11/11, non-executable-items, verdict-phases, stream-max-runtime; typecheck 14 пакетов.

- **DONE** NC-1: prompt-режим — лимит ревью-циклов (как в roadmap)
  `verify:grep packages/opencode/src/nocowboy/autopilot/dispatch-budget.ts MAX_FRESH_SUBAGENTS`
  `verify:grep packages/opencode/src/tool/task.ts freshSubagentGate`
  `verify:cmd cd packages/opencode && bun test test/nocowboy/dispatch-budget.test.ts`
- **DONE** NC-4: headless-импорт бэклога через человеческий маркер (аналог .run-go)
  `verify:grep packages/opencode/src/nocowboy/roadmap/backlog-import-guard.ts approval`
  `verify:grep packages/opencode/src/cli/cmd/roadmap-import-command.ts import`
  `verify:cmd cd packages/opencode && bun test test/nocowboy/backlog-import-guard.test.ts`

## v1.27.13 — NC-2: prompt/autopilot-режим получил `--scope minimal` — агент держит только целевой файл из промпта, не сканирует дерево (права на лишние области закрыты `scopePermissionRules`; точечные T1-правки дешевле по cache-read и ходам). NC-3: авто-восстановление после аварийного завершения прогона — на старте/резюме проверка чистоты репозитория, удаление застрявших task-worktree, веток и orphan-директорий (не трогая live-claims и landed-ветки для reconcile), запись `repair: cleaned` в `.nocowboy/run/meta.json` и событие в `events.jsonl` (`nocowboy/run/{cleanup,recovery,start,state}.ts`). Тесты: minimal-scope, run-minimal-scope, autopilot-scope-command, run-autopilot, run-recovery; typecheck 14 пакетов; docs:check OK.

- **DONE** NC-3: авто-восстановление после аварийного завершения прогона
  `verify:cmd grep -rn "cleanup\|repair" packages/opencode/src/nocowboy/run/`
- **DONE** NC-2: prompt-режим — минимальный контекст для точечных правок
  `verify:cmd grep -n "minimal" packages/opencode/src/cli/cmd/run.ts`
