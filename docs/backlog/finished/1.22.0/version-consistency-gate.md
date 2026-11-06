# Гейт согласованности версии релиза

## Контекст

Релиз 1.20.5 был собран из дерева, где три TUI-фичи уже были закрыты как
v1.21.0: `packages/opencode/package.json` показывал 1.20.5, а
`docs/backlog/finished/1.21.0/`, `docs/roadmap.json` и `docs/CHANGELOG.md` —
1.21.0. Расхождение заметил человек, а не гейт. По правилу `docs/ROADMAP.md`
(«z только для багфиксов, роадмап планирует x.y.0») такой патч с фичами
недопустим.

Нужен машинный страж: версия пакета, новейшая finished-папка, последний
описанный тег roadmap и верхняя секция CHANGELOG обязаны совпадать.

## Что делает

- Скрипт `scripts/version-check.ts`:
  - читает `packages/opencode/package.json`;
  - находит новейшую по semver версию в `docs/backlog/finished/`;
  - находит последний тег с непустым `description` в массиве `versions`
    `docs/roadmap.json`;
  - находит верхнюю секцию `## vX.Y.Z` в `docs/CHANGELOG.md`;
  - при расхождении печатает машинночитаемый `FAIL version <a> != <b>` и
    выходит с кодом 1.
- Режим `--check` подключается в `docs:check` (или отдельной `version:check`
  в pre-commit), не ломая существующий `generate-docs.ts --check`.
- Патч-релизы (багфиксы) допускаются: гейт проверяет только, что **все**
  источники называют одну и ту же текущую версию, а не что это минор.

## Точки кода

- `scripts/version-check.ts` — новый скрипт.
- `scripts/generate-docs.ts` — переиспользовать чтение roadmap/versions.
- `package.json` — script `version:check`.
- `.husky/pre-commit` — вызов гейта.

## AC

- На текущем дереве (все источники = 1.21.0) `bun run version:check` → exit 0 —
  `bun scripts/version-check.ts --check` (critical).
- Искусственное расхождение (package 1.20.5 при finished 1.21.0) → exit 1 и
  строка `FAIL version ...` — тест на фикстуре.
- Гейт не падает, когда finished-папок нет (первый релиз) — тест.
- `docs:check`/pre-commit вызывают гейт и остаются зелёными на текущем дереве.

**Priority:** P2
**Version при импорте:** v1.22.0
