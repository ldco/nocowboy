# Audit merge gate: audit diff обязателен на каждом merge

Роадмап-гейт (audit #2) существовал, но сам аудит был необязательным: `audit
full` можно было никогда не запускать, и «зелёный» статус ничего не доказывал.
Эта фича делает аудит шагом слияния с фиксированным контрактом кодов выхода и
одним общим кодом для CI, pre-commit, `worktree finish` и audit #2.

## Что изменилось

| Место | Механизм |
| --- | --- |
| Единый гейт | `packages/opencode/src/nocowboy/audit/merge-gate.ts` — `runMergeGate` + `renderMergeGateReport` |
| CI | `.github/workflows/audit-merge-gate.yml`: PR → `audit diff --base`, push в trunk → diff диапазона + `audit full` |
| CI entry point | `scripts/audit-ci.ts` — переносимый раннер гейта (0 clean / 1 new / 2 incomplete) |
| pre-commit | `.husky/pre-commit` → `bun scripts/audit-ci.ts --staged`; коммит без audit-scope файлов выходит за ~0.3 с — гейт делает short-circuit до скана |
| Слияние стадии | `worktree finish` запускает гейт по файлам слияния (trunk HEAD vs ветка) ДО rebase/merge; провал откатывает метаданный коммит и сохраняет worktree |
| audit #2 | `roadmap/audit.ts` запускает `bun run scripts/audit-ci.ts --full` и не промоутит `merged → done`, если полный аудит упал |
| Diff-семантика | baseline-записи вне зоны diff-прогона — `outOfScope`, а не `fixed` |

## Контракт кодов выхода

- `0` — clean: все изменённые файлы проверены, новых подтверждённых находок нет.
- `1` — findings: есть новая подтверждённая находка; вывод содержит `file:line`,
  правило, severity, `repro` и стабильный id.
- `2` — incomplete: изменённый файл не проверен (нет правила для языка, неполный
  semantic-прогон). Частичный «clean» запрещён по построению.

Гейт сравнивает с baseline **транка**: ветка не может принять свой дефект и
пройти. Исключение — merge, вводящий baseline (в транке его ещё нет): тогда
берётся файл ветки, а audit #2 перепроверяет транк после слияния. Baseline и
заметки обновляются только явной командой с reason/owner/expiry.

## Ключевые файлы

- `packages/opencode/src/nocowboy/audit/merge-gate.ts` — гейт, выбор изменённых
  файлов, отчёт.
- `packages/opencode/src/nocowboy/audit/workflow.ts` — `failOnUncoveredChanged`,
  `uncoveredChanged`, diff-скоуп ратчета.
- `packages/opencode/src/nocowboy/audit/baseline.ts`, `ratchet.ts` — `inScope`
  и `outOfScope` в сравнении с baseline.
- `packages/opencode/src/nocowboy/roadmap/task-worktree.ts` — шаг
  `audit-gate` внутри `finish`.
- `packages/opencode/src/nocowboy/roadmap/audit.ts` — full-прогон в audit #2.
- `scripts/audit-ci.ts`, `.github/workflows/audit-merge-gate.yml`,
  `.husky/pre-commit`.
- `docs/guides/audit-merge-gate.md` — runbook.

## Проверка

```bash
# синтетическая находка блокирует
bun scripts/audit-ci.ts --root <fixture> --changed=packages/app/src/load.py   # exit 1
# её устранение пропускает
bun scripts/audit-ci.ts --root <fixture> --changed=packages/app/src/load.py   # exit 0
# непроверяемый файл — incomplete
bun scripts/audit-ci.ts --root <fixture> --changed=packages/app/src/tool.rs   # exit 2
# полный аудит самого репозитория
bun scripts/audit-ci.ts --full                                                # exit 0 на чистом транке
# коммит только с docs/data: exit 0 без скана (~0.3 с, audited = 0)
time bun scripts/audit-ci.ts --changed=README.md
```

Тесты: `test/nocowboy/audit/workflow/merge-gate.test.ts` (коды выхода, diff-скоп,
CLI-скрипт end-to-end), `test/nocowboy/task-worktree.test.ts` (гейт блокирует
`finish`; используется `scripts/audit-ci.ts`, когда он есть),
`test/nocowboy/roadmap-audit-tool.test.ts` (audit #2 включает full и не
промоутит при провале).

## Остаточные риски

- Гейт работает только для языков с правилами; остальные дают `2` в diff-режиме
  и раздел coverage в full-режиме. Это осознанно: честнее провал, чем догадка.
- pre-commit платит ~30с на коммит, затрагивающий audit-scope код.
- `worktree finish` предпочитает `scripts/audit-ci.ts`; если скрипт удалён из
  репозитория, работает in-process реализация того же модуля.
