# RENAR/SENAR-инварианты и метрики качества аудита

## Контекст

`docs/archive/competitive-renar-senar.md` разбирает RENAR/SENAR: это
методологии без тулинга. Их измеримые инварианты закрывают дыры нашего аудита:
позитивные тесты без негативных, фейковые passing-тесты, scope creep и
отсутствие метрик самого аудита. NUTAUSIK уже реализует QG-0/QG-2 и
attestation; здесь эти идеи переносятся в аудит кода.

## Что делает

- RENAR Rule 4: verify/спека без негативного кейса — находка `pos/neg`.
- RENAR Rule 5: mutation spot-check на изменённых файлах; выживший мутант =
  тест не проверяет поведение. Ручной spot-check как attestation.
- Scope creep: файлы в diff вне scope задачи — находка.
- Метрики: DER (дефекты, утекшие после PASS), ADR (подтверждённые adversarial),
  FPSR; хранение истории и тренд по прогонам.
- Отчёт содержит метрики и базу сравнения.

## Точки кода

- `scripts/verify-roadmap.ts`, `scripts/lib/roadmap-types.ts` — verify-директивы.
- `packages/opencode/src/nocowboy/roadmap/verify.ts` — проверка AC.
- `packages/opencode/script/test-runner.ts` — запуск тестов для мутаций.
- `packages/opencode/src/nocowboy/audit/metrics/` — DER/ADR/FPSR.
- `packages/opencode/src/nocowboy/audit/rules/renar.ts` — pos/neg и scope creep.
- `packages/opencode/test/nocowboy/audit/metrics/` — фикстуры.

## AC

- Verify/спека без негативного кейса даёт находку; пара pos+neg — чисто
  (Rule 4) (critical).
- Mutation spot-check: выживший мутант на изменённом файле даёт находку,
  убитый — нет (фикстура).
- Scope creep: файл в diff вне scope задачи даёт находку.
- DER, ADR, FPSR считаются из прогонов и сохраняются с трендом.
- Отчёт содержит метрики и базу сравнения.
- `bun run typecheck` и целевые тесты зелёные.

**Priority:** P2
**Version при импорте:** v1.23.0
