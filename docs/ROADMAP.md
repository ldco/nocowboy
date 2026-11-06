# NoCowboy — Roadmap

> **Только планируемое.** Что уже сделано → [CHANGELOG.md](CHANGELOG.md). Идеи на будущее → [backlog/](backlog/) (папка человека, не генератор).
> **Версионирование:** x.y.z — z только для багфиксов. Роадмап планирует x.y.0.
> **Единственный источник:** `docs/roadmap.json`. `.md` файлы генерируются автоматически.
> **Правило:** DONE-пункт обязан иметь verify-директивы. Если регрессия ломает verify — DONE недействителен.

<!-- AUTO-GENERATED from docs/roadmap.json. Do not edit manually. -->

## v1.22.0

- 🔵 Бисекция пакета worktree-мержей (условный)
  > ## Контекст
  >
  > `roadmap-parallel-batch-dispatch` готовит несколько пунктов одновременно в
  > изолированных worktree. Сейчас `worktree finish` делает rebase + fast-forward
  > и отказывается от конфликта, а аудит #2 изолирует виновника через `FAIL <id>`.
  > Этого достаточно для текущего масштаба: один падающий пункт не блокирует
  > зелёные, потому что финиш обрабатывает их по одному.
  >
  > Gas Town Refinery использует Bors-style bisecting merge queue: гоняет
  > верификацию на стеке и бисекцией находит виновника при красном результате.
  > Тикет реализуется **только если** параллельный мерж вырастет до десятков
  > веток за прогон; до этого — преждевременная сложность (YAGNI).
  >
  > ## Что делает
  >
  > - Очередь мержей: набор готовых worktree-веток, стек проверяется одним
  >   прогоном verify на rebase-стеке.
  > - При зелёном стеке — все вливаются в порядке очереди.
  > - При красном — бисекция стека до минимального падающего набора; зелёные
  >   вливаются, падающие помечаются `FAIL <id>` с выводом верификатора.
  > - Никакого force-merge: конфликт по-прежнему возвращает конфликтующие файлы и
  >   оставляет worktree.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/nocowboy/roadmap/worktree-runner.ts`.
  > - `packages/opencode/src/nocowboy/roadmap/audit.ts` — верификатор.
  > - `packages/opencode/src/nocowboy/roadmap/remediation.ts`.
  >
  > ## AC
  >
  > - Из N веток, где одна падает, очередь вливает N-1 и изолирует одну с её
  >   verify-выводом — тест на фикстуре.
  > - Бисекция минимизирует набор повторов (O(log N) прогонов верификатора) —
  >   тест на счётчик запусков.
  > - Конфликт не форсируется: finish возвращает конфликтующие файлы.
  > - Без параллельного пакета (>1 ветки) поведение не меняется — регрессионный
  >   тест.
  >
  > **Priority:** P3
  > **Version при импорте:** v1.22.0
  >
  > Source: docs/backlog/working/1.22.0/merge-queue-bisect.md
  `verify:test packages/opencode/test/nocowboy/roadmap-merge-queue.test.ts`
  `verify:file packages/opencode/src/nocowboy/roadmap/merge-queue.ts`
  `verify:file docs/features/merge-queue-bisect.md`
- 🔵 Детект прогресс-застоя агента и problems-представление
  > ## Контекст
  >
  > Автономные прогоны (roadmap-батчи, autopilot, agent-teams) уже имеют
  > timeout-сторожа: `subagent-hang-watchdog` и `stream-stall-idle-timeout` ловят
  > молчание процесса и провайдера. Они не ловят другой класс зависания — **агент
  > жив и отвечает, но не продвигает работу**: нет изменений файлов и нет
  > tool-активности дольше порога, при этом сессия продолжает крутиться и жечь
  > токены.
  >
  > Gas Town решает это трёхуровневым watchdog'ом (Witness/Deacon) с problems-view
  > (`GUPP violation` / `Stalled` / `Zombie`) и действиями nudge/handoff. Нам нужен
  > детерминированный эквивалент без AI-патруля: прогресс измеряется по фактам
  > (tool calls, изменения рабочего дерева, смена статуса задачи), а не по тексту
  > модели.
  >
  > ## Что делает
  >
  > - Модуль прогресс-детекта: для каждого активного агента хранит последнюю
  >   метку прогресса (время) и источник (`tool` / `edit` / `git diff` / статус
  >   задачи).
  > - Любой успешный tool call, изменение файла или смена статуса обновляет метку.
  >   Длинный одиночный tool call (законный) считается прогрессом, пока он в
  >   работе — таймаут считается от последней активности, а не от старта прогона.
  > - Если метка старше настраиваемого порога (по умолчанию, напр., 10 минут) —
  >   агент помечается `stalled` и попадает в problems-список.
  > - В TUI — отдельный problems-вид (сайдбар/roadmap), сгруппированный по
  >   состоянию: `working` / `stalled` / `loop` / `zombie` (процесс мёртв).
  > - Действия по выбранному агенту: `nudge` (послать сообщение/подсказку) и
  >   `handoff` (передать контекст новому шагу с handoff-записью).
  > - Никаких ложных срабатываний при ожидании внешнего ввода (permission prompt,
  >   вопрос пользователю): такие состояния — `waiting`, не `stalled`.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/nocowboy/agent-teams/` — состояние команды и агентов.
  > - `packages/opencode/src/nocowboy/roadmap/health.ts` — health-сигналы.
  > - `packages/opencode/src/nocowboy/cli/cmd/tui/routes/session/sidebar.tsx` —
  >   problems-вид.
  > - `packages/opencode/src/session/` — источник событий tool/status.
  >
  > ## AC
  >
  > - Unit-тест с fake clock: агент без активности дольше порога → `stalled` —
  >   `bun test packages/opencode/test/nocowboy/progress-stall.test.ts` (critical).
  > - Анти-false-positive: длинный tool call и permission-wait не дают `stalled` —
  >   `bun test packages/opencode/test/nocowboy/progress-stall.test.ts`.
  > - Порог настраивается конфигом и валидируется — тест на границы.
  > - problems-вид рендерит stalled-агента и кнопки nudge/handoff —
  >   `bun test packages/opencode/test/nocowboy/cli/cmd/tui/problems-view.test.tsx`.
  > - nudge/handoff вызывают существующие механизмы (mailbox/handoff), без нового
  >   транспорта — тест интеграции.
  >
  > **Priority:** P2
  > **Version при импорте:** v1.22.0
  >
  > Source: docs/backlog/working/1.22.0/progress-stall-detection.md
  `verify:test packages/opencode/test/nocowboy/progress-stall.test.ts`
  `verify:test packages/opencode/test/nocowboy/progress-actions.test.ts`
  `verify:test packages/opencode/test/nocowboy/cli/cmd/tui/problems-view.test.tsx`
  `verify:file docs/features/progress-stall-detection.md`
