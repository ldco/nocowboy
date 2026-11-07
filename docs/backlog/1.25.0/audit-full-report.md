# Audit full report

## Контекст

Сейчас есть только release-отчёт `docs/releases/<version>-audit.md`. Для кнопки нужен общий отчёт
`docs/audit/<date>-audit.md` в любое время, а не только на релизе.

## Что делает

- `audit full --report [--out docs/audit/<date>-audit.md]` пишет полный отчёт:
  summary, findings по языкам/правилам/доменам, confirmed/hypothesis/unchecked, baseline/shrink,
  precision, adversarial, unchecked domains, cost/latency, repro.
- Детерминированный (дата из `--date`/версии, без часов); JSON/SARIF-сайдкар.
- Один и тот же рендерер с release-отчётом, без дублирования.

## Точки кода

- `packages/opencode/src/nocowboy/audit/release-report.ts` / `report.ts`
- `packages/opencode/src/cli/cmd/audit.ts`
- `docs/features/`

## AC

- Одна команда создаёт `docs/audit/<date>-audit.md`; секции на месте.
- Повторный прогон с тем же входом даёт те же байты.
- JSON/SARIF сайдкар генерируется.
- Тест на секции и на отсутствие clock-зависимости.

**Priority:** P1

**Version при импорте:** v1.25.0
