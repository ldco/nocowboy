# Batch integration review (`batch-review`)

> Roadmap id: `audit-batch-review` — status is tracked in `docs/roadmap.json`.
> Release: v1.27.0.

## Description

Per-item review видит только свой worktree, `merge-gate` — 0 LLM и проверяет
механику. Ни один из них не видит, что два независимо корректных item'а ломают
друг друга через общий контракт: один переименовал тип, второй его импортирует;
один добавил route, второй дублирует его с другим поведением; один сменил схему,
второй пишет запрос под старую; один удалил i18n-ключ, второй на него ссылается;
один сузил permission, второй открыл обход. `batch-review` — единственный
LLM-проход по **объединённому диффу батча**, ограниченный зоной взаимодействия.

Инварианты:

- нет interaction surface → `skipped` с записанной причиной и **0 LLM**;
- без evidence (`file:line`, точная цитата, reasoning, `affectedItems[]`) —
  не finding;
- `confirmed` + `error/critical` — блокирует merge и следующий батч;
  `hypothesis` видна, но не блокирует и не становится тикетом;
- `unchecked` (нет модели, провайдер упал, специалист не отработал) — отказ,
  а не пропуск: молчание никогда не считается pass;
- код не правится: consequence — это список item'ов на remediation и тикеты в
  backlog-inbox.

Терминология отделена: `item-review` (LLM, один item, до merge), `merge-gate`
(0 LLM, механика merge), `batch-review` (LLM, combined diff батча), `completion-audit`
(0 LLM, весь roadmap, промоут `merged → done`). Нового LLM-прохода в
completion-audit нет: он читает уже записанные verdict'ы.

## Flow

```
approved batch ──► merge queue (one rebase stack)
                       │
                       ├─ stack verify (items' own verify directives, bisection)
                       │
                       ├─ batch-review ── interaction surface
                       │      ├─ no surface → skipped (reason recorded, 0 LLM)
                       │      └─ surface   → combined diff + contracts + AC/verify
                       │                     + item-review findings
                       │                        │
                       │            reviewer (+ до 2 специалистов)
                       │                        │
                       │            evidence gate: file:line / quote / reasoning /
                       │            affectedItems[] / confidence
                       │                        │
                       │            consequence: blocked / pass / unchecked
                       │
                       ├─ blocked | unchecked → queue stops, trunk untouched
                       │
                       └─ pass | skipped → merge branches in order
                                              │
                                              └─ ledger: pass/skipped per item
                                                 │
                                    completion-audit reads the ledger,
                                    no new LLM pass
```

## Interaction surface

Вычисляется детерминированно, без модели (`interaction.ts`, `contracts.ts`).
Сигналы:

| Сигнал | Что именно | Источник |
| --- | --- | --- |
| общий файл | одна и та же path в двух item'ах | `roadmap/touch-map.ts` (`interactionSurface`) |
| общий one-hop сосед | файл одного item'а импортирует файл другого | `touch-map` + импорт-граф |
| общий контракт | `type`, `route`, `schema`, `i18n`, `permission`, `config`, `event` — один ключ изменён двумя item'ами | `contracts.ts`, только `+`/`-` строки диффа |
| declared dependency | `depends_on` одного item'а называет другой | `touch-map` |

`checked[]` в verdict'е перечисляет реально проверенные сигналы: если граф не
передан, `shared neighbor` помечен как непроверенный, а не как отсутствующий.
Очередь считает `importNeighbors` для touch-map и **передаёт их в seam**, так
что в production сосед проверяется на реальном импорт-графе, а не остаётся
непроверенным. Причина пропуска — строка `no interaction surface` (или `batch
has a single item`) в `verdict.reason` и в ledger'е; молчаливого пропуска нет.

Контракты читаются из диффа, а не из файла: неизменённый импорт общего типа не
создаёт взаимодействия. Для locale-JSON ключи извлекаются из содержимого и
хранятся плоским списком.

## Evidence

Ответ модели — недоверенный JSON. `validateBatchClaim` требует:

