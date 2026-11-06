# Детект прогресс-застоя агента и problems-представление

## Контекст

Автономные прогоны (roadmap-батчи, autopilot, agent-teams) уже имеют
timeout-сторожа: `subagent-hang-watchdog` и `stream-stall-idle-timeout` ловят
молчание процесса и провайдера. Они не ловят другой класс зависания — **агент
жив и отвечает, но не продвигает работу**: нет изменений файлов и нет
tool-активности дольше порога, при этом сессия продолжает крутиться и жечь
токены.

Gas Town решает это трёхуровневым watchdog'ом (Witness/Deacon) с problems-view
(`GUPP violation` / `Stalled` / `Zombie`) и действиями nudge/handoff. Нам нужен
детерминированный эквивалент без AI-патруля: прогресс измеряется по фактам
(tool calls, изменения рабочего дерева, смена статуса задачи), а не по тексту
модели.

## Что делает

- Модуль прогресс-детекта: для каждого активного агента хранит последнюю
  метку прогресса (время) и источник (`tool` / `edit` / `git diff` / статус
  задачи).
- Любой успешный tool call, изменение файла или смена статуса обновляет метку.
  Длинный одиночный tool call (законный) считается прогрессом, пока он в
  работе — таймаут считается от последней активности, а не от старта прогона.
- Если метка старше настраиваемого порога (по умолчанию, напр., 10 минут) —
  агент помечается `stalled` и попадает в problems-список.
- В TUI — отдельный problems-вид (сайдбар/roadmap), сгруппированный по
  состоянию: `working` / `stalled` / `loop` / `zombie` (процесс мёртв).
- Действия по выбранному агенту: `nudge` (послать сообщение/подсказку) и
  `handoff` (передать контекст новому шагу с handoff-записью).
- Никаких ложных срабатываний при ожидании внешнего ввода (permission prompt,
  вопрос пользователю): такие состояния — `waiting`, не `stalled`.

## Точки кода

- `packages/opencode/src/nocowboy/agent-teams/` — состояние команды и агентов.
- `packages/opencode/src/nocowboy/roadmap/health.ts` — health-сигналы.
- `packages/opencode/src/nocowboy/cli/cmd/tui/routes/session/sidebar.tsx` —
  problems-вид.
- `packages/opencode/src/session/` — источник событий tool/status.

## AC

- Unit-тест с fake clock: агент без активности дольше порога → `stalled` —
  `bun test packages/opencode/test/nocowboy/progress-stall.test.ts` (critical).
- Анти-false-positive: длинный tool call и permission-wait не дают `stalled` —
  `bun test packages/opencode/test/nocowboy/progress-stall.test.ts`.
- Порог настраивается конфигом и валидируется — тест на границы.
- problems-вид рендерит stalled-агента и кнопки nudge/handoff —
  `bun test packages/opencode/test/nocowboy/cli/cmd/tui/problems-view.test.tsx`.
- nudge/handoff вызывают существующие механизмы (mailbox/handoff), без нового
  транспорта — тест интеграции.

**Priority:** P2
**Version при импорте:** v1.22.0
