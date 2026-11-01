# Dev mode — сбор статистики исходов tool-call, UI-панель и JSON-файл

Флаг режима разработчика (`NOCOWBOY_DEV_MODE`), при включении которого харнесс
собирает статистику исходов tool-call и показывает её в UI + пишет в JSON.

Зачем: измерить, где именно китайские модели (DeepSeek/Kimi/Qwen/GLM) ломаются
на tool-calling — фундамент для фичи надёжности. Не гадать, а видеть карту.

## Что делает
- Флаг `NOCOWBOY_DEV_MODE` в `RuntimeFlags` (по образцу `NOCOWBOY_EXPERIMENTAL`).
- Тег исхода каждого хода: `clean` / `loose` / `no-call` / `malformed` — расширить `LLM_COMPLETION` / `TOOL_USED` в `@nocowboy/telemetry`.
- Запись в файл: JSONL append на событие + атомарный агрегированный `stats.json`.
- UI-панель `/stats-dev` (по образцу `score-widget.tsx`): счётчик ходов, доля успешных tool-call по семье моделей, последние ошибки парсинга.

## Точки кода
- `packages/opencode/src/effect/runtime-flags.ts` — флаг.
- `packages/nocowboy-telemetry/src/events.ts` — события исходов.
- `packages/opencode/src/nocowboy/session-metrics.ts` — накопление.
- `packages/opencode/src/storage/json-migration.ts` — паттерн записи JSON.
- `packages/opencode/src/cli/cmd/tui/.../score-widget.tsx` — образец виджета.

## Решения (зафиксированы)
- Файл: JSONL (поток событий) + `stats.json` (агрегат для просмотра), не один цельный JSON.
- Путь по умолчанию: глобально `~/.local/share/nocowboy/dev/`, в проект — опционально через конфиг.
- UI: отдельная команда `/stats-dev`, не постоянный виджет.

## AC
- Включение флага начинает сбор; выключение останавливает, файлы остаются.
- `/stats-dev` показывает долю успешных tool-call по семье моделей.
- Запись атомарная: обрыв процесса не бьёт уже записанные события.