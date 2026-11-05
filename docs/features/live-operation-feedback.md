# Живой отклик операций: система всегда говорит

## Симптом

Долгие операции выглядели как зависание:

- `worktree(action="finish")` показывал строку и замирал (исправлено отдельно —
  см. `worktree-merge-progress.md`);
- кнопка коммита запускала генерацию сообщения и pre-commit хуки, но в чате не
  было ни «Коммит: индексирую…», ни вывода git, ни результата до самого конца;
- второй рендерер сессии (`session-v2`) вообще не знал про `worktree` и рисовал
  его как generic-инструмент: шестерёнка и `worktree [action=finish, ...]`;
- успешные `worktree`/`commit` скрывались при выключенном «show details», хотя
  их SHA и причина ошибки — это и есть ответ пользователю.

## Что изменено

### Один контракт прогресса для всех операций

Любая долгая операция сообщает фазы и строки вывода в `onProgress`:

- `commit-clean.ts` — `start → stage → generate → commit → output → done/error`,
  потоковый stdout/stderr git (включая строки pre-commit хуков), предупреждение
  `stall`, если вывода нет дольше `feedback.stall_ms` (30 с по умолчанию).
- `worktree-runner.ts` — уже существующий поток шагов и вывода; живой текст
  теперь аккумулируется синхронно в `onProgress`, поэтому финальный результат
  не теряет строки, если поток обновлений прерван в момент завершения.

### Коммит — это видимая операция

`/commit-clean` (и кнопка коммита) создаёт в чате tool-part `commit` со статусом
`running`, который каждые 250 мс обновляет `metadata.progress`. Пользователь
видит этапы, вывод git, таймер и финальный SHA. Ошибка хука — это `error`-part с
причиной, а не молчание. `Esc`/abort сессии передаёт `AbortSignal` в git и
убивает группу процессов хуков.

### Оба рендерера показывают одно и то же

`components/worktree-progress.tsx` — общий хук: статус, таймер, последние строки,
конфликты, подсказки. Его используют и основной маршрут сессии, и
`session-v2`. `session-v2` также читает tool-metadata из `state.structured`
(раньше он смотрел в `provider.metadata`, где прогресса нет) и получил
рендереры `Worktree` и `Commit`.

`worktree` и `commit` больше не скрываются при выключенных деталях: результат
долгой операции остаётся в транскрипте.

### Аудит роадмапа тоже говорит

`/roadmap-audit` (аварийный путь; кнопки `[Аудит]` в TUI больше нет)
выполняет `roadmap_audit(action="run")` детерминированно, без агентского turn. Раннер
`roadmap/audit.ts` читает stdout/stderr потоково и отдаёт чанки через
`onProgress`; сервер обновляет metadata tool-part раз в 500 мс, поэтому
долгий (до 30 минут) verifier виден в чате и в Activity как живой вывод, а не
как молчащий спиннер. PASS/FAIL, promoted/returned и хвост вывода приходят
одним каноническим `formatResult`, общим для tool и команды.

### Постоянный журнал Activity

Новая вкладка сайдбара (иконка ⚡) — хронологический список операций текущей
сессии: время старта, инструмент, статус (⟳ / ✓ / ✗), длительность, краткое
описание и последняя строка вывода. Данные берутся из tool-parts сессии, поэтому
журнал переживает реконнект и перезапуск TUI. Запущенные операции всегда сверху
и обновляются на месте.

### Подробность

`nocowboy.json`:

```jsonc
{
  "feedback": {
    "verbosity": "normal", // "min" | "normal" | "verbose"
    "activity_log": true
  }
}
```

- `min` — только статус и таймер;
- `normal` — ключевые шаги и последние 8 строк (по умолчанию);
- `verbose` — весь вывод;
- `activity_log: false` — скрыть вкладку Activity.

Настройка доступна в TUI: «Настройки → Инструменты → Подробность вывода».

## Проверки

```sh
bun test test/nocowboy/commit-progress.test.ts \
         test/nocowboy/activity-log.test.ts \
         test/nocowboy/commit-clean.test.ts \
         test/nocowboy/worktree-tool.test.ts \
         test/nocowboy/worktree-runner.test.ts \
         test/nocowboy/roadmap-audit-tool.test.ts \
         test/nocowboy/i18n-coverage.test.ts
bun run typecheck
```
