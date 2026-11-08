# Harness review quality guard

> Релиз v1.26.5. Скорость не должна покупаться штампованным PASS: измеримая точность ревьюера и выборочная adversarial re-review.

## Контекст

При 20 item'ах за 2–4 часа человек физически не просматривает каждый дифф. До появления LLM `batch-review` (1.27.0) единственный per-item гейт — reviewer. Если ревьюер начнёт штамповать APPROVED, скорость станет фиктивной, а audit #2 и batch-review будут ловить дефекты поздно.

Уже есть `review_verdict` с обязательными AC/domain evidence; это надо не ослабить, а измерить.

## Что делает

1. Выборка APPROVED item'ов на прогон (каждый N-й и **все** high-risk домены: security/data/api/infra/deps) уходит на adversarial re-review другой моделью.
2. Учёт escaped defects: что audit #2 / 1.27.0 batch-review / последующий прогон нашли в уже принятом item'е.
3. Метрика точности ревьюера (precision по подтверждённым находкам, доля escaped) в отчёте прогона.
4. Падение ниже порога открывает backlog-тикет и **не** молчит.
5. APPROVED без полного evidence-цепочки (AC, domain checks, текущий tree) невозможен — это уже enforced, тест обязателен.
6. Auto-merge (см. `harness-auto-merge-on-pass.md`) не срабатывает при неполной evidence-цепочке.

## Точки кода

- `packages/opencode/src/tool/review_verdict.ts` — evidence
- `packages/opencode/src/nocowboy/roadmap/evidence-report.ts` — отчёт
- `packages/opencode/src/nocowboy/audit/*` — escaped defects, batch-review
- `packages/opencode/src/nocowboy/roadmap/metrics.ts` — precision/escaped

## AC

- [ ] APPROVED без полного AC/domain evidence невозможен; тест.
- [ ] Прогон фиксирует вердикты, выборочные re-review и escaped defects.
- [ ] Precision-метрика печатается; падение ниже порога открывает тикет.
- [ ] High-risk домены всегда попадают в выборку или во вторую модель.
- [ ] Auto-merge не срабатывает при неполной evidence-цепочке.

**Priority:** P1

**Version при импорте:** v1.26.5

## Связь

- `harness-auto-merge-on-pass.md` — гейт на автоматический merge.
- `docs/backlog/1.27.0/audit-batch-review.md` — межтикетный слой.
- `harness-item-metrics.md` — precision и escaped в сводке.
