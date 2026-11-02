# Scheduled / cron задачи — автономный запуск по расписанию

Планировщик выполняет цель (autopilot) или shell-команду в заданный момент или
по cron-расписанию — без человека. Это единственный путь, которым NoCowboy
начинает работу сам: раньше автономность требовала ручного `/autopilot` или
`/roadmap`.

## Точки входа

```
nocowboy schedule add --in 10m --goal "доведи тесты до зелёного"
nocowboy schedule add --in 10m --command "bun test"
nocowboy schedule add --cron "*/15 * * * *" --goal "..."
nocowboy schedule add --at 2026-11-02T12:00:00Z --command "bun run build"
nocowboy schedule list
nocowboy schedule status <id>
nocowboy schedule remove <id>
```

В TUI — те же действия через `/schedule`; команда обрабатывается детерминированно
(ход модели не запускается):

```
/schedule list
/schedule add --in 10m --goal <текст цели>
/schedule add --in 10m --command "<shell-команда>"
/schedule add --cron "*/15 * * * *" --goal <текст цели>
/schedule add --at 2026-11-02T12:00:00Z --command "<shell-команда>"
/schedule status <id>
/schedule remove <id>
```

`--in` принимает `30s`, `5m`, `1h30m`, `2d`, `1w`. `--at` — ISO-инстант.
Ровно один из `--in`, `--at`, `--cron`; ровно один из `--goal`, `--command`.
Невалидное выражение, отсутствующая команда и неизвестный id — честная ошибка
(`schedule: ...`, exit code 1), а не молчаливый no-op.

## Хранение

Один data-dir — один планировщик. Корень по умолчанию
`<Global.Path.data>/schedule`; переопределяется `NOCOWBOY_SCHEDULE_DIR`
(используется тестами). Структура:

```
schedule/
  tasks/<id>.json     — задача + последние 20 запусков
  locks/<hash>.lock/  — cross-process lock (Flock)
```

`ScheduleTask`:

| Поле | Смысл |
|---|---|
| `id` | `sch_<uuid>` |
| `kind` | `delay` (one-shot) или `cron` (recurring) |
| `commandKind` | `goal` (headless autopilot) или `shell` |
| `command` | текст цели или shell-команда |
| `cron` / `at` | расписание: выражение или абсолютный инстант |
| `nextRunAt` | ближайший момент, когда задача может быть захвачена |
| `status` | `active` · `completed` · `cancelled` (tombstone) |
| `lastStatus`, `lastExitCode` | результат последнего запуска |
| `runs[]` | история: `id`, `firedAt`, `finishedAt`, `status`, `exitCode`, `output`, `error` |

Файл пишется атомарно (`Filesystem.writeJson` → temp + rename), поэтому читатель
видит либо старую, либо новую версию целиком.

## Cron: что поддерживается

Пять полей — `minute hour day-of-month month day-of-week`, вычисление в **UTC**
(одинаковое поведение на любой машине; DST-ловушки исключены).

- `*`, числа, диапазоны `1-5`, шаги `*/10`, `0-30/5`, `5/10`, списки `1,15,30`;
- day-of-week: 0–6 (воскресенье = 0), `7` — алиас воскресенья;
- стандартная OR-семантика: если ограничены и день месяца, и день недели, задача
  срабатывает при совпадении любого; если один из них `*` — по другому;
- макросы `@hourly`, `@daily`, `@midnight`, `@weekly`, `@monthly`,
  `@yearly`/`@annually`;
- `0 0 30 2 *` валидно синтаксически, но никогда не сработает — `schedule add`
  отказывает с ошибкой «never matches».

Имена месяцев/дней (`MON`, `JAN`) намеренно не поддерживаются: поверхность
маленькая и проверяемая.

## Exactly-once при нескольких процессах

Два NoCowboy-процесса на одном data-dir не должны запустить одну задачу дважды,
а отменённая задача не должна «воскреснуть» в другом процессе.

