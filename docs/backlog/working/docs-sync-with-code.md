# Привести документацию в синхрон с кодом (v1.8.1)

Документация местами отстаёт от кода. Источник истины — код и `docs/roadmap.json`,
аналитические `.md` — вторичны. Версия проставляется по `packages/opencode/package.json`
(сейчас `1.8.1`), не по памяти доков.

## Инвентарь рассинхронов

| Файл | Заявление | Реальность |
|---|---|---|
| `docs/known-issues.md` | «Текущая версия: 1.3.1» | 1.8.1 |
| `docs/plans/autonomous-agent-loop.md` | статус «Proposed» | реализовано: `session/autopilot.ts`, `session/goal.ts`, `agent-teams/`, `roadmap/audit.ts` |
| `docs/reference/competitive-analysis.md` | «no sandbox», «no web UI», «no enforced loop closure» | `sandbox.ts`+`/sandbox`, web/PWA (v1.7.0), autopilot+двойной audit |
| `docs/analysis/harness-comparison.md` | «no durable resumable workflow engine» | roadmap-runner resumable (v1.0.3 zero-input resume) |

## Что сделать

1. Обновить `known-issues.md` под 1.8.1 (версия + актуальные блокеры из `roadmap.json`).
2. Пометить исторические анализы (`competitive-analysis.md`, `harness-comparison.md`,
   `plans/*`) устаревшими или обновить до состояния 1.8.1 — они датированные снэпшоты.
3. Перевести `autonomous-agent-loop.md` из «Proposed» в «Implemented» (с указанием кода).
4. **Процессный фикс**: версия доков не должна снова уезжать — добавить в `verify-roadmap`
   или `docs:check` проверку, что заявляемая в `known-issues.md` версия равна `package.json`.