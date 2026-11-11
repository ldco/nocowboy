---
name: roadmap-verification
description: "Roadmap verification system — a DONE status is only valid when its runnable verify directives pass."
when: "When marking a roadmap feature done, auditing the roadmap, or debugging a false-positive DONE."
metadata:
  category: NoCowboy
---
# Roadmap Verification System

## Быстрый старт

В любом проекте с NoCowboy — roadmap.json создаётся автоматически при первом запуске TUI. Ничего копировать не нужно.

Если нужно создать вручную:
```bash
bun run --cwd packages/opencode src/index.ts roadmap init
```

Или если NoCowboy установлен глобально:
```bash
nocowboy roadmap init
```

## Что это

Система предотвращения false positive DONE-статусов. Трёхфазная верификация:

1. **Механическая** (`file`/`grep`/`test`/`typecheck`) — verify-директивы в roadmap.json
2. **Функциональная** (overseer) — другая модель проверяет acceptance criteria, пишет attestation
3. **Аттестационная** — pre-commit проверяет attestation с PASS вердиктом

## CLI команды (встроены в nocowboy)

```bash
nocowboy roadmap init      # создать docs/roadmap.json с шаблоном
nocowboy roadmap generate  # сгенерировать ROADMAP.md, CHANGELOG.md, BACKLOG.md
nocowboy roadmap verify    # активный план (быстро; pre-commit)
nocowboy roadmap verify --all  # ВСЁ: активный план + docs/roadmap_implemented.json (долго)
nocowboy roadmap archive   # done/abandoned → docs/roadmap_implemented.json
```

## Два файла роадмапа

- `docs/roadmap.json` — активный план: `planned`, `in_progress`, `in_review`, `merged`, `blocked`.
- `docs/roadmap_implemented.json` — архив терминальных (`done`, `abandoned`).
  Архивация — это разделение хранения, а не удаление: генератор
  CHANGELOG.md и полный аудит (`--all`) читают оба файла.
- Старое имя `docs/roadmap-finished.json` читается для совместимости и
  мигрируется в `roadmap_implemented.json` командой `roadmap archive`.
- Первый `/roadmap` (finish roadmap) в проекте без архива создаёт
  `docs/roadmap_implemented.json` и переносит туда только `done`/`abandoned`.

**Проверка по умолчанию не гоняет историю.** Иначе каждый коммит запускал бы
тесты всех 250+ готовых фич (10+ минут и тяжёлый I/O). Пре-commit использует
`--changed=<staged>` (level-A), обычный `verify` — только активный план,
`verify --all` — явная полная проверка.

## Preflight: здоровье роадмапа и возобновление

Перед запуском или продолжением `/roadmap` харнесс сам, без догадок модели:

1. чинит незаписанные/ложные merge (`reconcile` + `review.merged_sha`);
2. валидирует план: неизвестный статус, дубликат/коллизия id, цикл
   зависимостей, зависимость на неизвестную или мёртвую фичу, битая
   verify-директива — блокируют запуск; остальное — предупреждения;
3. находит незавершённую работу: `in_progress` и открытые worktree с числом
   незакоммиченных файлов и коммитов;
4. отдаёт conductor'у `<roadmap-preflight>` — «RESUME FIRST», точные
   директории; запрещает начинать planned-работу и запускать аудит, пока эта
   работа не закончена.

Ошибки health паузят живой run и показываются человеку. Completion audit не идёт,
пока открыт worktree незавершённой фичи: сначала работа, потом мерж и аудит.

## Как это работает

```
                                nocowboy roadmap init
                                        │
                                        ▼
TUI старт ──(нет roadmap.json)──→ docs/roadmap.json создаётся автоматически
                                        │
                          agent ──→ /backlog-promote → Architect пишет acceptance_criteria
                                        │
                          agent ──→ #route: reviewer verify feature
                                        │
                                        ▼
                              docs/attestations/<version>/<id>.md
                                        │
                          pre-commit ──→ verify --changed (level-A) → PASS? → коммит
                                                                  FAIL → блок
```

## Статусы фич

| status | Куда попадает | Описание |
|--------|---------------|----------|
| `backlog` | BACKLOG.md | Идея, не взята в работу |
| `planned` | ROADMAP.md | Запланирована на версию |
| `in_progress` | ROADMAP.md | В разработке |
| `done` | CHANGELOG.md | Готово, audit PASS; архивируется в `roadmap_implemented.json` |
| `abandoned` | — | Отменено |
| `blocked` | ROADMAP.md | Заблокировано внешней зависимостью |

## Verify-директивы

| type | Синтаксис | Что проверяет |
|------|-----------|---------------|
| `file` | `{"type": "file", "path": "src/main.ts"}` | Файл существует |
| `grep` | `{"type": "grep", "path": "src/", "pattern": "myFunction"}` | Паттерн найден |
| `test` | `{"type": "test", "path": "test/my.test.ts"}` | Тест проходит |
| `typecheck` | `{"type": "typecheck"}` | `bun run typecheck` |
| `cmd` | `{"type": "cmd", "command": "cargo check"}` | Команда возвращает 0 |
| `agent` | `{"type": "agent"}` | Attestation-файл существует (старый формат) |
| `overseer` | `{"type": "overseer"}` | Attestation с PASS от overseer агента |

## Acceptance criteria

Architect генерирует при `/backlog-promote`:

```json
"acceptance_criteria": [
  {
    "check": "Конкретное описание что должно работать",
    "verify": "Как overseer проверит",
    "critical": true
  }
]
```

## Для существующего проекта без NoCowboy

```bash
# Установить NoCowboy
npm i -g nocowboy

# Войти в проект, запустить TUI — roadmap.json создастся автоматически
cd my-project
nocowboy

# Добавить pre-commit hook для верификации
cat >> .husky/pre-commit << 'EOF'
nocowboy roadmap verify
EOF
```

## Пример roadmap.json

```json
{
  "versions": [
    { "tag": "v0.1.0", "description": "Initial release" }
  ],
  "features": [
    {
      "id": "example-feature",
      "title": "My first feature",
      "status": "planned",
      "version": "v0.1.0",
      "acceptance_criteria": [
        {
          "check": "Feature работает",
          "verify": "ручная проверка",
          "critical": true
        }
      ],
      "verify": [
        { "type": "file", "path": "src/my-feature.ts" },
        { "type": "overseer" }
      ]
    }
  ]
}
```