1. **Захват под общим локом.** `tick` берёт `Flock.withLock` на ключ
   `scheduler:<root>` с отдельной директорией `locks/`. Flock — это atomic
   `mkdir` с токеном владельца, heartbeat и stale-recovery, а не best-effort флаг
   в памяти.
2. **Durable claim.** Внутри лока задача перечитывается с диска; если
   `nextRunAt <= now`, создаётся run-запись со статусом `running`, а `nextRunAt`
   сдвигается на следующее cron-совпадение (строго позже `now`) либо задача
   переходит в `completed` (one-shot). Запись сбрасывается на диск **до**
   освобождения лока. Второй процесс после лока видит уже сдвинутый
   `nextRunAt` и не считает задачу due.
3. **Отмена — tombstone.** `remove`/`cancel` под тем же локом пишет
   `status: "cancelled"` и обнуляет `nextRunAt`. Файл остаётся на диске, поэтому
   другой процесс (в том числе запущенный позже) видит отмену. Отмена в памяти
   процесса не существует и потеряться не может.
4. **Один tick — один claim.** Даже если `nextRunAt` уже в прошлом
   (процесс был остановлен), задача сработает один раз при следующем tick, а не
   «догонит» все пропущенные интервалы.

Гарантия — at-most-once claim + единственный запуск на claim. Если процесс
упадёт между claim и стартом команды, задача останется `completed`/сдвинутой и
не будет перезапущена автоматически: планировщик предпочитает не запускать
дважды.

## Запуск и exit code

- `goal` → `nocowboy run --autopilot <goal>` (`--max-turns N` пробрасывается).
  Это тот же headless-раннер autopilot, что и у ручного запуска.
- `shell` → команда через `Process.run` с `shell: true` и `cwd`.
- Реальный exit code сохраняется в `runs[].exitCode` и `lastExitCode`:
  `0` — успех, непустой код — ошибка, `130` — отмена; отсутствующий бинарник
  даёт `127` с текстом ошибки spawn, а не «успех».
- `schedule list` показывает `STATUS`, `LAST` и `EXIT` последнего запуска.
- В процессе, где доступен `BackgroundJob`, запуск идёт через него
  (`schedule:<id>` в общем списке фоновых задач), поэтому lifecycle
  `running/completed/error/cancelled` совпадает с делегированными задачами.
  Durable-запись задачи остаётся источником истины для exit code и exactly-once.

Планировщик тикает раз в 5 секунд (`NOCOWBOY_SCHEDULE_INTERVAL_MS`) в каждом
долгоживущем процессе NoCowboy (TUI или `nocowboy serve`); несколько процессов
безопасны благодаря локу. `NOCOWBOY_SCHEDULE_DISABLED=1` выключает цикл.
Остановленный процесс, разумеется, ничего не запускает.

## Файлы

- `packages/opencode/src/nocowboy/scheduler/cron.ts` — парсер и `nextCron` (UTC).
- `packages/opencode/src/nocowboy/scheduler/store.ts` — модель, атомарная запись, лок.
- `packages/opencode/src/nocowboy/scheduler/runner.ts` — goal/shell раннеры.
- `packages/opencode/src/nocowboy/scheduler/index.ts` — add/list/cancel/tick.
- `packages/opencode/src/nocowboy/scheduler/job-executor.ts` — BackgroundJob-адаптер.
- `packages/opencode/src/nocowboy/scheduler/loop.ts` — процессный цикл.
- `packages/opencode/src/nocowboy/scheduler/command.ts` — `/schedule` и парсер.
- `packages/opencode/src/nocowboy/cli/cmd/schedule.ts` — `nocowboy schedule`.
- `packages/opencode/test/nocowboy/scheduler/*.test.ts` — тесты, включая два
  реальных OS-процесса на одном data-dir.

## Проверка

```
cd packages/opencode
bun test test/nocowboy/scheduler
bun run typecheck
```
