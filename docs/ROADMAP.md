# NoCowboy — Roadmap

> **Только планируемое.** Что уже сделано → [CHANGELOG.md](CHANGELOG.md). Идеи на будущее → [backlog/](backlog/) (папка человека, не генератор).
> **Версионирование:** x.y.z — z только для багфиксов. Роадмап планирует x.y.0.
> **Единственный источник:** `docs/roadmap.json`. `.md` файлы генерируются автоматически.
> **Правило:** DONE-пункт обязан иметь verify-директивы. Если регрессия ломает verify — DONE недействителен.

<!-- AUTO-GENERATED from docs/roadmap.json. Do not edit manually. -->

## v1.27.0

- 🔵 Batch integration review (LLM)
  > > Релиз v1.27.0. Параллельный батч (обычно 4 item'а) может дать семантический конфликт: каждый item прошёл свой review и детерминированный `merge-gate`, но вместе они ломают общий контракт. Нужен **LLM-review объединённого диффа батча** — не всего кода, а зоны взаимодействия.
  >
  > ## Контекст
  >
  > Текущий пайплайн:
  >
  > 1. 4 worker'а параллельно, каждый в своём worktree.
  > 2. 4 reviewer'а в одном сообщении, но **каждый видит только свой item** и свой worktree.
  > 3. Merge по одному; `merge-gate` (бывш. audit #1) — **0 LLM**: changed files + one-hop, level-A verify, merge integrity.
  > 4. `completion-audit` (бывш. audit #2) — в конце roadmap-прогона, **0 LLM** сейчас.
  >
  > Дыра: item-review не видит соседние ветки; `merge-gate` проверяет механику и changed files, но не семантику взаимодействия. Примеры поломок, которые проходят:
  >
  > - item A меняет тип/контракт, item B продолжает использовать старую форму;
  > - A добавляет route/API, B дублирует его с другим поведением;
  > - A меняет схему/миграцию, B пишет запрос под старую схему;
  > - A меняет i18n-ключ, B ссылается на старый;
  > - A меняет permission/boundary, B открывает обход;
  > - A и B независимо добавляют конфликтующую логику в общий модуль/хук;
  > - A удаляет/переименовывает символ, B его импортирует (детерминированный graph может поймать, но не смысл).
  >
  > Это не ловится ни per-item review, ни 0-LLM merge-gate; `completion-audit` ловит поздно и тоже детерминированно. Нужен **batch-review** — LLM по объединённому диффу батча.
  >
  > ## Что делает
  >
  > 1. **Interaction surface.** Для батча >1 item вычислить, есть ли зона взаимодействия:
  >    - пересечение changed files;
  >    - пересечение one-hop graph-соседей;
  >    - общие контракты: типы, API routes, DB schema/migrations, i18n keys, permissions/auth, config/env, события;
  >    - `depends_on`/общая подсистема/ownership.
  >    Если пересечения нет — `batch-review` пропускается с записанной причиной (`no interaction surface`), а не молча.
  > 2. **Combined diff.** Собрать объединённый дифф батча + список item'ов, их AC/verify, findings их reviewer'ов, затронутые контракты.
  > 3. **LLM reviewer.** Один batch-reviewer (другая модель, read-only) + при необходимости специалисты по затронутым доменам (security/api-db/i18n/perms). Проверяет:
  >    - контракты между item'ами;
  >    - дубли/конфликты поведения;
  >    - порядок/гонки при совместном выполнении;
  >    - несовпадение AC одного item с реализацией другого;
  >    - удалённые/переименованные символы, которые используют соседи;
  >    - i18n/config/permission drift.
  > 4. **Evidence.** Каждая находка: `file:line`, цитата, reasoning, repro, `affectedItems[]`; без evidence — не finding. `confirmed` / `hypothesis` / `unchecked`; adversarial verifier может подтверждать.
  > 5. **Consequence.**
  >    - Блокирующая находка: **следующий батч не стартует**, затронутые item'ы re-open/remediation; при integration-branch — блокируется merge в trunk.
  >    - Неблокирующая: backlog-тикет.
  >    - Код не правится; findings → routing по item'ам.
  > 6. **Место в пайплайне.**
  >    - **Предпочтительно:** integration branch. Смержить ветки батча в временную integration-ветку/worktree, прогнать `merge-gate` + `batch-review`, затем fast-forward trunk. Broken batch не попадает в trunk.
  >    - **Минимум:** после merge батча в trunk, до следующего батча; при провале — re-open. Проще, но trunk временно может быть сломан.
  > 7. **Budget/cost.**
  >    - Scope = combined diff + interaction zone + contracts, **не весь код**;
  >    - 1 batch-reviewer + 0–2 специалиста; бюджет на батч; кэш по hash(combined diff + contracts);
  >    - параллельно с item-review нельзя (нужен merged state), но можно параллелить специалистов внутри batch-review;
  >    - при `no interaction surface` — 0 LLM.
  > 8. **Терминология.** Это `batch-review`, отдельно от `item-review` (per item, до merge), `merge-gate` (0 LLM, per merge) и `completion-audit` (0 LLM, весь roadmap). См. `audit-terminology.md`.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/nocowboy/roadmap/merge-queue.ts` — integration stack / hook перед merge
  > - `packages/opencode/src/nocowboy/roadmap/task-worktree.ts` — finish/queue, audit #1
  > - `packages/opencode/src/nocowboy/autopilot/autopilot.txt` — batch protocol (шаг 5/7)
  > - `packages/opencode/src/nocowboy/tool/worktree.ts` — queue/approve
  > - новый `packages/opencode/src/nocowboy/audit/batch-review.ts` — interaction surface + reviewer
  > - `packages/opencode/src/nocowboy/audit/context/*` (1.26.0) — реальный код для combined diff
  > - `packages/opencode/src/nocowboy/audit/requirements/*` (audit-codex-level) — AC/требования батча
  > - `docs/backlog/1.27.0/audit-terminology.md` — термин `batch-review`
  >
  > ## AC
  >
  > - [ ] Батч >1 item с interaction surface получает `batch-review`; батч без пересечений пропускается с записанной причиной.
  > - [ ] Interaction heuristic ловит: общий файл, общий one-hop сосед, общий тип/route/schema/i18n/permission/config, `depends_on`.
  > - [ ] Batch-reviewer видит combined diff + AC/verify + item findings + contracts; другая модель, read-only; evidence обязателен.
  > - [ ] Блокирующая находка не пускает следующий батч/merge в trunk; затронутые item'ы re-open; неблокирующая — backlog.
  > - [ ] Код не правится автоматически; findings маршрутизируются по item'ам.
  > - [ ] Integration-branch путь: broken batch не попадает в trunk; при fallback «после merge» — следующий батч ждёт.
  > - [ ] Бюджет/время записаны; кэш по combined diff; `no interaction surface` = 0 LLM.
  > - [ ] Тесты: type/route/schema/i18n конфликт ловится; disjoint batch skip; blocking finding re-open; budget.
  > - [ ] Термин `batch-review` отделён от `item-review`/`merge-gate`/`completion-audit`; UI/CLI/доки согласованы.
  > - [ ] `completion-audit` требует PASS `batch-review` для merged items (или записанный `no interaction surface`); нового LLM-прохода в completion нет.
  >
  > ## Связь
  >
  > - `audit-terminology.md` — словарь (`batch-review`).
  > - `audit-codex-level.md` — Codex-level агентный аудит; batch-review — его батч-уровень.
  > - `audit-context-engine.md` (1.26.0) — реальный код для combined diff.
  > - `roadmap-isolated-worktrees.md` — параллельные батчи и изоляция.
  > - `roadmap-batch-dependencies.md` — `depends_on` и формирование батча.
  >
  > **Priority:** P1
  >
  > **Version при импорте:** v1.27.0
  >
  > Source: docs/backlog/working/1.27.0/audit-batch-review.md
  `verify:file packages/opencode/src/nocowboy/audit/batch-review/index.ts`
  `verify:file docs/features/audit-batch-review.md`
  `verify:cmd cd packages/opencode && bun test test/nocowboy/audit/batch-review/batch-review.test.ts`
  `verify:cmd cd packages/opencode && bun test test/nocowboy/audit/batch-review/interaction.test.ts`
  `verify:typecheck`
- 🔵 Audit domain design styles
  > > Релиз v1.27.0. Дизайн-система, стили и визуальные регрессии — полный домен.
  >
  > ## Контекст
  >
  > CSS/HTML исключены из аудита. Нет проверок дизайн-токенов, хардкод-цветов/отступов, типографики,
  > вариантов компонентов, адаптивных брейкпоинтов, тёмной темы, визуальных регрессий, CSS-архитектуры.
  >
  > ## Что проверяем
  >
  > - **Токены:** colors, spacing, radii, shadows, typography; hardcoded values; дубли; неиспользуемые токены.
  > - **Типографика:** шкала, line-height, читаемость, переносы, длинные строки.
  > - **Цвет и темы:** контраст, dark mode, semantic colors, disabled/hover/active/focus.
  > - **Компоненты:** варианты, размеры, состояния, консистентность между экранами.
  > - **Layout:** сетка, брейкпоинты, адаптивность, overflow, z-index, stacking contexts.
  > - **CSS-архитектура:** specificity, `!important`, дубли, dead CSS, unused selectors, cascade layers.
  > - **Визуальные регрессии:** скриншоты ключевых экранов, diff, шрифты, изображения.
  > - **Производительность CSS/шрифтов:** размер, критические стили, font-display, subsetting.
  >
  > ## Точки кода
  >
  > - новый `packages/opencode/src/nocowboy/audit/design/*`
  > - CSS-парсер, скриншоты
  > - отчёт: design-секция
  >
  > ## AC
  >
  > - Token drift, hardcoded values, dead CSS, `!important`, z-index ловятся.
  > - Visual diff фиксирует изменение; dark mode и брейкпоинты проверяются.
  > - Clean-корпус без FP; отчёт содержит design-секцию.
  > - Тесты на токены/визуальный diff/CSS-архитектуру.
  >
  > **Priority:** P1
  >
  > **Version при импорте:** v1.27.0
  >
  > Source: docs/backlog/working/1.27.0/audit-domain-design-styles.md
  `verify:file packages/opencode/src/nocowboy/audit/design/index.ts`
  `verify:file docs/features/audit-domain-design-styles.md`
  `verify:cmd cd packages/opencode && bun test test/nocowboy/audit/design/design-styles.test.ts`
  `verify:typecheck`
- 🔵 Audit domain performance
  > > Релиз v1.27.0. Производительность — домен с измеримыми бюджетами и трендом.
  >
  > ## Контекст
  >
  > Аудит не измеряет производительность: Core Web Vitals, bundle, render, latency API, N+1, память, старт,
  > фоновые задачи. Без бюджетов «полный аудит» пропускает целый класс регрессий.
  >
  > ## Что проверяем
  >
  > - **Frontend:** Core Web Vitals (LCP/INP/CLS), bundle size, code splitting, tree shaking, images, fonts,
  >   caching, hydration, SSR/ISR/CSR, streaming, prefetch.
  > - **Backend/API:** latency p50/p95/p99, throughput, N+1, query count, connection pool, rate limits, timeouts.
  > - **DB:** медленные запросы, отсутствующие индексы, full scans, блокировки, размер таблиц.
  > - **Память/старт:** heap, утечки, startup time, cold start, background jobs, queue depth.
  > - **Ресурсы:** CPU, I/O, сеть, размер контейнера, кэш-хиты.
  > - **Бюджеты/тренд:** baseline, регресс, сравнение с прошлым прогоном.
  >
  > ## Точки кода
  >
  > - новый `packages/opencode/src/nocowboy/audit/perf/*`
  > - benchmark runner, baseline
  > - отчёт: performance-секция
  >
  > ## AC
  >
  > - Превышение бюджета флагается с числом/процентом.
  > - Baseline и регресс-тренд работают; CWV/bundle/latency/N+1 покрыты.
  > - Clean-кейс без находок; отчёт содержит performance-секцию.
  > - Тесты на бюджет и на регресс.
  >
  > **Priority:** P1
  >
  > **Version при импорте:** v1.27.0
  >
  > Source: docs/backlog/working/1.27.0/audit-domain-performance.md
  `verify:file packages/opencode/src/nocowboy/audit/perf/index.ts`
  `verify:file docs/features/audit-domain-performance.md`
  `verify:cmd cd packages/opencode && bun test test/nocowboy/audit/perf/performance.test.ts`
  `verify:typecheck`
- 🚫 Audit domain ui ux
  > > Релиз v1.27.0. UI/UX и доступность — полный домен, а не «alt у картинок».
  >
  > ## Контекст
  >
  > Аудит не покрывает UI/UX: нет рендера, скриншотов, a11y-замеров, клавиатурной навигации, контраста,
  > адаптивности, текстов интерфейса, i18n/RTL. Это требует запуска приложения/компонентов.
  >
  > ## Что проверяем
  >
  > - **Доступность (WCAG 2.2):** semantic HTML, alt, labels, aria, roles, контраст, фокус, порядок табуляции,
  >   screen reader, reduced motion, zoom 200%, touch targets, error identification.
  > - **Клавиатура:** всё доступно с клавиатуры, focus trap, escape, возврат фокуса, skip links.
  > - **Состояния:** loading/empty/error/partial, skeleton, retry, offline, permission denied.
  > - **Формы:** labels, validation, ошибки у поля, autocomplete, ввод с клавиатуры, сохранение.
  > - **Опасные действия:** подтверждение, undo, destructive styling, защита от случайного удаления.
  > - **Адаптивность:** mobile/tablet/desktop, touch, safe areas, orientation.
  > - **i18n/RTL:** строки, плюрализация, даты/числа, RTL-зеркалирование, длинные переводы.
  > - **Копирайтинг:** понятность, тон, ошибки, пустые состояния, микрокопи.
  > - **Визуальная иерархия:** читаемость, плотность, консистентность взаимодействий.
  >
  > ## Как проверяем
  >
  > - Детерминированно: axe-правила, контраст, touch targets, semantic HTML, i18n-ключи.
  > - Semantic: UX-потоки, состояния, копирайт, опасные действия — с контекстом и скриншотами.
  > - Ручное: экспертная UX-оценка, screen reader — attestation со witness.
  >
  > ## Точки кода
  >
  > - новый `packages/opencode/src/nocowboy/audit/ui/*`
  > - browser tooling, fixtures
  > - отчёт: ui/ux-секция со скриншотами
  >
  > ## AC
  >
  > - Ловятся a11y-нарушения (alt/aria/labels/контраст/фокус/клавиатура).
  > - Скриншоты loading/empty/error приложены; touch targets и zoom проверяются.
  > - i18n/RTL и опасные действия покрыты кейсами.
  > - Clean-корпус без FP; отчёт содержит ui/ux-секцию.
  >
  > **Priority:** P1
  >
  > **Version при импорте:** v1.27.0
  >
  > Source: docs/backlog/working/1.27.0/audit-domain-ui-ux.md
  > BLOCKED at 2026-11-10T00:24:47.398Z: AC clean-corpus-report: Report section renders end-to-end (65+14 tests green, CLI test writes the artifact). The curated clean corpus is FP=0 and now includes comment cases for findTags consumers, but the style/raw-regex side is NOT comment-aware: a11y/contrast-insufficient (confirmed, blocking-eligible, findings.ts HYPOTHESIS_RULES does not contain it) fires on a commented-out declaration block, and a11y/positive-tabindex (confirmed, blocking-eligible) fires on commented-out markup. The feature doc (docs/features/audit-domain-ui-ux.md:250-253) claims the commented CSS 'is read … and reported as a hypothesis' — the code reports it as `confirmed` (verified by probe output), so the doc contradicts the behaviour; and the doc line 'Comments are not live markup' (line 77) holds only for findTags consumers, not for the findAll-based scanners (keyboard.ts scanTabindex, contrast.ts/style scans, i18n.ts raw regexes).
  > check docs: docs/features/audit-domain-ui-ux.md updated (65 tests / 17 suites counts verified) but contains two false claims: (1) line 250-253 says commented-out CSS 'is read as a rule by the style checks, which report it as a hypothesis' — the probe shows confidence `confirmed` on a blocking-eligible rule; (2) line 77 'Comments are not live markup. The scanner strips HTML comments and JSX comment expressions' — true only for findTags consumers; scanTabindex/scanContrast/scanHardcodedStrings and the whole-file regexes in states/forms/dangerous/i18n read comments as live. Docs must match the code after the masking fix.
  `verify:file packages/opencode/src/nocowboy/audit/ui/index.ts`
  `verify:file docs/features/audit-domain-ui-ux.md`
  `verify:cmd cd packages/opencode && bun test test/nocowboy/audit/ui/ui-ux.test.ts`
  `verify:typecheck`
- ⬜ Audit market report
  > > Релиз v1.27.0. Финальный отчёт, который не стыдно опубликовать.
  >
  > ## Контекст
  >
  > Текущий отчёт — инженерный список. Для «лучшего на рынке» нужен отчёт, который читает человек:
  > executive summary, риск, домены, evidence, стоимость, unchecked-зоны, тренд.
  >
  > ## Что делает
  >
  > - `docs/audit/<date>-project-audit.md`: executive summary, risk score, per-domain (ui/ux, design, security, legal/152-ФЗ, api, db, devops/infra, deps, perf, code-quality, **RISE по профилям** (web, CLI/TUI, MCP, library), per-StackPack (язык/фреймворк, включая PM4/Tauri/Phoenix/NoCowboy/Capacitor/Flutter/React Native/Rust GUI), **MCP hygiene**, confirmed/hypothesis/unchecked, evidence, repro, cost/latency, trend.
  > - JSON/SARIF-сайдкар; publishable artifact.
  > - Честные «unchecked» секции; никаких «clean», если домен не запускался.
  > - Сравнение с прошлым прогоном.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/nocowboy/audit/report.ts`, `release-report.ts`
  > - docs-шаблон
  >
  > ## AC
  >
  > - Отчёт содержит executive summary и risk score.
  > - Все домены и unchecked-зоны видимы; числа сходятся с прогоном.
  > - JSON/SARIF генерируется; отчёт воспроизводим.
  > - Тест на секции и на честный unchecked.
  >
  > **Priority:** P1
  >
  > **Version при импорте:** v1.27.0
  >
  > Source: docs/backlog/working/1.27.0/audit-market-report.md
- 🔵 Audit model policy
  > > Релиз v1.27.0. Аудит — это агенты; без явной политики моделей невозможно ни качество, ни стоимость, ни 152-ФЗ. Сейчас модели задаются per-agent и глобально, но **audit-специфичной политики нет**.
  >
  > ## Контекст
  >
  > Эффективные дефолты в этом проекте задаёт `nocowboy.json`, а не hardcoded fallback:
  >
  > | Роль | Global key | Project key | Effective |
  > |---|---|---|---|
  > | **architect** | `agent.architect.model` = `deepseek/deepseek-v4-pro` | `agent.architect.model` = `deepseek/deepseek-v4-pro` | Pro (project win) |
  > | planner | `agent.planner.model` = `deepseek/deepseek-flash` | `agent.planner.model` = `deepseek/deepseek-flash` | Flash |
  > | worker | `agent.worker.model` = `deepseek/deepseek-flash` | `agent.worker.model` = `deepseek/deepseek-flash` | Flash |
  > | **reviewer** | `agent.reviewer.model` = `openrouter/qwen/qwen3.8-flash` | `agent.reviewer.model` = `openrouter/qwen/qwen3.8-flash` | Qwen Flash |
  > | auto | `agent.auto.model` = `deepseek/deepseek-flash` | `agent.auto.model` = `deepseek/deepseek-flash` | Flash |
  > | compaction / summary / title / nocowboy | — | `agent.<name>.model` = `deepseek/deepseek-flash` | Flash |
  > | top-level `model` / `small_model` | — | `model` / `small_model` = `deepseek/deepseek-flash` | Flash |
  >
  > **Architect не особенный.** У него, как и у planner/worker/reviewer/auto, сейчас **два одинаковых ключа** — global и project; project перекрывает global. Это и есть дублирование, а не «два источника» по замыслу. После `config-single-source-of-truth` остаётся один ключ в global.
  >
  > **Направление:** модели — глобальные пользовательские настройки (см. `config-single-source-of-truth.md`); project override — только явный opt-in. Audit-модели читают global config, не project.
  >
  > Hardcoded fallbacks в `packages/opencode/src/nocowboy/agent/index.ts` (`deepseek-v4-flash`, `moonshotai/kimi-k3`, `deepseek-v4-pro`) применяются **только если конфиг не задаёт** `agent.<name>.model`/глобальный `model`. Это не эффективные дефолты и их нельзя выдавать за текущую политику.
  >
  > **Authority:** `docs/backlog/1.27.0/config-single-source-of-truth.md`. Audit-модели читают effective значение из этого authority; hardcoded per-agent fallback'и удаляются, `resolveModel` возвращает source.
  >
  > Конфиг уже позволяет:
  >
  > - `agent.<name>.model` / `fallback_model` (`config/agent.ts`);
  > - глобальный `model`, `subagent_model` (`config/config.ts`);
  > - `review.cross_model` — reviewer из другого семейства + second phase (пример: author `deepseek` → reviewer `qwen`; author `qwen` → reviewer `deepseek`);
  > - `audit.verify.model` / `agent` / `allow_repro` / `repro_timeout_ms`;
  > - `budget.max_cost_usd` / `max_tokens` / `on_exceed` / `downgrade_model`.
  >
  > Но для `project-audit` нет:
  >
  > - модели детектора по домену (`audit.semantic`/`audit.domains` в схеме отсутствует);
  > - жёсткого правила «verifier ≠ detector по vendor»;
  > - политики egress/152-ФЗ для кода, уходящего в модель;
  > - audit-бюджета на прогон/домен/батч;
  > - записи model identity/prompt hash в отчёт.
  >
  > ## Vision / image input
  >
  > Снимок `packages/opencode/src/provider/models-snapshot.json` (models.dev) и capability-поля `attachment`/`modalities.input`:
  >
  > | Модель | Картинки |
  > |---|---|
  > | `deepseek/deepseek-flash` (V4.1 Flash 1017) | **да** (`text,image`) |
  > | `deepseek/deepseek-v4-flash` | **да** |
  > | `deepseek/deepseek-v4-flash-vision-exp` | **да** (vision-exp) |
  > | `deepseek/deepseek-v4-pro` | **нет** (`text` only) |
  > | `openrouter/qwen/qwen3.8-flash` | **да** (`text,image,video`) |
  > | `moonshotai/kimi-k3`, `kimi-k3.1-pro`, `kimi-k2.6`, `kimi-k2.7-code` | **да** (`text,image,video`) |
  > | custom `kimi-for-coding/*` | **не объявлено** — задать `attachment: true` / `modalities.input` |
  > | openai | 45/51 моделей с image (GPT-4o/5.x, o3, …) |
  > | anthropic | 17/17 (Claude 4/5) |
  > | google | 32/36 (Gemini 3.x, Gemma 4) |
  > | openrouter | 245/375 |
  >
  > Правила:
  >
  > - UI/UX-специалист `project-audit` обязан работать на **vision-capable** модели: ему нужны скриншоты/состояния.
  > - `architect` на `deepseek-v4-pro` **не видит картинки** — не использовать его для визуального аудита.
  > - Custom-модели без `modalities` считаются text-only; включать image явно.
  > - TUI model info / audit report должны показывать image-capability, чтобы не гадать.
  >
  > ## Что делает
  >
  > 1. **Роли и модели.** Зафиксировать:
  >    - detector/analyst per domain — `audit.domains.<domain>.model` (fallback `audit.semantic.model`, затем глобальный);
  >    - specialist per domain/stack — `audit.domains.<domain>.specialist_model` (опционально);
  >    - verifier — `audit.verify.agent` + `audit.verify.model`, **обязательно другой vendor/семейство**, чем detector;
  >    - synthesis/report — `audit.report.model` (опционально; дефолт — detector).
  > 2. **Жёсткие правила.**
  >    - Один и тот же vendor/model не может быть одновременно detector и verifier для одной находки.
  >    - Если модель недоступна/лимит — `unchecked`, не `clean`; fallback фиксируется.
  >    - Per-domain override разрешён; дефолт один и тот же только если vendor-различие соблюдено.
  > 3. **Egress / 152-ФЗ.**
  >    - Список разрешённых провайдеров для audit-контекста; foreign egress по умолчанию запрещён, если проект в 152-ФЗ-режиме.
  >    - Redaction перед отправкой (секреты, PII, `.env`, токены); `hide_prompt_training_models` учитывается.
  >    - Локальные/domestic модели — first-class; политика per-project.
  > 4. **Стоимость.**
  >    - Бюджет на прогон, домен, батч, item: `max_cost_usd`, `max_tokens`, `max_calls`, `wall_ms`.
  >    - `on_exceed`: `downgrade`/`abort`/`skip` (не молчаливый `clean`).
  >    - Отчёт: токены/стоимость/время по доменам и моделям.
  > 5. **Identity и воспроизводимость.**
  >    - В отчёт: provider/model/version, prompt hash, requirement/slice hash, temperature/limits.
  >    - Повторный прогон того же HEAD + конфига должен быть объяснимо сравним; расхождения — в отчёт.
  > 6. **Модельная матрица по умолчанию (предложение, не хардкод).**
  >    - detector/analyst: `deepseek/deepseek-flash` (или `deepseek-v4-pro` для high-risk доменов, если доступна);
  >    - verifier: `openrouter/qwen/qwen3.8-flash` — **другой vendor**, чем detector; override через `audit.verify.model`;
  >    - specialists: per-domain; DeepSeek/Qwen mix; security/API-DB — reasoning-модель; UI/UX/design — модель с vision/UX, если применимо;
  >    - synthesis/report: `deepseek/deepseek-flash` или сильнейшая доступная.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/nocowboy/agent/index.ts` — дефолты/резолв моделей
  > - `packages/opencode/src/config/config.ts` — `audit`, `review`, `budget`
  > - `packages/opencode/src/config/agent.ts` — `model`/`fallback_model`
  > - `packages/opencode/src/nocowboy/audit/semantic/*` — `SemanticAgent` model wiring
  > - `packages/opencode/src/nocowboy/audit/verify/*` — verifier model/agent
  > - новый `packages/opencode/src/nocowboy/audit/policy/*` — egress/budget/model matrix
  > - `docs/backlog/1.26.0/audit-semantic-live-agent.md`, `audit-semantic-live-verifier.md`
  >
  > ## AC
  >
  > - [ ] `audit.domains.<domain>.model` и `audit.verify.model` реализованы; **эффективные** дефолты (из `nocowboy.json`, не hardcoded fallback) задокументированы.
  > - [ ] Hardcoded fallbacks в `agent/index.ts` описаны отдельно и не выдаются за текущую политику.
  > - [ ] Detector и verifier не могут быть одной моделью/вендором для одной находки; тест/валидация.
  > - [ ] Egress-политика: foreign провайдер запрещён в 152-ФЗ-режиме; redaction перед отправкой; тест с секретом.
  > - [ ] Бюджет на прогон/домен/батч; `on_exceed` управляемый; `unchecked` при исчерпании, не `clean`.
  > - [ ] Отчёт содержит provider/model/version, prompt hash, токены/стоимость/время по доменам.
  > - [ ] UI/UX-специалист использует vision-capable модель; `deepseek-v4-pro` не назначается на визуальный аудит; image-capability видна в TUI/отчёте.
  > - [ ] Fallback-модель и поведение при недоступности описаны и протестированы.
  > - [ ] Модельная матрица по умолчанию зафиксирована в docs; изменение — через конфиг, не код.
  > - [ ] `bun run typecheck`, профильные тесты — зелёные.
  >
  > - `config-single-source-of-truth.md` — effective model/agent settings и source.
  >
  > **Priority:** P1
  >
  > **Version при импорте:** v1.27.0
  >
  > Source: docs/backlog/working/1.27.0/audit-model-policy.md
  `verify:file packages/opencode/src/nocowboy/audit/policy/index.ts`
  `verify:file docs/features/audit-model-policy.md`
  `verify:cmd cd packages/opencode && bun test test/nocowboy/audit/policy/model-policy.test.ts`
  `verify:cmd cd packages/opencode && bun test test/nocowboy/audit/policy/egress.test.ts`
  `verify:typecheck`
- 🔵 Audit orchestrator
  > > Релиз v1.27.0. Одна кнопка/команда, которая собирает все домены в один прогон.
  >
  > ## Контекст
  >
  > Домены будут отдельными модулями. Без оркестратора нет «полного аудита»: нужен один запуск, бюджет,
  > прогресс, отмена, возобновление, параллельность и единый отчёт.
  >
  > ## Что делает
  >
  > - **`project-audit`** (кнопка/`audit full --all`, LLM): детерминированные правила + semantic + verifier по всем доменам и StackPack'ам; on demand/release; отчёт `docs/audit/<date>-project-audit.md`; roadmap не меняет.
  > - **`completion-audit`** (0 LLM): автозапуск после roadmap finish; `verify-roadmap --all` + full scan + агрегация `batch-review` verdicts; отчёт `docs/audit/<date>-completion-audit.md`; промоутит `merged → done`.
  > - Параллельные домены с ограничением конкурентности; общий бюджет времени/токенов/денег.
  > - Прогресс по доменам, отмена, resume после падения, инкрементальность.
  >
  > ## Точки кода
  >
  > - новый `packages/opencode/src/nocowboy/audit/orchestrator.ts`
  > - CLI/TUI, конфиг `audit.orchestrator`
  > - тесты на бюджет/отмену/resume
  >
  > ## AC
  >
  > - `project-audit` запускает все домены и пишет `-project-audit.md`; roadmap не меняет.
  > - `completion-audit` — строго 0 LLM, запускается после roadmap-прогона, агрегирует `batch-review` и пишет `-completion-audit.md`; промоутит только он.
  > - В `completion-audit` нет нового LLM-прохода; семантику дают `batch-review` (батч) и `project-audit` (release/on-demand).
  > - Бюджет соблюдается; превышение — управляемая остановка, не зависание.
  > - Отмена не оставляет битый отчёт; resume продолжает.
  > - Автозапуск `completion-audit` после roadmap-прогона проверяем.
  >
  > **Priority:** P1
  >
  > **Version при импорте:** v1.27.0
  >
  > Source: docs/backlog/working/1.27.0/audit-orchestrator.md
  `verify:file packages/opencode/src/nocowboy/audit/orchestrator.ts`
  `verify:file docs/features/audit-orchestrator.md`
  `verify:cmd cd packages/opencode && bun test test/nocowboy/audit/orchestrator.test.ts`
  `verify:typecheck`
- ⬜ Audit quality gate
  > > Релиз v1.27.0. «Лучший аудит» — это измеренное качество, а не маркетинг.
  >
  > ## Контекст
  >
  > Метрики DER/ADR/FPSR и precision есть, но нет релизного гейта качества самого аудита. Без него домены
  > можно объявить готовыми, не доказав, что они не шумят.
  >
  > ## Что делает
  >
  > - Per-domain corpus (clean + defect) и целевые FPSR/DER/ADR: security (ASVS/CWE), legal (152-ФЗ), devops (инструменты), ui/ux, design, api/db, deps, perf, code-quality.
  > - Per-StackPack corpus: каждый поддержанный фреймворк (Next.js, SvelteKit, Nuxt, Express/Fastify/Nest/Hono/Koa, FastAPI, Go, Rust, Tauri, Phoenix, Spring, Laravel, Laravel Octane, Symfony, RoadRunner, FrankenPHP, Swoole, Rails, .NET) имеет clean/defect кейсы и метрики.
  > - RISE/PM4/NoCowboy: corpus по столпам, PM4-профилю и профилю харнесса (CLI/TUI, MCP, library/SDK, web UI); нативные гейты обоих проектов входят в метрики.
  > - Mobile: corpus по Capacitor/Flutter/React Native; нативная сборка/подпись/разрешения входят в метрики, если артефакт доступен.
  > - Rust GUI: corpus по egui/iced/slint/Dioxus/Leptos/Tauri; a11y/high-DPI/IME/лицензии/упаковка входят в метрики.
  > - Регрессионный suite: новый промпт/модель/правило не ухудшает метрики.
  > - Инвариант «нет находки без evidence»; self-audit на NoCowboy как release-артефакт.
  > - Release gate: аудит не проходит, если качество ниже целевого.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/nocowboy/audit/metrics/*`
  > - `release-report.ts`, CI, `packaging/publish.sh`
  > - тесты метрик/гейта
  >
  > ## AC
  >
  > - Каждый домен имеет corpus и целевые метрики.
  > - Регресс метрик блокирует релиз; тренд сохраняется.
  > - Self-audit включён в release-отчёт.
  > - Тесты на гейт и на инвариант evidence.
  >
  > **Priority:** P1
  >
  > **Version при импорте:** v1.27.0
  >
  > Source: docs/backlog/working/1.27.0/audit-quality-gate.md
- ⬜ Audit release acceptance
  > > Релиз v1.27.0. Приёмка полной функции, а не заявление о ней.
  >
  > ## Контекст
  >
  > 1.27.0 обязан закрыть исходную задачу: кнопка полного аудита любого проекта в харнессе, реальные находки
  > по всем фронтам, отчёт в `docs/audit/`. Без отдельной приёмки релиз расползётся на «почти готово».
  >
  > **Зависимость:** 1.27.0 не самодостаточен. Audit-substrate из 1.26.0 — `audit-context-engine`, `audit-semantic-live-agent`, `audit-semantic-live-verifier`, `audit-semantic-corpus` — должен быть в trunk до приёмки. Без него 1.27.0 даёт домены/паки/оркестратор поверх детерминированного скана, но **не** Codex/Claude-level аудит.
  >
  > ## Что делает
  >
  > - Фиксирует release-level чеклист: все домены (ui/ux, design, security, legal/152-ФЗ, api, db, devops/infra, deps, perf, code-quality, docs/config) реализованы и имеют corpus/метрики.
  > - Фиксирует модель ProjectProfile + StackPack: **профили** PuppetMaster (web + Capacitor + Node/SQLite/Postgres/Traefik/Docker/Ansible) и NoCowboy (Bun/TS + Solid/OpenTUI + Effect + MCP + SQLite/libSQL + tree-sitter/Qdrant + OTel); **каталог паков** (Web, Python, Go, Rust + Rust GUI (egui/iced/slint/Dioxus/Leptos/gpui/relm4), Desktop/Tauri, Mobile/Capacitor+Flutter+React Native, JVM, PHP (Laravel, Symfony, Laravel Octane, RoadRunner, FrankenPHP, Swoole), Ruby, .NET, Elixir/Phoenix); **расширение разработчиком**. Один проект использует много паков; один пак — многими. Неподдержанный пак — явно unchecked, не clean.
  > - `project-audit` (кнопка/`/audit`) работает в любой момент и на release; `completion-audit` (строго 0 LLM) — автозапуск после roadmap finish. Отчёты раздельные: `-project-audit.md` и `-completion-audit.md` в `docs/audit/`.
  > - Evidence-инвариант: confirmed без evidence/repro не существует; unchecked не выдаётся за clean.
  > - Прогон на двух эталонных проектах (TS-приложение и Python/Go-сервис) + self-audit NoCowboy.
  > - Формулировка «лучший» допускается только с приложенными метриками FPSR/DER/ADR и сравнением; иначе — «полный по покрытию, измеренный по качеству».
  >
  > ## Точки кода
  >
  > - `docs/audit/` (артефакты)
  > - тестовый harness эталонных проектов
  > - release notes / `docs/features/`
  >
  > ## AC
  >
  > - Чеклист всех доменов зелёный; ни один домен не «silent unchecked», включая legal/152-ФЗ, code-quality, RISE и infra (nginx/traefik/k8s/terraform).
  > - PM4-профиль проходит нативные гейты; RISE-домен применяется ко всем проектам; мёртвых MCP нет.
  > - NoCowboy self-audit: профиль харнесса (CLI/TUI, MCP, library/SDK, web UI) прогоняется на самом репозитории и входит в отчёт/приёмку.
  > - Mobile-матрица пройдена: Capacitor/Flutter/React Native детектируются, имеют bad/good и corpus; нативная сборка без артефакта — unchecked.
  > - Документация: **последняя задача** `docs-final-rewrite` выполнена после всех implementation-тикетов и `docs-harness-benchmark`; GitHub README с лого (`logo/logo.svg`); `WHY_NOCOWBOY` с code anchors и источниками; бенчмарк с raw-данными; `docs:check` зелёный; старых противоречий нет.
  > - StackPack-матрица пройдена; каждый поддержанный фреймворк имеет detection + bad/good + corpus.
  > - `project-audit` кнопка и `completion-audit` автозапуск (0 LLM) работают; отчёты раздельные в `docs/audit/`.
  > - Два эталонных проекта + self-audit прогнаны; отчёты приложены.
  > - Метрики качества приложены; «лучший» либо доказан, либо не заявляется.
  > - Release notes честно перечисляют ограничения и unchecked-зоны.
  > - README/WHY/бенчмарк не содержат непроверенных обещаний; каждая таблица имеет дату и источник.
  > - `docs-final-rewrite` — строго последний тикет релиза: он документирует фактически смерженный код 1.27.0, а не план.
  > - 1.26.0 audit substrate (context engine, live semantic agent, live verifier, semantic corpus) в trunk до приёмки 1.27.0; иначе релиз не принимается.
  > - `DOC-01`/`H-DOC-01` (canonical docs) в trunk: иначе RequirementsContext недостоверен.
  > - `audit-model-policy.md` и `audit-agent-sandbox.md` реализованы: модели/egress/бюджет и read-only/sandbox/prompt-injection.
  > - `config-single-source-of-truth.md` реализован: audit-модели берутся из единого authority, hardcoded per-agent fallback'ов нет.
  > - Заявление «Codex/Claude level» подтверждено corpus/benchmark-метриками; иначе формулировка — «полный по покрытию, измеренный по качеству».
  >
  > **Priority:** P1
  >
  > **Version при импорте:** v1.27.0
  >
  > Source: docs/backlog/working/1.27.0/audit-release-acceptance.md
  `verify:file packages/opencode/src/nocowboy/audit/acceptance/index.ts`
  `verify:file docs/features/audit-release-acceptance.md`
  `verify:cmd cd packages/opencode && bun test test/nocowboy/audit/acceptance/release-acceptance.test.ts`
  `verify:typecheck`
- 🔵 Audit stack jvm php ruby dotnet
  > > Релиз v1.27.0. Остальные крупные стеки: JVM, PHP, Ruby, .NET.
  >
  > ## Контекст
  >
  > Чтобы «любой проект» был честным, нужны StackPack'и для JVM/PHP/Ruby/.NET. У Spring, Laravel, Rails, .NET
  > свои best practices и типичные дефекты, которые общий language pack не покроет.
  >
  > ## Что проверяем
  >
  > - **Java/Kotlin — Spring Boot:** beans, transactions, JPA N+1, validation, security config, profiles, actuator, DI.
  > - **Kotlin — Ktor:** routes, plugins, DI, serialization, auth, coroutines.
  > - **PHP — Laravel:** Eloquent N+1, validation, mass assignment, CSRF, queues, policies, env secrets.
  > - **PHP — Symfony:** services, DI, validation, security, Doctrine N+1.
  > - **PHP — RoadRunner:** worker mode, PSR-7/PSR-15, long-lived workers (state leakage, memory), gRPC/HTTP, graceful shutdown, config, metrics.
  > - **PHP — FrankenPHP:** Caddy worker mode, early hints, Mercure, HTTP/3, TLS, worker state, graceful reload.
  > - **PHP — Swoole:** coroutines, long-lived workers (state/memory leaks), connection pools, blocking в coroutine, graceful shutdown, signals.
  > - **PHP — Laravel Octane:** workers (Swoole/RoadRunner/FrankenPHP), state leakage (static/singleton), config cache, queues, file uploads, memory, `octane:reload`, request isolation, auth/session.
  > - **Ruby — Rails:** ActiveRecord N+1, strong params, CSRF, credentials, jobs, callbacks.
  > - **C# — .NET:** DI, async/await, EF Core N+1, auth, config, middleware order.
  > - **Language best practices:** типизация, ошибки, async, ресурсы, null-safety, конкурентность.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/nocowboy/audit/stacks/*`
  > - `audit/rules/*`, `audit/semantic/*`, `precision/*`
  >
  > ## AC
  >
  > - Spring Boot, Laravel, Rails, .NET, RoadRunner, FrankenPHP, Swoole, Laravel Octane детектируются и имеют bad/good кейсы.
  > - Ловятся: JPA N+1, mass assignment, Rails N+1, EF N+1, отсутствие auth на admin; state leakage/blocking/отсутствие graceful shutdown в long-lived PHP workers.
  > - Clean-кейсы без FP; неподдержанный фреймворк — unchecked.
  > - Отчёт: stack-секция с evidence.
  >
  > **Priority:** P1
  >
  > **Version при импорте:** v1.27.0
  >
  > Source: docs/backlog/working/1.27.0/audit-stack-jvm-php-ruby-dotnet.md
  `verify:file packages/opencode/src/nocowboy/audit/stacks/packs/spring.ts`
  `verify:file packages/opencode/src/nocowboy/audit/stacks/packs/laravel.ts`
  `verify:file packages/opencode/src/nocowboy/audit/stacks/packs/rails.ts`
  `verify:file packages/opencode/src/nocowboy/audit/stacks/packs/dotnet.ts`
  `verify:file packages/opencode/src/nocowboy/audit/stacks/packs/php-runtime.ts`
  `verify:file docs/features/audit-stack-jvm-php-ruby-dotnet.md`
  `verify:cmd cd packages/opencode && bun test test/nocowboy/audit/stacks/jvm-php-ruby-dotnet.test.ts`
  `verify:typecheck`
- 🔵 Audit stack mobile
  > > Релиз v1.27.0. Mobile — это отдельный класс артефактов: Capacitor, Flutter, React Native.
  >
  > ## Контекст
  >
  > PuppetMaster4 — PWA-first, но `capacitor.config.ts` уже описывает opt-in native shell (appId `shop.puppetmaster.app`,
  > webDir `build/client`, `server.androidScheme: "https"`, `android.allowMixedContent: false`; CLI/платформы не установлены,
  > сборка — документированный шаг). Flutter и React Native — часть нашего дефолтного списка стеков. Общие web-правила
  > их не покрывают: тут другие permissions, storage, deep links, push, подпись, сторы.
  >
  > ## Что проверяем
  >
  > - **Capacitor:** `capacitor.config.ts` (appId/name/webDir), `server.androidScheme: https` (иначе ломаются
  >   `__Host-` cookies и service worker), `allowMixedContent: false`, plugin permissions (camera/location/push/files),
  >   deep links, secure storage (Keychain/Keystore), bridge/CSP, offline, app lifecycle, store signing, build reproducibility
  >   (CLI + platform), update strategy. Web-часть — SvelteKit-профиль.
  > - **Flutter (Dart):** null safety, widget tree/state, platform channels, permissions, secure storage, deep links, push,
  >   offline, performance (jank), a11y, l10n, release signing, flavors, size.
  > - **React Native (TS/JS):** navigation/state, native modules/TurboModules, permissions, secure storage, deep links, push,
  >   offline, performance (JS thread, Hermes), a11y, l10n, release signing, OTA/Expo, size.
  > - **Общее mobile:** store privacy manifest/data safety, 152-ФЗ (ПДн на устройстве), consent, analytics, crash reporting,
  >   PII, подпись обновлений, минимальные permissions.
  >
  > ## Как проверяем
  >
  > - Детерминированно: config, permissions, signing, manifest, deps.
  > - Semantic: bridge/IPC, offline/lifecycle, deep links, secure storage, privacy/data flow.
  > - Вручную: store review, нативная сборка/подпись — attestation; без артефакта — unchecked.
  >
  > ## Точки кода
  >
  > - новый `packages/opencode/src/nocowboy/audit/stacks/mobile/*`
  > - `audit/rules/*`, `audit/semantic/*`, `precision/corpus/mobile/`
  >
  > ## AC
  >
  > - Capacitor, Flutter, React Native детектируются; есть bad/good кейсы.
  > - Ловятся: Capacitor `androidScheme` не https, mixed content, лишние permissions; Flutter/RN permissions/secure storage/
  >   deep links/подпись.
  > - Clean-кейсы без FP; нативная сборка без артефакта — unchecked, не clean.
  > - Отчёт: mobile-секция с evidence.
  >
  > **Priority:** P1
  >
  > **Version при импорте:** v1.27.0
  >
  > Source: docs/backlog/working/1.27.0/audit-stack-mobile.md
  `verify:file packages/opencode/src/nocowboy/audit/stacks/packs/capacitor.ts`
  `verify:file packages/opencode/src/nocowboy/audit/stacks/packs/flutter.ts`
  `verify:file packages/opencode/src/nocowboy/audit/stacks/packs/react-native.ts`
  `verify:file docs/features/audit-stack-mobile.md`
  `verify:cmd cd packages/opencode && bun test test/nocowboy/audit/stacks/mobile.test.ts`
  `verify:typecheck`
- 🔵 Audit stack rust gui
  > > Релиз v1.27.0. Rust — не только сервер: GUI-фреймворки — отдельный класс артефактов с своими правилами.
  >
  > ## Контекст
  >
  > Сейчас Rust-пак покрывает Axum/Actix/SQLx (сервер). Но Rust GUI — это другая модель: immediate-mode, retained,
  > webview, GTK, WASM. У egui, iced, slint, Dioxus, Leptos, gpui, relm4/gtk-rs разные архитектуры, лицензии и
  > платформенные требования. Общие серверные правила их не покрывают.
  >
  > ## Что проверяем
  >
  > - **egui/eframe:** состояние immediate-mode, accessibility (accesskit), keyboard/focus, high-DPI, шрифты/Unicode,
  >   IME, repaint/CPU, persistence, native dialogs, WASM, никакого blocking в UI-потоке, упаковка.
  > - **iced:** Elm-архитектура (Message/update/view), commands/subscriptions, async-задачи, accessibility, темы,
  >   high-DPI, окна, упаковка.
  > - **slint:** `.slint` DSL, property binding, models/callbacks, accessibility, styling, **лицензия (GPL/commercial/
  >   royalty-free)**, MCU/embedded, упаковка.
  > - **Dioxus:** компоненты/signals, SSR/web/desktop/mobile, assets, hot reload, routing, async, accessibility.
  > - **Leptos:** signals, SSR/hydration, server functions, routing, WASM, CSRF/server functions, accessibility, упаковка.
  > - **gpui:** GPU/retained, platform integration, accessibility, стабильность API и лицензия; высокий риск — помечать.
  > - **relm4/gtk-rs:** GTK4/libadwaita, main loop, потоки, accessibility, платформенные зависимости, упаковка.
  > - **winit/wgpu:** lifecycle, input, high-DPI, surface loss, unsafe, accessibility (своя), упаковка.
  > - **Tauri (webview):** capabilities/CSP/IPC/updater — см. `audit-stack-tauri-elixir-phoenix`.
  >
  > ## Сквозные проверки
  >
  > - Платформа: tray/menus/file dialogs/notifications, Windows/macOS/Linux/WASM/mobile.
  > - Упаковка/подпись/нотаризация, auto-update, crash reporting; без артефакта — unchecked.
  > - Accessibility, i18n/RTL, IME, шрифты, high-DPI.
  > - Безопасность: unsafe/FFI/sandbox, secrets, сеть.
  > - Производительность: frame time/CPU/GPU, размер бинарника, память.
  > - Лицензии: slint/gpui и др. — проверяются, не предполагаются.
  >
  > ## Точки кода
  >
  > - новый `packages/opencode/src/nocowboy/audit/stacks/rust-gui/*`
  > - `audit/rules/*`, `audit/semantic/*`, `precision/corpus/rust-gui/`
  >
  > ## AC
  >
  > - Минимум egui, iced, slint, Dioxus, Leptos, Tauri детектируются; есть bad/good кейсы.
  > - Ловятся: blocking в UI, отсутствие a11y, high-DPI/IME, лицензия slint, unsafe/FFI, упаковка/подпись.
  > - Clean-кейсы без FP; без native-артефакта — unchecked, не clean.
  > - Отчёт: Rust GUI-секция с evidence и target matrix.
  >
  > **Priority:** P1
  >
  > **Version при импорте:** v1.27.0
  >
  > Source: docs/backlog/working/1.27.0/audit-stack-rust-gui.md
  `verify:file packages/opencode/src/nocowboy/audit/stacks/packs/egui.ts`
  `verify:file packages/opencode/src/nocowboy/audit/stacks/packs/iced.ts`
  `verify:file packages/opencode/src/nocowboy/audit/stacks/packs/slint.ts`
  `verify:file packages/opencode/src/nocowboy/audit/stacks/packs/dioxus.ts`
  `verify:file packages/opencode/src/nocowboy/audit/stacks/packs/leptos.ts`
  `verify:file packages/opencode/src/nocowboy/audit/stacks/packs/rust-gui.ts`
  `verify:file docs/features/audit-stack-rust-gui.md`
  `verify:cmd cd packages/opencode && bun test test/nocowboy/audit/stacks/rust-gui.test.ts`
  `verify:typecheck`
- 🔵 Audit stack tauri elixir phoenix
  > > Релиз v1.27.0. Rust/Tauri и Elixir/Phoenix — в базовой матрице, значит нужны StackPack'и.
  >
  > ## Контекст
  >
  > В базовом списке есть Rust/Tauri и Elixir/Phoenix. Это не «ещё два языка»: Tauri — это Rust + webview + capabilities,
  > а Phoenix — OTP/LiveView/Ecto. Общие правила их не покрывают.
  >
  > ## Что проверяем
  >
  > - **Rust/Tauri:** capabilities/allowlist (не «всё разрешено»), CSP, IPC-команды и валидация входа, updater-подписи,
  >   sidecar, secrets, webview-навигация, bundle/размер, panic/unwrap, blocking в async.
  > - **Rust (общее):** Axum/Actix extractors, state, error handling, SQLx, ownership/async, resource cleanup.
  > - **Rust native GUI** (egui/iced/slint/Dioxus/Leptos/gpui/relm4) — отдельный пак `audit-stack-rust-gui`; Tauri здесь только webview-вариант.
  > - **Elixir/Phoenix:** OTP supervision, LiveView (assigns, sockets, auth), Ecto N+1, migrations, channels,
  >   auth, `runtime.exs`/secrets, releases, cluster/limits.
  > - **Elixir (общее):** pattern matching, `with`, processes, supervision, timeouts, backpressure.
  > - **Framework detection:** `tauri.conf.json`, `src-tauri/`, `mix.exs`, `config/runtime.exs`, `lib/*_web/`.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/nocowboy/audit/stacks/*`
  > - `audit/rules/*`, `audit/semantic/*`, `precision/*`
  >
  > ## AC
  >
  > - Tauri и Phoenix детектируются; есть bad/good кейсы.
  > - Ловятся: Tauri capabilities «all», CSP off, IPC без валидации; Phoenix LiveView без auth, Ecto N+1, миграция без rollback.
  > - Clean-кейсы без FP; неподдержанный стек — unchecked.
  > - Отчёт: stack-секция с evidence.
  >
  > **Priority:** P1
  >
  > **Version при импорте:** v1.27.0
  >
  > Source: docs/backlog/working/1.27.0/audit-stack-tauri-elixir-phoenix.md
  `verify:file packages/opencode/src/nocowboy/audit/stacks/packs/tauri.ts`
  `verify:file packages/opencode/src/nocowboy/audit/stacks/packs/phoenix.ts`
  `verify:file docs/features/audit-stack-tauri-elixir-phoenix.md`
  `verify:cmd cd packages/opencode && bun test test/nocowboy/audit/stacks/tauri-elixir-phoenix.test.ts`
  `verify:typecheck`
- ⬜ Audit terminology
  > > Релиз v1.27.0. Устаканить словарь: `review`, `merge-gate`, `completion-audit`, `project-audit`, `scan`, `verify`. Сейчас одно слово «audit» означает и 0-LLM скан, и релизный гейт, и кнопку, а `in_review` исторически означал «смержено, ждёт audit #2».
  >
  > ## Контекст
  >
  > В коде и UI смешаны четыре разных вещи:
  >
  > - `audit #1` — детерминированный per-merge гейт (0 LLM);
  > - `audit #2` — детерминированный whole-roadmap гейт (0 LLM), промоутит `merged → done`;
  > - «Full audit» / `/audit` — кнопка, сейчас тоже детерминированный скан (0 LLM);
  > - `review` — LLM-ревью агентом, но в разных местах это и item-review, и `/local-review` diff, и `worktree review` (отметка статуса), и ревью после фикса.
  >
  > Плюс историческая ловушка: `status.ts:44` — «Legacy "review" meant merged work awaiting audit #2». Сейчас `in_review` = reviewer ещё проверяет (до merge), `merged` = код в trunk, ждёт audit #2.
  >
  > **Короткая формула:**
  > - `item-review` — LLM **до** merge, item против AC;
  > - `merge-gate` — **0 LLM после** merge, changed files + one-hop;
  > - `batch-review` — **LLM** после merge батча (или на integration branch до trunk), combined diff + interaction zone + shared contracts;
  > - `completion-audit` — **0 LLM**, **весь roadmap**, агрегирует `batch-review` verdicts, промоутит `merged → done`;
  > - `project-audit` — **agent/scan**, **весь проект**, ad-hoc по кнопке, ничего не промоутит;
  > - `diff-review` — LLM, только diff, advisory.
  >
  > ## Канонический словарь
  >
  > | Термин | LLM | Когда | Scope | Следствие | Артефакт |
  > |---|---:|---|---|---|---|
  > | **item-review** | да | до merge, в worktree item'а | item против AC/spec | APPROVED / REJECTED; без правок кода | вердикт reviewer в чате/review trail |
  > | **merge-gate** (бывш. audit #1) | **0** | при merge | changed files + one-hop; post-merge level-A verify + merge integrity | merge/merged разрешён или отклонён | запись в review trail; без отдельного отчёта |
  > | **batch-review** | **да** | после merge батча (или на integration branch до trunk) | combined diff батча + one-hop interaction zone + shared contracts (types/API/DB/i18n/permissions) | блокирует следующий батч/merge; re-open затронутых item'ов | вердикт reviewer + findings |
  > | **completion-audit** (бывш. audit #2) | **0** | когда roadmap-прогон исчерпан | все merged/done фичи + full scan + `batch-review` verdicts | `merged → done` или возврат в `in_progress`; single-flight | `docs/audit/<date>-completion-audit.md` (+ sidecars) |
  > | **project-audit** (кнопка) | да (Codex-level), сейчас 0 | в любой момент, ad-hoc | весь проект на текущем HEAD | ничего не промоутит; findings → triage | `docs/audit/<date>-project-audit.md` (+ JSON/SARIF) |
  > | **diff-review** (`/local-review`) | да | в любой момент | diff ветки / uncommitted | advisory; не гейт; фикс — отдельный шаг | ревью в чате; без файла |
  > | **scan** | **0** | перед агентом/по запросу | правила, graph, packs, assets | findings/coverage | отчёт скана |
  > | **verify** / **test** | **0** | перед merge и в completion-audit | тесты, typecheck, lint, verify-директивы | pass/fail | вывод команд |
  >
  > **Инварианты:**
  > 1. Слово `audit` не применяется к 0-LLM прогону. 0-LLM — это `scan`/`verify`/`merge-gate`/`completion-audit` (гейт), но не «аудит».
  > 2. `review` — только LLM-ревью. `worktree review` — это не ревью, а смена статуса `in_review`; в UI называть «item review started».
  > 3. `completion-audit` не запускается на каждую фичу: только когда `merged > 0`, `inReview = 0`, `inProgress = 0`, `ready = 0` (или preflight/boundary).
  > 4. `project-audit` не меняет roadmap; `completion-audit` — единственный, кто промоутит в `done`.
  > 5. `completion-audit` **не делает новый LLM-проход**: семантику батча даёт `batch-review`; полный LLM-аудит — `project-audit`.
  > 5. `merge-gate` не является LLM-ревью. После merge **item'а** LLM-ревью нет; `batch-review` — LLM после **батча**, не после каждого item.
  >
  > ## Статусы roadmap
  >
  > | Статус | Значение | Кто переводит |
  > |---|---|---|
  > | `in_progress` | item в работе | worker/conductor |
  > | `in_review` | **item-review** идёт (reviewer, до merge) | `worktree review` |
  > | `merged` | код в trunk, **ждёт completion-audit** | harness finish |
  > | `done` | completion-audit прошёл | только completion-audit |
  >
  > Не называть `merged` «reviewed»: ревью было до merge, а `merged` ждёт именно completion-audit.
  >
  > ## Переименования
  >
  > | Где | Сейчас | Канон |
  > |---|---|---|
  > | CLI | `audit full` (0-LLM) | `scan full` |
  > | CLI | `audit` (agent, после Codex-level) | `project-audit` |
  > | CLI | `roadmap-audit` | `completion-audit` |
  > | TUI | `audit.full` / «Full audit» | `project.audit` / «Project audit» |
  > | TUI | `session.roadmap` | без изменений («Finish roadmap») |
  > | Код/комментарии | `audit #1` | `merge-gate` |
  > | Код/комментарии | `audit #2` | `completion-audit` |
  > | Документы | `audit full` как «аудит» | `scan` или `project-audit` — по смыслу |
  > | Отчёт | «Full audit report» | «Project audit report»; completion — «Completion audit report» |
  > | Путь отчёта | `docs/audit/<date>-audit.md` для обоих | `docs/audit/<date>-project-audit.md` и `docs/audit/<date>-completion-audit.md` (не перезаписывать друг друга) |
  > | `status.ts` legacy-текст | «review meant merged» | убрать/переписать: `merged` = awaiting completion-audit |
  >
  > `/local-review` и `/local-review-uncommitted` остаются, но в документации — `diff-review`.
  >
  > ## Что делает
  >
  > 1. Создать canonical `docs/reference/audit-terminology.md` (после docs-lifecycle) и сослаться из `AGENTS.md`.
  > 2. Переименовать CLI/TUI/отчёты по таблице; добавить алиасы только на один релиз, затем удалить (zero legacy: алиасы не остаются).
  > 3. Переписать комментарии/доки: `audit #1` → `merge-gate`, `audit #2` → `completion-audit`; убрать legacy-смысл `review`.
  > 4. Обновить `docs/backlog/1.27.0/audit-orchestrator.md`, `audit-codex-level.md`, `audit-release-acceptance.md` под словарь.
  > 5. Тесты: UI/CLI содержат канонические названия; `rg` по `audit #1|audit #2` в user-facing тексте = 0; `audit` не маркирует 0-LLM прогон.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/nocowboy/roadmap/audit.ts` — completion-audit
  > - `packages/opencode/src/nocowboy/roadmap/task-worktree.ts` — merge-gate (audit diff + level A + merge integrity)
  > - `packages/opencode/src/nocowboy/tool/worktree.ts` — `auditIfDrained`, statuses
  > - `packages/opencode/src/cli/cmd/audit.ts` — scan/audit split
  > - `packages/opencode/src/nocowboy/autopilot/command.ts` — `/audit`, `/roadmap-audit`
  > - `packages/opencode/src/nocowboy/cli/cmd/tui/app.tsx` — `audit.full`, `session.roadmap`
  > - `packages/opencode/src/nocowboy/roadmap/status.ts` — legacy `review` comment
  > - `docs/backlog/1.27.0/audit-codex-level.md`, `audit-orchestrator.md` — словарь
  >
  > ## AC
  >
  > - [ ] `docs/reference/audit-terminology.md` существует; словарь из §«Канонический словарь» зафиксирован; ссылка из `AGENTS.md`.
  > - [ ] CLI/TUI используют `scan` / `project-audit` / `completion-audit` / `merge-gate` / `item-review`; алиасы удалены после одного релиза.
  > - [ ] `audit` не используется для 0-LLM прогона; `scan`/`verify` — явно.
  > - [ ] `batch-review` определён и отделён от `item-review` / `merge-gate` / `completion-audit`; в UI/CLI нет смешения.
  > - [ ] `merged` описан как «ожидает completion-audit»; legacy-смысл `review` удалён.
  > - [ ] Отчёты: «Project audit report» vs «Completion audit report»; пути различаются (`-project-audit` / `-completion-audit`) и не перезаписывают друг друга; `merge-gate` не пишет отдельный отчёт.
  > - [ ] `rg -n "audit #1|audit #2"` в user-facing тексте/UI = 0; в коде — канонические имена.
  > - [ ] `audit-orchestrator.md`, `audit-codex-level.md`, `audit-release-acceptance.md` используют один словарь.
  > - [ ] Тесты на UI-лейблы/команды; `bun run typecheck` — зелёный.
  >
  > **Priority:** P1
  >
  > **Version при импорте:** v1.27.0
  >
  > Source: docs/backlog/working/1.27.0/audit-terminology.md
- ⬜ Docs final rewrite
  > > **Финальная задача релиза v1.27.0.** Выполняется строго последней: после всех implementation-тикетов
  > > и `docs-harness-benchmark`, когда код уже смержен. Документация описывает то, что реально сделано,
  > > а не то, что планировалось.
  >
  > ## Контекст
  >
  > В репозитории **537 markdown-файлов**: 307 feature-доков, reference, guides, ADR, archive, `README.md`, `AGENTS.md`,
  > package READMEs. Часть сгенерирована (`ROADMAP.md`, `CHANGELOG.md`, feature-доки), часть ручная. Уже есть
  > устаревшие ссылки, старые версии и противоречия; `docs/reference/competitive-analysis.md` — снимок 2026-06-24,
  > частично опровергнут кодом; `docs/что-такое-ноковбой.md` — исторический текст. Нет одного актуального
  > `WHY_NOCOWBOY` и нет README, отражающего 1.27.0.
  >
  > ## Что делает
  >
  > - **Инвентаризация и freshness-аудит после merge:** каждый `.md` классифицируется (canonical / reference / guide /
  >   feature / adr / historical / archive / generated), проверяется по коду; устаревшее переписывается или архивируется.
  > - **Один канонический `docs/README.md`** и обновлённые `PRINCIPLES.md`, `TAB_ARCHITECTURE.md`, reference/guides;
  >   дубли и противоречия убираются. Сгенерированные доки не правятся руками.
  > - **GitHub README:** лого из `logo/logo.svg` и `logo/favicon.svg`, badges, one-line pitch, install/quickstart,
  >   screenshots/GIF TUI, фичи 1.27.0, архитектура, docs links, license/fork lineage; русская версия `README.ru.md`.
  > - **WHY_NOCOWBOY** (`docs/WHY_NOCOWBOY.md` + `docs/ru/WHY_NOCOWBOY.ru.md`): зачем нужен NoCowboy и чем отличается
  >   **по коду**; честные слабые места; таблица сравнения с популярными харнессами (Codex, Claude Code, Cursor,
  >   Windsurf, Cline, Roo Code, Aider, OpenHands, Traycer, Kilo Code, Continue, Goose, Zed, Copilot CLI, Gemini CLI);
  >   у каждого утверждения — code anchor; у конкурентов — источник и дата; результаты — из `docs-harness-benchmark`.
  > - **Документирование 1.27.0:** все реально сделанные домены/паки/гейты/метрики/ограничения и unchecked-зоны
  >   попадают в release notes и docs; никаких обещаний без доказательств.
  > - **Гейт:** ссылки, code anchors, версии, «as of» даты, `docs:check`; `verified` / `public claim` / `unknown`.
  >
  > ## Точки кода
  >
  > - `docs/**`, `README.md`, `README.ru.md`, `AGENTS.md`, `packages/*/README.md`
  > - `docs/WHY_NOCOWBOY.md`, `docs/ru/WHY_NOCOWBOY.ru.md`
  > - `docs/reference/competitive-analysis.md`, `docs/что-такое-ноковбой.md` (supersede/merge)
  > - `scripts/generate-docs.ts`, `scripts/generate-feature-docs.ts`, `docs:check`
  > - лого: `logo/logo.svg`, `logo/favicon.svg`
  >
  > ## AC
  >
  > - Задача выполнена последней: код 1.27.0 и бенчмарк уже в транке; документы соответствуют реальному коду.
  > - Все 537 доков классифицированы; устаревшее переписано/архивировано; дублей и противоречий нет.
  > - README с лого, install/quickstart, скриншотами и русской версией; установка проверена.
  > - WHY с code anchors, источниками, датой, честными слабыми местами и таблицей популярных харнессов; ссылка на бенчмарк.
  > - Сгенерированные доки не правятся руками; `docs:check` зелёный.
  > - Release notes 1.27.0 перечисляют реально сделанное, ограничения и unchecked-зоны; непроверенных обещаний нет.
  >
  > **Priority:** P1
  >
  > **Приказ:** последняя задача v1.27.0 (после всех implementation + benchmark).
  >
  > **Version при импорте:** v1.27.0
  >
  > Source: docs/backlog/working/1.27.0/docs-final-rewrite.md

---
