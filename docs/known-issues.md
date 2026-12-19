# Known Issues

Текущая версия: **1.27.13** (`packages/opencode/package.json`, сверено 2026-12-19).
Этот файл описывает состояние движка, а не историю релизов — историю см. в
[CHANGELOG.md](CHANGELOG.md).

## Что считается здоровым состоянием

Правда о состоянии — только у гейтов. Прогони их сам, не верь числам в тексте:

```bash
bun turbo typecheck                    # все пакеты
bun run --cwd packages/opencode test   # тест-сьют (не `bun test` из корня)
bun scripts/verify-roadmap.ts          # каждый DONE-пункт roadmap против кода
bun run docs:check                     # сгенерированные доки в синхроне
```

## Известные ограничения

Единственный источник статусов — [roadmap.json](roadmap.json): на 2026-12-19
открытых пунктов нет (0). То, что не решается кодом, лежит тикетами в
`docs/backlog/2.0.0` (Turso, vector store switcher, Obsidian MCP, SkillOpt), а
релизные ворота ниже упираются во внешних людей; в roadmap.json этих пунктов нет.

### Структурные (код или внешний артефакт)

| Область | Статус | Причина |
|---|---|---|
| Turso — production SQLite для multi-machine sync | blocked | `drizzle-orm` не экспортирует `libsql` subpath, поэтому `@libsql/client` нельзя подключить через ORM. |
| Vector store switcher UI | blocked | Нужен корректный rollback старого индекса + live-верификация; наивный reload нарушает инвариант «старый индекс не удаляется до успешной сборки нового». |
| Obsidian MCP | blocked | Требуется живой Obsidian + плагин `obsidian-local-rest-api` для ручной проверки. |
| SkillOpt integration | blocked | Внешний пакет Microsoft SkillOpt (v0.2.0) отсутствует; AC требуют ручной валидации и внешнего раннера. |

### Релизные ворота (нужен внешний человек)

Цепочка `alpha-manual-smoke-test → rc-* → release-*` (`rc-user-testing-complete`,
`rc-alpha-feedback-incorporated`, `release-beta-feedback-incorporated`,
`release-all-tests-green`, `release-roadmap-verified`, `release-published`)
заблокирована не кодом, а отсутствием внешнего входа: ручной smoke-прогон,
5+ реальных тестеров и их фидбек. Автономная среда не может честно закрыть эти
AC — они не «сделаны» и не будут помечены `done` без доказательств.

## История

Предыдущая версия этого файла фиксировала снимок состояния `v0.11.0-alpha`
(2026-08-04). Она устарела и заменена этим файлом — числа вида «тесты 493/493»
намеренно не переносятся: единственный актуальный источник — вывод гейтов выше.
