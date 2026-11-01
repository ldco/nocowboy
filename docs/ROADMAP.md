# NoCowboy — Roadmap

> **Только планируемое.** Что уже сделано → [CHANGELOG.md](CHANGELOG.md). Идеи на будущее → [backlog/](backlog/) (папка человека, не генератор).
> **Версионирование:** x.y.z — z только для багфиксов. Роадмап планирует x.y.0.
> **Единственный источник:** `docs/roadmap.json`. `.md` файлы генерируются автоматически.
> **Правило:** DONE-пункт обязан иметь verify-директивы. Если регрессия ломает verify — DONE недействителен.

<!-- AUTO-GENERATED from docs/roadmap.json. Do not edit manually. -->

## v0.11.0 — Quality & Infrastructure — verification loop как DEFAULT behavior

- 🚫 Turso — production SQLite для multi-machine sync
  > Event-sourcing фундамент есть (src/sync/). Turso multi-machine — НЕ РЕАЛИЗОВАН. ADR: Phase 1 blocked.
  > **Блокер:** drizzle-orm/libsql has no subpath — @libsql/client (v0.17.4) установлен, но не может быть интегрирован через Drizzle ORM. Ждём drizzle-orm/libsql export. Подробнее: docs/reference/turso-database-adoption.md
  - src/sync/turso-sync.ts — push/pull sync engine
  - CLI: tausik turso setup/sync/status
  - turso секция в NutausikConfig (url, authToken, syncInterval)
  `verify:file packages/opencode/src/sync/turso-sync.ts`
- 🚫 Vector store switcher UI
  > BLOCKED (2026-10-07 autopilot). Требуется live-верификация + архитектурное изменение; prior attempt (dump 2026-10-06) был реализован и затем ОТКАЧЕН как небезопасный. Что нужно: (1) цепочка конфиг→переиндексация без рестарта (KiloIndexing.reload/onConfigUpdated + чистый детектор indexing-config-key + подписка на global.config.updated), корректность которой наблюдаема только на запущенном индексаторе; (2) БЕЗОПАСНАЯ очистка старого индекса: KiloIndexing.init() резолвится на track() до реальной сборки, а кэш держит один manager на ключ `${directory}\0${root}` — поэтому наивный clearIndexData после reload попадёт в НОВЫЙ manager (нарушает инвариант спеки №2 «старый индекс не удаляется до успешного построения нового»). Корректный дизайн требует захваченного дескриптора СТАРОГО стора (backend+identity) и удаления по нему, затем live end-to-end проверки. Риск потери данных при неверной проводке. Spec: .nocowboy/specs/vector-store-switcher.md.
  - Config→reindex chain без рестарта
  - Безопасная очистка старого backend после rebuild
  - Rollback-тест
