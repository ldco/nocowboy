# NoCowboy — Roadmap

> **Только планируемое.** Что уже сделано → [CHANGELOG.md](CHANGELOG.md). Идеи на будущее → [backlog/](backlog/) (папка человека, не генератор).
> **Версионирование:** x.y.z — z только для багфиксов. Роадмап планирует x.y.0.
> **Единственный источник:** `docs/roadmap.json`. `.md` файлы генерируются автоматически.
> **Правило:** DONE-пункт обязан иметь verify-директивы. Если регрессия ломает verify — DONE недействителен.

<!-- AUTO-GENERATED from docs/roadmap.json. Do not edit manually. -->

## v1.26.0

- 🔵 Audit stack js ts frameworks
  > > Релиз v1.26.0. JS/TS-экосистема — первый набор StackPack'ов, framework-специфичный.
  >
  > ## Контекст
  >
  > JS/TS — самый вероятный стек в харнессе. Next.js, SvelteKit, Nuxt, React, Vue, Solid, Astro, Remix,
  > Express/Fastify/Nest/Hono/Koa, tRPC, Prisma/Drizzle, Vite/Bun — у каждого свои правила, которые нельзя
  > выразить общим language pack.
  >
  > ## Что проверяем (примеры framework-правил)
  >
  > - **Next.js:** server/client boundaries (`"use client"`), data fetching в Server Components, caching/revalidation,
  >   route handlers, middleware matcher, `NEXT_PUBLIC_` секреты, server actions без auth, `next/image`, metadata, ISR.
  > - **SvelteKit:** `+page.server.ts` vs `+page.ts`, `load`, form actions, `+server.ts`, hooks, `$lib/server` в клиенте,
  >   `$env/static/private`, prerender, адаптеры, CSRF.
  > - **Nuxt:** `useAsyncData`/`useFetch` SSR, `server/` routes, `runtimeConfig` private/public, `useState`, middleware,
  >   Nitro presets, route rules, islands, auth.
  > - **React:** hooks rules, keys, effect deps, memoization, suspense/error boundaries, a11y.
  > - **Vue:** reactivity, v-for keys, computed/watch, provide/inject, composition API.
  > - **Solid:** reactivity, stores, effects, SSR hydration.
  > - **Astro:** islands, client directives, zero-JS, content collections.
  > - **Remix:** loaders/actions, server-only, forms, error boundaries.
  > - **Servers:** Express/Fastify/Nest/Hono/Koa — middleware order, validation, error handler, auth guard, CORS, rate limit, DI.
  > - **Koa:** onion middleware order (next() ровно один раз, без двойного вызова), `ctx`/`ctx.state`, async middleware, error handling (`ctx.throw`/`app.on("error")`), koa-router, body limits, validation, auth, CORS, rate limit, context leakage.
  > - **tRPC/Prisma/Drizzle:** input validation, auth per procedure, N+1, transactions, migrations.
  > - **Vite/Bun:** env exposure, build config, SSR, bundling.
  >
  > ## Что делает
  >
  > - Детектирует конкретный фреймворк и применяет его StackPack: правила + semantic prompt + контекст + corpus.
  > - Framework-специфичный prompt спрашивает именно про эти границы/паттерны, а не общий «найди баги».
  > - Один репозиторий может содержать несколько стеков; каждый обрабатывается своим паком.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/nocowboy/audit/stacks/*`
  > - `audit/rules/*` (framework rules), `audit/semantic/*` (prompts), `precision/*` (corpus)
  >
  > ## AC
  >
  > - Минимум Next.js, SvelteKit, Nuxt, React, Express/Fastify/Nest/Hono/Koa детектируются и имеют bad/good кейсы.
  > - Framework-правила ловят конкретные ошибки (напр. `NEXT_PUBLIC_` secret, `$lib/server` в клиенте, `runtimeConfig.public` secret).
  > - Clean-кейсы без FP; неподдержанный фреймворк — unchecked.
  > - Отчёт: framework-секция с правилом и evidence.
  >
  > **Priority:** P1
  >
  > **Version при импорте:** v1.26.0
  >
  > Source: docs/backlog/working/1.26.0/audit-stack-js-ts-frameworks.md
  `verify:file docs/features/audit-stack-js-ts-frameworks.md`
  `verify:test packages/opencode/test/nocowboy/audit/stacks/stack-packs.test.ts`
- 🔵 Audit stack python go rust
  > > Релиз v1.26.0. Python/Go/Rust StackPack'и: framework- и language-специфичные правила.
  >
  > ## Контекст
  >
  > Помимо JS/TS, харнесс и проекты используют Python, Go, Rust. У FastAPI, net/http/Gin/Echo/Fiber,
  > Axum/Actix — разные best practices и типичные дефекты.
  >
  > ## Что проверяем
  >
  > - **Python / FastAPI:** Pydantic response models, dependency injection, async vs sync, auth, status codes, OpenAPI, background tasks.
  > - **Python / SQLAlchemy/Pydantic:** sessions, transactions, N+1, validation, serialization.
  > - **Go / net/http:** context, timeouts, body limits, error handling, goroutine leaks, race, graceful shutdown.
  > - **Go / Gin/Echo/Fiber:** middleware order, binding/validation, error handling, auth, CORS, rate limit.
  > - **Go / GORM:** N+1, transactions, raw SQL, migrations.
  > - **Rust / Axum/Actix:** extractors, state, error handling, blocking в async, SQLx compile-time queries, panics/unwrap.
  > - **Rust GUI** — отдельный пак `audit-stack-rust-gui` (1.27): egui, iced, slint, Dioxus, Leptos, gpui, relm4/gtk-rs, winit/wgpu.
  > - **Language best practices:** typing/errors/context/ownership/async/resource management для каждого языка.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/nocowboy/audit/stacks/*`
  > - `audit/rules/*`, `audit/semantic/*`, `precision/*`
  >
  > ## AC
  >
  > - FastAPI, Go net/http/Gin, Rust Axum детектируются и имеют bad/good кейсы.
  > - Ловятся: FastAPI без response model, Go без timeout/context, Rust unwrap/blocking.
  > - Clean-кейсы без FP; неподдержанный фреймворк — unchecked.
  > - Отчёт: stack-секция с evidence.
  >
  > **Priority:** P1
  >
  > **Version при импорте:** v1.26.0
  >
  > Source: docs/backlog/working/1.26.0/audit-stack-python-go-rust.md
  `verify:file docs/features/audit-stack-python-go-rust.md`
  `verify:test packages/opencode/test/nocowboy/audit/stacks/stack-packs-python-go-rust.test.ts`
- ⬜ Harness feature evidence report
  > > Релиз v1.26.0. Человеку нужен отчёт по фиче, а не чтение всего diff.
  >
  > ## Контекст
  >
  > `docs/features/<id>.md` сейчас генерируется из `roadmap.json` и содержит описание
  > плюс «File existence: not tracked». Это заглушка. После `harness-merge-proof`
  > появляется машиночитаемый proof; из него нужно сделать человеческий отчёт.
  >
  > ## Что делает
  >
  > - Генерирует `docs/features/<id>.md` из proof-артефакта:
  >   summary, изменённые файлы/diffstat, verify-команды и exit code, таблица AC,
  >   verdict reviewer'а, риски, rollback, явные unchecked-зоны.
  > - Детерминированно: дата из `--date` / commit date; одинаковые входы → одинаковые
  >   байты. JSON-сайдкар рядом.
  > - Переиспользует рендерер `audit/release-report.ts`; второго рендерера нет.
  > - Файл входит в `feature.verify` как `type: file`, поэтому audit #2 падает, если
  >   отчёт отсутствует или пуст.
  > - Без нового UI и без отдельного движка метрик.
  >
  > ## Точки кода
  >
  > - `scripts/generate-feature-docs.ts`, `scripts/generate-docs.ts`
  > - `packages/opencode/src/nocowboy/audit/release-report.ts` — общий renderer
  > - `packages/opencode/src/nocowboy/roadmap/verify.ts` — `type: file`
  > - новый `packages/opencode/src/nocowboy/roadmap/evidence-report.ts`
  > - тесты: `test/nocowboy/feature-evidence-report.test.ts`, `test/nocowboy/docs-gen.test.ts`
  >
  > ## AC
  >
  > - `docs/features/<id>.md` содержит все секции выше; плейсхолдеров нет.
  > - Отчёт строится из proof-артефакта, а не из `notes`.
  > - Одинаковые входы дают байт-идентичный отчёт; JSON-сайдкар создаётся.
  > - `feature.verify` содержит отчёт как `type: file`; audit #2 валит item без него.
  > - Рендерер переиспользован; дублирующего markdown-рендерера нет.
  > - `docs:check`, typecheck и тесты зелёные.
  >
  > **Priority:** P2
  >
  > **Version при импорте:** v1.26.0
  >
  > Source: docs/backlog/working/1.26.0/harness-feature-evidence-report.md
- ⬜ Harness merge proof
  > > Релиз v1.26.0. Один proof-артефакт на item: ревью, verify и merge — в одном месте, с одним гейтом.
  >
  > ## Контекст
  >
  > 1.25.0 закрыл state-only merge: `merged` требует
  > `docs/attestations/merge-audits/<id>.json` и сверяет `head`/`tree`. Это доказывает,
  > что ветка легла в транк, но не что её одобрили и проверили.
  >
  > Остались три дыры:
  >
  > - `approve()`/`finishGate()` проверяют только наличие сессии reviewer'а, а не вердикт.
  >   REJECTED-reviewer оставляет сессию — item всё равно мержится.
  > - `finish()` запускает `input.verify` только если его явно передали, причём до rebase.
  >   Auto-finish передаёт `finish({root, id})` без verify. Item может смержиться без
  >   своих тестов.
  > - AC-evidence нигде не фиксируется: нельзя проверить, что каждый AC закрыт.
  >
  > Плодить три каталога (`reviews/`, `verifies/`, `merge-audits/`) не нужно. Один
  > артефакт уже есть — расширяем его.
  >
  > ## Что делает
  >
  > Расширяет `merge-artifact.ts` до версии 2: тот же путь
  > `docs/attestations/merge-audits/<id>.json`, три секции.
  >
  > ```json
  > {
  >   "version": 2,
  >   "feature": "<id>",
  >   "review": {
  >     "verdict": "APPROVED",
  >     "reviewer": { "agent": "reviewer", "model": "..." },
  >     "author": { "agent": "worker", "model": "..." },
  >     "reviewed_tree": "<tree sha>",
  >     "ac": [{ "id": "AC1", "status": "pass", "evidence": "..." }],
  >     "checks": [{ "id": "security", "status": "pass", "evidence": "..." }],
  >     "at": "..."
  >   },
  >   "verify": {
  >     "tree": "<tree sha>",
  >     "commands": [{ "cmd": "...", "exit": 0, "duration_ms": 1234 }],
  >     "at": "...",
  >     "source": "finish"
  >   },
  >   "merge": {
  >     "merged_sha": "...", "head": "...", "tree": "...",
  >     "checks": [{ "name": "tree-matches-branch", "ok": true }]
  >   }
  > }
  > ```
  >
  > Порядок:
  >
  > 1. Reviewer возвращает структурированный вердикт через tool `review_verdict`.
  >    Harness пишет секцию `review`; worker писать её не может. `reviewer.model`
  >    обязан отличаться от `author.model`.
  > 2. `finish()` делает `rebase` на текущий trunk, затем читает `feature.verify` и
  >    прогоняет его **один раз** на rebase-нутом дереве. Пишет секцию `verify`.
  >    Если runnable-директив нет — merge отклоняется.
  > 3. `finish()` делает `ff-merge`, запускает `evaluateMergeAudit`, пишет секцию `merge`.
  > 4. `markFeatureMerged`/`markFeatureDone` требуют все три секции; `reviewed_tree`
  >    и `verify.tree` должны совпадать с деревом merge. `audit #2` в history-режиме
  >    повторяет проверку для каждого реального merge.
  > 5. `approve()`/`finishGate()` требуют `verdict === "APPROVED"`, все AC
  >    `pass`/`n/a` с причиной и актуальный `reviewed_tree`. Self-review запрещён.
  >
  > Что **не** делать: не запускать полный `--all` на item, не добавлять новых агентов,
  > не создавать отдельные каталоги артефактов, не дублировать verify, если review уже
  > содержит результат для того же дерева.
  >
  > `checks[]` в review — минимальный доменный чеклист по изменённым путям
  > (security/data/ui/infra/deps), без отдельного движка. Новый dependency, schema или
  > публичный API добавляет в `checks` запись `architect_signoff` с alternatives/rollback.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/nocowboy/roadmap/merge-artifact.ts` — схема v2, проверка секций
  > - `packages/opencode/src/nocowboy/roadmap/task-worktree.ts` — `approve`, `finishGate`,
  >   `finish`: rebase → verify → merge → artifact
  > - `packages/opencode/src/nocowboy/roadmap/archive.ts` — `markFeatureMerged`/`markFeatureDone`
  > - `packages/opencode/src/nocowboy/roadmap/audit.ts` — history-проверка proof
  > - `packages/opencode/src/tool/` — `review_verdict` (только reviewer)
  > - `packages/opencode/src/agent/prompt/reviewer.ru.txt` / `reviewer.txt`
  > - `packages/opencode/src/session/prompt.ts` — auto-finish без ручного verify
  > - тесты: `test/nocowboy/task-worktree.test.ts`, `test/nocowboy/archive.test.ts`,
  >   `test/nocowboy/roadmap-audit*.test.ts`, `test/nocowboy/merge-artifact.test.ts`
  >
  > ## AC
  >
  > - REJECTED, отсутствующий, stale (`reviewed_tree` != текущее дерево) и self-review
  >   вердикты не проходят `approve`/`finishGate`; APPROVED с покрытыми AC проходит.
  > - `finish()` прогоняет verify после rebase и до ff-merge; красный/пустой verify
  >   блокирует merge и не трогает trunk.
  > - `verify.tree`, `review.reviewed_tree` и дерево merge совпадают; stale-артефакт
  >   отклоняется.
  > - `markFeatureMerged`/`markFeatureDone` и audit #2 отказывают без полного proof.
  > - Один verify-прогон на item: результат переиспользуется при совпадении дерева.
  > - Полный `--all` не запускается; timeout/cancel не оставляют merge.
  > - Worker не может писать proof-артефакт; reviewer может писать только секцию review.
  > - Типчек и тесты зелёные.
  >
  > **Priority:** P1
  >
  > **Version при импорте:** v1.26.0
  >
  > Source: docs/backlog/working/1.26.0/harness-merge-proof.md
  `verify:file docs/features/harness-merge-proof.md`
  `verify:test packages/opencode/test/nocowboy/merge-artifact.test.ts`
  `verify:test packages/opencode/test/nocowboy/task-worktree.test.ts`
- ⬜ Harness worker sandbox
  > > Релиз v1.26.0. Worktree изолирует файлы, но не execution. Worker не должен видеть прод.
  >
  > ## Контекст
  >
  > Roadmap-item выполняется в `git worktree`, но процесс наследует окружение хоста:
  > `DATABASE_URL`, `*_PROD_*`, cloud-креды и сеть. Это не sandbox. `/sandbox` есть,
  > но это ручная команда, не режим roadmap-прогона.
  >
  > ## Что делает
  >
  > - Вводит профиль worker'а для roadmap/autopilot:
  >   - env scrub: `*_PROD_*`, `DATABASE_URL`, `*_DATABASE_URL`, `AWS_*`, `GCP_*`,
  >     `AZURE_*`, `GOOGLE_APPLICATION_CREDENTIALS`, `KUBECONFIG`;
  >   - модельные ключи остаются — без них агент не работает;
  >   - network allowlist: package registry + явно разрешённые хосты, остальное deny;
  >   - optional Docker для item'ов с `risk: high`;
  >   - `/sandbox` становится режимом `worktree start`, а не отдельной командой.
  > - Профиль (`mode`, `network`, `env_scrubbed`) пишется в proof-артефакт.
  > - Если политику нельзя применить — fail closed для `risk: high`, warning для обычных.
  > - `off` — только human waiver с owner/reason/expires; audit #2 флагает waiver.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/nocowboy/permission/*` — env/network policy
  > - `packages/opencode/src/nocowboy/tool/worktree.ts`, `roadmap/task-worktree.ts`
  > - `packages/opencode/src/config/*` — схема `sandbox`
  > - `.nocowboy/command/sandbox.md`
  > - тесты: `test/nocowboy/worker-sandbox.test.ts`, `test/nocowboy/permission/*`
  >
  > ## AC
  >
  > - В окружении worker'а нет перечисленных prod/cloud переменных; тест с фейковым env.
  > - Network deny по умолчанию, allowlist — явный; тест на разрешённый/запрещённый хост.
  > - Docker-режим не даёт доступа к хосту, только worktree mount; ограничение задокументировано.
  > - `risk: high` без sandbox не мержится; профиль записан в proof.
  > - `/sandbox` — режим worktree start, не отдельный ручной путь.
  > - Typecheck/тесты зелёные.
  >
  > **Priority:** P2
  >
  > **Version при импорте:** v1.26.0
  >
  > Source: docs/backlog/working/1.26.0/harness-worker-sandbox.md
- ⬜ Prompt eval and token budget
  > > Релиз v1.26.0. Промпты влияют на качество кода и на токены; без eval это мнение, а не инженерия.
  >
  > ## Контекст
  >
  > В репозитории 16 model-specific промптов (`packages/opencode/src/session/prompt/*.txt`, 121 KB суммарно, включая
  > `nocowboy-ru.txt`), плюс правила `.nocowboy/rules/*`, `AGENTS.md`, tool prompts, MCP tool descriptions, skills.
  > Есть бюджеты (`budget.ts`: `max_cost_usd`/`max_tokens`), compaction/pruning, лимиты tool output и учёт токенов
  > (`session/llm.ts`). Но **нет eval-корпуса** (тесты промптов — контрактные/snapshot, не качество) и **нет явного
  > prompt caching** (`cache_control` в коде не найден; работает только автоматический кэш провайдера, если есть).
  >
  > ## Что делает
  >
  > - Инвентаризация промптов и карта композиции: system + rules + AGENTS + tool schemas + MCP descriptions + skills +
  >   memory + retrieved context + conversation + tool outputs. Замер доли каждого в токенах.
  > - Eval-корпус: задачи × модели × метрики (успех/тест, input/output токены, стоимость, wall time, ретраи,
  >   вмешательства человека, качество результата).
  > - Baseline текущих промптов; поиск token sinks; оптимизация: prompt caching (стабильный префикс), дедуп правил,
  >   progressive disclosure (длинные reference — в skills), model-specific варианты, дисциплина вывода,
  >   tool-output budgets, compaction.
  > - Гейт: изменение промпта не ухудшает успех и не увеличивает токены на успешную задачу сверх порога; результаты
  >   сохраняются.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/session/prompt/*.txt`, `session/system.ts`
  > - `.nocowboy/rules/*`, `AGENTS.md`, `packages/opencode/src/tool/*/prompt.ts`
  > - `packages/opencode/src/session/llm.ts`, `compaction.ts`, `packages/opencode/src/nocowboy/budget.ts`
  > - новый `scripts/prompt-eval/*`, corpus/fixtures
  >
  > ## AC
  >
  > - Есть baseline: успех + токены/стоимость на успешную задачу для текущих промптов.
  > - Явный prompt caching реализован/проверен (stable prefix); замер экономии.
  > - Eval запускается одной командой; результаты сохраняются.
  > - Изменение промпта проходит регресс-гейт (успех не хуже, токены не хуже порога).
  > - Есть измеримое улучшение (качество или токены) без деградации второго.
  >
  > **Priority:** P1
  >
  > **Version при импорте:** v1.26.0
  >
  > Source: docs/backlog/working/1.26.0/prompt-eval-and-token-budget.md

---
