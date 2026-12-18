# Зачем NoCowboy

[English](../WHY_NOCOWBOY.md) · **Русский**

NoCowboy существует для разработчиков, которые не могут зависеть от одного западного вендора: это терминальный харнесс, который работает с любым OpenAI-совместимым или локальным эндпоинтом, держит состояние на вашей машине и ставит вокруг агента механический цикл проверки вместо доверия к нему.

Эта страница — канонический ответ на вопрос «зачем этот харнесс, а не другой». Он написан единственным честным способом:

- утверждение о NoCowboy сопровождается **код-якорем** — файлом в этом репозитории с символом или строкой;
- утверждение о конкуренте сопровождается **источником и датой**;
- всё, что не проверено в этом чекауте, помечено **unknown**, а не выдано за факт;
- числа о производительности и качестве берутся только из [бенчмарка харнессов](../analysis/harness-benchmark-2026-11-09.md), который печатает `not measured — reason` там, где нет прогона с моделью.

## Что такое NoCowboy — по коду

| Утверждение | Якорь | Что делает код |
|---|---|---|
| Один скомпилированный бинарник, без Node в рантайме | `packages/opencode/script/build.ts:133`; `package.json` `packageManager` | Цели Bun `build --compile` для Linux x64 и macOS arm64; дефолтная release-сборка отфильтровывает остальные записи матрицы (блок `nocowboy_change`). |
| Быстрые `--version` и `--help` | `packages/opencode/src/cli/registry.ts:15` | Каждый модуль команды — динамический `import()`; `--help` печатается из статического реестра. В файле зафиксирована цена до исправления: 1403 жадно импортированных модуля. |
| Реактивный терминальный UI | `packages/opencode/src/cli/cmd/tui/renderer.ts:12`; `packages/opencode/src/nocowboy/cli/cmd/tui/app.tsx:244` | Дерево компонентов SolidJS поверх OpenTUI; рендерер сравнивает сигналы, и то же дерево монтируется headless в тестах через `@opentui/core/testing`. |
| Разрешения исполняются, а не советуются | `packages/opencode/src/permission/evaluate.ts:9`; `packages/opencode/src/agent/agent.ts:145` | Шаблонные правила `allow`, `ask` и `deny` на инструмент и паттерн; встроенные роли (`architect`, `planner`, `reviewer`) получают наборы разрешений, а не просьбу в промпте. |
| Независимость от провайдера | `packages/opencode/src/provider/models.ts:8`; `packages/opencode/script/nocowboy/models-snapshot.ts:64` | Каталог моделей из встроенного снимка `models.dev` с путём живого обновления; обвязка провайдеров через AI SDK. |
| MCP-серверы — демоны с идентичностью сборки | `packages/opencode/src/nocowboy/mcp/lifecycle.ts:241`; [ADR-012](../adr/012-mcp-daemon-build-identity.md) | Запущенный демон переиспользуется только если его записанная сборка не доказуемо старше; обновление заменяет демон, а не оставляет старый код в удалённом inode. |
| Каждый пункт роадмапа идёт в своём worktree | `packages/opencode/src/nocowboy/roadmap/task-worktree.ts:12` | Ветка `task/<id>`, каталог `.nocowboy/worktrees/<id>`, merge только после ревью пункта. |
| Гейт всего роадмапа — 0 LLM | `packages/opencode/src/nocowboy/roadmap/audit.ts`; [терминология аудита](../reference/audit-terminology.md) | `completion-audit` проверяет смерженный транк и только он промоутит `merged` в `done`; `project-audit` измеряет и ничего не промоутит. |
| Один прогон аудита, один бюджет | `packages/opencode/src/nocowboy/audit/orchestrator.ts:896` | Домены делят один governor (по умолчанию 30 минут, 2 млн токенов, 5 USD); отмена не пишет частичный отчёт; resume привязан к фингерпринту домена. |
| Качество аудита измеряется, а не заявляется | `packages/opencode/src/nocowboy/audit/quality-gate/core.ts:135`; `packages/opencode/src/nocowboy/audit/routing/domains.ts:2`; `packages/opencode/src/nocowboy/audit/stacks/catalog.ts:2` | Precision, recall и FPSR на чистых и дефектных корпусах; `incomplete` — это exit code 2, а не pass. В каталоге 13 routing-доменов и 47 реализованных StackPack'ов. |
| Память проекта переживает сессию | `packages/nutausik/src/mcp/index.ts:36`; [страница фичи](../features/nutausik-memory-contract.md) | NUTAUSIK отдаёт задачи, память, решения, handoff и гейты по MCP; недоступный сервер сообщается, а не сертифицируется молча. |
| Русский — режим первого класса | `packages/opencode/src/config/config.ts:515` (`lang`); `packages/opencode/src/session/system.ts:49` | `lang: "ru"` включает русские промпты и строки UI, а также обработку провайдеров YandexGPT и GigaChat. |
| Бенчмарк, а не рейтинг | `scripts/bench/cli.ts`; [отчёт](../analysis/harness-benchmark-2026-11-09.md) | Фиксированный набор задач, скрытые грейдеры, схема, отвергающая выдуманный измеренный прогон, и матрица, где неизмеренные ячейки называют причину. |