- 🔵 Severity-маршрутизация эскалации блокеров
  > ## Контекст
  >
  > Сейчас блокер агента выражается статусом `BLOCKED` или
  > `DONE_WITH_CONCERNS` (`docs/features/escalation-statuses.md`,
  > `task_done_with_concerns`). Этого достаточно, чтобы не врать о готовности, но
  > недостаточно, чтобы понять **кого будить и насколько срочно**: в автономном
  > прогоне несколько задач могут упереться в блокеры разной важности, и все они
  > выглядят одинаково.
  >
  > Gas Town использует severity-маршрут (P0/P1/P2 → Overseer/Mayor/Deacon). Нам
  > нужен структурный эквивалент внутри одного процесса: запись эскалации с
  > серьёзностью, источником, причиной и адресатом, которая видна человеку и
  > переживает сессию через handoff.
  >
  > ## Что делает
  >
  > - Тип `Escalation { id, severity: P0|P1|P2, source: {agent, taskID},
  >   reason, target, createdAt, ack }`.
  > - Инструмент/API `escalate` создаёт запись; `BLOCKED` без эскалации остаётся
  >   валидным, но автономные роли обязаны эскалировать перед остановкой.
  > - Маршрут по severity: P0 — немедленно к человеку (блокирующий prompt), P1 —
  >   в очередь на ревью/следующий шаг, P2 — в backlog/notes без прерывания.
  > - Запись персистентна (NUTAUSIK) и попадает в handoff как «открытые
  >   эскалации»; `ack` снимает её.
  > - TUI: индикатор открытых эскалаций и их severity; без отдельного экрана —
  >   строка/бейдж.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/tool/` — инструмент `escalate`.
  > - `packages/nutausik/src/service/` — хранение и выборка эскалаций.
  > - `packages/opencode/src/nocowboy/session/` — handoff-секция.
  > - `packages/opencode/src/nocowboy/cli/cmd/tui/` — бейдж/строка.
  >
  > ## AC
  >
  > - Создание эскалации с severity/source/reason/target и чтение её обратно —
  >   `bun test packages/opencode/test/nocowboy/escalation.test.ts` (critical).
  > - Маршрут: P0 будит человека, P1 не блокирует, P2 не прерывает — тест на три
  >   ветки.
  > - Handoff включает открытые эскалации —
  >   `bun test packages/opencode/test/nocowboy/handoff-escalation.test.ts`.
  > - `ack` снимает эскалацию; повторный ack идемпотентен.
  > - `BLOCKED` без эскалации не ломает существующие тесты статусов.
  >
  > **Priority:** P2
  > **Version при импорте:** v1.22.0
  >
  > Source: docs/backlog/working/1.22.0/severity-escalation-routing.md
  `verify:test packages/opencode/test/nocowboy/escalation.test.ts`
  `verify:test packages/opencode/test/nocowboy/handoff-escalation.test.ts`
  `verify:file docs/features/severity-escalation-routing.md`
- 🔵 Гейт согласованности версии релиза
  > ## Контекст
  >
  > Релиз 1.20.5 был собран из дерева, где три TUI-фичи уже были закрыты как
  > v1.21.0: `packages/opencode/package.json` показывал 1.20.5, а
  > `docs/backlog/finished/1.21.0/`, `docs/roadmap.json` и `docs/CHANGELOG.md` —
  > 1.21.0. Расхождение заметил человек, а не гейт. По правилу `docs/ROADMAP.md`
  > («z только для багфиксов, роадмап планирует x.y.0») такой патч с фичами
  > недопустим.
  >
  > Нужен машинный страж: версия пакета, новейшая finished-папка, последний
  > описанный тег roadmap и верхняя секция CHANGELOG обязаны совпадать.
  >
  > ## Что делает
  >
  > - Скрипт `scripts/version-check.ts`:
  >   - читает `packages/opencode/package.json`;
  >   - находит новейшую по semver версию в `docs/backlog/finished/`;
  >   - находит последний тег с непустым `description` в массиве `versions`
  >     `docs/roadmap.json`;
  >   - находит верхнюю секцию `## vX.Y.Z` в `docs/CHANGELOG.md`;
  >   - при расхождении печатает машинночитаемый `FAIL version <a> != <b>` и
  >     выходит с кодом 1.
  > - Режим `--check` подключается в `docs:check` (или отдельной `version:check`
  >   в pre-commit), не ломая существующий `generate-docs.ts --check`.
  > - Патч-релизы (багфиксы) допускаются: гейт проверяет только, что **все**
  >   источники называют одну и ту же текущую версию, а не что это минор.
  >
  > ## Точки кода
  >
  > - `scripts/version-check.ts` — новый скрипт.
  > - `scripts/generate-docs.ts` — переиспользовать чтение roadmap/versions.
  > - `package.json` — script `version:check`.
  > - `.husky/pre-commit` — вызов гейта.
  >
  > ## AC
  >
  > - На текущем дереве (все источники = 1.21.0) `bun run version:check` → exit 0 —
  >   `bun scripts/version-check.ts --check` (critical).
  > - Искусственное расхождение (package 1.20.5 при finished 1.21.0) → exit 1 и
  >   строка `FAIL version ...` — тест на фикстуре.
  > - Гейт не падает, когда finished-папок нет (первый релиз) — тест.
  > - `docs:check`/pre-commit вызывают гейт и остаются зелёными на текущем дереве.
  >
  > **Priority:** P2
  > **Version при импорте:** v1.22.0
  >
  > Source: docs/backlog/working/1.22.0/version-consistency-gate.md
  `verify:cmd bun scripts/version-check.ts --check`
  `verify:test packages/opencode/test/nocowboy/version-consistency-gate.test.ts`
  `verify:file docs/features/version-consistency-gate.md`

---
