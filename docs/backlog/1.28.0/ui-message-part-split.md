# ui/message-part.tsx 2373 строки: части сообщения по типам

> Релиз v1.28.0 (P2). Компонент сообщения рендерит все типы частей одним файлом.

## Контекст

`packages/ui/src/components/message-part.tsx` 2373 строки. Рендер текста, инструментов и диффов в одном компоненте; истории (`*.stories.tsx`) зависят от него.

## Что делает

1. Вынести рендер по типам частей в подкомпоненты.
2. Экспорт `MessagePart` сохраняется.
3. Истории не ломаются.

Не трогать поведение: только перенос кода. Пороги 200/80/15 не меняются.

## Точки кода

- `packages/ui/src/components/message-part.tsx`
- `packages/ui/src/components/message-file.test.ts`

## AC

- [ ] `bun run --cwd packages/ui typecheck` — 0.
- [ ] Файл ≤600 строк, подкомпоненты ≤200.

**Priority:** P2

**Version при импорте:** v1.28.0

## Проверка

```bash
bun run --cwd packages/ui typecheck
bun run --cwd packages/ui test src/components/message-file.test.ts
```

## Связь

Независим.
