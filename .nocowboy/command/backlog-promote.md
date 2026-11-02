---
description: "Promote a feature from backlog to roadmap with acceptance criteria"
mode: all
when: "When a backlog idea or free-form feature description is ready to become a roadmap item with acceptance criteria."
---
Promote a feature from `docs/backlog/` or a free-form description into docs/roadmap.json with automatically generated acceptance criteria.

`docs/backlog/` is human-owned input: read from it, never rewrite its files.
The only legal write direction is backlog → roadmap.json; the import command moves
imported files to `docs/backlog/working/` and the harness moves them to
`finished/` when the feature is done.

Process:
1. Read the feature description (from docs/backlog/ or conversation context)
2. Architect агент (you) анализирует описание фичи И существующий код
3. Architect генерирует acceptance_criteria (check/verify/critical) на основе:
   - Формального шаблона: check (что работает), verify (как проверить), critical (блокирует ли DONE)
   - Анализа кода: какие модули/файлы нужно создать или изменить
4. Добавляет фичу в roadmap.json со статусом "planned"
5. Добавляет verify-директиву: {"type": "reviewer"}

После promote — предложи пользователю создать spec:

> `/backlog-spec <feature-id>` — planner напишет детальный spec
> `/fast` — сделать сразу без spec (только для простых задач)

Шаблон acceptance_criteria:
```json
"acceptance_criteria": [
  {
    "check": "Конкретное описание что должно работать",
    "verify": "Как reviewer это проверит (unit-тест, grep, чтение кода)",
    "critical": true
  }
]
```

Универсальные критерии (typecheck, test, file-exists) добавляются автоматически — planner их НЕ пишет.

Usage:
`/backlog-promote <feature-title>`

Пример:
`/backlog-promote "YandexGPT / GigaChat провайдеры"`
→ planner читает описание, смотрит код, генерирует criteria, добавляет в roadmap.json
