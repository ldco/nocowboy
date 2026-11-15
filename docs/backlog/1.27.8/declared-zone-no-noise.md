# Объявленная зона тикета без мусорных путей

> Релиз v1.27.8 (P1). Без секции «Точки кода» парсер брал все inline-коды тикета: зона doc-02 = 35 «путей», включая `.md`.

## Контекст

`parseDeclaredZone` при отсутствии явного раздела делает `pathsIn(text)` по всему телу тикета (`touch-map.ts:416`). YAML frontmatter `related_files` не читается. Ложные `shared file` дробят окна и не дают пулу заполниться.

## Что делает

1. Читать зону только из явных источников: `zone:`/`files:` строки, раздел `## Точки кода`/`## Files`/`## Zone`, YAML frontmatter `related_files:`/`files:`.
2. Убрать fallback на всё тело: нечего объявлено — зона пустая.
3. `readDeclaredZone` сохраняет защиту пути: отказ на абсолютный путь и `..`.

## Точки кода

- `packages/opencode/src/nocowboy/roadmap/touch-map.ts` (`parseDeclaredZone`)
- `packages/opencode/test/nocowboy/touch-map.test.ts`

## AC

- [ ] Секция `## Точки кода` задаёт зону ровно из своих путей.
- [ ] Только frontmatter `related_files:` задаёт зону.
- [ ] Тикет без объявленной зоны → `[]`, не всё тело.
- [ ] Inline-код в прозе вне секции зону не создаёт.
- [ ] `doc-02`-подобный кейс: мусорные токены (`.md`) в зону не попадают.

**Priority:** P1

**Version при импорте:** v1.27.8

## Проверка

```bash
bun run --cwd packages/opencode test test/nocowboy/touch-map.test.ts
bun run --cwd packages/opencode typecheck
```

## Связь

ADR-029 раздел 3 (D2). Предшествует `pool-admission-fill-to-width`.
