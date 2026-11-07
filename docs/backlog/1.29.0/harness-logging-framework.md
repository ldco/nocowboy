# Harness logging framework

> Релиз v1.29.0. Апгрейд существующего `@nocowboy/core/util/log`: structured record, event registry, Effect-контекст, централизованный redaction, FATAL, TUI-логгер, один read model. **Не добавлять второй логгер (pino/другой).**

## Контекст

Логирование уже есть и работает:

- `@nocowboy/core/util/log` (`packages/core/src/util/log.ts`) — levels DEBUG/INFO/WARN/ERROR, rotating file **50 MB × 10** + 10 датированных файлов, stderr fallback;
- **132** `Log.create({ service })` и **937** `log.*` вызовов;
- Effect-мост (`packages/core/src/effect/logger.ts`) — `Effect.annotateLogs`/`withLogSpan` → `Log`;
- `NamedError` и `errorLayer` — см. H-ERR-01;
- `activity-log.ts` — tool activity для Activity tab.

Чего нет:

1. **Structured record.** `build()` печатает text `key=value`; нет `ts/level/service/event/sessionID/messageID/callID/agent/tool/duration/err`. `JSON.stringify` объекта без try/catch — циклический объект **бросает исключение из лога**.
2. **Event registry.** Нет стабильных имён событий (`tool.call`, `tool.fail`, `provider.stream.fail`, `mcp.connect`, `permission.denied`, `agent.spawn`), поэтому нет log-based алертинга.
3. **Контекст не привязан автоматически.** 132 module-level service logger'а не знают `sessionID/messageID/callID`; аннотации Effect используются точечно. `tag()` мутирует общий кэш `Log.create({service})` — per-request тег утечёт в соседние сессии.
4. **Нет redaction.** Provider payloads, tool I/O, env, `Authorization`, `.env`-значения, содержимое файлов могут попасть в файл лога. Отдельный scrub есть только в session-export.
5. **Нет FATAL** и корректного завершения: process handlers пишут `error` без flush/exit (см. H-ERR-01).
6. **Клиент/TUI-лога нет.** **240** `console.*` в `packages/opencode/src` + `packages/core/src` + `packages/nutausik`; из них 135 — CLI (человеческий вывод, оставить), **32 — `nocowboy`**, **4 — `server`**, **1 — `session`** (заменить на `Log`), остальные — прочие подпакеты.
7. **Нет access log** встроенного HTTP-сервера.
8. **Нет одного read model.** TUI, диагностика и `/logs`-подобные поверхности читают файл каждая по-своему.
9. **`packages/nocowboy-telemetry`** — no-op фасад (**48 call sites, 55 файлов**), чистый compatibility-слой; удаляется в H-LEGACY-01.

## Что делает

1. **Structured record** в `Log`:
   ```json
   {
     "ts": "2026-11-07T20:00:00.000Z",
     "level": "info",
     "service": "tool",
     "event": "tool.call",
     "sessionID": "…",
     "messageID": "…",
     "callID": "…",
     "agent": "worker",
     "tool": "bash",
     "duration": 12,
     "err": { "name": "NamedError", "message": "…", "stack": "…" }
   }
   ```
   Rotating sink остаётся; text-формат удаляется, без dual-format.
2. **Event registry** — закрытый список в `packages/core/src/util/log-events.ts`; `event` обязателен для runtime-логов, `msg` свободный.
3. **Контекст — только Effect.** `Effect.annotateLogs({ sessionID, messageID, callID, agent, tool })` вокруг turn/tool/subagent; мост уже переносит аннотации в `Log`. `tag()` не использовать для per-request контекста; заменить на immutable `with()`/`clone()`.
4. **Redaction** — центральный walker в `Log` перед записью в файл: ключи (`email`, `token`, `secret`, `password`, `authorization`, `cookie`, `apiKey`, `credential`), header-shape, query/fragment, значения (Bearer, long hex/base64, URL userinfo), тела provider/tool с ограничением глубины/размера и cycle-safety. Отдельные правила для `.env`/`file content`.
5. **FATAL + flush** — уровень FATAL; `unhandledRejection`/`uncaughtException` → FATAL → flush → `exit(1)` (совместно с H-ERR-01).
6. **TUI-логгер** — `Log` с TUI-sink и фильтром уровня (`--log-level`, `--print-logs`); заменить 32+4+1 runtime `console.*`. CLI-вывод (135) остаётся console, но отделён от логов.
7. **Access log** для встроенного HTTP-сервера (метод, путь, статус, ms, request id; без IP/UA/query) — если сервер слушает не только loopback; иначе явно задокументировать отказ.
8. **Один `readLogs`** (`packages/core/src/util/log-read.ts`) поверх ротируемого файла: TUI-просмотрщик, диагностика и поддержка используют его, без вторых парсеров.
9. **Тесты/гейты:** structured shape; event registry; context propagation; redaction (секрет не попадает в файл); cycle-safe; FATAL/flush; нет runtime `console.*`; нет `error: string`; нет `tag()` для request context; `readLogs` один.

## Точки кода

- `packages/core/src/util/log.ts` — logger, sink, record, redaction hook
- `packages/core/src/effect/logger.ts` — Effect → Log, аннотации/спаны
- `packages/core/src/util/log-events.ts` — новый registry
- `packages/core/src/util/log-read.ts` — новый `readLogs`
- `packages/opencode/src/index.ts`, `packages/opencode/src/nocowboy/cli/cmd/tui/worker.ts` — FATAL/flush
- `packages/opencode/src/nocowboy/**` — замена runtime console
- `packages/opencode/src/server/**` — access log
- `packages/opencode/src/nocowboy/components/activity-log.ts` — tool activity (не app log; не смешивать)
- `packages/nocowboy-telemetry/*` — удаление no-op фасада (H-LEGACY-01)

## AC

- [ ] Каждая runtime-строка — structured record с `ts/level/service/event` + контекстом, когда он есть; text-формат удалён.
- [ ] `event` обязателен и входит в закрытый registry; неизвестное событие — fail.
- [ ] Внутри turn/tool лог автоматически несёт `sessionID/messageID/callID/agent/tool` через Effect-аннотации; тест.
- [ ] `tag()` не используется для per-request контекста; immutable `with()`/`clone()`; тест на отсутствие протечки между сессиями.
- [ ] Central redaction: секрет/email/Bearer/header/URL-userinfo не попадают в файл; cycle-safe; тест.
- [ ] FATAL + flush + `exit(1)` на uncaught; тест без реального exit.
- [ ] 0 runtime `console.*` в `nocowboy`/`server`/`session`; 135 CLI-выводов остаются и явно отделены.
- [ ] Один `readLogs`; TUI-просмотрщик и диагностика используют его.
- [ ] `error: string` в логах отсутствует; `err` — единственная форма.
- [ ] `bun run typecheck`, профильные тесты — зелёные.

**Priority:** P1

**Version при импорте:** v1.29.0