- `file` — repo-relative путь, обязательно из changed/contracts батча;
- `line` — 1-based;
- `quote` — точная одна строка; при наличии reader'а цитата сверяется со всеми
  состояниями файла в батче: trunk и каждый worktree (reviewer видел combined
  diff, а изменённый файл в trunk и на ветке отличается);
- `reasoning` — почему два item'а конфликтуют;
- `affectedItems[]` — непустой список id из этого батча;
- `severity` (`info|warning|error|critical`) и `confidence`
  (`confirmed|hypothesis`).

Нарушение любого пункта → `rejected` с перечислением всех проблем. Один
сломанный claim не выбрасывает остальные. Дедупликация — по стабильному id
находки; reviewer и специалист, нашедшие одно и то же, схлопываются в одну
запись с сильнейшим `blocking`.

## Consequence

| Verdict | merge | следующий батч | item'ы | backlog |
| --- | --- | --- | --- | --- |
| `pass` | да | да | — | confirmed non-blocking → `docs/backlog/<release>/` |
| `skipped` | да | да | — | — |
| `blocked` | нет | нет | `reopen[]` теряют APPROVED и уходят из очереди | — |
| `unchecked` | нет | нет | очередь сохраняется для повтора | — |

Блокирующий verdict пишется в `.nocowboy/audit/batch-review.json` с
per-item ledger'ом. `priorBatchReviewGate` отказывает новому батчу, пока
затронутые item'ы не придут на re-review; повторная ревизия **тех же** item'ов
разрешена — это и есть remediation. Нечитаемый ledger — отказ с именем файла,
а не неявный pass.

## Budget и кэш

- scope = per-item диффы + AC/verify + findings item-review + shared contracts,
  не весь репозиторий;
- `maxBytes` (120 000), `maxItemDiffBytes` (40 000), `maxCostUsd` (3),
  `maxSpecialists` (2);
- превышение байт обрезает дифф item'а или выбрасывает его целиком, и это
  **названо** в `scope.dropped`; `scope.bytes` не превышает `maxBytes`;
- специалисты выбираются из видов контрактов (security / api-db / i18n), не
  больше двух, приоритет фиксирован;
- кэш — `hash(combined diff + contracts) + model`; `skipped` и `unchecked` не
  кэшируются; ответ без модели не воспроизводится.

## Точки кода

| Путь | Ответственность |
| --- | --- |
| `src/nocowboy/audit/batch-review/contracts.ts` | извлечение контрактов из диффа, пересечения по item'ам |
| `src/nocowboy/audit/batch-review/interaction.ts` | зона взаимодействия, причины, `checked[]` |
| `src/nocowboy/audit/batch-review/scope.ts` | bounded combined diff, hash, бюджет, выбор специалистов, промпт |
| `src/nocowboy/audit/batch-review/reviewer.ts` | evidence gate, consequence, backlog-тикеты |
| `src/nocowboy/audit/batch-review/cache.ts` | файловый/память кэш по scope+model |
| `src/nocowboy/audit/batch-review/index.ts` | оркестрация `runBatchReview`, verdict, рендер |
| `src/nocowboy/audit/batch-review/production.ts` | durable ledger, prior-gate, completion-evidence, reader |
| `src/nocowboy/audit/batch-review/live.ts` | production-агент на модели `audit.semantic` |
| `src/nocowboy/audit/batch-review/wiring.ts` | сборка агента из конфига проекта |
| `src/nocowboy/roadmap/merge-queue.ts` | seam `review` — после зелёного stack, до первого merge |
| `src/nocowboy/roadmap/task-worktree.ts` | combined diff по worktree-дереву (включая незакоммиченное), вызов seam, рендер verdict'а |
| `src/nocowboy/roadmap/auto-merge.ts` | проброс seam в drain, remediation затронутых item'ов |
| `src/tool/review_verdict.ts` | production-вход: verdict reviewer'а запускает merge и batch-review |
| `src/nocowboy/tool/worktree.ts` | `queue` для обоих runner-режимов, вывод verdict'а |
| `src/nocowboy/roadmap/audit.ts` | completion-audit: требует записанный `pass`/`skipped` для каждого реального merge |

