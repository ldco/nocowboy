# Audit orchestrator (`audit-orchestrator`)

> Roadmap id: `audit-orchestrator` — статус ведётся в `docs/roadmap.json`.
> Release: v1.27.0. Человекочитаемая пара к
> `packages/opencode/src/nocowboy/audit/orchestrator.ts` и
> `packages/opencode/test/nocowboy/audit/orchestrator.test.ts`.

## Description

Домены аудита (`design`, `security`, `legal`, code-quality, StackPack'и,
семантические ячейки, `batch-review`) существовали по отдельности. Не было
одного запуска: «полный аудит» собирался вручную из нескольких команд, каждая
со своим бюджетом и своим отчётом. Оркестратор — это один прогон, один бюджет,
один артефакт на домен, прогресс, отмена и resume.

Оркестратор не переписывает домены. Оба режима вызывают **реальные точки
входа**: `runFullAuditReport` (единственный рендерер проектного и completion
отчёта) и `RoadmapAudit.run` (промоушен `merged → done`). Сам модуль владеет
только тем, чего нет у доменов: ограниченная конкурентность, общий бюджет,
прогресс, отмена без битого отчёта, атомарная запись и resume по чекпоинту.

| домен | LLM | что запускает | артефакт | roadmap |
|---|---|---|---|---|
| `project` | да (политика моделей) | `runFullAuditReport({ audit: true })`: правила и language packs, code-quality, security, legal, design, StackPack'и, профиль NoCowboy, роутнутые семантические ячейки (`security`, `api-db`, `ui-ux`, `design`, `a11y`, `perf`, …) | `docs/audit/<date>-project-audit.md` | **не меняет** |
| `completion` | **строго 0** | `runFullAuditReport({ completion: true })` (scan-only + агрегат `batch-review`) и `RoadmapAudit.run({ mode: "full", codeAudit: false, fullReport: false })` (`verify-roadmap --all`) | `docs/audit/<date>-completion-audit.md` | **единственный**, кто промоутит `merged → done` |

Completion-домен не имеет model-seam вообще. Семантика для него — это уже
записанные вердикты `batch-review` и проектный аудит; новый LLM-проход в
completion-аудите невозможен by construction. Тест подаёт агенту, который
бросает исключение при вызове, и доказывает, что он не вызван.

`project-audit` — измерение, а не переход состояния: он не трогает ни
`docs/roadmap.json`, ни `docs/backlog/`. `completion-audit` — наоборот:
`RoadmapAudit.run` выполняет verifier и промоутит прошедшие merged-элементы.

## Бюджет, конкурентность, прогресс

Один `createBudgetGovernor` на весь прогон: один `AbortController`, один
таймер, одни счётчики. Домен не может потратить полный лимит в одиночку —
`charge()` из любого домена виден обоим.

| лимит | значение по умолчанию | что делает при превышении |
|---|---|---|
| `maxDurationMs` | 30 минут | таймер абортит сигнал, не начатые домены — `skipped` |
| `maxTokens` | 2 000 000 | `charge()` фиксирует `tokens`, не начатые домены — `skipped` |
| `maxCostUsd` | 5 USD | `charge()` фиксирует `cost`, не начатые домены — `skipped` |

Превышение — **управляемая остановка, а не зависание**: не начатый домен
получает статус `skipped` с причиной, завершившийся — `budget`; итоговый
`exitCode` = 2 (INCOMPLETE), а не 0. Готовый артефакт завершившегося домена
всё равно пишется — это честное измерение того, что успели проверить.

Конкурентность ограничена: `runBounded` держит не больше `concurrency`
одновременных доменов. По умолчанию — столько, сколько выбрано доменов
(`--all` → 2). `--concurrency 1` сериализует прогон.

Прогресс — строка на событие домена (`audit project: start — …`,
`audit completion: completed — <path>`), поэтому длинный прогон не молчит.

## Отмена и атомарность

