# NoCowboy — Roadmap

> **Только планируемое.** Что уже сделано → [CHANGELOG.md](CHANGELOG.md). Идеи на будущее → [backlog/](backlog/) (папка человека, не генератор).
> **Версионирование:** x.y.z — z только для багфиксов. Роадмап планирует x.y.0.
> **Единственный источник:** `docs/roadmap.json`. `.md` файлы генерируются автоматически.
> **Правило:** DONE-пункт обязан иметь verify-директивы. Если регрессия ломает verify — DONE недействителен.

<!-- AUTO-GENERATED from docs/roadmap.json. Do not edit manually. -->

## v1.26.0

- ⬜ Harness feature evidence report
  > > Релиз v1.26.0. Человеку нужен отчёт по фиче, а не чтение всего diff.
  >
  > ## Контекст
  >
  > `docs/features/<id>.md` сейчас генерируется из `roadmap.json` и содержит описание
  > плюс «File existence: not tracked». Это заглушка. После `harness-merge-proof`
  > появляется машиночитаемый proof; из него нужно сделать человеческий отчёт.
  >
  > ## Что делает
  >
  > - Генерирует `docs/features/<id>.md` из proof-артефакта:
  >   summary, изменённые файлы/diffstat, verify-команды и exit code, таблица AC,
  >   verdict reviewer'а, риски, rollback, явные unchecked-зоны.
  > - Детерминированно: дата из `--date` / commit date; одинаковые входы → одинаковые
  >   байты. JSON-сайдкар рядом.
  > - Переиспользует рендерер `audit/release-report.ts`; второго рендерера нет.
  > - Файл входит в `feature.verify` как `type: file`, поэтому audit #2 падает, если
  >   отчёт отсутствует или пуст.
  > - Без нового UI и без отдельного движка метрик.
  >
  > ## Точки кода
  >
  > - `scripts/generate-feature-docs.ts`, `scripts/generate-docs.ts`
  > - `packages/opencode/src/nocowboy/audit/release-report.ts` — общий renderer
  > - `packages/opencode/src/nocowboy/roadmap/verify.ts` — `type: file`
  > - новый `packages/opencode/src/nocowboy/roadmap/evidence-report.ts`
  > - тесты: `test/nocowboy/feature-evidence-report.test.ts`, `test/nocowboy/docs-gen.test.ts`
  >
  > ## AC
  >
  > - `docs/features/<id>.md` содержит все секции выше; плейсхолдеров нет.
  > - Отчёт строится из proof-артефакта, а не из `notes`.
  > - Одинаковые входы дают байт-идентичный отчёт; JSON-сайдкар создаётся.
  > - `feature.verify` содержит отчёт как `type: file`; audit #2 валит item без него.
  > - Рендерер переиспользован; дублирующего markdown-рендерера нет.
  > - `docs:check`, typecheck и тесты зелёные.
  >
  > **Priority:** P2
  >
  > **Version при импорте:** v1.26.0
  >
  > Source: docs/backlog/working/1.26.0/harness-feature-evidence-report.md
  `verify:file docs/features/harness-feature-evidence-report.md`
  `verify:test packages/opencode/test/nocowboy/feature-evidence-report.test.ts`
  `verify:test packages/opencode/test/nocowboy/docs-gen.test.ts`
