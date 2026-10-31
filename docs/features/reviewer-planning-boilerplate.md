# Reviewer no longer receives planner boilerplate

> Фича v1.0.8-alpha. Документация/пайплайн: [docs/README.md](../README.md).

## Проблема

В review-режиме агент `reviewer` получал в промпт планировочный boilerplate —
`<system-reminder>` с заголовком `## Plan File` и инструкциями «пиши план,
вызови `plan_exit`». Ревьюер не планирует: он верифицирует результат работы
worker. Boilerplate путал модель и подталкивал её к неправильным действиям.

Причина — две ошибки в классификации агента:

1. **`planning()` включала reviewer.** В
   `packages/opencode/src/nocowboy/session/prompt.ts` предикат
   `planning()` возвращал `true` для трёх агентов — `architect`, `planner`
   **и `reviewer`**. Из-за этого `insertPlanReminders()` вставлял plan-file /
   `plan_exit` boilerplate в промпт любого из них.
2. **reviewer имел планировочные permissions.** В
   `packages/opencode/src/nocowboy/agent/index.ts` у reviewer стояли
   `plan_enter: "allow"` и `plan_exit: "allow"` — инструменты, которые нужны
   только стадии планирования, а не верификации.

## Решение

Разведены два набора, которые раньше смешивались:

- `modes = ["architect", "planner", "reviewer"]` — **read-only** агенты для
  merge permissions (`guardPermissions` / `hardPermissions`). Reviewer
  остаётся в этом наборе.
- `planning()` — **plan-like** агенты, которым вставляется plan-file
  boilerplate. Reviewer из этого набора **исключён**.

Плюс у reviewer убраны `plan_enter` и `plan_exit` из permissions.

## Продолжение: план принадлежит только planner (2026-10-31)

Тот же класс ошибки повторился на `architect`: он получал plan-file
boilerplate на каждый ход, видел инструмент `plan_exit` и на простой
архитектурный вопрос тратил токены на «использовать план или нет».
Поэтому контракт сужен до одного агента и закреплён в одном месте:

- `packages/opencode/src/nocowboy/agent/roles.ts` — единственный предикат
  `isPlanningAgent()`; `planning()` и выдача инструментов читают его, а не
  дублируют список агентов.
- `packages/opencode/src/nocowboy/session/prompt.ts` — `planning()` возвращает
  `true` только для `planner`.
- `packages/opencode/src/tool/registry.ts` — `plan_exit` вообще не попадает в
  список инструментов никому, кроме `planner`.
- `packages/opencode/src/nocowboy/agent/index.ts` — у architect убраны
  `plan_enter` и право писать `.nocowboy/plans/*.md`; его артефакты — `docs/`.
- `packages/opencode/src/agent/prompt/architect.{txt,ru.txt}` — два режима:
  ответ по умолчанию, полная церемония дизайна только по запросу, и явное
  «plan-контракта в этой роли нет».

## Ключевые файлы

- `packages/opencode/src/nocowboy/session/prompt.ts` — `planning()` больше не
  включает reviewer.
- `packages/opencode/src/nocowboy/agent/index.ts` — reviewer без
  `plan_enter`/`plan_exit`.
- `packages/opencode/test/nocowboy/plan-exit-detection.test.ts` —
  regression-тесты «reviewer is NOT a planning agent» и «architect is NOT a
  planning agent».
- `packages/opencode/test/nocowboy/plan-tool-exposure.test.ts` —
  `plan_exit` выдан только `planner`.

## Верификация

- `bun run typecheck` — чисто.
- `bun test test/nocowboy/plan-exit-detection.test.ts` — тесты подтверждают,
  что для `agent: { name: "reviewer" }` и `agent: { name: "architect" }` в
  промпт **не** попадают строки `Plan File`, `plan_exit`, `main plan file`.
- `bun test test/nocowboy/plan-tool-exposure.test.ts` — `plan_exit` есть у
  `planner` и отсутствует у `architect`, `worker`, `reviewer`, `auto`.
- `bun run scripts/verify-roadmap.ts` — grep-директивы проверяют, что
  `planning()` делегирует в `isPlanningAgent()`, а `plan_exit` фильтруется по
  тому же предикату.
