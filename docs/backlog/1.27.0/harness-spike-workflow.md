# Harness spike workflow

> Релиз v1.27.0. Любознательность — это легальный способ попробовать и не мержить.

## Контекст

Сейчас любой эксперимент либо становится фичей, либо умирает в чате. Worktree и
`/sandbox` есть, но нет timebox-процесса «попробовали — записали — решили».
Это самый слабый из пяти навыков видео: curiosity не поддержан ни промптом, ни
инструментом.

При этом нельзя давать эксперименту трогать `docs/roadmap.json`: backlog —
человеческий вход, импорт — только человек.

## Что делает

- `nocowboy spike <title>` (или `/spike`):
  - создаёт sandbox-ветку/worktree из текущего HEAD, без roadmap-item;
  - timebox (например 60/120 минут) и бюджет токенов/стоимости;
  - worker работает в sandbox, без merge и без audit #2;
  - результат — `docs/analysis/<date>-<slug>.md`: гипотеза, что проверили,
    результат, стоимость, стоит ли делать фичу;
  - создаёт backlog-тикет в `docs/backlog/<release>/` (не импортирует);
  - cleanup: удалить sandbox-ветку/worktree или оставить по явному запросу.
- Отклонённый spike не удаляется: note остаётся, чтобы не повторять.
- Никаких изменений в `docs/roadmap.json`, `working/`, `finished/`.
- Модель/агент могут быть другими (эксперимент с новыми моделями — часть curiosity).
- Метрики: время, стоимость, результат; попадают в `harness-proof-cost-metrics`.

## Точки кода

- `packages/opencode/src/nocowboy/tool/worktree.ts` — sandbox-режим
- `packages/opencode/src/nocowboy/sandbox-diff.ts`
- новый `packages/opencode/src/cli/cmd/spike.ts`
- `.nocowboy/command/spike.md`
- `docs/analysis/` — артефакт
- тесты: `test/nocowboy/spike.test.ts`

## AC

- Одна команда создаёт spike и не трогает roadmap/backlog working.
- Результат — note + backlog-тикет; импорт не выполняется.
- Timebox/бюджет/cancel/cleanup работают; прерванный spike не оставляет битых файлов.
- Merge и audit #2 для spike не запускаются.
- Метрики времени/стоимости записаны.
- Тест: roadmap.json байт-идентичен после spike; `working/` пуст.
- Typecheck/тесты зелёные.

**Priority:** P2

**Version при импорте:** v1.27.0
