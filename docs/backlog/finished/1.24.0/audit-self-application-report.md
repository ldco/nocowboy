# Self-application: аудит на самом NoCowboy как release-артефакт

## Контекст
Baseline большой, precision не публикуется. Нет доказательства, что аудит полезен на себе, а не только на фикстурах.

## Что делает
- `audit full` на релизе; отчёт: находки по языкам/правилам, confirmed/hypothesis, shrink baseline, FP, найденные adversarial.
- Release artifact `docs/releases/<version>-audit.md`.
- Цель сокращения baseline и реальные исправленные дефекты (не только «приняли в baseline»).
- Публичный отчёт как часть релиза.

## Точки кода
- `audit/workflow.ts`, `scripts/audit-*.ts`, `docs/releases/`
- CI release job

## AC
- Отчёт генерируется и входит в релиз.
- Baseline сокращён на целевой процент.
- Минимум N реальных дефектов исправлено (не baseline).
- Отчёт воспроизводим одной командой.

**Priority:** P1
**Version при импорте:** v1.24.0

## Зависимости
`audit-ci-merge-gate`.
