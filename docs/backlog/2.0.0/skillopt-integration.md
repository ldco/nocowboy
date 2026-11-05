# SkillOpt Integration — Self-Evolving Agent Skills (Microsoft Research)

## Контекст
Интеграция Microsoft SkillOpt (v0.2.0, MIT) в NoCowboy. SkillOpt-Sleep: nightly
self-evolution агента через harvest NUTAUSIK сессий, bounded edits к SKILL.md,
validation gate. MCP сервер (паттерн Copilot/Devin), NUTAUSIK Harvest Bridge,
`/sleep` CLI команда, nocowboy backend. 22 задачи, ~92h, 5 фаз. Полный pipeline:
init → dry-run → run → status → adopt → schedule.

Audit 2026-10-06: 'external package absent'; dump тоже держал его blocked.
Changelog-категория: Self-Evolution — SkillOpt Sleep.

## Что делает
- MCP сервер (TypeScript wrapper вокруг `python3 -m skillopt_sleep mcp`).
- NUTAUSIK Harvest Bridge (конвертация nocowboy сессий → TaskRecord JSON).
- `/sleep` CLI команда в TUI (status/dry-run/run/adopt/schedule).
- nocowboy backend для SkillOpt (использует провайдеров NoCowboy вместо API ключей).
- Post-session hook (автоматический harvest+mine после сессии).
- Skill Framework Bridge (перезагрузка скиллов после adopt).
- Benchmark validation (SearchQA, gbrain-evals, deterministic experiment).

## Точки кода
- `docs/features/skillopt-integration.md` — создать (verify-директива фичи: файл должен существовать).
- MCP-сервер, `/sleep` в TUI, NUTAUSIK Harvest Bridge, nocowboy backend.
- `.skillopt-sleep/tasks/` — выход post-session hook.

## AC
- `/sleep dry-run` — harvest+mine+replay с mock backend, proposal staged —
  `bun test test/skillopt-dry-run.test.ts` (critical).
- `/sleep run` → `/sleep status` → `/sleep adopt` — полный цикл, SKILL.md обновлён —
  `bun test test/skillopt-full-cycle.test.ts` (critical).
- `/sleep run --backend nocowboy` — реальный backend через провайдеров NoCowboy —
  ручная проверка (critical).
- Gate validation — вредный edit rejected, полезный accepted —
  `python3 -m skillopt_sleep.experiments.run_experiment --assert-improves` (critical).
- Post-session hook — harvest после каждой сессии — проверка
  `.skillopt-sleep/tasks/`.
- `/sleep schedule` — nightly cron — `crontab -l` содержит запись.

## Блокер
Требуется **внешний** пакет Microsoft SkillOpt (v0.2.0) — отсутствует в
репозитории/окружении; AC3 verify = «ручная проверка»; AC4 требует внешнего
раннера `python3 -m skillopt_sleep.experiments.run_experiment`. Mock-only pipeline
без реального SkillOpt был бы не интеграцией. Что нужно: установленный/доступный
SkillOpt-Sleep toolchain + человеческая валидация gate.

**Priority:** P3
**Version при импорте:** v0.12.0
