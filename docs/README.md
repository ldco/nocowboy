# NoCowboy Documentation

## Принципы

- [PRINCIPLES.md](PRINCIPLES.md) — канон харнесс-принципов: каждый принцип либо ENFORCED (гейт + код-якорь), либо честно помечен ADVISORY с названной дырой.

## Система

```
BACKLOG  →  ROADMAP  →  CHANGELOG
 идеи        план        свершившееся
```

`docs/roadmap.json` — активный план, из которого генерируются `ROADMAP.md` и
`CHANGELOG.md` (`bun run docs:gen`). Завершённые пункты уезжают в
`docs/roadmap-finished.json`; все читатели объединяют оба файла. `docs/backlog/`
— наоборот: человеческий вход, который не генерируется и не перезаписывается.

| Документ | Что | Кто пишет |
|---|---|---|
| [backlog/](backlog/) | Идеи до плана. Один `.md` на идею; `working/` и `finished/` — архивы. | человек |
| [roadmap.json](roadmap.json) | Активный план: planned / in_progress / in_review / merged / blocked. | план |
| [roadmap-finished.json](roadmap-finished.json) | Терминальные пункты (done / abandoned). | архив |
| [ROADMAP.md](ROADMAP.md) | План (только не-`done`). DONE требует verify-директив. | генератор из roadmap.json |
| [CHANGELOG.md](CHANGELOG.md) | Релизы. Свершившиеся факты. | генератор из обоих файлов |
| [features/](features/) | Одна страница на каждую реализованную фичу. | feature-доки |

## Guides

- [autopilot.md](guides/autopilot.md) — автопилот и roadmap-прогон: как пользоваться.
- [publish.md](guides/publish.md) — сборка и npm-публикация.
- [mobile-1.7.0.md](guides/mobile-1.7.0.md) — как пользоваться клиентом с телефона: доступ, PWA, голос, push, WoL.

## Проектирование и решения

- [adr/](adr/) — архитектурные решения (external patterns, upstream sync, release audit, NUTAUSIK, durable workflows, autopilot continuation, audit scoping и single-flight, confinement командных инструментов и build-id MCP-демона).
- [plans/](plans/) — планы в работе.
- [analysis/](analysis/) — аудиты и разборы (fork management, token-cost, harness comparison, indexing).

## Reference

- [engine-manifest.md](reference/engine-manifest.md) — provenance движка (fork point, upstream, backports).
- [kilocode-fork-playbook.md](reference/kilocode-fork-playbook.md) — справочник по форку и upstream-sync.
- [competitive-analysis.md](reference/competitive-analysis.md) — сравнение TUI-харнессов.
- [mcp-first-party.md](reference/mcp-first-party.md) — приоритет запуска MCP-серверов.
- [tui-layout-architecture.md](reference/tui-layout-architecture.md) · [design-layout.md](reference/design-layout.md) · [design-session.md](reference/design-session.md) — устройство TUI.
- [ownership-manifest.md](reference/ownership-manifest.md) — классы владения файлами.
- [turso-database-adoption.md](reference/turso-database-adoption.md) — ADR: Turso (Phase 1 blocked).
- [known-test-failures.md](reference/known-test-failures.md) · [glossary.md](reference/glossary.md).
- [upstream-port-list.md](reference/upstream-port-list.md) · [upstream-sync-audit.md](upstream-sync-audit.md).

## Прочее

- [known-issues.md](known-issues.md) — известные проблемы текущего состояния.
- [legal/152FZ-COMPLIANCE.md](legal/152FZ-COMPLIANCE.md) — 152-ФЗ.
- [attestations/](attestations/) — reviewer-аттестации по релизам.
- [archive/](archive/) — устаревшие планы, genesis, marketing, исторический анализ.
