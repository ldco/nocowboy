# Детерминированные правила на knowledge-graph: циклы, слои, мёртвый код

## Контекст

`packages/opencode/src/nocowboy/knowledge-graph/` уже строит AST-граф:
`file`/`symbol` узлы, import-рёбра, call-рёбра с честной confidence
(`exact`/`heuristic`, ambiguous отбрасывается) и layer-правила. Это готовый
механизм видеть кодовую базу целиком без чтения в контекст, но сейчас на нём
работает только dashboard/impact, а не аудит.

Тикет добавляет первый слой бесплатных детерминированных находок: они дают
полное покрытие репозитория и ноль токенов, LLM остаётся только семантика.

Важно: tree-sitter в `@nocowboy/indexing` поддерживает ~40 расширений, но
структурированные definitions/call edges (`tree-sitter/ast.ts`) сейчас только
TS/JS/TSX. Языко-независимый аудит обязан признавать это явно, а не молча
пропускать файлы.

## Что делает

- Правило `import-cycles`: циклы импортов по `buildImportGraph`.
- Правило `layer-violations`: импорт из UI в Data/API по
  `DEFAULT_LAYER_RULES` (`knowledge-graph/layers.ts`).
- Правило `dead-exports`: экспорт без входящих рёбер вне entrypoints allowlist.
- Правило `unreachable-symbols`: символ без достижимого пути от entrypoints;
  учитываются только call-рёбра `confidence=exact`, heuristic не является
  доказательством.
- AST-адаптер по языкам: `language → parse | definitions | calls`; для языка
  без structured AST аудит выдаёт `unsupported-language` и учитывает его в
  покрытии.
- Capability matrix языков (`language`, `parse`, `definitions`, `calls`,
  `confidence`) — единый источник для правил и отчёта.
- Baseline-файл для legacy-нарушений и сравнение «новых нет».
- Полный прогон по текущему репозиторию ≤ 60 секунд.

## Точки кода

- `packages/opencode/src/nocowboy/knowledge-graph/ast.ts` — AST и call-рёбра.
- `packages/opencode/src/nocowboy/knowledge-graph/importer.ts` — import-граф.
- `packages/opencode/src/nocowboy/knowledge-graph/layers.ts` — layer-правила.
- `packages/opencode/src/nocowboy/knowledge-graph/provider.ts` — контракт графа.
- `packages/opencode/src/nocowboy/audit/rules/graph.ts` — новые правила.
- `packages/opencode/src/nocowboy/audit/baseline.ts` — baseline.
- `packages/nocowboy-indexing/src/tree-sitter/index.ts` — список расширений.
- `packages/nocowboy-indexing/src/tree-sitter/languageParser.ts` — карта
  языков/парсеров.
- `packages/nocowboy-indexing/src/tree-sitter/ast.ts` — definitions/calls
  (сейчас TS/JS/TSX).
- `packages/opencode/test/nocowboy/audit/graph/` — фикстуры и тесты.

## AC

- Фикстура `A→B→A` даёт cycle-находку; на текущем дереве новых циклов сверх
  baseline нет (critical).
- Layer violation ловится на фикстуре `UI→Data`; реальные нарушения только из
  baseline (тест).
- Dead export: экспорт без входящих рёбер вне allowlist даёт находку,
  использованный экспорт не флагается (тест).
- Unreachable symbol: heuristic-ребро не создаёт находку, exact — создаёт
  (тест).
- Повторный прогон на неизменённом дереве даёт 0 новых находок; ratchet-тест.
- Capability matrix покрыта тестом: `ts`/`py`/`go`/`rs`/`c` присутствуют,
  `calls` отмечен только для TS/JS/TSX.
- Файл неподдержанного языка даёт находку `unsupported-language` или явную
  запись покрытия, а не молча пропускается (critical).
- Полный прогон ≤ 60s на текущем репозитории (замер в тесте).
- `bun run typecheck` и целевые тесты зелёные.

**Priority:** P0
**Version при импорте:** v1.23.0
