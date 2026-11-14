# acp/agent.ts 1993 строки: протокол отдельно от состояния

> Релиз v1.28.0 (P2). ACP-агент совмещает разбор протокола и состояние сессии.

## Контекст

`acp/agent.ts` 1993 строки. Контракт агента покрыт тестами, но файл уже за порогом и растёт.

## Что делает

1. Разделить протокол и состояние.
2. Контракт `Agent` сохраняется.
3. События подписки не меняются.

Не трогать поведение: только перенос кода. Пороги 200/80/15 не меняются.

## Точки кода

- `packages/opencode/src/acp/agent.ts`
- `packages/opencode/test/acp/agent-interface.test.ts`

## AC

- [ ] Файл ≤600 строк.
- [ ] Контракт агента зелёный.

**Priority:** P2

**Version при импорте:** v1.28.0

## Проверка

```bash
bun run --cwd packages/opencode test test/acp/agent-interface.test.ts
bun run --cwd packages/opencode typecheck
```

## Связь

Независим.
