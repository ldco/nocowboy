# Perf-гейт: cold-start, RSS, первый кадр TUI — воспроизводимый протокол с baseline

Харнесс должен «летать». Сейчас скорость — ощущение, а не воспроизводимое свойство.
`scripts/perf-check.ts` на сегодня **не существует**; `runtime-flags.ts` — feature-flags,
не instrumentation. Гейт строится по протоколу с baseline.

## Что делает
- Новый perf-протокол, две цели раздельно: dev-source (`bun run --conditions=browser src/index.ts`)
  и compiled artifact. Метрики не смешиваются.
- Метрики: cold-start, `--version`, первый *usable*-кадр TUI (machine-readable ready-marker,
  не ANSI PTY handshake и не loading frame), пик RSS по дереву процессов (родитель + worker/child),
  серия прогонов с агрегацией.
- **Baseline** снимается на закреплённом runner до старта; пороги выводятся из baseline + запас.
  Стартовая гипотеза: `--version` < 150ms, кадр TUI < 300ms, RSS < 150MB.
- Честный exit-code: промах/отсутствие зависимости → fail.
- Интеграция в CI/гейт-цепочку: регрессия → fail, не warning.

## Точки кода
- `scripts/` — новый `perf-check.ts` (не существует → создать).
- `packages/opencode/src/effect/runtime-flags.ts` — feature-flags (нужен отдельный instrumentation-путь).
- `docs/roadmap.json` — feature `rc-performance-test` (пороги 500ms/200MB → ужесточить по baseline).
- `packages/opencode/src/nocowboy/startup-checks.ts` — кандидат для ready-marker.

## AC
- perf-check измеряет cold-start, usable-кадр TUI, RSS по дереву процессов, возвращает реальный exit code.
- Пороги получены из baseline закреплённого runner, не с потолка; превышение → провал гейта.
- Первый кадр определяется machine-readable маркером, а не handshake/loading-фреймом.
- `--version` не платит за телеметрию/DB (lazy registry не регрессирует); source и compiled мерятся раздельно.