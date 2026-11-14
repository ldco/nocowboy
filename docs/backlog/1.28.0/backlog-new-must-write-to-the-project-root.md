# `backlog new` создаёт тикет в cwd, а не в корне проекта

> Релиз v1.28.0 (P2). Вызов из подпапки кладёт тикет внутрь пакета: файл не виден импортёру,
> инбокс выглядит пустым, а мусор остаётся в дереве пакета.

## Контекст

`packages/opencode/src/cli/cmd/backlog.ts` передаёт `root: process.cwd()`. При запуске из
`packages/opencode` (типичный случай: `bun run --cwd packages/opencode src/index.ts backlog new ...`)
тикет создаётся в `packages/opencode/docs/backlog/<release>/` — вне корневого инбокса.
Импорт читает только `docs/backlog/` корня, поэтому созданный тикет не существует для роадмапа.
Наблюдено 2026-11-15: тикет для релиза 1.28.0 создался в `packages/opencode/docs/backlog/1.28.0/`
и был найден только ручным поиском.

## Что делает

1. Разрешать корень так же, как `roadmap.ts`: git-корень (`git rev-parse --show-toplevel`),
   иначе — ближайший предок с `docs/roadmap.json`, иначе cwd.
2. Не создавать `docs/` внутри пакета: если корень найден, писать только в него.
3. Сообщать в выводе абсолютный путь созданного файла, чтобы путь был виден сразу.

## Точки кода

- `packages/opencode/src/cli/cmd/backlog.ts` — `root: process.cwd()`.
- `packages/opencode/src/cli/cmd/roadmap.ts` — `detectProjectRoot` как образец (вынести в общий модуль, не копировать).
- `packages/opencode/test/nocowboy/roadmap/backlog-new.test.ts` — тесты.

## AC

- [ ] Вызов из подпапки (`cwd = packages/opencode`) создаёт тикет в корневом `docs/backlog/<release>/`.
- [ ] В `packages/opencode/docs/` ничего не появляется.
- [ ] Вывод команды содержит путь созданного файла.
- [ ] Вне git без `docs/roadmap.json` команда по-прежнему работает от cwd.

**Priority:** P2

**Version при импорте:** v1.28.0

## Проверка

```bash
bun test test/nocowboy/roadmap/backlog-new.test.ts
bun run typecheck
```

## Связь

Тот же класс дефекта, что `route-directive-must-not-stall-the-chain`: инструмент молча работает не
там, где ожидает человек. Отдельный тикет, чтобы не смешивать с блокером конвейера.