Один queue-run может разбить батч на несколько окон (общий файл/сосед). Review
запускается **один раз** на весь батч при первом зелёном окне: item из другого
окна всё ещё может переименовать контракт, который использует это окно.
Следующие окна переиспользуют verdict и не платят второй раз.

## Тесты

- `test/nocowboy/audit/batch-review/interaction.test.ts` — извлечение всех семи
  видов контрактов, removed-строки, per-file разбор combined diff, JSON-locale,
  общий файл, общий сосед, `depends_on`, pairing только затронутых item'ов,
  skip с причиной, а также consequence wiring: blocking → `allowMerge:false`,
  `allowNextBatch:false`, `reopen[]` из `affectedItems[]`; hypothesis не
  re-open'ит; `unchecked` отказывает; merge-queue seam (порядок
  verify → review → merge, отказ без merge, нет review на красном stack);
- `test/nocowboy/audit/batch-review/batch-review.test.ts` — 0 LLM на skip и
  single-item, отказ broken factory, evidence gate, blocking/hypothesis/
  non-blocking consequence движка, специалисты и их провал, бюджет и обрезка,
  кэш по модели, durable prior-gate и remediation, ledger,
  completion-evidence, реальный `finishQueue`: блокировка батча, затем merge
  после remediation; отдельный `finishQueue`-тест читает общий i18n-ключ из
  locale JSON в worktree (diff JSON сам по себе не даёт `t(...)`-строк).

## Честные ограничения

- **Completion-gate активен с момента появления ledger'а.** Проект, который
  никогда не запускал `batch-review`, не блокируется: у него нет файла, и
  completion-audit не выдумывает evidence. Как только файл появился, каждый
  реальный merge (`review.merged_sha`) требует своего `pass`/`skipped`;
  legacy-merged item'ы без записи будут возвращены в `in_progress`. Сброс —
  удалить `.nocowboy/audit/batch-review.json` (путь назван в тексте ошибки).
- **Проверка цитаты — по post-image.** Строка, удалённая item'ом, не обязана
  присутствовать в worktree/trunk; для неё evidence принимается без сверки
  (файла с такой строкой уже нет). Это задокументированное ограничение, а не
  скрытый pass.
- **Модель по умолчанию.** Если `audit.semantic` не задан, используется
  стандартная модель проекта; это отличается от worker/reviewer не гарантией,
  а конфигурацией. Для реального «другого взгляда» задайте
  `audit.semantic.model` или `audit.semantic.agent`.
- **Один review на queue-run.** Item, перебазированный после review в том же
  прогоне, не пере-reviews: его patch не менялся, менялась только база.
  Review покрывает все item'ы прогона, включая тот, который более позднее окно
  может изолировать по своему verify; находка про изолированный item всё равно
  остановит очередь. Это консервативно: лучше лишний отказ, чем пропущенный
  конфликт.
- **Fallback «после merge» не реализован отдельно.** Выбран предпочтительный
  путь — review внутри проверенного stack до trunk; «следующий батч ждёт»
  обеспечивает durable prior-gate, а не второй проход после merge.
- **Multi-runner.** Гейт передаётся через `finishStack` из tool-слоя; verdict
  последнего окна доступен в `FinishQueueResult.batchReview`, но multi-runner
  `DrainResult` его пока не возвращает отдельным полем — текст ошибки/очереди
  остаётся источником для кондуктора.
- **Ручной `worktree finish` идёт мимо очереди.** Он вызывает `finish`
  напрямую и не пишет verdict; такой merge останется без записи в ledger'е и
  completion-audit вернёт его в `in_progress`. Штатный путь — verdict
  reviewer'а / `worktree queue`, где запись обязательна.
- **Код не правится автоматически.** Blocking finding только снимает APPROVED
  и убирает item из очереди; исправление и повторный review — работа
  кондуктора/worker'а, как и требует контракт.
