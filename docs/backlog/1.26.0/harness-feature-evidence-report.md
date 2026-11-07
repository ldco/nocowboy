# Harness feature evidence report

> Релиз v1.26.0. Человек должен проверять фичу по доказательствам, а не читать весь diff.

## Контекст

Сейчас `docs/features/<id>.md` генерируется из `docs/roadmap.json` и содержит
описание фичи плюс строки вида «File existence: ✅ not tracked». Это заглушка,
а не доказательство: в ней нет ни команд, ни exit code, ни тестов, ни AC-evidence.

`audit-full-report` (1.25.0) и `audit-market-report` (1.27.0) — отчёты по **находкам
аудита** всего проекта, а не по конкретному roadmap-item'у. Для product-owner'а
из видео нужен per-feature отчёт: что сделано, чем проверено, что не покрыто.

## Что делает

- Генерирует `docs/features/<id>.md` из фактических артефактов прогона:
  - `id`, title, version, status, merged SHA;
  - `tree`/`head`, на которых проверялось;
  - изменённые файлы + diffstat;
  - `verify`-директивы: команда, exit code, duration, хвост вывода;
  - число тестов (pass/fail/skip) и затронутые test-файлы;
  - audit diff по изменённым путям (gate: clean/findings);
  - таблица AC → status → evidence (из review-артефакта);
  - reviewer verdict, reviewer model, author model;
  - риски, rollback, явные unchecked-зоны;
  - ссылки на spec, backlog-тикет, merge-audit.
- Детерминированность: дата из `--date` / commit date / `SOURCE_DATE_EPOCH`;
  одинаковые входы → одинаковые байты. Рядом — JSON-сайдкар.
- Рендерер переиспользует стиль `audit/release-report.ts`; второго рендерера нет.
- Файл входит в `feature.verify` как `type: file`, поэтому audit #2 падает, если
  отчёт отсутствует или пуст.
- Отчёт читается в TUI/CLI (`nocowboy roadmap show <id> --report`), но файл —
  первичный артефакт, не UI.

## Точки кода

- `scripts/generate-feature-docs.ts`, `scripts/generate-docs.ts`
- `packages/opencode/src/nocowboy/audit/release-report.ts` — общий renderer/секции
- `packages/opencode/src/nocowboy/roadmap/verify.ts` — `type: file` для отчёта
- новый `packages/opencode/src/nocowboy/roadmap/evidence-report.ts`
- `packages/opencode/src/cli/cmd/roadmap.ts` — `show --report`
- тесты: `test/nocowboy/feature-evidence-report.test.ts`, `test/nocowboy/docs-gen.test.ts`

## AC

- `docs/features/<id>.md` содержит все секции выше; плейсхолдеров «not tracked» нет.
- Для одного и того же набора артефактов отчёт байт-идентичен; JSON-сайдкар создаётся.
- `feature.verify` содержит отчёт как `type: file`; audit #2 валит item без отчёта.
- Отчёт строится из реальных артефактов (verify/review/merge), а не из `notes`.
- Рендерер переиспользован; дублирующего markdown-рендерера нет.
- `docs:check` зелёный; typecheck/тесты зелёные.

**Priority:** P1

**Version при импорте:** v1.26.0
