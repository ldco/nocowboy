# Audit semantic corpus

> Релиз v1.26.0. Цель: измерить качество LLM-находок до того, как им доверять.

## Контекст

Precision-корпус (31 кейс) существует только для детерминированных правил. LLM-находки идут в hypothesis
и проверяются verifier'ом, но их FP/FN не измерены. Без корпуса «LLM-ревью» — вера, а не инженерия.

## Что делает

- Корпус по доменам: security (ASVS/CWE), legal (152-ФЗ: consent/retention/локализация/PII в логах), devops (infra-адаптеры), API/DB, code-quality, logic — clean-кейсы и defect-кейсы с известным багом.
- Корпус по StackPack: JS/TS-фреймворки (Next.js, SvelteKit, Nuxt, React, Express/Fastify/Nest/Hono/Koa) и Python/Go/Rust (FastAPI, Django, Flask, net/http, Gin, Axum).
- Корпус по RISE/PM4: Reliable/Intuitive/Secure/Efficient/KISS + zero-BC кейсы; PM4-профиль проходит нативные гейты.
- Корпус по NoCowboy: CLI/TUI, MCP service, library/SDK, web UI, indexing, telemetry; self-audit харнесса.
- Прогоняет semantic-агент + verifier; считает FPSR/DER/ADR; сохраняет тренд.
- Гейт: домен/правило с FP > 0 не становится blocking; promotion только с corpus-доказательством.
- Регрессионный suite: новый промпт/модель не должен ухудшать метрики.

## Точки кода

- `packages/opencode/src/nocowboy/audit/precision/*`
- `packages/opencode/src/nocowboy/audit/metrics/*`
- фикстуры корпуса, `test/nocowboy/audit/precision/`

## AC

- Корпус прогоняется одной командой; метрики сохраняются.
- Known FP fixture ловится; clean-кейсы не дают confirmed; legal/security/devops/API/DB корпуса присутствуют.
- FP > 0 блокирует promotion; тренд доступен.
- Тест на регресс метрик.

**Priority:** P1

**Version при импорте:** v1.26.0
