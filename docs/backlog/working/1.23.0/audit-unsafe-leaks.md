# Правила unsafe-паттернов и утечек ресурсов

## Контекст

`scripts/quality-ratchet.ts` уже охраняет два класса дефектов: необъяснённый
пустой `catch` и рост `as any`. Это правильная модель (baseline, «только
вниз»), но два правила не покрывают реальные аварии: orphan MCP proxy жил
1d10h, потому что spawn не имел idle exit; такие утечки и незавершённые
промисы детерминированно ловятся по AST.

## Что делает

Расширяет ratchet до восьми правил:

- non-null assertion (`value!`);
- floating promise (промис без `await`/`void`/`.catch`);
- unawaited async call;
- `process.exit` вне entrypoint;
- raw `child_process` вместо разрешённого seam;
- `spawn` без cleanup/kill;
- listener без `off`/`removeListener`;
- timer без `clearTimeout`/`clearInterval`.

Каждое правило — отдельный matcher, baseline и запрет роста.

## Точки кода

- `scripts/quality-ratchet.ts` — движок и реестр правил.
- `scripts/quality-baseline.json` — baseline.
- `packages/opencode/src/nocowboy/audit/rules/unsafe.ts` — AST-правила.
- `packages/opencode/src/nocowboy/mcp/lifecycle.ts` — эталон класса
  orphan-процесса.
- `packages/opencode/test/nocowboy/audit/unsafe/` — fail/pass фикстуры.

## AC

- Каждое из восьми правил имеет fail- и pass-фикстуру (critical).
- Класс orphan MCP proxy: фикстура `spawn` без cleanup даёт находку с
  `file:line`, версия с cleanup — нет.
- Ratchet: рост baseline блокирует `exit 1`, уменьшение обновляет baseline.
- Существующие `empty catch` и `as any` сохраняют поведение (регрессионный
  тест).
- На текущем дереве нет новых находок сверх baseline.
- `bun run typecheck` и целевые тесты зелёные.

**Priority:** P1
**Version при импорте:** v1.23.0