Каждый домен рендерит документ **в память**; оркестратор пишет его только
после успешного завершения домена, через `writeAtomic` из `full-report.ts`:
временный файл рядом с целевым, затем `rename`. Отмена (сигнал пользователя,
дедлайн, превышенный лимит) означает «не писать»: временный файл удаляется,
предыдущий отчёт остаётся нетронутым, битого `-project-audit.md`/
`-completion-audit.md` не появляется. Отмена, пришедшая в момент завершения
домена, тоже выигрывает: `completed` понижается до `cancelled` и не пишется.

## Resume и инкрементальность

Чекпоинт — `.nocowboy/audit/orchestrator-state.json` (git-excluded, как
остальное состояние харнесса):

```json
{ "version": 1, "root": "<abs root>",
  "domains": { "project": { "fingerprint": "<sha256>", "report": "docs/audit/…",
                            "at": "<iso>", "usage": { "tokens": 0, "costUsd": 0 },
                            "llmCalls": 0 } } }
```

Отпечаток дерева — `sha256(root, date, HEAD, status)`, где `status` это
`git status --porcelain -- . ':(exclude)docs/audit' ':(exclude).nocowboy/audit'`.
Исключения обязательны: оркестратор сам пишет артефакт в отслеживаемый
`docs/audit/` (и чекпоинт/cache в `.nocowboy/audit/`), поэтому «сырой» статус
после прогона показывал бы `?? docs/audit/<date>-…` и отпечаток, снятый до
записи, не совпал бы никогда — каждый домен перезапускался бы и платил
агентный проход дважды. Отпечаток считает дерево, которое аудит реально
измерял: выходы самого прогона в него не входят, а настоящая правка
(незакоммиченный исходник, новый коммит, другая дата) — входит и инвалидирует
запись. Домен пропускается (`resumed`), только если отпечаток тот же, что у
прогона, который его завершил, и артефакт существует. Упавший домен в
чекпоинт **не пишется**, поэтому падение нельзя принять за завершение.
Чужой/битый чекпоинт — холодный старт, а не ошибка: это производное состояние.

Инкрементальность здесь — на уровне домена и дерева: завершённый домен на
неизменённом дереве не перезапускается. Пер-файловый кеш — это
`workflow-cache.ts`, и он намеренно не подключён в этот путь (единственный
рендерер `runFullAuditReport` владеет набором опций скана).

## Автозапуск после roadmap-прогона

Completion-артефакт уже пишется автоматически после завершённого
roadmap-прогона: `RoadmapAudit.run` при `scope: "all"` и не прерванном прогоне
вызывает `runFullAuditReport({ audit: false, completion: true, review })`, где
`review` — сводка `review-quality` этого прогона. Это 0 LLM: verifier +
детерминированный скан + уже записанные вердикты. Проверяется
`packages/opencode/test/nocowboy/roadmap-audit-tool.test.ts`
(`writes docs/audit/<date>-completion-audit.md with the real runner`).

Он-деманд путь `audit full --completion` идёт через оркестратор: тот же
scan-only рендерер плюс `verify-roadmap --all` (`mode: "full"`,
`codeAudit: false`, `fullReport: false`) и дописывает
`## Roadmap verification and promotion` (кто промоутится/возвращён/переоткрыт).

## CLI

```
nocowboy audit full --all                 # project + completion, один бюджет
nocowboy audit full --project             # только проектный аудит (LLM по политике)
nocowboy audit full --completion          # только completion (0 LLM, промоутит)
```

| флаг | смысл |
|---|---|
| `--concurrency N` | сколько доменов одновременно |
| `--max-duration-ms N` | потолок по времени |
| `--max-tokens N` | потолок по токенам |
| `--max-cost-usd N` | потолок по деньгам |
| `--resume` / `--no-resume` | продолжать завершённые домены (по умолчанию да) |
| `--date YYYY-MM-DD` | детерминированная дата артефакта |
| `--audit` / `--no-audit` | агентный проход в project-домене (по умолчанию да) |
| `--attestations <file>` | вердикты независимого верификатора (project) |
| `--legal-attestations <file>` | аттестации 152-ФЗ (project) |