## Честные слабые места

Это ограничения текущего кода, а не пожелания роадмапа.

- **Нет опубликованного результата бенчмарка с моделью.** Закоммиченный прогон — это mocked-валидация раннера; каждая реальная ячейка читается как `not measured — reason` ([отчёт](../analysis/harness-benchmark-2026-11-09.md)). Утверждение, что NoCowboy «набирает больше», ничем не подкреплено.
- **Precision аудита измерен на синтетических корпусах.** Фикстуры — курируемые чистые и дефектные кейсы; живой проект может дать другую картину (`docs/features/audit-quality-gate.md`, раздел «Честные границы»).
- **16 StackPack'ов каталога объявлены, но не реализованы.** Они показываются как `unchecked`, а не как чистые (`packages/opencode/src/nocowboy/audit/stacks/catalog.ts`; покрытие quality gate).
- **Нативные гейты не исполняются корпусом аудита.** Они попадают в `not run` и в skipped-измерения; их исполняет release-путь.
- **Нет интеграции с IDE.** Поверхности — терминальный TUI, headless-сервер и веб-клиент (`packages/app`); расширений VS Code или JetBrains в этом дереве нет.
- **Размер экосистемы неизвестен.** В репозитории нет внешних данных о пользователях или внедрении; любое сравнение с харнессом вендора по размеру сообщества здесь — `unknown`.
- **Windows не является поставляемой release-целью.** Матрица сборки его описывает, дефолтная release-сборка отфильтровывает; запуск из исходников требует `NOCOWBOY_GIT_BASH_PATH`.
- **Лицензия проприетарная** (`LICENSE.md`), поэтому сторонняя дистрибуция и маркетплейс плагинов не измерены и не обещаны.

## Сравнение с популярными харнессами (по состоянию на 2026-11-11)

Две независимые колонки:

- **Поверхность и источник** — одно узкое проверяемое утверждение о харнессе, источник — его собственный репозиторий. У двух продуктов публичного репозитория нет; их строки это признают, а не угадывают.
- **Результат в бенчмарке** — только то, что содержит [harness-benchmark-2026-11-09](../analysis/harness-benchmark-2026-11-09.md). Каждый харнесс без прогона с моделью называет причину.

