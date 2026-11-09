# Codex-level audit

> Релиз v1.27.0. **Аудит — это анализ агентами. 0-LLM прогон — это verify/scan, а не аудит.** Зависит от `docs/backlog/1.26.0/audit-context-engine.md`: без реального контекста кода агент не может найти логические баги, только догадываться.

## Терминология (обязательна)

| Слой | LLM | Что делает | Как называется |
|---|---:|---|---|
| Testing / verification | **0** | тесты, typecheck, lint, `verify-roadmap` по verify-директивам | `verify` / `test` |
| Static scan | **0** | детерминированные правила, language packs, graph, assets, boundaries, duplication | `scan` |
| Audit | **да** | агенты читают реальный код + требования, строят гипотезы, проверяют, дают evidence | `audit` |
| Review | **да** | агент проверяет diff/item против AC | `review` |

**Инвариант:** 0-LLM прогон нельзя называть аудитом. `audit full` / `audit-ci --full` в текущем коде — это **scan + verify**, а не audit. Кнопка «Full audit» обязана запускать агентный аудит, а не детерминированный скан.

## Что уже запланировано в 1.26.0 — не дублировать

| Тикет | Роль |
|---|---|
| `docs/backlog/1.26.0/audit-context-engine.md` | реальный контекст кода: сниппеты, call chains, diff, тесты, типы, docs, конфиг; бюджет/redaction |
| `docs/backlog/1.26.0/audit-semantic-live-agent.md` | production semantic-агент сам проходит подсистемы, без внешнего verdict-файла |
| `docs/backlog/1.26.0/audit-semantic-live-verifier.md` | adversarial verifier сам запускается (другой агент/модель, read-only, evidence+repro) |
| `docs/backlog/1.26.0/audit-semantic-corpus.md` | corpus clean/defect, precision/recall для LLM-находок |

Этот тикет — **зонтик и недостающий слой**, а не замена этим четырём. Он добавляет: терминологию `verify`/`scan`/`audit`/`review`, requirements-слой, дефолтное включение аудита в `project-audit` (кнопка), агрегацию `batch-review` в `completion-audit` и требование `requirementId` в каждой находке.

## Проблема

1. **Semantic-пасс запрещает исходный код.** `semantic/prompt.ts` прямо говорит: «You receive a knowledge-graph slice, not file contents». По такому входу нельзя найти логические баги — это и есть главный разрыв с Codex-ревью (`docs/backlog/1.26.0/audit-context-engine.md`).
2. **Дефолтный full audit — детерминированный.** `audit full`, кнопка `/audit`, `runFullAuditReport` и audit #2 идут через `runAuditWorkflow` **без** semantic (`release-report.ts:804`, `merge-gate.ts:254-265`). Semantic включается только `--semantic --semantic-output <verdicts.json>`.
3. **Audit #2 не является аудитом.** `scripts/audit-ci.ts --full` — детерминированный merge gate; он не запускает агентов и не читает требования.
4. **Требования не подаются.** Нет маппинга `требование → подсистема/символы/файлы` из `AGENTS.md`, canonical docs, `docs/roadmap.json` AC/verify, ADR, ProjectProfile/StackPack.
5. **LLM-слои есть, но не тот уровень:**
   - `reviewer` агент — item-level, против AC, не весь код;
   - `/local-review` — diff-level, не весь код;
   - semantic — subsystem-level, opt-in, только graph-метаданные.
6. **Итог:** Codex-level аудита (весь код + требования + агентное рассуждение + evidence + adversarial verification) сейчас **нет**. Есть части, но не система. План уже разложен на 1.26.0 (context engine, live agent, live verifier, corpus) — но он **не в trunk**: `audit/context` отсутствует, `--semantic` требует внешний verdict-файл, `audit verify` требует attestations.

## Codex-level bar

Аудит считается Codex-level, только если:

- агент читает **реальный код** (сниппеты, call chains, тесты, типы, docs, конфиг), а не только graph-метаданные;
- агент знает **требования** (AGENTS.md, canonical docs, AC/verify, ADR, ProjectProfile/StackPack);
- каждая находка имеет `file:line`, цитату/evidence, reasoning и repro;
- adversarial verifier подтверждает гипотезу; `confirmed` / `hypothesis` / `unchecked` различаются;
- coverage честный: непроверенное — `unchecked`, не `clean`;
- есть бюджет и resume; unchanged-зоны не тратят токены;
- артефакт пригоден для человека и triage: `docs/audit/<date>-project-audit.md` + JSON/SARIF;
- аудит **не чинит** код и не импортирует backlog: findings → triage → backlog-тикет.

## Specialist matrix: domain × stack, а не «агент на файл»

Идея «свой агент на специальность» правильная, но только как **матрица**, а не как запуск всех специальностей по всему коду.