Оркестратор владеет целым вердиктом, поэтому флаги одиночного workflow-прогона
с ним несовместимы и отклоняются до старта: `--update-baseline`, `--language`,
`--report`/`--out`, `--puppetmaster`. `--semantic`, `--attestations` и
`--legal-attestations` требуют project-домен: completion-прогон никогда не
запускает модель. Агент project-домена резолвится тем же
`resolveAuditAgent` (политика моделей, egress, spend), что и `audit full`.

## Конфиг

```json
{
  "audit": {
    "orchestrator": {
      "domains": ["project", "completion"],
      "concurrency": 1,
      "max_duration_ms": 1800000,
      "max_tokens": 2000000,
      "max_cost_usd": 5,
      "resume": true
    }
  }
}
```

Невалидная политика (неизвестный домен, отрицательный лимит) — громкая
ошибка, а не молчаливый запуск с дефолтами. Читается через тот же шов, что
`audit.semantic`/`audit.verify` (`withAuditConfig` в
`audit/semantic/settings.ts`).

## Code points

```
packages/opencode/src/nocowboy/audit/orchestrator.ts
  ORCHESTRATOR_DOMAINS, OrchestratorDomainId      два домена, не путать с routing-доменами
  createBudgetGovernor, DEFAULT_AUDIT_BUDGET      один общий бюджет и его лимиты
  orchestratorSettingsFromConfig                  audit.orchestrator (структурно, без схемы)
  createProjectAuditDomain                        реальный runFullAuditReport({ audit })
  createCompletionAuditDomain                     scan-only отчёт + RoadmapAudit.run + агрегат
  aggregateBatchReview, toAuditReportReview       cross-run сводка вердиктов batch-review
  renderRoadmapSection                            секция промоушена в completion-артефакте
  runBounded                                      ограниченная конкурентность
  treeFingerprint                                 sha256(root, date, HEAD, git status)
  runAuditOrchestrator                            бюджет / прогресс / отмена / resume
  formatAuditOrchestratorResult                   вывод CLI/TUI
packages/opencode/src/nocowboy/audit/full-report.ts
  writeAtomic (export)                            одна атомарная запись для обоих артефактов
  fullAuditReportPath / completionAuditReportPath пути артефактов в одном месте
packages/opencode/src/nocowboy/roadmap/audit.ts
  AuditInput.codeAudit                            оркестратор уже сделал скан — не платить дважды
packages/opencode/src/nocowboy/roadmap/review-quality.ts
  listReviewQualityRuns                           какие прогоны знает хранилище
packages/opencode/src/nocowboy/audit/semantic/settings.ts
  withAuditConfig (export)                        один шов загрузки конфига
packages/opencode/src/config/config.ts
  audit.orchestrator                              схема и описание
packages/opencode/src/cli/cmd/audit.ts
  runOrchestratedAudit                            --all / --project / --completion
packages/opencode/test/nocowboy/audit/orchestrator.test.ts
docs/features/audit-orchestrator.md
```

## Tests

`packages/opencode/test/nocowboy/audit/orchestrator.test.ts` (22 теста):

- домены: ровно `project`/`completion`, неизвестный отклонён; невалидный
  `audit.orchestrator` бросает;
- `project` пишет `-project-audit.md` через общий рендерер и не меняет
  `docs/roadmap.json`; модель уходит только в report-runner, completion её не
  получает;
- `completion` — 0 LLM при агенте, который бросает; агрегирует вердикты
  **двух** прогонов `batch-review` (`run-a, run-b`), пишет
  `## Review verdicts (aggregated, no new LLM pass)` и
  `## Roadmap verification and promotion`;
- провалившийся скан не запускает roadmap-verifier и ничего не промоутит
  (fail closed);
