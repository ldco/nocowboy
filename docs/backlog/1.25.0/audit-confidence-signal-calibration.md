# Audit confidence signal calibration

## Контекст

В 1.24.0 1149 hypothesis против 278 confirmed; после фикса self-import false positive confirmed станет ещё меньше.
Аудит есть, но большая часть находок не блокирует; нужно понять, какие правила достойны blocking-статуса.

## Что делает

- Откалибровать hypothesis-правила: какие можно поднять до blocking на основании clean-corpus, evidence и adversarial-проверки.
- Опубликовать долю confirmed и цель на релиз в release-отчёте.

## Точки кода

- `packages/opencode/src/nocowboy/audit/confidence.ts`
- `packages/opencode/src/nocowboy/audit/precision/*`
- `packages/opencode/src/nocowboy/audit/verify/*`
- `packages/opencode/src/nocowboy/audit/release-report.ts`

## AC

- Ни одно правило с FP > 0 не поднято до blocking.
- У каждого поднятого правила есть clean-corpus тест и evidence.
- Отчёт печатает долю confirmed и цель; числа сходятся с прогоном.
- Есть тест на калибровку (правило без clean-corpus не поднимается).

**Priority:** P1

**Version при импорте:** v1.25.0
