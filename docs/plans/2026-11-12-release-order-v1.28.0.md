# ORDER — релизы v1.28.0 и v1.29.0 (2026-11-12)

> Решение о плане релиза. Источник истины для `docs/roadmap.json`; сами роадмап-фичи
> остаются `planned` — этот документ отвечает на вопрос «что входит в релиз и в каком
> порядке», а не «что уже сделано».

## Состояние

- Пакет и сборка — `1.27.1` (последний выпущенный релиз), бинарь печатает `1.27.1+<sha>`.
- `v1.27.0` (21 фича) и `v1.27.1` (1 фича) закрыты: файлы в `docs/backlog/finished/`,
  фичи в `docs/roadmap-finished.json`.
- 5 импортированных harness-пунктов были тегированы `v1.27.0` — это закрытый релиз,
  тег ошибочен (импорт взял версию из текста тикета). Ни один из 5 в master не реализован.
- `docs/backlog/1.28.0/` — ровно один тикет: research-spike (LangGraph lifecycle).
  Так и должно быть: 1.28.0 — один исследовательский пункт, не пакет работ.
- `docs/backlog/1.29.0/` — **16 тикетов в человеческом inbox**, не импортированы:
  11 прежних плюс 5 harness-пунктов (lock reaper, timerfd leak, audit cascade,
  boot latency, verify runner). В плане их нет — импорт был отменён и файлы
  возвращены в папку. В план они попадут только когда человек импортирует папку.
- `docs/backlog/working/` — пусто. Это инвариант: здесь только импортированные
  тикеты, и их `source` в `docs/roadmap.json` указывает сюда. Инбокс и план
  обязаны соответствовать друг другу один-к-одному.
- `docs/backlog/2.0.0/` — 4 тикета, не импортированы.

## Решение

1. **v1.28.0 — один тикет** (research-spike LangGraph lifecycle). Работа в нём
   одна, и релиз не раздувается: номер не «пропущен», он занят своим тикетом.
2. **v1.29.0 — рабочий релиз:** 16 тикетов из `docs/backlog/1.29.0/` (5 harness
   integrity + 11 прежних). Импортирует их человек кнопкой; агент не импортирует
   ничего. Номер версии берётся из имени папки, поэтому после импорта все 16 станут
   `planned` под `v1.29.0`.
3. **Каждому из 5 добавляется `verify[]`.** Без исполняемой директивы completion-audit
   не может промоутить merged-пункт (гейт `audit.ts`, регресс `703b6186`).
4. **`v1.27.1` получает описание релиза** — он выпущен и заархивирован без прозы.
5. **Пакет 1.27.0 → 1.27.1**, а не 1.29.0. Гейт `version:check` читает последний
   **описанный** тег роадмапа как authority и требует равенства четырёх источников
   (пакет, `finished/`, роадмап, CHANGELOG). Поэтому версия сборки — последний
   выпущенный релиз (1.27.1), а `v1.29.0` живёт в плане голым тегом и получает
   описание только когда релиз уходит в архив. Пакет 1.29.0 сейчас = заявка на
   невыпущенный релиз и красный гейт.
   `ROADMAP.md` и `CHANGELOG.md` перегенерируются из плана; бинарь собирается и
   ставится из нового HEAD и печатает 1.27.1+<sha>.

## Очередь v1.29.0

Tier 0 — P0, целостность (живые дефекты, доказаны замерами):

1. `harness-lock-reaper` — стартовать с ветки `wip/harness-lock-reaper` (`3fd84f4d34`),
   rebase на master; добавить reaper в `runner-queue.ts` и тесты. Живое доказательство:
   5 из 6 локов в `~/.local/state/nocowboy/locks` держат мёртвые PID.
2. `harness-timerfd-leak` — начинать с замера под PTY, кода нет. AC — измерение
   (fd/timerfd/idle CPU/RSS), а не диф.

Tier 1 — корректность харнесса, разблокирует остальной прогон:

3. `harness-audit-cascade` — каскад демоушена, sequencing-гейт, `notes` не копятся.
4. `harness-verify-runner-generic` — generic-движок директив; удешевляет verify всех
   последующих пунктов.
