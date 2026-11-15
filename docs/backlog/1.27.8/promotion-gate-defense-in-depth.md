# Promotion никогда не идёт в середине плана

> Релиз v1.27.8 (P0). 14 ноября 39 merged-строк ушли в done при 18 startable: гейт стоял только на входах, а промоутит волна.

## Контекст

`resolveAuditMode` вызывается на всех пяти входах (`prompt.ts`, `runIfDue`, `orchestrator`, `multi-runner`, CLI), но `runCompletionWave` внутри делает `settleReviews(..., { promote: true })` без собственной проверки. Любой будущий вызов `run({ mode: "completion" })` промоутит; между гейтом и выполнением план может получить startable-работу. Доказательство инцидента: коммиты `85c89d38..938142a4` промоутнули 39 строк при `actionable = 18`.

## Что делает

1. Новый `promotion-gate.ts`: чистая `guardPromotionMode({ mode, actionable })` — `completion` при startable-работе понижается до `scoped` с note; `requestedMode()` переносит маппинг legacy `scope`.
2. `audit.ts` `runLocked`: после чтения свежего roadmap внутри trunk lock (до `computeAuditScope`) вызывается guard; при понижении — warning и `mode = scoped`. Промоут физически недостижим при startable.
3. Удалён недостижимый дубликат ветки «no roadmap verifier» (комментарий сам называл её unreachable).

## Точки кода

- `packages/opencode/src/nocowboy/roadmap/promotion-gate.ts`
- `packages/opencode/src/nocowboy/roadmap/audit.ts` (`runLocked`)
- `packages/opencode/test/nocowboy/roadmap/promotion-gate.test.ts`

## AC

- [ ] `run({ mode: "completion" })` при startable-работе → `mode: "scoped"`, `promoted: []`, warning `promotion refused mid-plan: N startable item(s) remain`.
- [ ] drained-план промоутит как раньше; warning отсутствует.
- [ ] `scoped`/`full` guard не трогает.
- [ ] `audit.ts` не вырос по structure-гейту.
- [ ] Регрессия: `roadmap-audit-scope`, `roadmap-audit-wave`, `archive` зелёные.

**Priority:** P0

**Version при импорте:** v1.27.8

## Проверка

```bash
bun run --cwd packages/opencode test test/nocowboy/roadmap/promotion-gate.test.ts
bun run --cwd packages/opencode test test/nocowboy/roadmap-audit-scope.test.ts
bun run --cwd packages/opencode test test/nocowboy/roadmap-audit-wave.test.ts
bun run --cwd packages/opencode typecheck
```

## Связь

ADR-029 раздел 2. Блокирует `roadmap-reinstate-promoted`: сначала гейт, потом возврат строк.
