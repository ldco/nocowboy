# ast-grep: managed binary for mechanical verify gates

## Контекст

Verify-гейты NoCowboy (`packages/nutausik/src/gates/defaults.ts`, audit-правила) проверяют часть инвариантов регулярками и эвристиками. AST-инварианты — запрет legacy-синтаксиса, обязательные схемы, «нет `process.exit` вне entrypoint» — надёжнее и дешевле проверять декларативно, чем regex или LLM-проходом. ast-grep (MIT) — Tree-sitter-based структурный матчер с декларативными правилами, работает за миллисекунды и без токенов.

Сейчас ast-grep в зависимостях отсутствует (`package.json` не содержит `@ast-grep/*`). Tree-sitter у нас уже есть (`packages/opencode/src/nocowboy/knowledge-graph/ast.ts`, audit language packs), но декларативного движка правил нет.

## Что делает

- Добавляет ast-grep как **managed binary** — тем же паттерном, что ripgrep: закреплённая версия, кэш в `Global.Path.bin`, скачивание/проверка, graceful skip без сети. Не нативный npm-модуль: нативные биндинги ломают single-binary сборку (`bun build --compile`) и переносимость.
- Вводит backend для verify-гейтов: правило может ссылаться на ast-grep-конфиг (`sgconfig.yml` / inline rule) и возвращать findings в общий формат `AuditFinding` с `file:line`.
- Используется для механических инвариантов без LLM: legacy Svelte-синтаксис, запрещённые импорты, `process.exit` вне entrypoint, schema-инварианты.

## Точки кода

- `packages/opencode/src/file/ripgrep.ts` — эталон managed-binary: download/cache/exec и обработка ошибок.
- `packages/nutausik/src/gates/defaults.ts` — определения универсальных и stack-гейтов.
- `packages/opencode/src/nocowboy/audit/rules/unsafe.ts` — существующие AST/эвристические правила; новые правила отдают тот же `AuditFinding`.
- `packages/opencode/src/nocowboy/audit/languages/*` — language packs, куда подключается ast-grep.
- `scripts/quality-ratchet.ts` — потенциальный потребитель (`as-any`, empty catch) вместо regex.

## AC

1. Бинарь управляется как ripgrep: версия закреплена, кэш в `Global.Path.bin`, отсутствие сети не ломает старт (graceful skip с явным логом).
2. Минимум одно реальное правило работает как verify-гейт и возвращает `AuditFinding` с `file:line`; прогон по репозиторию детерминирован.
3. В рантайме нет нативной npm-зависимости; сборка `bun build --compile` не ломается.
4. Тест: правило ловит нарушение в фикстуре и не даёт ложных срабатываний на чистом файле.
5. Документировано, как добавить новое ast-grep-правило в гейты.

**Priority:** P1

**Version при импорте:** 1.29.0