5. `harness-boot-latency` — половина сделана (stale-бинарь, `/provider`, кэш чтения
   roadmap); остаётся boot-bench как гейт, доказательство одного чтения на тик,
   MCP-ready ≤2 с.

Tier 2 — лежат в `docs/backlog/1.29.0/`, импортирует человек кнопкой:

6. `remove-dead-puppetmaster-references` — маленький, делать первым в tier 2.
7. `harness-error-framework`.
8. `harness-logging-framework`.
9. `harness-docs-lifecycle-context-graph` (H-DOC-01).
10. `harness-docs-cleanup` — только после 9.
11. `ast-grep-managed-binary` — после 4: зависит от контракта директив.
12. `harness-fork-lineage-cleanup` — сначала ADR (жив ли upstream-sync), потом зачистка.
13. `repomap-pagerank-symbol-ranking` — последним; режется первым при нехватке времени.

## verify[] для импорта

Импорт (`backlog-import.ts`) переносит только текст тикета и не создаёт `verify[]`.
Без директивы completion-audit не может промоутить merged-пункт, поэтому после
импорта папки 1.29.0 эти блоки нужно добавить в `docs/roadmap.json` (или в задачу
планировщика) — они проверенные и уже проходили гейты:

```json
"harness-lock-reaper": [
  { "type": "file", "path": "packages/opencode/src/nocowboy/workspace/file-lock.ts" },
  { "type": "cmd", "command": "cd packages/opencode && bun test test/nocowboy/file-lock.test.ts" },
  { "type": "typecheck" }
],
"harness-timerfd-leak": [
  { "type": "file", "path": "packages/opencode/test/nocowboy/timerfd-leak.test.ts" },
  { "type": "cmd", "command": "cd packages/opencode && bun test test/nocowboy/timerfd-leak.test.ts" },
  { "type": "typecheck" }
],
"harness-audit-cascade": [
  { "type": "file", "path": "packages/opencode/src/nocowboy/roadmap/sequencing.ts" },
  { "type": "cmd", "command": "cd packages/opencode && bun test test/nocowboy/roadmap/roadmap-sequencing.test.ts" },
  { "type": "cmd", "command": "cd packages/opencode && bun test test/nocowboy/archive.test.ts" },
  { "type": "typecheck" }
],
"harness-boot-latency": [
  { "type": "file", "path": "packages/opencode/script/boot-bench.ts" },
  { "type": "typecheck" }
],
"harness-verify-runner-generic": [
  { "type": "file", "path": "packages/opencode/src/nocowboy/roadmap/verify-runner.ts" },
  { "type": "cmd", "command": "cd packages/opencode && bun test test/nocowboy/verify-runner.test.ts" },
  { "type": "typecheck" }
]
```

## Не делаем

- Не импортировать `docs/backlog/1.28.0/` и `docs/backlog/1.29.0/` автоматикой.
- Не переносить spike 1.28.0 в другой релиз: он там один и остаётся один.
- Импорт `docs/backlog/1.29.0/*` — только человек, кнопкой.
- Никаких whole-suite test-директив: 3 файла красные в транке (эскалация P2
  `fb8846e0-b8dc-4927-892b-8391258abf5d`).
- Никаких статусов `done`/`in_progress` в этом изменении: все 5 остаются `planned`.

## Гейты

```
bun run version:check                          # PASS 1.27.1 (package, finished, roadmap, changelog)
bun scripts/backlog-provenance.ts --check      # OK, 79 features; 5/5 под working/1.29.0
bun run docs:check                             # PASS (version:check + generate-docs --check)
bun run typecheck                              # зелёный
```

Сборка: `NOCOWBOY_RELEASE=true bun run --cwd packages/opencode script/build.ts --single`;
`nocowboy --version` обязан печатать `1.27.1+<sha нового HEAD>`.

Почему пакет не 1.29.0: см. пункт 5 «Решения». Версия сборки — последний выпущенный
релиз; 1.29.0 станет версией пакета только после `worktree finish` всех пунктов,
completion-audit и архивации `v1.29.0` в `docs/roadmap-finished.json`.
