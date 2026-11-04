# Worktree merge: прогресс, таймаут и отмена

## Симптом

`worktree(action="finish")` показывал одну строку и замирал: ни вывода, ни ошибки,
ни таймаута. Пользователь не мог понять, работает ли git, ждёт ли ввода или упал.

## Корневая причина

`task-worktree.ts` запускал каждый git через `Bun.spawnSync` без таймаута и с
буферизованным stdout/stderr. Синхронный вызов блокировал event loop процесса,
поэтому:

- вывод git не мог дойти до UI (он появлялся только после завершения команды);
- кнопка/Esc не могли прервать операцию — сигнал отмены не обрабатывался, пока
  `spawnSync` не вернётся;
- `finish` делал `git commit` **без** `--no-verify`, то есть запускал всю цепочку
  `.husky/pre-commit` (typecheck, ratchet, i18n-тесты, ownership, генерация и
  проверка roadmap). Это минуты работы без единого байта в UI — и есть «вечное
  зависание», которое видел пользователь;
- `verify`-команды и level-A аудит тоже буферизовались (до 15 минут).

## Что изменено

### `worktree-runner.ts` (новый)

Асинхронный запуск через `Bun.spawn` с потоковым чтением stdout/stderr.

- **Таймаут на каждую команду** (по умолчанию 120 с; очистка 60 с; проверка и
  level-A аудит 10 мин). По истечении — `SIGTERM`, через 3 с `SIGKILL` всей
  группе процессов (git → hook → bun → тесты).
- **Watchdog простоя**: если 60 с нет вывода, UI получает событие `stall`.
- **Отмена**: `AbortSignal` из tool-контекста (Esc) убивает группу процессов;
  ожидание ограничено 5 секундами даже если потомок удержал pipe.
- **Стриминг без потерь**: чанки копятся и отдаются не чаще раза в 150 мс, но
  подавленные чанки не теряются — они уходят следующим дельтным событием.
- **Неинтерактивное окружение**: `GIT_TERMINAL_PROMPT=0`, `GIT_EDITOR=true`,
  `GIT_SEQUENCE_EDITOR=true`, `GIT_PAGER=cat`, `GIT_MERGE_AUTOEDIT=no`.
- **Журнал**: `<data>/logs/worktree-<id>-<hash>.log` (вне репозитория, чтобы не
  пачкать `git status`), с ограничением 5 МиБ.

### `task-worktree.ts`

- `start`, `finish`, `abort`, `status`, `trunkChanges`, `humanBacklogGuard` стали
  асинхронными и принимают `signal`, `onProgress`, таймауты.
- `finish` коммитит работу с `--no-verify`: явный `verify` — это и есть
  стримящийся шлюз, а пост-merge аудит проверяет результат. Полная hook-цепочка
  больше не запускается молча внутри слияния.
- **Восстановление после прерывания**: убитый `git rebase` отменяется
  (`rebase --abort`), прерванный merge — `merge --abort` / `reset --merge`;
  незавершённый metadata-коммит откатывается. Worktree и ветка сохраняются.
- Отмена/таймаут возвращают `cancelled` / `timedOut` и `worktreeKept`.

### `tool/worktree.ts`

- Прогресс идёт в `metadata.progress` через очередь и fork; TUI обновляется во
  время работы, а не после.
- Результат содержит `logPath`, `progress`, `cancelled`, `timedOut`,
  `worktreeKept`, `attempt`, `retryLimit`.
- Счётчик повторов: 3 попытки на `(session, id, action)`; на третьей неудаче
  результат явно говорит, что лимит исчерпан.
- Отменённый `abort` больше не рапортует «удалено».

### TUI и локализация

Отдельный рендерер `Worktree` в `routes/session/index.tsx`: заголовок, статус,
таймер, последние 8 строк вывода, баннеры конфликта/простоя/таймаута/отмены,
подсказка `Esc — отменить и сохранить worktree`, путь к журналу. Все подписи —
в каталоге i18n (ru/en).

### Настройки

В `nocowboy.json`:

```jsonc
{
  "worktree": {
    "timeout_ms": 120000,
    "cleanup_timeout_ms": 60000,
    "verify_timeout_ms": 600000,
    "stall_ms": 60000
  }
}
```

Те же значения переопределяются переменными `NOCOWBOY_WORKTREE_TIMEOUT_MS`,
`NOCOWBOY_WORKTREE_CLEANUP_TIMEOUT_MS`, `NOCOWBOY_WORKTREE_VERIFY_TIMEOUT_MS`,
`NOCOWBOY_WORKTREE_STALL_MS`. В настройках TUI (раздел «Инструменты») — таймаут
и порог простоя.

## Проверки

- `bun test test/nocowboy/worktree-runner.test.ts test/nocowboy/task-worktree.test.ts test/nocowboy/worktree-tool.test.ts`
  — стриминг до завершения процесса, таймаут с убийством группы, отмена,
  предупреждение о простое, сохранение worktree при отмене/таймауте, журнал,
  живое обновление metadata.
- `bun run typecheck`.
- `bun test test/nocowboy/i18n-coverage.test.ts test/nocowboy/settings-config-model.test.ts`.
