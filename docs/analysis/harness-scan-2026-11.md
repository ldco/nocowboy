# Свежий скан харнесов — ноябрь 2026

**Дата:** 2026-11-01 · **База NoCowboy:** v1.8.1 (форк Kilo Code v7.3.46)
**Назначение:** обновить `reference/competitive-analysis.md` (июнь 2026) и
`analysis/harness-comparison.md` (сентябрь 2026) — зафиксировать, что появилось у
конкурентов после точки нашего форка.

## Метод и источники

- **Kilo Code** — GitHub Releases API `Kilo-Org/kilocode`, релизы v7.8.17–v7.8.25
  (актуальный v7.8.25, pre-release, 2026-10-28). 🟢 фактично (release notes).
- **Claude Code** — `CHANGELOG.md` 2.1.309–2.1.316. 🟢 фактично.
- **OpenCode** — `README.md` ветки `dev` (anomalyco/opencode v2). 🟢 фактично.
- Goose/Amp/Cursor/Codex — не сверил в этом проходе (404 на raw-changelog); 🟡 не цитировать.

## OpenCode v2 — структурный сдвиг

OpenCode ушёл в **Go-rewrite** и обрёл **desktop app (beta)**, два агента
(`build`, `plan`) + `@general` subagent. Это подтверждает тезис tech-plan D2:
верхние харнесы быстрее по стартапу/памяти из-за языка, а не агентной логики.
У нас desktop-app — gap (mobile/PWA уже есть); Go — вне решения (D2, Bun).

## Kilo Code — post-fork (v7.3.46 → v7.8.25)

| Фича | У нас | Вердикт |
|---|---|---|
| MCP cross-origin redirect protection (v7.8.18) | нет | ✅ берём |
| Scheduled wakeup / cron с однократным срабатыванием (v7.8.23) | нет (ручной autopilot) | ✅ берём |
| Компакция с thinking-бюджетом + полный summary (v7.8.23) | compaction без этого | 🟡 усилить |
| Auto-router на platform benchmarks (v7.8.20) | концепция | 🟡 отложено |
| Agents выбирают base branch в worktree (v7.8.20) | частично (roadmap worktree) | 🟡 отложено |
| Честный exit-code фоновых задач (v7.8.23) | background есть | 🟢 |
| Мультипроцесс-целостность data-dir (v7.8.23) | мультипроцесс частично | 🟡 усилить |
| LanceDB prune + ограничение роста (jetbrains) | **мы уже на SQLite** | 🟢 мы впереди |

## Claude Code — 2.1.309–316

| Фича | У нас | Вердикт |
|---|---|---|
| `blockWritesOutsideWorkingDirectories` (2.1.314) | близко (external_directory=ask) | ✅ ужесточить |
| Idle compaction (2.1.314) — свёртка простаивающего 200K+ | compaction.auto, idle-триггера нет | ✅ берём |
| `ultrathink` keyword + `SUBAGENT_EFFORT` (2.1.316) | effort-концепции нет | 🟡 отложено |
| Hook-параллелизм лимит 24/12 (2.1.312) | hooks есть | 🟢 мелко |
| `/diff` оптимизация крупных репо (2.1.316) | — | 🟢 мелко |
| Auto-compact понижение окна сабагентом (2.1.312) | — | 🟢 с idle-compaction |

## Что взяли в работу (тикеты)

1. `docs/backlog/mcp-cross-origin-redirect-protection.md`
2. `docs/backlog/block-writes-outside-working-dir.md`
3. `docs/backlog/scheduled-cron-tasks.md`
4. `docs/backlog/idle-compaction.md`

## Bottom line

Конкуренты двигаются в четырёх направлениях, где мы либо в паритете, либо отстаём:
**(1) безопасность MCP и файловых границ**, **(2) автономность по расписанию**,
**(3) экономию контекста (idle-compaction)**, **(4) бенчмарк-привязанную маршрутизацию
моделей**. Первые три — дешёвые и переносимы, взяты тикетами. Четвёртое — концепция,
нуждающаяся в собственной инфраструктуре бенчмарков, отложена до tech-plan «чистый
продукт». Наше преимущество сохраняется на индексации (SQLite vs их LanceDB) и
мобильном клиенте против их desktop-app.