- **ProjectProfile** (1.26.0 `audit-stack-packs.md`, `audit-puppetmaster-profile.md`) детектит стеки, фреймворки, модули, runtime, infra, legal-режим и нативные гейты.
- **Domain registry** (специальности): security, ui/ux, design, a11y, api/db, devops/infra, perf, deps, code-quality, legal/152-ФЗ, docs/config, RISE, MCP hygiene.
- **StackPack registry** (базовый список уже есть): SvelteKit/Svelte 5, Node 26/TS, Bun/Effect/TUI, SQLite/Postgres, Docker/Traefik/Ansible, Python/Go/Rust, Tauri, Mobile (Capacitor/Flutter/RN), JVM, PHP, Ruby, .NET, Elixir/Phoenix.
- **Routing matrix**: путь/модуль → применимые `domain × stack`. Пример:
  - `src/routes/**`, `src/lib/components/**` → ui/ux + design + a11y + svelte + perf;
  - `src/lib/server/**`, `src/routes/api/**` → security + api/db + node/sveltekit-server + perf;
  - `ansible/**`, `Dockerfile`, Traefik, CI → devops/infra + security;
  - `docs/**`, config, i18n, consent → docs/config + legal/152-ФЗ;
  - `packages/opencode/src/**` (NoCowboy) → security + api/db + devops + perf + code-quality + MCP hygiene + TUI/UX.
- **Agent = domain prompt + stack pack + requirements + code context + deterministic findings.** Это не N захардкоженных агентов: один `auditor` role, специализация — через pack; модель/бюджет/права можно пиновать per-domain в `audit.domains.<name>`.
- **Scan first.** Детерминированные проверки (axe/контраст, CVE/deps, perf-budget, dead code, boundary, duplication) идут до LLM; агент получает только judgment-часть.
- **Budget/concurrency/incremental.** Параллельно с лимитом; бюджет на домен; кэш по hash(subsystem + packs + requirements); unchanged-зоны пропускаются.
- **Coverage.** Каждая применимая клетка матрицы либо отработала, либо названа `unchecked`; «нет специалиста/пака» ≠ clean.

**Не делать:** агент на файл; все домены на всём коде; дублирующиеся находки из разных доменов (dedupe по stable id); LLM для style/naming/formatting.


1. **Context engine (предусловие, 1.26.0).** `audit/context/*`: сниппеты изменённой зоны, call chains, diff, релевантные тесты, типы, docs, конфиг; framework-aware; бюджет; redaction; hash для кэша. Без него аудит — гадание.
2. **RequirementsContext.** `audit/requirements/*`: извлечение требований с стабильными id (`req.csrf.all-mutations`, `req.admin.public-isolation`, …); mapping requirement → subsystem/symbols/files; несмапленное = `unchecked`.
3. **Agent audit pipeline.** Оркестратор запускает агентов по подсистемам:
   - explorer/reader читает реальный код и требования;
   - аналитик строит гипотезы по классам: logic, race, wrong-condition, broken-invariant, requirement-mismatch, missing-requirement, contradiction;
   - adversarial verifier подтверждает/отклоняет; только confirmed блокирует релиз;
   - никаких style/naming/docs-замечаний — это rule territory.
4. **Дефолтное включение.**
   - `audit full` = агентный аудит по умолчанию (opt-out `--no-audit` только для отладки);
   - `audit diff` = агентный аудит только changed subsystems, с бюджетом;
   - `completion-audit` остаётся **0 LLM**: verifier по всему roadmap + full scan + `batch-review` verdicts; новый LLM-проход не делается. Полный agent audit — это `project-audit` (кнопка/release).
   - `scan` / `verify` остаются 0-LLM и не называются аудитом.
5. **Evidence-инвариант.** Finding обязан нести `requirementId` (если применимо), `file:line`, `evidence[]`, `repro`; validator отбрасывает claim без любого поля.
6. **Coverage.** Отчёт называет проверенные требования/подсистемы и все `unchecked`; exit `2` = incomplete, не `clean`.
7. **Бюджет / resume / incremental.** Лимиты tokens/calls/wallMs/symbols/edges; кэш по hash(code context + requirements); resume; отмена не пишет частичный отчёт.
8. **Quality gate.** Corpus clean/defect по доменам и StackPack'ам; precision/recall/FPSR; релиз не проходит ниже цели; регрессия метрик блокирует.
9. **Артефакт.** `docs/audit/<date>-project-audit.md` + JSON/SARIF: scan findings, agent findings, requirement coverage, unchecked zones, budget spent, agent/model identity, adversarial verdicts.
10. **CLI/UI семантика.**
    - `verify` / `scan` — 0 LLM;
    - `audit` — агентный аудит; кнопка «Full audit» запускает именно его;
    - `review` — агентное ревью diff/item.
    Ни один 0-LLM путь не маркируется как audit.

## Точки кода

