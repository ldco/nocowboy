# harness-review-quality-guard — reviewer precision, adversarial sampling and the evidence gate

Скорость не покупается штампованным PASS. Этот item делает качество ревью измеримым:
каждый прогон фиксирует вердикты, детерминированно выбирает APPROVED-элементы для
adversarial re-review другой моделью, учитывает escaped defects из audit #2 и печатает
precision ревьюера в отчёте прогона. Падение ниже порога открывает backlog-тикет, а
auto-merge больше не стартует при неполной evidence-цепочке.

## Что изменено

| Область | Файл | Что делает |
| --- | --- | --- |
| Журнал и правила | `packages/opencode/src/nocowboy/roadmap/review-quality.ts` | append-only JSONL на прогон, выборка (каждый N-й + все high-risk), cross-model гейт, escaped defects, precision, тикет |
| Вердикт | `packages/opencode/src/tool/review_verdict.ts` | APPROVED проверяется до записи; вердикт и решение о выборке пишутся в журнал прогона; режим `adversarial_of` для второй модели |
| Auto-merge | `packages/opencode/src/nocowboy/roadmap/task-worktree.ts` | `reviewGate` заново вычисляет обязательные domain checks по ТЕКУЩИМ путям; неполная цепочка не мержится |
| Merge proof | `packages/opencode/src/nocowboy/roadmap/merge-artifact.ts` | `changedPathsSince` (единый источник путей) и правило «APPROVED требует хотя бы один pass AC» |
| Audit #2 | `packages/opencode/src/nocowboy/roadmap/audit.ts` | escaped defects из `settled.returned` (только code failures), precision в вердикте, тикет, `run` в `AuditInput`/`AuditRun` |
| Отчёт прогона | `packages/opencode/src/nocowboy/roadmap/metrics.ts` | строка `review quality:` в human-отчёте и `review_quality` в JSON |
| Конфиг | `packages/opencode/src/config/config.ts` | `review.quality.sample_every` и `review.quality.precision_threshold` |

## Как работает выборка

- **Каждый N-й** APPROVED: `review.quality.sample_every` (по умолчанию 5);
  переопределение окружением `NOCOWBOY_REVIEW_SAMPLE_EVERY`.
- **Все high-risk домены**: `security`, `data`, `api`, `infra`, `deps`. `api`
  выводится из обязательного `architect_signoff` (public API / schema / dependency).
  High-risk попадает в выборку независимо от N.
- Решение о выборке записывается в событие вердикта (`sampled`, `sample_reasons`),
  поэтому оно воспроизводимо и не зависит от порядка чтения отчёта.
- Adversarial re-review принимается только с моделью, отличной и от первого
  ревьюера, и от автора. REJECTED обязан назвать подтверждённые находки.
- `adversarial_of` в `review_verdict` записывает результат второй модели, не трогая
  merge proof и не запуская merge: item уже принят.

## Метрики

- `precision = (reReviewed − confirmed) / reReviewed` — только по фактически
  проведённым re-review; `pending` показывается отдельно и никогда не считается pass.
- `escaped share = escaped items / accepted items` — distinct принятые элементы,
  в которых audit #2 нашёл code-дефект.
- Порог по умолчанию `0.8`, переопределение: `review.quality.precision_threshold` /
  `NOCOWBOY_REVIEW_PRECISION_THRESHOLD`.
- Ниже порога audit #2 пишет `docs/backlog/<release>/review-quality-guard-<run>.md`
  (идемпотентно: повторный аудит видит существующий тикет и не дублирует).

## AC → evidence

| AC | Доказательство | Команда / результат |
| --- | --- | --- |
| 1. APPROVED без полного AC/domain evidence невозможен | `validateReviewForApproval` вызывается в `review_verdict` ДО записи; `reviewGate` повторно проверяет domain checks. Тесты: пустой AC, all-`n/a`, self-review, отсутствующий required check | `bun test test/nocowboy/merge-artifact.test.ts test/nocowboy/auto-merge-on-pass.test.ts` — 21 + 17 pass |
| 2. Прогон фиксирует вердикты, выборочные re-review и escaped defects | `recordReviewVerdict` / `recordAdversarialReview` / `recordEscapedDefect`, JSONL `review-quality.ts`; audit-тест читает журнал после реального audit #2 | `bun test test/nocowboy/roadmap/review-quality.test.ts test/nocowboy/roadmap/review-quality-audit.test.ts` — 26 + 4 pass |
| 3. Precision печатается; ниже порога — тикет | `renderReviewQuality` в `roadmap metrics` (human + JSON) и в вердикте audit #2; `openReviewQualityTicket` пишет durable backlog-тикет | `runMetricsCli`-тест содержит `review quality: precision 100.0%`, JSON — `review_quality`; ticket-тесты проверяют файл, содержимое и идемпотентность |
| 4. High-risk всегда в выборке / во второй модели | `highRiskDomains` + `samplingDecision`; `recordAdversarialReview` отказывает той же модели и модели автора | `bun test test/nocowboy/roadmap/review-quality.test.ts` — high-risk/architect_signoff/cross-model кейсы pass |
| 5. Auto-merge не срабатывает при неполной цепочке | `reviewGate` пересчитывает `requiredDomainChecks(changedPathsSince(worktree, trunk))` и вызывает `validateDomainChecks` | `auto-merge-on-pass.test.ts`: `package.json` без `deps`/`architect_signoff` → `rejected`, ничего не смержено; полная цепочка → `merged` |

## Точные команды и результаты

Выполнено 2026-11-08 в worktree `harness-review-quality-guard`, база `56869b0096`:

```
$ bun run typecheck            # корень worktree, turbo
 Tasks:    14 successful, 14 total
Cached:    13 cached, 14 total

$ cd packages/opencode && bun test \
    test/nocowboy/roadmap/review-quality.test.ts \
    test/nocowboy/roadmap/review-quality-audit.test.ts \
    test/nocowboy/auto-merge-on-pass.test.ts \
    test/nocowboy/merge-artifact.test.ts \
    test/nocowboy/task-worktree.test.ts \
    test/nocowboy/roadmap-lifecycle.e2e.test.ts \
    test/nocowboy/roadmap/item-metrics.test.ts
 145 pass
 0 fail
 826 expect() calls
Ran 145 tests across 7 files.

$ bun scripts/quality-ratchet.ts
empty catch blocks: 0 without an explanation
as-any: 57; non-null-assertion: 402; floating-promise: 15; unawaited-async-call: 27
process-exit: 1; raw-child-process: 13; spawn-without-cleanup: 71
listener-without-removal: 101; timer-without-clear: 69
✅ quality ratchet passed

$ bun scripts/graph-audit.ts
new findings: 0
legacy findings (baseline): 880
✅ graph audit passed: no new findings
```

## Честные границы

- Guard не запускает вторую модель сам: он детерминированно требует другую модель и
  отказывает записи с той же моделью. Спавн ревьюера остаётся за conductor/reviewer
  конвейером; запись возможна только через `review_verdict`.
- Precision измеряется только по записанным re-review; непроведённые элементы
  показаны как `pending`, а не как «хорошо».
- Escaped defect фиксируется только для элемента, принятого В ЭТОМ прогоне, и только
  при code-ошибке (упавшая verify-директива / `FAIL <id>`). Пропавший merge proof —
  ошибка bookkeeping, она не понижает precision ревьюера.
