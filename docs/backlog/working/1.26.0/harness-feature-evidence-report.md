# Harness feature evidence report

> Релиз v1.26.0. Человеку нужен отчёт по фиче, а не чтение всего diff.

## Контекст

`docs/features/<id>.md` сейчас генерируется из `roadmap.json` и содержит описание
плюс «File existence: not tracked». Это заглушка. После `harness-merge-proof`
появляется машиночитаемый proof; из него нужно сделать человеческий отчёт.

## Что делает

- Генерирует `docs/features/<id>.md` из proof-артефакта:
  summary, изменённые файлы/diffstat, verify-команды и exit code, таблица AC,
  verdict reviewer'а, риски, rollback, явные unchecked-зоны.
- Детерминированно: дата из `--date` / commit date; одинаковые входы → одинаковые
  байты. JSON-сайдкар рядом.
- Переиспользует рендерер `audit/release-report.ts`; второго рендерера нет.
- Файл входит в `feature.verify` как `type: file`, поэтому audit #2 падает, если
  отчёт отсутствует или пуст.
- Без нового UI и без отдельного движка метрик.

## Точки кода

- `scripts/generate-feature-docs.ts`, `scripts/generate-docs.ts`
- `packages/opencode/src/nocowboy/audit/release-report.ts` — общий renderer
- `packages/opencode/src/nocowboy/roadmap/verify.ts` — `type: file`
- новый `packages/opencode/src/nocowboy/roadmap/evidence-report.ts`
- тесты: `test/nocowboy/feature-evidence-report.test.ts`, `test/nocowboy/docs-gen.test.ts`

## AC

- `docs/features/<id>.md` содержит все секции выше; плейсхолдеров нет.
- Отчёт строится из proof-артефакта, а не из `notes`.
- Одинаковые входы дают байт-идентичный отчёт; JSON-сайдкар создаётся.
- `feature.verify` содержит отчёт как `type: file`; audit #2 валит item без него.
- Рендерер переиспользован; дублирующего markdown-рендерера нет.
- `docs:check`, typecheck и тесты зелёные.

**Priority:** P2

**Version при импорте:** v1.26.0
