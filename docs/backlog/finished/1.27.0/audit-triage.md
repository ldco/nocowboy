# Audit triage

> Релиз v1.27.0. Находки должны превращаться в работу, но бэклог остаётся человеческим.

## Контекст

`promote` уже умеет создавать backlog-документ из confirmed-находки. Нет полноценного triage:
дедупликация, severity/ownership, suppression с expiry, UI, и жёсткое правило «находка без evidence — не находка».

## Что делает

- Дедуп и группировка находок; severity/confidence/owner.
- Suppression с owner/reason/expires; просроченный suppression снова флагается.
- Finding → backlog ticket (файл в `docs/backlog/<release>/`), **без импорта**; импорт — только человек.
- Triage UI: принять/отклонить/suppress/создать тикет.
- «Нет evidence/repro — нет находки» на уровне triage.

## Точки кода

- `packages/opencode/src/nocowboy/audit/tickets.ts`
- TUI, backlog (без import)
- тесты

## AC

- Confirmed → backlog-файл, `working/` и roadmap не трогаются.
- Suppression с expiry работает; просрочка флагается.
- Дедуп не создаёт второй тикет на тот же stable id.
- Triage UI работает; тест на отсутствие импорта.

**Priority:** P1

**Version при импорте:** v1.27.0
