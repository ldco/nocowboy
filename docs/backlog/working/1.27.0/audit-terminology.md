# Audit terminology

> Релиз v1.27.0. Устаканить словарь: `review`, `merge-gate`, `completion-audit`, `project-audit`, `scan`, `verify`. Сейчас одно слово «audit» означает и 0-LLM скан, и релизный гейт, и кнопку, а `in_review` исторически означал «смержено, ждёт audit #2».

## Контекст

В коде и UI смешаны четыре разных вещи:

- `audit #1` — детерминированный per-merge гейт (0 LLM);
- `audit #2` — детерминированный whole-roadmap гейт (0 LLM), промоутит `merged → done`;
- «Full audit» / `/audit` — кнопка, сейчас тоже детерминированный скан (0 LLM);
- `review` — LLM-ревью агентом, но в разных местах это и item-review, и `/local-review` diff, и `worktree review` (отметка статуса), и ревью после фикса.

Плюс историческая ловушка: `status.ts:44` — «Legacy "review" meant merged work awaiting audit #2». Сейчас `in_review` = reviewer ещё проверяет (до merge), `merged` = код в trunk, ждёт audit #2.

**Короткая формула:**
- `item-review` — LLM **до** merge, item против AC;
- `merge-gate` — **0 LLM после** merge, changed files + one-hop;
- `batch-review` — **LLM** после merge батча (или на integration branch до trunk), combined diff + interaction zone + shared contracts;
- `completion-audit` — **0 LLM**, **весь roadmap**, агрегирует `batch-review` verdicts, промоутит `merged → done`;
- `project-audit` — **agent/scan**, **весь проект**, ad-hoc по кнопке, ничего не промоутит;
- `diff-review` — LLM, только diff, advisory.

## Канонический словарь