- 🚫 Obsidian integration — connect NoCowboy to Obsidian vault via MCP
  > BLOCKED (2026-10-07 autopilot). Требуется manual/live Obsidian. Интеграция = установить плагин obsidian-local-rest-api (MIT, built-in MCP server) и добавить MCP-запись в nocowboy.json (анализ — NUTAUSIK memory #51). Репозиторного кода нет (audit 2026-10-06: 'planned — no code'). AC1 явно 'ручная проверка MCP' — без запущенного Obsidian vault + плагина неверифицируемо. AC2 (ошибка коннектора не блокирует остальные MCP) — свойство MCP fault-isolation (per-client catch в src/mcp/index.ts), отдельного теста нет. Что нужно: живой Obsidian + плагин для AC1; при желании — тест MCP-isolation для AC2.
  - MCP-запись в nocowboy.json
  - Коннектор list/read vault
  - Тест изоляции ошибок MCP

---

## v0.12.0 — Autonomous Agent Loop + Subagent Reliability — Goal Agent, Agent Teams, subagent watchdog, TUI polish

- 🚫 SkillOpt Integration — Self-Evolving Agent Skills (Microsoft Research)
  > Интеграция Microsoft SkillOpt (v0.2.0, MIT) в NoCowboy. SkillOpt-Sleep: nightly self-evolution агента через harvest NUTAUSIK сессий, bounded edits к SKILL.md, validation gate. MCP сервер (паттерн Copilot/Devin), NUTAUSIK Harvest Bridge, /sleep CLI команда, nocowboy backend. 22 задачи, ~92h, 5 фаз. Полный pipeline: init → dry-run → run → status → adopt → schedule. BLOCKED (2026-10-07 autopilot): требуется ВНЕШНИЙ пакет Microsoft SkillOpt (v0.2.0) — отсутствует в репозитории/окружении; AC3 verify = 'ручная проверка'; AC4 требует внешнего раннера `python3 -m skillopt_sleep.experiments.run_experiment`. Mock-only pipeline без реального SkillOpt был бы не интеграцией. Что нужно: установленный/доступный SkillOpt-Sleep toolchain + человеческая валидация gate. Audit 2026-10-06: 'external package absent'; dump тоже держал его blocked.
  - MCP сервер (TypeScript wrapper вокруг python3 -m skillopt_sleep mcp)
  - NUTAUSIK Harvest Bridge (конвертация nocowboy сессий → TaskRecord JSON)
  - /sleep CLI команда в TUI (status/dry-run/run/adopt/schedule)
  - nocowboy backend для SkillOpt (использует провайдеров NoCowboy вместо API ключей)
  - Post-session hook (автоматический harvest+mine после сессии)
  - Skill Framework Bridge (перезагрузка скиллов после adopt)
  - Benchmark validation (SearchQA, gbrain-evals, deterministic experiment)
  `verify:file docs/features/skillopt-integration.md`

---

## v1.0.0-alpha — Alpha Release — internal testing, all features done, no critical bugs

- 🚫 Manual smoke test — основные сценарии пройдены
  > Проверить: init, /sandbox, /share, /ollama, /forget, roadmap verify
  > **Блокер:** Нужен ручной прогон в терминале; в автономной среде недоступен.
  `verify:agent`

---

## v1.0.0-rc — Release Candidate — user testing, performance, docs complete

- 🚫 Alpha feedback incorporated
  > Все фидбеки от alpha-тестеров обработаны и исправлены
  > **Блокер:** Фидбек alpha-тестеров недоступен.
- 🚫 Пользовательское тестирование — 5+ тестеров
  > 5+ человек прогнали основные сценарии. Баги записаны.
  > **Блокер:** Внешние тестеры не запускались.
  `verify:agent`
- 🚫 Performance testing — startup < 500ms, memory < 200MB
  > Холодный старт: < 500ms. RSS: < 200MB  BLOCKED (2026-10-07 autopilot): depends on `rc-user-testing-complete`, which is BLOCKED (needs real user RC testing/feedback — an external human input unavailable to an autonomous run). Cannot be completed honestly without it.
  - Починить benchmark (RSS/exit code)
  - Пороги 500ms/200MB
  - Fail при отсутствии зависимостей
- 🚫 Все известные issues закрыты или имеют миграционный план
  > **Блокер:** Нет полного инвентаря issues и их закрытия.
- 🚫 Документация обновлена — CHANGELOG, ROADMAP, README
  > BLOCKED (2026-10-07 autopilot): depends on `rc-user-testing-complete`, which is BLOCKED (needs real user RC testing/feedback — external human input). Cannot be completed honestly without it.
  - generate-docs из JSON
  - --check в pre-commit
  - Убрать ложные roadmap-утверждения
  `verify:file docs/README.md`

---

## v1.0.0 — Production Release — all tests green, npm published, roadmap verified

- 🚫 RC feedback incorporated
  > Все фидбеки от RC-тестеров обработаны
  > **Блокер:** Фидбек beta-тестеров недоступен.
- 🚫 All tests green — 0 failures, 0 flaky
  > **Блокер:** Полный прогон тестов не продемонстрирован как релизный гейт.
  `verify:cmd bun run test 2>&1 | tail -5`
- 🚫 Roadmap verified — 100% DONE features pass verify
  > BLOCKED (2026-10-07 autopilot): depends on `release-all-tests-green`, which is BLOCKED (depends on `rc-all-issues-resolved` -> `rc-user-testing-complete`, both BLOCKED). Cannot be completed honestly without unblocking the RC testing chain.
  - Убрать | tail без pipefail из verify-roadmap
  - Проверять exit code
  - Полный прогон verify
  `verify:cmd bun run scripts/verify-roadmap.ts`
- 🚫 npm publish — @nocowboy v1.0.0
  > npm publish --tag latest. Binary: nocowboy-linux-x64@1.0.0
  > **Блокер:** Релизные гейты не выполнены.
  `verify:cmd npm view @nocowboy/nocowboy version 2>/dev/null`

---

## v1.8.7 — Imported from the backlog

- ⬜ ADR: независимость + ownership-политика
  > Зафиксировать решение «больше не клон» и правила владения кодом.
  >
  > ## Scope
  > - `docs/adr/00X-independent-harness.md`, раздельно:
  >   - **Provenance** — declared, не byte-verified (факт из `engine-manifest.json`).
  >   - **Ownership-политика** — своё / platform-общая / adapted; правило
  >     «feature-код — в `nocowboy/`, platform — общий».
  > - Синхрон с генератором ownership-манифеста (иначе ADR разойдётся с `ownership-manifest.json`).
  >
  > ## Dependencies
  > - `tui-assembly.md` (граница platform/feature должна быть установлена до политики).
  >
  > ## Guardrails
  > - Перегенерация ownership-манифеста после ADR даёт согласованный результат.
  >
  > Source: docs/backlog/working/1.8.7/adr-independent-harness.md
- ⬜ Architect предлагает опции, а не действует сразу
  > Architect по итогу обсуждения (когда решение созрело) НЕ записывает и НЕ действует
  > сразу — он показывает 3 опции следующего шага через инструмент `suggest`, по
  > контексту. Одна из типичных опций — «записать тикет в backlog», остальные — по
  > смыслу разговора.
  >
  > Механизм `suggest` уже есть: `tool/suggest.ts` → `nocowboy/suggestion/tool`,
  > зарегистрирован в `tool/registry.ts`, обрабатывается в `session/processor.ts`
  > (`part.tool === "suggest"`). Architect уже имеет `suggest: "allow"` в правах.
  >
  > ## Что делает
  > - Инструкция в `architect.txt`: завершать обсуждение тремя вариантами через
  >   `suggest`, по контексту (примеры наборов):
  >   - решение принято → «записать тикет в docs/backlog» / «оформить ADR» / «route на worker».
  >   - вопрос остался → «углубить тему» / «показать альтернативы» / «свериться с кодом».
  > - НЕ выполнять действие самому — только предложить, пользователь выбирает.
  > - Добавить `docs/backlog/*.md` в allowed-пути architect (сейчас только `docs/adr/`, `docs/architecture/`).
  > - Формат тикета — существующий шаблон backlog: H1-заголовок + тело.
  >
  > ## Точки кода
  > - `packages/opencode/src/agent/prompt/architect.txt` — инструкция завершения.
  > - `packages/opencode/src/nocowboy/suggestion/tool` — инструмент suggest.
  > - `packages/opencode/src/nocowboy/agent/index.ts` — регистрация architect + права (allowed-пути).
  >
  > ## AC
  > - После обсуждения architect заканчивает ответ тремя опциями через suggest, не действует сам.
  > - При выборе «записать в backlog» пишет тикет в `docs/backlog/<name>.md` в заданном формате.
  > - Без выбора опции architect НЕ пишет в backlog.
  > - Число опций — ровно три, по контексту, не шаблонные.
  >
  > Source: docs/backlog/working/1.8.7/architect-offers-options.md
- ⬜ auto рутится через #route, а не через task
  > Auto (диспетчер) должен переключаться на нужного primary-агента внутри той же сессии
  > через `#route`, а не спавнить изолированные субагенты через `task`. Субагент-спавн
  > зависает и не меняет видимого агента в UI — пользователь вечно видит «auto».
  >
  > Корень: `auto.txt` в «Routing rules» и «Feature loop» инструктирует
  > `task(subagent_type: ...)`. Механизм `#route` уже есть: `session/prompt.ts:2843`
  > (`agentOverride` в `LoopInput`), и `router.txt` его описывает, но auto им не пользуется.
  >
  > ## Что делает
  > - Переписать `auto.txt`: каскад architect → worker → reviewer идёт как
  >   последовательность `#route: <agent>`, а не `task(subagent_type)`.
  > - `task` оставить только для реального параллелизма (2+ независимых потока)
  >   и изолированного отчёта — как auto.txt и требует.
  > - Проверить, что `#route` реально передаёт turn с правами/моделью целевого
  >   агента (worker=dеepseek-v4-flash, reviewer=moonshotai kimi-k3).
  >
  > ## Точки кода
  > - `packages/opencode/src/agent/prompt/auto.txt` — правило делегирования.
  > - `packages/opencode/src/session/prompt.ts` — `LoopInput.agentOverride` (#route).
  > - `packages/opencode/src/nocowboy/agent/index.ts` — регистрация агентов.
  > - `packages/opencode/src/agent/prompt/router.txt` — описание `#route`.
  >
  > ## AC
  > - Auto по «сделай фичу» рутится по каскаду через `#route`, не спавнит субагентов.
  > - Один линейный шаг (edit→test→commit) auto делает сам, без переключений.
  > - Субагент (`task`) поднимается только при доказанном параллелизме или изоляции.
  >
  > Source: docs/backlog/working/1.8.7/auto-routes-not-task.md
- ⬜ Baseline и заморозка грязного рабочего дерева
  > Первый, самый дешёвый шаг любой волны: зафиксировать стартовое состояние на проверяемом основании.
  >
  > ## Scope
  > - Зафиксировать грязное дерево — **46 файлов** (17 tracked + 29 untracked, включая
  >   незавершённый `tui-headless.test.ts`). По каждому набору — решение владельца:
  >   коммит / откат / перенос в отдельную ветку. Массовый откат без решения запрещён.
  > - Снять baseline: `bun turbo typecheck` + `bun run --cwd packages/opencode test` +
  >   `bun scripts/verify-roadmap.ts`; зафиксировать SHA и результат (вкл. число ретраев/flaky).
  > - Зафиксировать точку перф-протокола (baseline метрик снимет `perf-gate.md`).
  >
  > ## Out of scope
  > - Никаких правок кода. Только фиксация состояния.
  >
  > ## Guardrails
  > - После фиксации `git status --short` пуст, есть единый baseline SHA.
  > - Политика known-flaky: известные flaky не маскируют регрессию (записать счётчик).
  >
  > Source: docs/backlog/working/1.8.7/baseline-freeze.md
- ⬜ blockWritesOutsideWorkingDirectories — запрет записи вне рабочего каталога
  > Write, Edit и файловые мутации должны отклонять пути вне рабочих каталогов во ВСЕХ
  > режимах разрешений, а не только спрашивать. Заимствовано из Claude Code 2.1.314
  > (`permissions.blockWritesOutsideWorkingDirectories`).
  >
  > У нас близко: `external_directory: "ask"`, read-only агенты (architect/reviewer) и защита
  > конфига. Не хватает жёсткого запрета записи вне рабочего каталога, не зависящего от
  > режима разрешений (YOLO его не должен поднимать, как не поднимает внеш-каталог-безопасность).
  >
  > ## Что делает
  > - Правило `blockWritesOutsideWorkingDirectories`: Write/Edit/NotebookEdit отклоняют путь
  >   вне рабочих каталогов в любом mode (включая YOLO/auto).
  > - Явные allow-правила на конкретный внешний путь остаются способом разрешить (не блокирует насовсем).
  > - Инвариант: защита конфига и внеш-каталог-безопасность не регрессируют.
  >
  > ## Точки кода
  > - `packages/opencode/src/permission/` — движок разрешений (`fromConfig`, external_directory).
  > - `packages/opencode/src/tool/` — Write/Edit (точки мутации).
  > - `packages/opencode/src/nocowboy/blocked-tools.ts` — смежная блокировка.
  >
  > ## AC
  > - Запись вне рабочего каталога отклоняется во всех режимах, включая YOLO.
  > - Явный allow на внешний путь работает.
  > - Read-only агенты не затронуты; тесты permission зелёные.
  >
  > Source: docs/backlog/working/1.8.7/block-writes-outside-working-dir.md
- ⬜ Изменённые файлы — в отдельный таб Changed
  > Сейчас список изменённых файлов (`feature-plugins/sidebar/files.tsx`, order 500) — одна
  > из шести секций Info-таба, из-за чего Info переполнен. Вынести полный список диффа
  > в отдельный таб, в Info оставить компактную строку-сводку.
  >
  > ## Что делает
  > - Новый таб `changed` в `SidebarTab` (сейчас `"info" | "history" | "commands" | "settings"`).
  > - Таб `changed` = полный список изменённых файлов с +add/-del, скролл, по файлу — открытие диффа.
  > - В Info секции `files.tsx` заменить на компактную строку: «N файлов изменено (+X/-Y)».
  > - Коллапс (>2) убрать из Info полностью — компактная строка не занимает места.
  >
  > ## Точки кода
  > - `packages/opencode/src/cli/cmd/tui/routes/session/sidebar.tsx` — `SidebarTab`, TabBar, рендер табов.
  > - `packages/opencode/src/cli/cmd/tui/feature-plugins/sidebar/files.tsx` — источник списка (`session.diff`).
  > - `packages/opencode/src/cli/cmd/tui/routes/session/dialog-timeline.tsx` — образец полноценного дифф-списка.
  >
  > ## AC
  > - Полный список изменённых файлов виден в табе `changed`, не в Info.
  > - В Info — однострочная сводка «N файлов (+X/-Y)», без разворачивания длинного списка.
  > - По клику на файл в `changed` открывается дифф (или хотя бы переход к существующему дифф-просмотру).
  >
  > Source: docs/backlog/working/1.8.7/changed-files-tab.md
- ⬜ Надёжность tool-calling на китайских моделях (DeepSeek/Kimi/Qwen/GLM)
  > Нормализация tool-calling под китайские модели + self-correct + eval-сюита.
  >
  > Проблема: движок унаследован от OpenCode-линии, тюнированной под Claude/GPT-класс.
  > Model-specific адаптации в коде почти нет (единственное — `isLing` в `model-match.ts`).
  >
  > Зависит от: dev-mode (измерение исходов — вход этой фичи).
  >
  > ## Что делает
  > - Слой нормализации в `provider/transform.ts` на семью:
  >   - DeepSeek — `reasoning_content` отдельно от ответа, флаги под v4.
  >   - Kimi/Moonshot — fallback-парсер tool-call из `content` (JSON/XML) → строгий `tool_calls`.
  >   - Qwen/GLM — system-prompt паттерны + thinking-флаги.
  > - Self-correct петля: `malformed tool-call` становится retryable-причиной в `session/retry.ts` — repro-промпт «верни вызов инструмента в корректном формате» вместо падения.
  > - Eval-сюита: offline unit-тесты (mock-ответы каждой семьи → нормализатор) + живой dogfood-прогон (read→write→bash→multitool).
  >
  > ## Точки кода
  > - `packages/opencode/src/provider/transform.ts` — слой трансформации (уже использует `ncowboyProviderOptions`, `isLing`).
  > - `packages/opencode/src/session/retry.ts` — retry-петля с backoff.
  > - `packages/opencode/src/session/llm.ts` — токен стрима.
  >
  > ## AC
  > - Доля корректно распознанных tool-call на китайских моделях > 99% на живой сюите.
  > - Malformed → retry → успех или явный лог причины (без молчаливого падения).
  > - Offline-тесты детерминированы (не зависят от сети/ключа); живые — отдельный dogfood-флаг.
  >
  > Source: docs/backlog/working/1.8.7/chinese-model-toolcalling.md
- ⬜ Модал-каталог команд и скилов с полной карточкой
  > Таб templates (CommandsTab) показывает только имя + однострочный description, из-за чего
  > непонятно, что делает каждая команда/скил и зачем она нужна. Нужен модал с полной карточкой.
  >
  > Данные для карточки уже есть в `Command.Info`: `description`, `template` (полный промпт),
  > `hints` (аргументы $1/$2/$ARGUMENTS), `agent`, `model`, `source` — сейчас не рендерятся.
  >
  > ## Что делает
  > - Сделать каждую строку в tab templates кликабельной → открывается модал с полной карточкой:
  >   description, «когда использовать» (поле `when`), аргументы из `hints`, источник
  >   (команда / скил / MCP), привязанные agent/model, превью полного `template`.
  > - Образец модала: `dialog-mcp.tsx` / `dialog-agent-model.tsx` (существующие dialog-паттерны).
  > - Карточка читает те же `sync.data.command`, без новых backend-точек — чистый UI.
  >
  > ## Точки кода
  > - `packages/opencode/src/cli/cmd/tui/routes/session/sidebar.tsx` — `CommandsTab`.
  > - `packages/opencode/src/command/index.ts` — `Command.Info` (description/template/hints/agent/model/source).
  > - `packages/opencode/src/cli/cmd/tui/component/dialog-mcp.tsx` — образец модала.
  >
  > ## AC
  > - Клик по команде/скилу в templates открывает модал с полной карточкой.
  > - В карточке видно: что делает, когда использовать, аргументы, источник, agent/model, превью промпта.
  > - Модал закрывается Esc и не блокирует сессию.
  >
  > Source: docs/backlog/working/1.8.7/commands-skills-catalog-modal.md
- ⬜ Вычистить дубли/легаси команд и скилов, нормализовать description + when
  > В tab templates ~40 позиций вперемешку (команды + скилы + MCP-промпты), многие дублируют
  > друг друга или легаси, description короткие и не поясняют «когда использовать».
  > Вычистить и нормализовать.
  >
  > ## Что делает
  > - Вычистить дубли/легаси:
  >   - sandbox (start/apply/diff/abort + shipped sandbox + sandbox-docker) → одна запись с режимами.
  >   - ponytail-review / ponytail-audit / ponytail-debt → оставить review, слить audit+debt.
  >   - ralph-tui-* (4: beads/beads-rust/json/prd) → слить в 1 «tui-design» или удалить.
  >   - frontend-design + web-design-guidelines → 1 скил (пересечение).
  > - Нормализовать frontmatter каждой команды/скила: обязательные `description`
  >   (человеческое «что делает») + `when` (одна строка «когда использовать»).
  > - Оставить: базовые (init/commit/plan/resume/route/share/verify/mcp/ollama/forget/act/json),
  >   pipeline, spec-contract, to-spec, backlog-promote, backlog-spec, commitment-review,
  >   wayfinder, russian-it-law, memory-manager, skill-evaluator.
  >
  > ## Точки кода
  > - `packages/opencode/src/command/index.ts` — `Command.Info` (схема description).
  > - `.nocowboy/command/*.md` — проектные команды (frontmatter).
  > - `packaging/config/command/*.md` и `packaging/config/skills/*` — shipped команды/скилы.
  > - `packages/opencode/src/skill/discovery.ts` — чтение скилов (поле description).
  >
  > ## AC
  > - Ни одна пара команд/скилов не дублирует смысл (sandbox одна, ponytail review один, ralph сведён).
  > - У каждой оставшейся команды/скила заполнены `description` и `when`.
  > - `nocowboy roadmap generate` / `docs:check` не ломаются после правки frontmatter.
  >
  > Source: docs/backlog/working/1.8.7/commands-skills-cleanup.md
- ⬜ Dev mode — сбор статистики исходов tool-call, UI-панель и JSON-файл
  > Флаг режима разработчика (`NOCOWBOY_DEV_MODE`), при включении которого харнесс
  > собирает статистику исходов tool-call и показывает её в UI + пишет в JSON.
  >
  > Зачем: измерить, где именно китайские модели (DeepSeek/Kimi/Qwen/GLM) ломаются
  > на tool-calling — фундамент для фичи надёжности. Не гадать, а видеть карту.
  >
  > ## Что делает
  > - Флаг `NOCOWBOY_DEV_MODE` в `RuntimeFlags` (по образцу `NOCOWBOY_EXPERIMENTAL`).
  > - Тег исхода каждого хода: `clean` / `loose` / `no-call` / `malformed` — расширить `LLM_COMPLETION` / `TOOL_USED` в `@nocowboy/telemetry`.
  > - Запись в файл: JSONL append на событие + атомарный агрегированный `stats.json`.
  > - UI-панель `/stats-dev` (по образцу `score-widget.tsx`): счётчик ходов, доля успешных tool-call по семье моделей, последние ошибки парсинга.
  >
  > ## Точки кода
  > - `packages/opencode/src/effect/runtime-flags.ts` — флаг.
  > - `packages/nocowboy-telemetry/src/events.ts` — события исходов.
  > - `packages/opencode/src/nocowboy/session-metrics.ts` — накопление.
  > - `packages/opencode/src/storage/json-migration.ts` — паттерн записи JSON.
  > - `packages/opencode/src/cli/cmd/tui/.../score-widget.tsx` — образец виджета.
  >
  > ## Решения (зафиксированы)
  > - Файл: JSONL (поток событий) + `stats.json` (агрегат для просмотра), не один цельный JSON.
  > - Путь по умолчанию: глобально `~/.local/share/nocowboy/dev/`, в проект — опционально через конфиг.
  > - UI: отдельная команда `/stats-dev`, не постоянный виджет.
  >
  > ## AC
  > - Включение флага начинает сбор; выключение останавливает, файлы остаются.
  > - `/stats-dev` показывает долю успешных tool-call по семье моделей.
  > - Запись атомарная: обрыв процесса не бьёт уже записанные события.
  >
  > Source: docs/backlog/working/1.8.7/dev-mode.md
- ⬜ Привести документацию в синхрон с кодом (v1.8.1)
  > Документация местами отстаёт от кода. Источник истины — код и `docs/roadmap.json`,
  > аналитические `.md` — вторичны. Версия проставляется по `packages/opencode/package.json`
  > (сейчас `1.8.1`), не по памяти доков.
  >
  > ## Инвентарь рассинхронов
  >
  > | Файл | Заявление | Реальность |
  > |---|---|---|
  > | `docs/known-issues.md` | «Текущая версия: 1.3.1» | 1.8.1 |
  > | `docs/plans/autonomous-agent-loop.md` | статус «Proposed» | реализовано: `session/autopilot.ts`, `session/goal.ts`, `agent-teams/`, `roadmap/audit.ts` |
  > | `docs/reference/competitive-analysis.md` | «no sandbox», «no web UI», «no enforced loop closure» | `sandbox.ts`+`/sandbox`, web/PWA (v1.7.0), autopilot+двойной audit |
  > | `docs/analysis/harness-comparison.md` | «no durable resumable workflow engine» | roadmap-runner resumable (v1.0.3 zero-input resume) |
  >
  > ## Что сделать
  >
  > 1. Обновить `known-issues.md` под 1.8.1 (версия + актуальные блокеры из `roadmap.json`).
  > 2. Пометить исторические анализы (`competitive-analysis.md`, `harness-comparison.md`,
  >    `plans/*`) устаревшими или обновить до состояния 1.8.1 — они датированные снэпшоты.
  > 3. Перевести `autonomous-agent-loop.md` из «Proposed» в «Implemented» (с указанием кода).
  > 4. **Процессный фикс**: версия доков не должна снова уезжать — добавить в `verify-roadmap`
  >    или `docs:check` проверку, что заявляемая в `known-issues.md` версия равна `package.json`.
  >
  > Source: docs/backlog/working/1.8.7/docs-sync-with-code.md
- ⬜ Go/Rust offload рендер-ядра и индексации (по профилю)
  > Ветка Б тех-плана. НЕтотальный реврайт: переписывать 190k строк на Go = 6–9 месяцев и потеря
  > продукта. Смысл Go/Rust только в latency-чувствительных местах, где профиль покажет красное.
  >
  > ## Триггер
  > - `perf-gate.md` снял baseline; профиль показал красное в TUI-рендере или индексации.
  > - Решение принимается отдельно, не в рамках текущих волн.
  >
  > ## Scope (только эти два места)
  > - **Рендер-ядро TUI** — самый latency-чувствительный путь. Если OpenTUI/SolidJS узкое место.
  > - **Индексация** — CPU-heavy, кандидат на sidecar (Go/Rust).
  > - НЕ agent-loop (упирается в LLM-сеть, язык не решает).
  >
  > ## Что оценивается
  > - Рендер-ядро: заменить на Go/Rust (subprocess/FFI) — цена: месяцы, только рендер.
  > - Индексация: Go/Rust sidecar на векторы/индекс — месяцы, изоляция CPU.
  > - Выигрыш: меньший RSS, мгновенный старт, дешёвая конкурентность.
  >
  > ## Out of scope
  > - Переписывание session/tool/config/agent-loop.
  >
  > ## Guardrails
  > - Сначала метрика+порог и owner из perf-gate; без профиля не начинать.
  > - Изолированный spike (time-box), с rollback; решение фиксируется ADR.
  >
  > Source: docs/backlog/working/1.8.7/go-runtime-offload.md
- ⬜ Headless TUI-тест-харнесс — двухъярусный контракт + seam
  > Рендер-тесты TUI требуют реального TTY и не идут headless, поэтому рефакторинг слоёв TUI
  > не защищён автотестами. `@opentui/solid` уже даёт `testRender` / `createTestRenderer`
  > (`captureCharFrame`, `waitForFrame`, mock input/mouse) — это уровень детерминированного рендера.
  >
  > ## Что делает
  > - **Уровень 1 (unit, in-memory, детерминированный)**: `@opentui/solid.testRender` — mount app,
  >   sidebar + табы (info/history/commands/settings) + 1–2 диалога, без реального TTY.
  > - **Уровень 2 (E2E, PTY через `@lydell/node-pty`)**: реальный launch → ready-frame, в CI.
  > - **Seam**: сейчас `tui()` сам создаёт `createCliRenderer`; ввести factory/injection рендерера,
  >   чтобы testRender и реальный рендерер входили через один интерфейс.
  > - `skipIf(...)` запрещён — отсутствие PTY/зависимости = fail, не тихий skip.
  > - Заменить untracked Python/pty `tui-headless.test.ts` (18.5s) на node-pty deterministic path.
  >
  > ## Точки кода
  > - `packages/opencode/src/cli/cmd/tui/` + `@opentui/solid` (`testRender`, `createTestRenderer`).
  > - `packages/opencode/src/cli/cmd/tui/worker.ts` — точка создания `createCliRenderer` (seam).
  > - `@lydell/node-pty` (catalog) — уровень 2.
  > - `docs/reference/known-test-failures.md` — зафиксированный gap.
  >
  > ## AC
  > - Уровень 1 проходит headless в CI, детерминированно (нет escape-интервалов/интервалов).
  > - Уровень 2 запускает реальный TUI в PTY и определяет ready-frame, без `skipIf`.
  > - Рендерер инъецируется через factory — тест и прод используют один seam.
  > - Регрессия рендера после вычистки слоёв ловится уровнем 1.
  >
  > Source: docs/backlog/working/1.8.7/headless-tui-test-harness.md
- ⬜ Idle compaction — свёртка простаивающего длинного контекста
  > Долгий диалог (200K+ токенов), оставленный на простое, автоматически сворачивается в
  > summary, и этот summary используется при следующем сообщении, если prompt-cache истёк.
  > Заимствовано из Claude Code 2.1.314 (idle compaction). У нас есть `compaction.auto`/`prune`,
  > но нет триггера по простою.
  >
  > ## Что делает
  > - Триггер: сессия N секунд простаивает и превышает порог контекста → сжатие в summary.
  > - Summary используется на следующем сообщении, если кэш промпта истёк (не платим за повтор).
  > - Раздельный порог главная сессия vs сабагент (сабагент может только ПОНИЖАТЬ окно, не повышать).
  >
  > ## Точки кода
  > - `packages/opencode/src/session/compaction.ts` — текущее сжатие.
  > - `packages/opencode/src/session/processor.ts` — точка вставки summary.
  > - `packages/opencode/src/nocowboy/watchdog.ts` — idle-детекция (переиспользовать для триггера).
  >
  > ## AC
  > - Простаивающая 200K+ сессия сворачивается; следующее сообщение использует summary.
  > - Компакция не зацикливается на моделях без известного лимита контекста.
  > - Сабагент не может повысить окно сжатия родительской сессии.
  >
  > Source: docs/backlog/working/1.8.7/idle-compaction.md
- ⬜ Миграция lancedb → SQLite
  > Не мёртвый код: `lancedb.ts`, `data-migration*` и ссылки живы — `app-runtime.ts` кладёт
  > `DataMigration.defaultLayer`, `indexing.ts` зовёт `LanceDBRuntime.ensure()`, `init.ts` пишет
  > `vectorStore: "lancedb"`. Миграция частично сделана (`turso-database-adoption` Phase 2) — добить.
  >
  > ## Scope
  > - Reachability-анализ lancedb/DataMigration (что реально вызывается, что уже заменено SQLite).
  > - Добить перенос на SQLite-векторы, удалить `lancedb.ts`, `data-migration*` и ссылки.
  > - Data-migration-анализ: сохранение/перенос старых векторов и схемы без потери.
  >
  > ## Dependencies
  > - `baseline-freeze.md`. Независима от остальных волн — может идти параллельно или отдельно.
  >
  > ## Guardrails
  > - Индексация не ломается (индексация + семантический поиск работают после удаления).
  > - Typecheck/тесты зелёные; старые векторы либо мигрируют, либо явно переиндексируются.
  >
  > Source: docs/backlog/working/1.8.7/lancedb-migration.md
- ⬜ MCP cross-origin redirect protection
  > Remote MCP-сервер, чей URL редиректит на другой origin (или отвечает 301/302/303 на POST),
  > должен отклоняться с внятной ошибкой, а не подключаться. Заимствовано из Kilo Code v7.8.18
  > (MCP SDK TS 1.32.1 — блок cross-origin redirects, HTTP/OAuth).
  >
  > Зачем: безопасность — OAuth/HTTP-редиректы на чужой origin это классический вектор
  > перехвата токена. Актуально и для 152-ФЗ-позиции: не пускаем данные на непреднамеренный хост.
  >
  > ## Что делает
  > - Блокировать remote MCP, чей URL редиректит на другой origin (HTTP/OAuth redirect).
  > - При `301/302/303` на POST — не подключаться, показать ошибку с финальным URL и просьбой указать его явно.
  > - SSE-probe изолировать от чужих redirects (как в jetbrains-релизе Kilo).
  >
  > ## Точки кода
  > - `packages/opencode/src/mcp/` — клиенты MCP, подключение remote-серверов.
  > - `npm` — `@modelcontextprotocol/sdk` (обновить/проверить версию с redirect-блоком).
  >
  > ## AC
  > - Remote MCP с cross-origin redirect не подключается; ошибка называет финальный URL.
  > - Redirect на тот же origin — работает как раньше.
  > - Тест: mock-сервер с 302 на другой origin → отказ; 302 на тот же origin → ок.
  >
  > Source: docs/backlog/working/1.8.7/mcp-cross-origin-redirect-protection.md
- ⬜ Свернуть MCP к минимуму: nutausik ядром, легаси убрать, community → opt-in
  > Конфиг `packaging/config/nocowboy.json` заявляет 13 MCP с `enabled: true`, но установлен только
  > `nutausik`; `git` живёт через npx/uvx, `hooks` падает (-32000 connection closed), остальные first-party
  > (`@nocowboy/mcp-<name>`) не установлены → Disabled. Цель: минимум процессов и точек отказа на старте,
  > максимальный коэффициент цена/эффективность.
  >
  > ## Что делает
  > - `enabled: true` по умолчанию оставить **только `nutausik`** (ядро NoCowboy: память/задачи/сессии).
  > - **git** — убрать MCP-обёртку, оставить native `src/git/*` (покрывает без отдельного процесса).
  > - **Убрать легаси** из конфига и `packaging/mcp-servers/`: ralph, puppetmaster, score-engine,
  >   ncp-validator, plugin-registry (каскад не использует; puppetmaster уже пустышка после v1.4.4).
  > - **constitution + contract-guard** — решить: встроить проверки в native (`complete_task`) или удалить.
  >   Пакет не установлен → сейчас это мёртвая декларация.
  > - **hooks** — чинить порт 9212 или признать native hooks достаточными и убрать `hooks` из конфига.
  > - **community (context7/sqlite/puppeteer)** — `enabled: false`, запуск on-demand **из TUI** (start/stop в
  >   Info-табе/диалоге MCP), а не только CLI. Сейчас в TUI есть только `toggle` (enable/disable-флаг),
  >   процесс поднимается лишь через `nocowboy mcp start <name>` — нужна кнопка start/stop процесса.
  >
  > ## Точки кода
  > - `packaging/config/nocowboy.json` — дефолтный MCP-список (13 серверов, порты 9200–9213).
  > - `packaging/mcp-servers/` — first-party (constitution, contract-guard, git, hooks, ncp-validator, plugin-registry, puppetmaster, ralph, score-engine).
  > - `packages/opencode/src/nocowboy/mcp/{launcher,ports}.ts` — автодетект first-party через `require.resolve`.
  > - `packages/opencode/src/nocowboy/nutausik-auto-wire.ts` — авто-wire nutausik.
  >
  > ## AC
  > - Холодный старт поднимает максимум 1–2 MCP-процесса (nutausik + по необходимости), не 13.
  > - Легаси-серверы удалены из конфига и `packaging/mcp-servers/`; конфиг не врёт про «работает».
  > - `git` работает native-инструментом, MCP-обёртка не порождает процесс.
  > - community-серверы стартуют on-demand **из TUI** (start/stop), не занимают порт в простое; `toggle` не подменяет запуск процесса.
  > - `nocowboy mcp status` отражает реальность (нет Disabled-деклараций без пакета).
  >
  > Source: docs/backlog/working/1.8.7/mcp-minimize.md
- ⬜ Мульти-инстанс: максимум проектов на одном лэптопе без фриза
  > Задача-цель: запускать как можно больше проектов/сессий NoCowboy на одном лэптопе без
  > зависания. Сейчас лэптоп фризится. Причина составная: высокий RSS на процесс + N×MCP-процессов
  > + несколько отдельных TUI-процессов.
  >
  > Это критический путь — память/конкурентность сейчас важнее косметики.
  >
  > ## Что делает
  > - Жёсткий memory budget на сессию/инстанс (потолок RSS, отдача weak с превышением — как budget on_exceed).
  > - Продвигать одну серверную инстанцию + много сессий (`nocowboy serve`/`attach`/`web`),
  >   а не N отдельных TUI-процессов на проект.
  > - MCP минимизирован до 1–2 (см. `mcp-minimize.md`); shared MCP уже есть — держать один набор.
  > - Индексация/фоновые worker'ы не блокируют event loop и уступают память в idle.
  > - Метрика: N одновременных сессий при пиковом RSS < порога; замер в `perf-gate.md`.
  >
  > ## Точки кода
  > - `packages/opencode/src/server/` — серверная инстанция (много сессий).
  > - `packages/opencode/src/nocowboy/session-metrics.ts`, `budget.ts` — замер/потолки.
  > - `packages/opencode/src/indexing-worker.ts` — фоновый worker (память/блокировка).
  > - `packages/opencode/src/nocowboy/mcp/proxy-standalone.mjs` — shared MCP.
  >
  > ## AC
  > - N сессий (цель: 5–10) работают одновременно на целевом лэптопе без фриза.
  > - Пик суммарного RSS укладывается в бюджет (порог задаётся baseline в perf-gate).
  > - Вторая сессия не поднимает второй набор MCP (shared), не удваивает память пустыми процессами.
  >
  > Source: docs/backlog/working/1.8.7/multi-instance-low-rss.md
- ⬜ Perf-гейт: cold-start, RSS, первый кадр TUI — воспроизводимый протокол с baseline
  > Харнесс должен «летать». Сейчас скорость — ощущение, а не воспроизводимое свойство.
  > `scripts/perf-check.ts` на сегодня **не существует**; `runtime-flags.ts` — feature-flags,
  > не instrumentation. Гейт строится по протоколу с baseline.
  >
  > ## Что делает
  > - Новый perf-протокол, две цели раздельно: dev-source (`bun run --conditions=browser src/index.ts`)
  >   и compiled artifact. Метрики не смешиваются.
  > - Метрики: cold-start, `--version`, первый *usable*-кадр TUI (machine-readable ready-marker,
  >   не ANSI PTY handshake и не loading frame), пик RSS по дереву процессов (родитель + worker/child),
  >   серия прогонов с агрегацией.
  > - **Baseline** снимается на закреплённом runner до старта; пороги выводятся из baseline + запас.
  >   Стартовая гипотеза: `--version` < 150ms, кадр TUI < 300ms, RSS < 150MB.
  > - Честный exit-code: промах/отсутствие зависимости → fail.
  > - Интеграция в CI/гейт-цепочку: регрессия → fail, не warning.
  >
  > ## Точки кода
  > - `scripts/` — новый `perf-check.ts` (не существует → создать).
  > - `packages/opencode/src/effect/runtime-flags.ts` — feature-flags (нужен отдельный instrumentation-путь).
  > - `docs/roadmap.json` — feature `rc-performance-test` (пороги 500ms/200MB → ужесточить по baseline).
  > - `packages/opencode/src/nocowboy/startup-checks.ts` — кандидат для ready-marker.
  >
  > ## AC
  > - perf-check измеряет cold-start, usable-кадр TUI, RSS по дереву процессов, возвращает реальный exit code.
  > - Пороги получены из baseline закреплённого runner, не с потолка; превышение → провал гейта.
  > - Первый кадр определяется machine-readable маркером, а не handshake/loading-фреймом.
  > - `--version` не платит за телеметрию/DB (lazy registry не регрессирует); source и compiled мерятся раздельно.
  >
  > Source: docs/backlog/working/1.8.7/perf-gate.md
- ⬜ Roadmap-чеклист — скрывать done, mark-done, живой source
  > Sidebar Roadmap-чеклист (`plugins/sidebar-roadmap.tsx`) сырой и глючный:
  > - completed items остаются в списке (с чеком), не убираются;
  > - нет действия «пометить done», есть только collapse (▼/▶), который читается как «убрать»;
  > - источник — только `session.goal` event, который не пересчитывает items после завершения фичи → список залипает.
  >
  > Привести до идеала.
  >
  > ## Что делает
  > - Показывать только активные items (planned/in_progress); done скрывать в свернутый блок «✓ done N».
  > - Добавить интерактив на item: «пометить done» и «убрать» из текущего вида (в отличие от бессмысленного collapse-всего).
  > - Источник сделать живым: читать `docs/roadmap.json` (merged, `readRoadmapMerged`) как базовый,
  >   `session.goal` — только как оверлей текущего шага/стадии. Список не залипает после завершения.
  > - Выбранные действия писать обратно в roadmap (mark done → terminal -> archive), а не только в локальный сигнал.
  >
  > ## Точки кода
  > - `packages/opencode/src/nocowboy/plugins/sidebar-roadmap.tsx` — сам чеклист.
  > - `packages/opencode/src/nocowboy/roadmap/archive.ts` — `readRoadmapMerged` (активный + finished).
  > - `packages/opencode/src/cli/cmd/tui/context/sync.tsx` — `session.goal` event (overlay).
  > - `packages/opencode/src/nocowboy/roadmap/shell.ts` + `task-worktree.ts` — mark done/archive.
  >
  > ## AC
  > - Completed фича не маячит в активном списке (уходит в «✓ done N»), а при автономном прогоне — из списка.
  > - Есть явные действия «пометить done» / «убрать», отличимые от collapse.
  > - Список читается из roadmap.json и обновляется после завершения item, не залипает на session.goal.
  >
  > Source: docs/backlog/working/1.8.7/roadmap-checklist.md
- ⬜ Scheduled / cron задачи — автономный запуск по расписанию
  > Возможность запускать цель/roadmap по расписанию без человека. Заимствовано из Kilo Code
  > (v7.8.23 scheduled wakeup/cron) и Claude Code (scheduled tasks). Сейчас автономность —
  > только ручной запуск autopilot/roadmap.
  >
  > ## Что делает
  > - Планировщик: задача «запустить цель/команду в N» или cron-выражение.
  > - Гарантия однократного срабатывания даже при нескольких NoCowboy-процессах на одном
  >   data-dir (как в Kilo: не плодить повторных срабатываний, отменённая не воскресает).
  > - CLI + TUI: `nocowboy schedule add/list/remove`, `/schedule` в TUI.
  > - Корректная отмена и сохранение exit-code фонового запуска.
  >
  > ## Точки кода
  > - `packages/opencode/src/nocowboy/autopilot/` — существующий запускатель целей.
  > - `packages/opencode/src/background/job.ts` — фоновые задачи (основа планировщика).
  > - `packages/opencode/src/sync/` — мультипроцесс-целостность (ledger/локи).
  >
  > ## AC
  > - Задача по cron срабатывает ровно один раз, даже при двух процессах на одном data-dir.
  > - Отменённая задача не срабатывает позже в другом процессе.
  > - Сохраняется exit-code результата фонового запуска.
  > - `schedule list` показывает статус; отсутствие зависимостей → честная ошибка.
  >
  > Source: docs/backlog/working/1.8.7/scheduled-cron-tasks.md
- ⬜ Settings — полноценный редактор конфига без дубля с Info
  > Settings-таб (`SettingsTab` в `routes/session/sidebar.tsx`) сырой: лимитирован
  > LanguageRow, provider-connect, indexing-диалогом, agent-models-диалогом, lsp-toggle
  > и MCP-add. Реальных полей конфига нет — всё уезжает в модалки, и он дублирует Info
  > (indexing/MCP статусы есть и там и там). Переделать в читаемый редактор конфига.
  >
  > ## Что делает
  > - Прямая правка ключей конфига — не модалки: `model`, `small_model`, `agent`,
  >   `permission`, `compaction`, `context_profile`, `budget` (max_cost/max_tokens),
  >   `tools` (webfetch/websearch/lsp/indexing).
  > - Каждый ключ — редактируемое поле с сохранением через существующий `sdk.client.config.update`.
  > - Разделённые секции: Model / Agent / Permissions / Compaction & Budget / Tools.
  > - Убрать дубль с Info: indexing/MCP — это статус (read-only) и остаётся в Info;
  >   в Settings — только их настройка (enable/toggle), не дубль статуса.
  >
  > ## Точки кода
  > - `packages/opencode/src/cli/cmd/tui/routes/session/sidebar.tsx` — `SettingsTab`.
  > - `packages/opencode/src/cli/cmd/tui/component/language-row.tsx` — образец редактируемого поля (конфиг-правка).
  > - `packages/opencode/src/config/config.ts` — `Config.Info` (авторитетная схема ключей).
  > - `packages/opencode/src/cli/cmd/tui/feature-plugins/sidebar/{mcp,lsp}.tsx` — статус в Info.
  >
  > ## AC
  > - Из Settings настраиваются model / agent / permission / compaction / budget / tools без модалок.
  > - Изменение применяется сразу (config.update) и переживает рестарт.
  > - Indexing/MCP статус больше не дублируется между Info и Settings (статус — Info, настройка — Settings).
  >
  > Source: docs/backlog/working/1.8.7/settings-config-editor.md
- ⬜ Живой индикатор текущего агента в TUI
  > Когда auto рутится через `#route` на другого агента, в UI должно быть видно, кто
  > сейчас активен (worker/reviewer/architect), а не вечное «auto». Пользователь хочет
  > всегда понимать, в каком режиме работает харнесс.
  >
  > Корень: `agentOverride` (`session/prompt.ts:2843`) уже прокидывает смену агента
  > в цикл, но не проверено, что TUI подхватывает это и отображает активного агента.
  >
  > ## Что делает
  > - Убедиться, что после `#route: worker` промпт-бар/статус-бар показывает «worker».
  > - Если рут не меняет видимое имя агента — добавить живой индикатор текущего
  >   агента (источник — `agentOverride` / событие смены агента, не начальное имя сессии).
  > - Индикатор должен возвращаться на «auto» после того, как routed-агент вернул результат.
  >
  > ## Точки кода
  > - `packages/opencode/src/session/prompt.ts` — `LoopInput.agentOverride`.
  > - `packages/opencode/src/nocowboy/cli/cmd/tui/` — промпт-бар, статус, thread.ts.
  >
  > ## AC
  > - При `#route: worker` в TUI виден «worker» на время его turn, затем снова «auto».
  > - При ручном выборе агента (Tab) индикатор показывает выбор пользователя.
  > - Имя агента нигде не «залипает» на начальном после смены.
  >
  > Source: docs/backlog/working/1.8.7/tui-active-agent-indicator.md
- ⬜ Сборка TUI: platform общая, feature — свой (вариант А)
  > Свой feature-слой TUI поверх общей platform. Самый рискованный перенос — под headless-харнессом.
  >
  > ## Scope
  > - Feature-слой (routes/session, sidebar, контентные диалоги, feature-plugins, roadmap)
  >   собирается в `src/nocowboy/cli/cmd/tui/`.
  > - Platform (render-пламбинг `@tui/*`: keymap/scroll/dialog-примитивы) остаётся.
  > - Импорт только nocowboy → `@tui`; убрать все upstream→nocowboy импорты.
  > - Карта модулей и граница **до** переноса; поэлементно под гейтом headless-харнесса.
  >
  > ## Out of scope
  > - Рендер-ядро (`@tui/*`) — не переносится (вариант А, платформа общая).
  >
  > ## Dependencies
  > - `unreachable-cleanup.md`, `headless-tui-test-harness.md` (защита рендера).
  >
  > ## Guardrails
  > - Нет циклов импортов, `bun turbo typecheck` зелёный после каждого переноса.
  > - Уровень 1 headless-харнесса ловит регрессию рендера; без skip.
  >
  > Source: docs/backlog/working/1.8.7/tui-assembly.md
- ⬜ Вычистка подтверждённо-unreachable кода
  > Мёртвый код, но строго по reachability-анализу — не «нулевой риск», а «подтверждённый».
  >
  > ## Scope
  > - Reachability-анализ: найти код без живых импортов/вызовов.
  > - Удалить **только подтверждённо-unreachable** код + 30 маркеров-призраков `nocowboy_change` внутри `src/nocowboy/`.
  > - Гейт (headless-харнесс + perf-гейт из backlog) после каждого удаления.
  >
  > ## Out of scope
  > - `lancedb.ts`, `data-migration*` — это `lancedb-migration.md` (живой код, отдельная задача).
  > - Перенос TUI (`tui-assembly.md`), `config/*`, `session/*`, `tool/*`.
  >
  > ## Dependencies
  > - `baseline-freeze.md`, `headless-tui-test-harness.md`, `perf-gate.md` (защита до вычистки).
  >
  > ## Guardrails
  > - `git diff` каждого удаления — только удаления unreachable, без правок поведения.
  > - `bun turbo typecheck` зелёный после каждого шага.
  >
  > Source: docs/backlog/working/1.8.7/unreachable-cleanup.md

---