- `packages/opencode/src/nocowboy/audit/context/*` — новый context engine (1.26.0)
- `packages/opencode/src/nocowboy/audit/requirements/*` — новый requirements extractor/mapping
- `packages/opencode/src/nocowboy/audit/semantic/*` — prompt/runner/validator/pipeline/ledger
- `packages/opencode/src/nocowboy/audit/workflow.ts` — scan/audit split, coverage
- `packages/opencode/src/nocowboy/audit/merge-gate.ts` — diff audit для merge
- `packages/opencode/src/nocowboy/roadmap/audit.ts` — completion-audit: verify + scan + агрегация batch-review verdicts (без нового LLM-прохода)
- `packages/opencode/src/cli/cmd/audit.ts` — `verify`/`scan`/`audit`, `--no-audit`, agent wiring, budget
- `packages/opencode/src/nocowboy/audit/full-report.ts`, `release-report.ts` — артефакт
- `packages/opencode/src/nocowboy/agent/prompt/reviewer*.txt` — reviewer как adversarial verifier
- `AGENTS.md`, canonical docs, `docs/roadmap.json` AC/verify — источники требований

## AC

- [ ] `audit full` по умолчанию запускает агентный аудит; `scan`/`verify` — 0-LLM и явно отделены в CLI/UI.
- [ ] ProjectProfile детектит стеки/фреймворки/модули/infra; routing matrix выдаёт только применимые `domain × stack` клетки.
- [ ] Агент собирается как domain prompt + stack pack + requirements + code context; нет агента на файл и нет всех доменов на всём коде.
- [ ] Per-feature `audit diff` запускает только затронутые клетки; полный матрикс — на `project-audit`/release.
- [ ] Coverage называет отработавшие и `unchecked` клетки; дубли находок между доменами дедуплицируются.
- [ ] Context engine (1.26.0) поставляет реальный код, call chains, тесты, типы, docs, конфиг; бюджет и redaction соблюдаются.
- [ ] RequirementsContext извлекает требования из canonical docs/AGENTS/AC/ADR/ProjectProfile с стабильными id; отчёт показывает mapping requirement → subsystem/files.
- [ ] Agent findings без `requirementId`/`file:line`/`evidence`/`repro` отбрасываются; adversarial verifier различает confirmed/hypothesis/unchecked.
- [ ] Unchecked требования/подсистемы названы; incomplete run = exit 2, не `clean`.
- [ ] Бюджет соблюдается; resume работает; unchanged-зона не тратит токены; отмена не пишет частичный отчёт.
- [ ] `audit diff` — только changed subsystems; `batch-review` — на батч; полный agent audit — на `project-audit`/release, не на каждую фичу.
- [ ] `completion-audit` не делает новый LLM-проход: он агрегирует `batch-review` verdicts и запускает 0-LLM verify/scan.
- [ ] Quality gate: corpus по доменам/StackPack'ам; precision/recall/FPSR; релиз блокируется ниже цели.
- [ ] Артефакт `docs/audit/<date>-project-audit.md` содержит scan + agent findings + requirement coverage + unchecked + budget + model identity; JSON/SARIF sidecars.
- [ ] Ни один 0-LLM прогон не называется аудитом; «Full audit» кнопка запускает agent audit.
- [ ] Тесты: fake agent, validator, coverage, budget, requirements mapping, context bounds; e2e на PM4 и NoCowboy.
- [ ] `bun run typecheck`, профильные тесты — зелёные.

## Порядок

0. `DOC-01`/`H-DOC-01` — canonical docs: без них requirements-слой читает бардак и маппинг требование→код недостоверен.
1. `docs/backlog/1.26.0/audit-stack-packs.md` + `audit-puppetmaster-profile.md` — ProjectProfile/StackPack detection и routing matrix.
2. `docs/backlog/1.26.0/audit-context-engine.md` — реальный контекст кода (предусловие).
3. `docs/backlog/1.26.0/audit-semantic-live-agent.md` — агент запускается сам.
4. `docs/backlog/1.26.0/audit-semantic-live-verifier.md` — adversarial verifier запускается сам.
5. `docs/backlog/1.26.0/audit-semantic-corpus.md` — измеренное качество LLM-находок.
6. `audit-model-policy.md` — модели/egress/бюджет детектора и verifier.
7. `audit-agent-sandbox.md` — read-only, sandbox, prompt injection.
8. Этот тикет — терминология, requirements-слой, дефолтное включение, requirementId/evidence.
9. `audit-batch-review.md` — LLM-review батча.
10. `docs/backlog/1.27.0/audit-orchestrator.md` — оркестратор; должен называть слои `scan` / `audit`, а не смешивать.
11. `docs/backlog/1.27.0/audit-quality-gate.md` — релизный гейт качества аудита.

**Priority:** P1

**Version при импорте:** v1.27.0