- ⬜ Harness worker sandbox
  > > Релиз v1.26.0. Worktree изолирует файлы, но не execution. Worker не должен видеть прод.
  >
  > ## Контекст
  >
  > Roadmap-item выполняется в `git worktree`, но процесс наследует окружение хоста:
  > `DATABASE_URL`, `*_PROD_*`, cloud-креды и сеть. Это не sandbox. `/sandbox` есть,
  > но это ручная команда, не режим roadmap-прогона.
  >
  > ## Что делает
  >
  > - Вводит профиль worker'а для roadmap/autopilot:
  >   - env scrub: `*_PROD_*`, `DATABASE_URL`, `*_DATABASE_URL`, `AWS_*`, `GCP_*`,
  >     `AZURE_*`, `GOOGLE_APPLICATION_CREDENTIALS`, `KUBECONFIG`;
  >   - модельные ключи остаются — без них агент не работает;
  >   - network allowlist: package registry + явно разрешённые хосты, остальное deny;
  >   - optional Docker для item'ов с `risk: high`;
  >   - `/sandbox` становится режимом `worktree start`, а не отдельной командой.
  > - Профиль (`mode`, `network`, `env_scrubbed`) пишется в proof-артефакт.
  > - Если политику нельзя применить — fail closed для `risk: high`, warning для обычных.
  > - `off` — только human waiver с owner/reason/expires; audit #2 флагает waiver.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/nocowboy/permission/*` — env/network policy
  > - `packages/opencode/src/nocowboy/tool/worktree.ts`, `roadmap/task-worktree.ts`
  > - `packages/opencode/src/config/*` — схема `sandbox`
  > - `.nocowboy/command/sandbox.md`
  > - тесты: `test/nocowboy/worker-sandbox.test.ts`, `test/nocowboy/permission/*`
  >
  > ## AC
  >
  > - В окружении worker'а нет перечисленных prod/cloud переменных; тест с фейковым env.
  > - Network deny по умолчанию, allowlist — явный; тест на разрешённый/запрещённый хост.
  > - Docker-режим не даёт доступа к хосту, только worktree mount; ограничение задокументировано.
  > - `risk: high` без sandbox не мержится; профиль записан в proof.
  > - `/sandbox` — режим worktree start, не отдельный ручной путь.
  > - Typecheck/тесты зелёные.
  >
  > **Priority:** P2
  >
  > **Version при импорте:** v1.26.0
  >
  > Source: docs/backlog/working/1.26.0/harness-worker-sandbox.md
  `verify:file docs/features/harness-worker-sandbox.md`
  `verify:test packages/opencode/test/nocowboy/worker-sandbox.test.ts`
- ⬜ Prompt eval and token budget
  > > Релиз v1.26.0. Промпты влияют на качество кода и на токены; без eval это мнение, а не инженерия.
  >
  > ## Контекст
  >
  > В репозитории 16 model-specific промптов (`packages/opencode/src/session/prompt/*.txt`, 121 KB суммарно, включая
  > `nocowboy-ru.txt`), плюс правила `.nocowboy/rules/*`, `AGENTS.md`, tool prompts, MCP tool descriptions, skills.
  > Есть бюджеты (`budget.ts`: `max_cost_usd`/`max_tokens`), compaction/pruning, лимиты tool output и учёт токенов
  > (`session/llm.ts`). Но **нет eval-корпуса** (тесты промптов — контрактные/snapshot, не качество) и **нет явного
  > prompt caching** (`cache_control` в коде не найден; работает только автоматический кэш провайдера, если есть).
  >
  > ## Что делает
  >
  > - Инвентаризация промптов и карта композиции: system + rules + AGENTS + tool schemas + MCP descriptions + skills +
  >   memory + retrieved context + conversation + tool outputs. Замер доли каждого в токенах.
  > - Eval-корпус: задачи × модели × метрики (успех/тест, input/output токены, стоимость, wall time, ретраи,
  >   вмешательства человека, качество результата).
  > - Baseline текущих промптов; поиск token sinks; оптимизация: prompt caching (стабильный префикс), дедуп правил,
  >   progressive disclosure (длинные reference — в skills), model-specific варианты, дисциплина вывода,
  >   tool-output budgets, compaction.
  > - Гейт: изменение промпта не ухудшает успех и не увеличивает токены на успешную задачу сверх порога; результаты
  >   сохраняются.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/session/prompt/*.txt`, `session/system.ts`
  > - `.nocowboy/rules/*`, `AGENTS.md`, `packages/opencode/src/tool/*/prompt.ts`
  > - `packages/opencode/src/session/llm.ts`, `compaction.ts`, `packages/opencode/src/nocowboy/budget.ts`
  > - новый `scripts/prompt-eval/*`, corpus/fixtures
  >
  > ## AC
  >
  > - Есть baseline: успех + токены/стоимость на успешную задачу для текущих промптов.
  > - Явный prompt caching реализован/проверен (stable prefix); замер экономии.
  > - Eval запускается одной командой; результаты сохраняются.
  > - Изменение промпта проходит регресс-гейт (успех не хуже, токены не хуже порога).
  > - Есть измеримое улучшение (качество или токены) без деградации второго.
  >
  > **Priority:** P1
  >
  > **Version при импорте:** v1.26.0
  >
  > Source: docs/backlog/working/1.26.0/prompt-eval-and-token-budget.md
  `verify:file docs/features/prompt-eval-and-token-budget.md`
  `verify:test packages/opencode/test/nocowboy/prompt-eval/gate.test.ts`
  `verify:test packages/opencode/test/nocowboy/prompt-eval/inventory.test.ts`

---