| Термин | LLM | Когда | Scope | Следствие | Артефакт |
|---|---:|---|---|---|---|
| **item-review** | да | до merge, в worktree item'а | item против AC/spec | APPROVED / REJECTED; без правок кода | вердикт reviewer в чате/review trail |
| **merge-gate** (бывш. audit #1) | **0** | при merge | changed files + one-hop; post-merge level-A verify + merge integrity | merge/merged разрешён или отклонён | запись в review trail; без отдельного отчёта |
| **batch-review** | **да** | после merge батча (или на integration branch до trunk) | combined diff батча + one-hop interaction zone + shared contracts (types/API/DB/i18n/permissions) | блокирует следующий батч/merge; re-open затронутых item'ов | вердикт reviewer + findings |
| **completion-audit** (бывш. audit #2) | **0** | когда roadmap-прогон исчерпан | все merged/done фичи + full scan + `batch-review` verdicts | `merged → done` или возврат в `in_progress`; single-flight | `docs/audit/<date>-completion-audit.md` (+ sidecars) |
| **project-audit** (кнопка) | да (Codex-level), сейчас 0 | в любой момент, ad-hoc | весь проект на текущем HEAD | ничего не промоутит; findings → triage | `docs/audit/<date>-project-audit.md` (+ JSON/SARIF) |
| **diff-review** (`/local-review`) | да | в любой момент | diff ветки / uncommitted | advisory; не гейт; фикс — отдельный шаг | ревью в чате; без файла |
| **scan** | **0** | перед агентом/по запросу | правила, graph, packs, assets | findings/coverage | отчёт скана |
| **verify** / **test** | **0** | перед merge и в completion-audit | тесты, typecheck, lint, verify-директивы | pass/fail | вывод команд |

**Инварианты:**
1. Слово `audit` не применяется к 0-LLM прогону. 0-LLM — это `scan`/`verify`/`merge-gate`/`completion-audit` (гейт), но не «аудит».
2. `review` — только LLM-ревью. `worktree review` — это не ревью, а смена статуса `in_review`; в UI называть «item review started».
3. `completion-audit` не запускается на каждую фичу: только когда `merged > 0`, `inReview = 0`, `inProgress = 0`, `ready = 0` (или preflight/boundary).
4. `project-audit` не меняет roadmap; `completion-audit` — единственный, кто промоутит в `done`.
5. `completion-audit` **не делает новый LLM-проход**: семантику батча даёт `batch-review`; полный LLM-аудит — `project-audit`.
5. `merge-gate` не является LLM-ревью. После merge **item'а** LLM-ревью нет; `batch-review` — LLM после **батча**, не после каждого item.

## Статусы roadmap

| Статус | Значение | Кто переводит |
|---|---|---|
| `in_progress` | item в работе | worker/conductor |
| `in_review` | **item-review** идёт (reviewer, до merge) | `worktree review` |
| `merged` | код в trunk, **ждёт completion-audit** | harness finish |
| `done` | completion-audit прошёл | только completion-audit |

Не называть `merged` «reviewed»: ревью было до merge, а `merged` ждёт именно completion-audit.

## Переименования

| Где | Сейчас | Канон |
|---|---|---|
| CLI | `audit full` (0-LLM) | `scan full` |
| CLI | `audit` (agent, после Codex-level) | `project-audit` |
| CLI | `roadmap-audit` | `completion-audit` |
| TUI | `audit.full` / «Full audit» | `project.audit` / «Project audit» |
| TUI | `session.roadmap` | без изменений («Finish roadmap») |
| Код/комментарии | `audit #1` | `merge-gate` |
| Код/комментарии | `audit #2` | `completion-audit` |
| Документы | `audit full` как «аудит» | `scan` или `project-audit` — по смыслу |
| Отчёт | «Full audit report» | «Project audit report»; completion — «Completion audit report» |
| Путь отчёта | `docs/audit/<date>-audit.md` для обоих | `docs/audit/<date>-project-audit.md` и `docs/audit/<date>-completion-audit.md` (не перезаписывать друг друга) |
| `status.ts` legacy-текст | «review meant merged» | убрать/переписать: `merged` = awaiting completion-audit |

`/local-review` и `/local-review-uncommitted` остаются, но в документации — `diff-review`.

## Что делает

1. Создать canonical `docs/reference/audit-terminology.md` (после docs-lifecycle) и сослаться из `AGENTS.md`.
2. Переименовать CLI/TUI/отчёты по таблице; добавить алиасы только на один релиз, затем удалить (zero legacy: алиасы не остаются).
3. Переписать комментарии/доки: `audit #1` → `merge-gate`, `audit #2` → `completion-audit`; убрать legacy-смысл `review`.
4. Обновить `docs/backlog/1.27.0/audit-orchestrator.md`, `audit-codex-level.md`, `audit-release-acceptance.md` под словарь.
5. Тесты: UI/CLI содержат канонические названия; `rg` по `audit #1|audit #2` в user-facing тексте = 0; `audit` не маркирует 0-LLM прогон.

## Точки кода

- `packages/opencode/src/nocowboy/roadmap/audit.ts` — completion-audit
- `packages/opencode/src/nocowboy/roadmap/task-worktree.ts` — merge-gate (audit diff + level A + merge integrity)
- `packages/opencode/src/nocowboy/tool/worktree.ts` — `auditIfDrained`, statuses
- `packages/opencode/src/cli/cmd/audit.ts` — scan/audit split
- `packages/opencode/src/nocowboy/autopilot/command.ts` — `/audit`, `/roadmap-audit`
- `packages/opencode/src/nocowboy/cli/cmd/tui/app.tsx` — `audit.full`, `session.roadmap`
- `packages/opencode/src/nocowboy/roadmap/status.ts` — legacy `review` comment
- `docs/backlog/1.27.0/audit-codex-level.md`, `audit-orchestrator.md` — словарь

## AC

- [ ] `docs/reference/audit-terminology.md` существует; словарь из §«Канонический словарь» зафиксирован; ссылка из `AGENTS.md`.
- [ ] CLI/TUI используют `scan` / `project-audit` / `completion-audit` / `merge-gate` / `item-review`; алиасы удалены после одного релиза.
- [ ] `audit` не используется для 0-LLM прогона; `scan`/`verify` — явно.
- [ ] `batch-review` определён и отделён от `item-review` / `merge-gate` / `completion-audit`; в UI/CLI нет смешения.
- [ ] `merged` описан как «ожидает completion-audit»; legacy-смысл `review` удалён.
- [ ] Отчёты: «Project audit report» vs «Completion audit report»; пути различаются (`-project-audit` / `-completion-audit`) и не перезаписывают друг друга; `merge-gate` не пишет отдельный отчёт.
- [ ] `rg -n "audit #1|audit #2"` в user-facing тексте/UI = 0; в коде — канонические имена.
- [ ] `audit-orchestrator.md`, `audit-codex-level.md`, `audit-release-acceptance.md` используют один словарь.
- [ ] Тесты на UI-лейблы/команды; `bun run typecheck` — зелёный.

**Priority:** P1

**Version при импорте:** v1.27.0
