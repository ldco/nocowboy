# Harness audit cascade

> Релиз v1.27.0 (P1). Аудит, демоутируя пункт, не оставляет план нелегальным: зависимые уходят вниз вместе с ним, а нелегальный план не получает PASS.

## Контекст

Коммит `d5eac81025` («audit failed — return 0 to in_progress, re-open 5 done
feature(s)») вернул в `in_progress` пять фич, но зависимые от них остались
`done`. Замер по текущему плану:

```
audit-incremental-budget        done  <- audit-graph-core-rules (in_progress)
audit-language-packs            done  <- audit-graph-core-rules (in_progress)
audit-boundary-validation       done  <- audit-graph-core-rules (in_progress)
audit-semantic-subsystems       done  <- audit-graph-core-rules (in_progress)
audit-workflow                  done  <- audit-graph-core-rules (in_progress)
audit-contract-drift            done  <- audit-graph-core-rules (in_progress)
```

Шесть нарушений последовательности. В соседнем проекте — десять, и там их ловит
свой `tests/architecture/roadmap-sequencing.test.ts`; в харнессе такой проверки
**нет вообще**, поэтому `verify --all` прошёл `322/322` по нелегальному плану.

Второй дефект рядом: причина провала пишется в `notes` сырым хвостом вывода
верификатора (`FAIL <ids>` + `tail(stdout, 20)`, `audit.ts`), а `notes` получает
первые 300 символов. В хвосте — `📌 <фича>` и `✅ …` строки **других** фич.
Замер: 10 фич с таким мусором, у одной 4.4 КБ; каждый ночной прогон добавляет
ещё кусок, полезная причина тонет.

## Что делает

1. **Каскад демоушена.** `reopenFeaturesUnlocked`: после явного списка —
   транзитивно перевести зависимых в `done/merged/in_review` в `in_progress`,
   заметка `AUDIT CASCADE: dependency <id> re-opened`; вернуть `cascaded: string[]`.
   Именно `in_progress`, а не `blocked`: доказательство зависимого обесценено,
   ему нужен повторный прогон, а не ожидание.
2. **Sequencing-гейт в харнессе.** `findSequencingViolations(features)` —
   пара `(dependent, dependency)`, где dependent в `in_review/merged/done`, а
   dependency не `done`. Аудит после settle: нарушения ≠ [] → FAIL с причиной и
   именами пар. Нелегальный план больше не может получить PASS.
3. **Notes не копятся.** Причина провала уходит в `review.audit.error`; в `notes`
   — одна строка `Audit #2 FAILED — <ids>`, которая **перезаписывает**
   предыдущую audit-строку, а не добавляется к ней.

## Точки кода

- `packages/opencode/src/nocowboy/roadmap/archive.ts` — `reopenFeaturesUnlocked`, `settleReviews`
- `packages/opencode/src/nocowboy/roadmap/audit.ts` — построение `reason`, инвариант промоушена, вызов гейта
- `packages/opencode/src/nocowboy/roadmap/sequencing.ts` — новый модуль с `findSequencingViolations`
- `packages/opencode/test/nocowboy/archive.test.ts`, новый `roadmap-sequencing.test.ts`

## AC

- [ ] После аудита с демоушеном `findSequencingViolations(merged.features)` возвращает `[]`.
- [ ] Негативная фикстура: нелегальный план (dependent done, dependency in_progress) → аудит FAIL, в причине пара `dependent <- dependency`.
- [ ] Фича с пустым `verify[]` не промоутится и видна в `skipped` (не регрессировать `703b6186`).
- [ ] Повторный FAIL не увеличивает `notes`: audit-строка заменяется, полный вывод остаётся в `review.audit.error`.

**Priority:** P1

**Version при импорте:** v1.27.0

## Связь

`harness-stale-lock-recovery` (аудит больше не висит), ADR `docs/adr/2026-11-09-audit-demotion-cascade.md`.
