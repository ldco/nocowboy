# Раздутые тест-сьюты: transform 4202, prompt 3976, config 2909

> Релиз v1.28.0 (P2). Три тест-файла больше любого модуля, который проверяют.

## Контекст

`test/provider/transform.test.ts` 4202, `test/session/prompt.test.ts` 3976, `test/config/config.test.ts` 2909. Тесты под порогом 200 не режутся, но такие файлы правятся вслепую и падают пачкой.

## Что делает

1. Разделить каждый сьют по темам на файлы ≤200, общие фикстуры — в отдельный модуль.
2. Ни один тест не удаляется и не ослабляется.
3. Раннер остаётся изолированным (`bun run test`).

Не трогать поведение: только перенос кода. Пороги 200/80/15 не меняются.

## Точки кода

- `packages/opencode/test/provider/transform.test.ts`
- `packages/opencode/test/session/prompt.test.ts`
- `packages/opencode/test/config/config.test.ts`

## AC

- [ ] Число тестов не уменьшилось.
- [ ] Каждый новый файл ≤200 строк.
- [ ] Все три сьюта зелёные.

**Priority:** P2

**Version при импорте:** v1.28.0

## Проверка

```bash
bun run --cwd packages/opencode test test/session/prompt.test.ts
bun run --cwd packages/opencode test test/provider/transform.test.ts
bun run --cwd packages/opencode test test/config/config.test.ts
```

## Связь

Независим; выполняется последним, чтобы не мешать рефакторингу раннера.