- бюджет: превышение токенов/денег — управляемая остановка (`skipped`,
  exit 2), а не зависание; истёкшее время абортит in-flight домен; оба домена
  тратят один бюджет; отрицательный лимит отклонён до старта;
- отмена: ничего не пишет, предыдущий отчёт цел, `.tmp` не остаётся; поздно
  завершившийся домен после отмены тоже не пишется; уже аборченный сигнал не
  стартует домен;
- resume: неизменённое дерево → `resumed` без повторного вызова; новый HEAD →
  повторный прогон; упавший домен не записан; чужой чекпоинт игнорируется;
  отпечаток покрывает HEAD, рабочее дерево и дату. Инвариант «отпечаток
  переживает собственный артефакт» доказан на **реальном** git-репозитории:
  `git init` → commit → прогон пишет `docs/audit/<date>-project-audit.md` →
  второй прогон `resumed` без повторного вызова домена; затем незакоммиченный
  `src/a.ts` снова инвалидирует отпечаток. Отдельный юнит-тест пинует, что
  pathspec статуса содержит оба `:(exclude)`;
- агрегат без хранилища — пустой, а не ошибка; `toAuditReportReview` пустого
  агрегата — `undefined`;
- вывод CLI/TUI называет домен, вердикт, артефакт и число LLM-вызовов;
  отсутствие детерминированной даты — отчётная ошибка, не throw.

Запуск:

```
cd packages/opencode && bun test test/nocowboy/audit/orchestrator.test.ts
cd packages/opencode && bun run typecheck
```

## Honest limitations

- **Два скана при `--all`.** По умолчанию project и completion идут
  параллельно, и каждый платит свой полный скан (разные артефакты, разные
  вердикты). `--concurrency 1` сериализует прогон, но общего скана с двумя
  выходами пока нет — это честная цена двух независимых режимов.
- **Бюджет проверяется на границах домена.** Длительный скан не прерывается
  посреди файла: сигнал доходит до `runFullAuditReport`, который проверяет его
  до и после workflow. Отмена не оставляет битого отчёта, но и не мгновенна.
- **Resume грубый.** Отпечаток — всё дерево, поэтому один изменённый файл
  перезапускает домен целиком. Пер-файловой инкрементальности в этом пути нет
  (workflow-кеш принадлежит одиночному `audit full`).
- **Выходы прогона не входят в отпечаток.** `docs/audit` и `.nocowboy/audit`
  исключены: правка уже закоммиченного отчёта аудита не инвалидирует resume —
  это выход, а не измеряемое дерево. Промоушен completion-домена создаёт
  коммит и двигает HEAD, поэтому completion-домен после успешного промоушена
  законно перезапускается; resume экономит агентный (LLM) проход project-
  домена, а не детерминированный скан completion.
- **Completion не промоутит при провалившемся скане.** Это намеренный fail
  closed: `exitCode != 0` скана означает «код не доказан», verifier не
  запускается, ничего не промоутится; артефакт всё равно пишется и говорит об
  этом.
- **Roadmap-секция дописывается оркестратором.** Остальной документ —
  единственный рендерер `release-report`; секция промоушена — это данные
  `AuditRun`, которые рендерер отчёта не получает. Два писателя в один файл не
  появляются: секция рендерится в память и пишется одним `writeAtomic`.
- **Модель — политика, а не оркестратор.** Какой моделью идут роутнутые
  ячейки, решает `audit.policy`/`resolveAuditAgent`; оркестратор только не
  даёт completion-домену никакого агента. `--no-audit` делает project-домен
  scan-only и честно называет это в отчёте.
- **Чекпоинт — производное состояние.** Битый или чужой файл — холодный
  старт; удаление файла безопасно, но повторяет работу.
- **Автозапуск — в roadmap-аудите, не здесь.** `RoadmapAudit.run` пишет
  completion-артефакт после прогона; оркестратор не дублирует этот механизм,
  чтобы два рендерера не писали один путь.
