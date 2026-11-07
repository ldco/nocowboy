# False-positive containment: правило не блокирует без clean corpus

## Контекст
В 1.23.0 ревью нашло реальные ложные срабатывания: Python-аннотации (`list[int]`, `Dict | None`), `.js`-спек на TS, generic `Tool.define<…>`, inline `permission`, Nest/`api` receiver. Одно ложное critical убивает доверие быстрее десяти пропусков.

## Что делает
- Clean corpus: собственный код + эталонные чистые проекты (FastAPI, Nest, Go, TS, Rust).
- Для каждого blocking-правила — clean-corpus test и FP budget: 0 critical на корпусе.
- Precision report по правилам: срабатывания, подтверждённые, ложные.
- Правило с FP > 0 понижается до hypothesis/coverage и не блокирует merge.
- Новые правила проходят adversarial-проверку и clean corpus до регистрации как blocking.

## Точки кода
- `packages/opencode/src/nocowboy/audit/rules/*`, `audit/capability.ts`, `audit/registry.ts`
- новый `audit/precision/` и `packages/opencode/test/nocowboy/audit/precision/`
- `packages/opencode/src/nocowboy/audit/workflow.ts`

## AC
- Каждое blocking-правило имеет clean-corpus test.
- Известный FP fixture падает на clean corpus.
- Precision report строится и печатается.
- Правило с FP > 0 не блокирует (downgrade).
- CI не пропускает blocking-правило без clean-corpus теста.

**Priority:** P0
**Version при импорте:** v1.24.0
