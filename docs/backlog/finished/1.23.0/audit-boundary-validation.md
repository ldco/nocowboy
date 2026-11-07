# Проверка валидации на границах доверия

## Контекст

Входы HTTP, IPC, tool args и MCP приходят из недоверенной зоны. Схемы
валидации зависят от языка: zod/valibot (TS), pydantic (Python), validator
(Go), serde/validator (Rust), Spring Validation (Java), Laravel, Rails strong
params, ASP.NET model validation. Нет правила, которое требует валидацию на
каждой границе: новый handler легко добавить без проверки входа, и это не
заметит ни typecheck, ни текущий ratchet.

Правило дешёвое и детерминированное, поэтому идёт в детерминированное ядро, а
не в LLM-слой.

## Что делает

- Инвентаризация границ: HTTP routes, IPC, tool args, MCP input.
- Per-framework adapters: для каждого языка/фреймворка — свой способ
  обнаружить схему и точку валидации.
- Правило: вход без schema validation → находка с `file:line`.
- Понимание вложенных и частичных схем (не флагать валидный partial).
- Allowlist для исключений с обязательным обоснованием.
- Baseline, чтобы не падать на существующих границах.

## Точки кода

- `packages/opencode/src/server/routes/` — HTTP-границы.
- `packages/opencode/src/nocowboy/tool/registry.ts` — схемы tool args.
- `packages/opencode/src/nocowboy/mcp/` — MCP-вход.
- `packages/opencode/src/nocowboy/audit/rules/boundary.ts` — правило.
- `packages/opencode/src/nocowboy/audit/languages/` — per-framework adapters.
- `packages/opencode/test/nocowboy/audit/boundary/` — фикстуры.

## AC

- Фикстура HTTP/IPC/tool args без валидации даёт находку (critical).
- TS-фикстура (zod) и Python-фикстура (pydantic) дают/не дают находку
  симметрично (critical).
- Та же граница со схемой — чисто; allowlist исключает только с обоснованием.
- На существующих границах нет false positive сверх baseline.
- Фреймворк без адаптера даёт `unsupported-framework` в покрытии, а не тихий
  pass.
- Правило понимает вложенные и частичные схемы (тест).
- `bun run typecheck` и целевые тесты зелёные.

**Priority:** P1
**Version при импорте:** v1.23.0
