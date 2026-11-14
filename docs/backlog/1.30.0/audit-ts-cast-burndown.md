# Аудит: погасить 92 ts-double-cast и 17 ts-suppress в зоне session/provider/bus

> Релиз v1.30.0 (P2). Источник: инцидент 2026-11-14 — фикс импорта бэклога не мог
> закоммититься, потому что one-hop зона `session/prompt.ts` подняла всю
> накопленную audit-задолженность дерева.

## Контекст

`scripts/audit-workflow-baseline.json` никогда не содержал 199 находок из зоны
`session/`, `provider/`, `plugin/`, `bus/` — они реальные, но не были приняты.
Когда изменение касается любого из этих хабов, merge gate показывает их все.

В этой сессии 30+ сайтов уже исправлены по-настоящему (не в baseline):

- `bus/index.ts` — карта типизирована как type-erased вместо двойного каста;
- `plugin/index.ts` — `PluginInputLocal` + одна граница для `$`;
- `provider/provider.ts` — `mergeInfo`, `transcriptionAccessors`;
- `session/session.ts` — типизированное чтение cache-metadata;
- `session/llm.ts` — `rewritePrompt`;
- `session/message-v2.ts` — `convertTools`;
- тестовые стабы — `test/fixture/service-stubs.ts` и `test/fixture/typed.ts`.

## Что осталось

92 `ts-double-cast` + 17 `ts-suppress-type-checking` приняты в baseline с
expiry 2026-12-14. Каждый — либо граница AI-SDK, либо тестовый стаб.

## Что делает

1. Разобрать по файлам: для каждого — либо типизировать границу (как выше),
   либо оставить один документированный assertion-хелпер.
2. Прогнать `audit baseline --workflow --prune --reason ...` после каждой пачки.
3. Запретить новые: правило уже блокирует.

## Проверка

`nocowboy audit baseline --workflow --check` → 0 новых; entries для
`ts-double-cast` не растут.
