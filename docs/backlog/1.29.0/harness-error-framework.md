# Harness error framework

> Релиз v1.29.0. Ошибки харнесса как система: total normalize `unknown`, zero-leak к пользователю, correlation через `sessionID/messageID/callID`, изоляция tool/plugin/subagent, fatal-обработчики с flush+exit. `NamedError` и `errorLayer` уже есть — достроить, не заменять.

## Контекст

Харнесс уже имеет сильные примитивы:

- `NamedError` (`packages/core/src/util/error.ts`) — типизированные ошибки на Effect Schema, `toObject()`, `NamedError.Unknown`;
- `errorLayer` (`packages/opencode/src/server/routes/instance/httpapi/middleware/error.ts`) — санитизированный 500 (`Unexpected server error. Check server logs for details.`);
- корреляция — `sessionID`/`messageID`/`partID`/`callID` (847 ссылок в `session/`);
- process handlers — `packages/opencode/src/index.ts`, `packages/opencode/src/nocowboy/cli/cmd/tui/worker.ts`.

Но система неполная:

1. **`raw unknown` на границах.** Tool executor, provider stream, MCP, plugin, subagent, TUI worker не проходят через один `normalizeThrown`. `NamedError.Unknown` покрывает HTTP-500, но не остальные границы.
2. **Утечка в fatal-экране.** `packages/opencode/src/nocowboy/cli/cmd/tui/component/error-component.tsx` кладёт `error.message` и **`error.stack`** в issue-URL и ведёт на `github.com/Kilo-Org/kilocode` — это и утечка (stack/пути/секреты), и легаси-адрес.
3. **Process handlers не завершают процесс.** `index.ts` и TUI worker логируют `Log.Default.error("rejection"|"exception")`, но не пишут `fatal`, не flush'ат и не делают `exit(1)`. После `uncaughtException` процесс остаётся в неопределённом состоянии.
4. **Нет правила zero-leak для TUI.** `errorFormat`/`errorMessage` отдают stack/message; часть компонентов (`error-display.tsx`, tool error parts) показывает их пользователю.
5. **Изоляция не доказана.** Падение tool/plugin/subagent не должно убивать сессию; нужен тест на границу.
6. **Нет correlation в error-envelope.** `NamedError.Unknown` не несёт `sessionID/messageID/callID`; диагностировать инцидент можно только по времени.

## Что делает

1. **Один `normalizeThrown`** (`packages/core/src/util/error.ts` или новый `packages/core/src/error/normalize.ts`):
   - принимает `unknown` (Error, NamedError, HttpError-подобный, plain object, primitive, null, symbol, bigint, circular cause);
   - возвращает `{ status, code, userMessage, cause, isServerFault }`;
   - никогда не бросает;
   - применяется на границах: HTTP `errorLayer`, tool executor, provider stream, MCP, plugin, subagent, TUI worker.
2. **Zero-leak contract.** Пользователь видит только `userMessage` (i18n/константа), `code` и correlation id. Никогда: provider body, stack, SQL, путь, env, tool output с секретом. `NamedError.Unknown` — единственный user-facing 5xx.
3. **Correlation.** В error-envelope и в `Log` добавляются `sessionID`, `messageID`, `callID`, `agent`, `tool` (из существующих id, без нового `errorId`). Для HTTP — request id; для TUI — session/call.
4. **Fatal-обработчики.** `unhandledRejection`/`uncaughtException` → `Log` уровня FATAL со structured `err` → flush (file stream) → `exit(1)`. Для TUI — сначала diagnostic-файл, затем exit.
5. **Fatal-экран.** Убрать `error.stack` из URL и upstream issue-адрес; вместо этого:
   - санитизированное сообщение;
   - локальный diagnostic-файл (`Log.file()`/`~/.local/state/...`) с путём для копирования;
   - корректная ссылка на issue-форму NoCowboy (или локальная инструкция);
   - recovery: reset/exit, без «отправить стек в чужой репозиторий».
6. **Изоляция.** Tool/plugin/subagent failure ловится на своей границе, сессия продолжает работу; тест: падающий tool не роняет turn.
7. **Тесты.** Корпус брошенных значений (string/null/undefined/symbol/bigint/plain/frozen/circular cause); санитизированный ответ на provider error; tool crash isolation; process handler (без реального exit в тесте); отсутствие stack/путей в user-facing выводе.

## Точки кода

- `packages/core/src/util/error.ts` — `NamedError`, `normalizeThrown`
- `packages/opencode/src/util/error.ts` — `errorFormat`/`errorMessage` (разделить log-format и user-format)
- `packages/opencode/src/server/routes/instance/httpapi/middleware/error.ts` — `errorLayer`
- `packages/opencode/src/index.ts` — process handlers
- `packages/opencode/src/nocowboy/cli/cmd/tui/worker.ts` — process handlers
- `packages/opencode/src/nocowboy/cli/cmd/tui/component/error-component.tsx` — fatal screen
- `packages/opencode/src/nocowboy/components/error-display.tsx` — TUI error surface
- `packages/opencode/src/tool/*`, `packages/opencode/src/provider/*`, `packages/opencode/src/mcp/*`, `packages/opencode/src/agent/*` — границы
- `packages/opencode/src/nocowboy/session/*` — correlation id

## AC

- [ ] `normalizeThrown` — единственное место инспекции `unknown` на границах; property-тест доказывает, что он не бросает.
- [ ] Provider/tool/MCP/subagent ошибка никогда не отдаёт пользователю raw message/stack/body; тест с секретом и SQL-текстом.
- [ ] Error-envelope и лог несут `sessionID/messageID/callID` (когда доступны); тест.
- [ ] `uncaughtException`/`unhandledRejection` → FATAL + flush + `exit(1)`; тест без реального exit.
- [ ] Fatal-экран: нет stack в URL, нет `Kilo-Org`; есть диагностический файл и recovery.
- [ ] Падающий tool не роняет сессию; тест на изоляцию.
- [ ] Нет `error: string` в новых логах ошибок; `err: Error`/`NamedError` — единственная форма.
- [ ] `bun run typecheck`, профильные тесты — зелёные.

**Priority:** P1

**Version при импорте:** v1.29.0
