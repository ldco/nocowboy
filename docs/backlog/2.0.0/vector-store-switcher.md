# Vector store switcher UI

## Контекст
Нужно переключать backend индексинга без рестарта. Prior attempt (dump 2026-10-06)
был реализован и затем **откачен как небезопасный**: нужна live-верификация и
безопасный дизайн удаления старого индекса.

## Что делает
- Цепочка config→reindex без рестарта (`KiloIndexing.reload`/`onConfigUpdated` +
  чистый детектор indexing-config-key + подписка на `global.config.updated`);
  корректность наблюдаема только на запущенном индексаторе.
- **Безопасная очистка старого индекса**: `KiloIndexing.init()` резолвится на
  `track()` до реальной сборки, а кэш держит один manager на ключ
  `${directory}\0${root}` — поэтому наивный `clearIndexData` после reload попадёт
  в **новый** manager (нарушает инвариант спеки №2 «старый индекс не удаляется до
  успешного построения нового»). Корректный дизайн требует захваченного дескриптора
  **старого** стора (backend+identity) и удаления по нему, затем live end-to-end
  проверки. Риск потери данных при неверной проводке.

## Точки кода
- Spec: `.nocowboy/specs/vector-store-switcher.md`.
- Config→reindex chain, безопасная очистка старого backend после rebuild,
  rollback-тест.

## AC
- Переключение backend индексинга применяется без рестарта (config→reindex chain) —
  `bun test test/nocowboy/indexing-vector-store.test.ts` (critical).
- Старый индекс безопасно очищается только после успешной пересборки; rollback не
  теряет новый индекс — `bun test test/nocowboy` (vector store rollback) (critical).

## Блокер
Требуется live-верификация + архитектурное изменение безопасного удаления старого
индекса (prior attempt откачен как небезопасный). Spec:
`.nocowboy/specs/vector-store-switcher.md`.

**Priority:** P3
**Version при импорте:** v0.11.0