| Харнесс | Поверхность (источник, на 2026-11-11) | Бенчмарк 2026-11-09 |
|---|---|---|
| **NoCowboy** | Терминальный TUI, headless-сервер и веб-клиент в одном репозитории (`package.json`, `packages/app`); рантайм Bun, скомпилированный release-бинарник (`packages/opencode/script/build.ts`) | раннер валидирован на mocked-агенте; **с моделью не измерен** |
| Codex (OpenAI) | "a coding agent from OpenAI that runs locally on your computer" (https://github.com/openai/codex README) | не измерен — Codex CLI требует аккаунт OpenAI, учётные данные провайдера и сетевой доступ |
| Claude Code | "an agentic coding tool that lives in your terminal ... use it in your terminal, IDE, or tag @claude on Github" (https://github.com/anthropics/claude-code README) | не измерен — нужен аккаунт Anthropic и сетевой доступ |
| Cursor | проприетарная десктопная IDE; публичный репозиторий не найден, в этом чекауте не перепроверялся — последний датированный снимок 2026-06-24 в [competitive-analysis](../reference/competitive-analysis.md) | не измерен — проприетарная IDE без неинтерактивного CLI |
| Windsurf | проприетарная IDE; публичный репозиторий не найден, в этом чекауте не перепроверялся — последний датированный снимок 2026-06-24 в [competitive-analysis](../reference/competitive-analysis.md) | не измерен — недоступен в среде бенчмарка; прогон не записан |
| Cline | "the open source coding agent in your IDE, terminal, & desktop" (https://github.com/cline/cline README) | не измерен — расширение VS Code, нужен GUI extension host |
| Roo Code | "your AI-powered dev team, right in your editor" (https://github.com/RooCodeInc/Roo-Code README) | не измерен — расширение редактора; headless-прогон не записан |
| Aider | "AI pair programming in your terminal" (https://github.com/Aider-AI/aider README) | не измерен — нужен API-ключ провайдера и сетевой доступ |
| OpenHands | "the self-hosted developer control center for coding agents and automations" (https://github.com/All-Hands-AI/OpenHands README) | не измерен — Docker-рантайм, нужны образы, API-ключ и сетевой доступ |
| Traycer | hosted-продукт для планирования; публичный репозиторий не найден; матрица бенчмарка фиксирует его как hosted-продукт без публичного неинтерактивного CLI (`scripts/bench/harnesses.ts`) | не измерен — hosted-продукт без неинтерактивного CLI |
| Kilo Code | `main` "is not accepting new features"; новые фичи идут в ветку `v2` (https://github.com/Kilo-Org/kilocode README); база форка NoCowboy | не измерен — расширение VS Code/JetBrains, нужен аккаунт провайдера и сетевой доступ |
| Continue | "pioneering open-source coding agent", Apache-2.0 (https://github.com/continuedev/continue README) | не измерен — недоступен в среде бенчмарка; прогон не записан |
| Goose | "native open source AI agent — desktop app, CLI, and API", Apache-2.0 (https://github.com/block/goose README) | не измерен — недоступен в среде бенчмарка; прогон не записан |
| Zed | "a high-performance, multiplayer code editor" (https://github.com/zed-industries/zed README) | не измерен — редактор, а не харнесс, который бенчмарк может вести headless |
| Copilot CLI | "GitHub Copilot ... in your terminal" (https://github.com/github/copilot-cli README) | не измерен — нужен аккаунт GitHub Copilot и сетевой доступ |
| Gemini CLI | терминальный агент Google, распространяется в npm как `@google/gemini-cli` (https://github.com/google-gemini/gemini-cli README) | не измерен — нужен аккаунт Google и сетевой доступ |

**Рейтинг не заявляется.** В таблице нет баллов, ячеек «быстрее, чем» и составного индекса. Единственное сравнительное утверждение, которое поддерживает репозиторий, — код-якоря по возможностям выше; единственное утверждение о производительности — отчёт бенчмарка, который сейчас измеряет раннер.

## Что бенчмарк не решает

- Крошечные фикстуры не предсказывают длинную работу в большом репозитории.
- Один прогон на харнесс — не распределение.
- Дефолты харнесса (разрешения, ретраи, промптинг) — часть сравнения, и их ничто не нормализует.
- Счётчики аудита и ложных срабатываний получены на синтетическом корпусе.

## Как проверить эту страницу

```bash
rg -n "LazyCommand" packages/opencode/src/cli/registry.ts
rg -n "startOne" packages/opencode/src/nocowboy/mcp/lifecycle.ts
rg -n "export const AUDIT_DOMAINS" packages/opencode/src/nocowboy/audit/routing/domains.ts
bun run --cwd packages/opencode test test/nocowboy/bench/harness-benchmark.test.ts
```

Инвентаризация документации и вердикты по свежести — в [docs-final-rewrite](../features/docs-final-rewrite.md).
