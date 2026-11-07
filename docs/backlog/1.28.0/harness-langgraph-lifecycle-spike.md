# Harness LangGraph lifecycle spike

> Релиз v1.28.0. Первым делом: смоделировать lifecycle роадмапа как граф LangGraph, проверить потерю состояний и точки checkpoint. Результат — заметка, не интеграция.

## Контекст

LangGraph (MIT, OSS) — durable runtime для агентных workflow: граф состояний,
checkpointing, interrupts, retries, persistence. Наш lifecycle уже является
state machine:

```text
planned → in_progress → in_review → merged → done
                ↑                      │
                └──── remediation ←────┘  (audit fail)
```

Но он размазан по `roadmap/status.ts`, `archive.ts`, `audit.ts` и
`task-worktree.ts`. Нужно проверить: теряем ли мы состояния при падении между
переходами, где checkpoint реально полезен и какие наши состояния вообще не
сериализуются в граф (worktree path, git refs, PID, файлы).

Это spike: production-код и `package.json` не меняются.

## Что делает

1. Изолированный стенд в `/tmp/nocowboy/langgraph-spike`, Python 3.12 через `uv`,
   `uv add langgraph`. В репозиторий зависимости не добавляются.
2. Модель:
   - статусы из `packages/opencode/src/nocowboy/roadmap/status.ts`;
   - переходы и guard'ы из `archive.ts`, `audit.ts`, `task-worktree.ts`;
   - события: `start`, `review`, `approve`, `merge`, `audit_pass`, `audit_fail`,
     `block`.
3. Guard'ы — реальные, не выдуманные:
   - `merge` требует `review.verdict == APPROVED`, `verify.ok`, совпадения дерева;
   - `done` требует `audit.ok`;
   - `audit_fail` возвращает в `in_progress` и увеличивает `attempts`;
   - self-review запрещён.
4. Проверки:
   - crash/resume: для каждого ребра — падение внутри узла, рестарт с тем же
     `thread_id`, сравнение state; `InMemorySaver` для быстрых прогонов,
     `SqliteSaver` для рестарта процесса;
   - реальные фикстуры: 10–20 фич из `docs/roadmap-finished.json`, прогон до их
     финального статуса;
   - 1000 случайных последовательностей событий с проверкой инвариантов
     (нет merge без review, нет done без audit, attempts не теряется).
5. Выход — `docs/analysis/langgraph-lifecycle-spike.md`:
   - гипотеза, модель, Mermaid-граф;
   - метод и матрица crash/resume;
   - таблица state-loss и duplicate effects;
   - какие поля несериализуемы (worktree/git/PID/файлы);
   - где checkpoint был бы полезен (перед merge, после rebase, после verify,
     после audit);
   - вердикт: borrow concept / adopt runtime / reject;
   - стоимость: время, LOC спайка, зависимости.
6. Код спайка остаётся в `/tmp`, в репозиторий попадает только заметка.

## Точки кода

- `packages/opencode/src/nocowboy/roadmap/status.ts` — статусы
- `packages/opencode/src/nocowboy/roadmap/archive.ts` — переходы `merged`/`done`
- `packages/opencode/src/nocowboy/roadmap/audit.ts` — audit #2 и remediation
- `packages/opencode/src/nocowboy/roadmap/task-worktree.ts` — worktree/merge state
- `docs/roadmap-finished.json` — фикстуры
- `docs/analysis/langgraph-lifecycle-spike.md` — единственный артефакт в репо

## AC

- Заметка создана по пути `docs/analysis/langgraph-lifecycle-spike.md`.
- В заметке есть Mermaid-граф и явная таблица статусов/событий/guard'ов.
- Прогнаны 10–20 реальных фич из `roadmap-finished.json`; результат совпадает
  с их финальными статусами или расхождение объяснено.
- Crash/resume покрывает каждое ребро; есть таблица state-loss и duplicate effects.
- Случайные последовательности не нарушают инварианты; найденные нарушения
  перечислены.
- Есть явный вердикт: borrow concept / adopt runtime / reject, с причиной.
- Нет изменений в production-коде, `package.json`, `docs/roadmap.json`.
- Проверка: файл существует; grep на `## Вердикт`, `mermaid` и `state-loss`.
  Verify-директивы добавляются при импорте в roadmap, не в бэклоге.

## Порядок

Первым item'ом в 1.28.0: результат спайка решает, инвестировать ли в
checkpoint/transition log до остальных работ релиза.

**Priority:** P1

**Version при импорте:** v1.28.0
