# Audit market report

> Релиз v1.27.0. Финальный отчёт, который не стыдно опубликовать.

## Контекст

Текущий отчёт — инженерный список. Для «лучшего на рынке» нужен отчёт, который читает человек:
executive summary, риск, домены, evidence, стоимость, unchecked-зоны, тренд.

## Что делает

- `docs/audit/<date>-project-audit.md`: executive summary, risk score, per-domain (ui/ux, design, security, legal/152-ФЗ, api, db, devops/infra, deps, perf, code-quality, **RISE по профилям** (web, CLI/TUI, MCP, library), per-StackPack (язык/фреймворк, включая PM4/Tauri/Phoenix/NoCowboy/Capacitor/Flutter/React Native/Rust GUI), **MCP hygiene**, confirmed/hypothesis/unchecked, evidence, repro, cost/latency, trend.
- JSON/SARIF-сайдкар; publishable artifact.
- Честные «unchecked» секции; никаких «clean», если домен не запускался.
- Сравнение с прошлым прогоном.

## Точки кода

- `packages/opencode/src/nocowboy/audit/report.ts`, `release-report.ts`
- docs-шаблон

## AC

- Отчёт содержит executive summary и risk score.
- Все домены и unchecked-зоны видимы; числа сходятся с прогоном.
- JSON/SARIF генерируется; отчёт воспроизводим.
- Тест на секции и на честный unchecked.

**Priority:** P1

**Version при импорте:** v1.27.0
