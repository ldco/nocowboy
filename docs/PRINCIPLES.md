# Принципы NoCowboy (Harness Principles)

Не манифест. Каждый принцип — либо **ENFORCED** (его нарушение ломает гейт), либо честно помечен **ADVISORY**. Если принцип нельзя проверить командой — это лозунг, а не принцип.

Три опоры: **Качество · Эффективность · Честность**.

Якоря указаны стабильными идентификаторами (функции, переменные, пути), а не номерами строк: строки дрейфуют, имена — нет.

---

## Честность

### P1. Статус = доказательство — ENFORCED

`DONE` существует только если все `verify`-директивы фичи проходят. Проверяются статусы `done` **и** `in_review` (последние — чтобы аудит мог доказать, что работа в review достойна промоушена).

**Якоря:**
- `scripts/verify-roadmap.ts` → `main()`: активная `done`-фича без прошедшего аудита (`feature.review?.audit?.ok !== true`) отклоняется; `runVerify()` прогоняет каждую директиву; при любом провале печатается машинночитаемая строка `FAIL <id>` и `main()` возвращает `1` (`process.exit(main())`).
- `scripts/lib/roadmap-types.ts` → `AUDITED_STATUSES = ["done", "in_review"]` и `selectVerification()`: в скоуп попадают только фичи с `verify.length > 0`.
- `packages/opencode/src/nocowboy/roadmap/audit.ts` → инвариант промоушена: PASS, не продвинувший **каждый** проверенный in-review пункт (`missing`), принудительно превращается в FAIL — «the state cannot silently diverge».

**Гейт:** `bun run scripts/verify-roadmap.ts --all` (или `roadmap_audit(action="run")`).

**Предотвращает:** ложный DONE, на котором строят дальше.

### P2. Неполное ≠ провал ≠ успех — ENFORCED

Прерванный аудит (SIGKILL/OOM, timeout, cancel) не продвигает и не откатывает пункты: он оставляет их в `in_review` с вердиктом «incomplete».

**Якоря:**
- `audit.ts` → `verifierInterrupted` = `timedOut || cancelled || (code > 128 && code <= 192)` (128+n — смерть от сигнала); `returnOnly` возвращает пустой список при прерывании; предупреждение содержит «its verdict is incomplete, so no in-review item was returned».
- `audit.ts` → `shouldVerifyReviewed`: прерванный верификатор не запускает до-проверку in-review директив и не назначает виновных.

**Гейт:** тот же `roadmap_audit(action="run")`.

**Предотвращает:** инцидент 2026-11-05 (OOM-килл → откат четырёх хороших тикетов → петля перезапусков).

### P3. Причина называет виновника — ENFORCED

Причина падения — машинная строка `FAIL <id>` из stdout верификатора. Хвост `✅`-проходов и stderr (шум `shell-init`) причиной не считаются.

**Якоря:**
- `audit.ts` → `scanFailedIds(stdout, output)`: сначала парсится stdout; `output` — только fallback, когда stdout пуст.
- `audit.ts` → `reason`: при наличии `failedIds` формируется `FAIL <id1>, <id2>` плюс хвост stdout; stderr никогда не становится причиной (`reasonStdout` предпочитает stdout).

**Гейт:** поведение проверяется самим аудитом; строка `FAIL <id>` — контракт `scripts/verify-roadmap.ts`.

**Предотвращает:** `/home/.../.bash_profile` в роли «причины» провала в чужом проекте.

### P4. Один аудит на проект — ENFORCED

Два верификатора на одном дереве делят `build/`, БД и Playwright — это даёт ложные FAIL. Второй запуск обязан ждать.

**Якоря:**
- `audit.ts` → `acquireAuditLock()`, `auditLockDir()` с переопределением `NOCOWBOY_AUDIT_LOCK_DIR`; занятый живым владельцем лок даёт `result.busy`, и `runIfDue` оставляет аудит pending, не записывая попытку.

**Гейт:** `roadmap_audit(action="run")`; конкурентный вызов возвращает busy, а не второй FAIL.

**Предотвращает:** гонку двух верификаторов → ложные FAIL → переоткрытие DONE.

---

## Эффективность

### P5. Цена гейта соответствует решению — ENFORCED

Preflight дешёвый (активный план / только затронутые файлы), полный `--all` — только на финише, когда больше нечего запускать.

**Якоря:**
- `audit.ts` → `runIfDue()`: `scope = summary.actionable.length > 0 ? "active" : "all"`.
- `audit.ts` → `resolveAuditCommand()`: `"active"` → `bun run scripts/verify-roadmap.ts --changed` (активный план), `"all"` → `... --all`.
- `.husky/pre-commit` → `scripts/verify-roadmap.ts --changed="$CHANGED" --no-tests` — level-A аудит только по затронутым путям.
- `scripts/lib/roadmap-types.ts` → `selectVerification()`: режимы `changed` / `active` / `all`.

Замечание о точности: в аудите `"active"` резолвится в bare `--changed` (скоуп активного плана), а файловый таргетинг `--changed=<files>` — это путь pre-commit. Оба дешёвые; полный архив — только `--all`.

**Гейт:** `bun run scripts/verify-roadmap.ts --all` — единственный «полный» вызов; pre-commit и preflight его не делают.

**Предотвращает:** 6.5-минутный фриз и I/O-timeout на каждый preflight.

### P6. Не повторять неудачу на том же состоянии — ENFORCED

Если HEAD и число `done` не изменились с прошлой неудачи, аудит не перезапускается. Новый коммит (merge/fix) переармирует его.

**Якоря:**
- `packages/opencode/src/nocowboy/session/goal.ts` → `auditAttemptNeeded({ pending, inProgress, head, done, last })`: `last.ok === false && last.head === head && last.done === done` → `false` (не запускать).
- `audit.ts` → `runIfDue()` передаёт **plain** `summary.done`, ровно то, что сохраняет `setAudit`; иначе значение дрейфует и верификатор повторяется каждый turn.

**Гейт:** `roadmap_audit` + повторный turn на неизменном HEAD не запускает верификатор.

**Предотвращает:** «1001 раз» один и тот же аудит.

### P7. Работа начинается только по намерению — ENFORCED

Открытие таба/сайдбара ничего не запускает. Аудит стартует только по явному действию или харнессу при активной roadmap-цели.

**Якоря:**
- `packages/opencode/src/nocowboy/plugins/sidebar-roadmap.tsx`: «Opening this tab must only read and render the roadmap. There is deliberately no effect here that starts an audit»; кнопка `[Аудит]` → `session.command("roadmap-audit")`; `alt+a` через `useKeyboard`; `/roadmap-audit` — команда в `packages/opencode/src/command/index.ts`.
- `packages/opencode/src/session/prompt.ts` → `RoadmapAudit.runIfDue(...)` — единственный автоматический триггер, и только при активной цели.
- `packages/opencode/src/cli/cmd/tui/context/i18n-catalog.ts` → ключи `roadmap.auditAuto` («Аудит запускается только по кнопке [Аудит] или alt+a») и `roadmap.auditAutoWaiting`.

**Гейт:** монтирование сайдбара не порождает процесс верификатора.

**Предотвращает:** призрак-аудит при открытии таба.

### P8. Семь ступеней (lazy senior) — ADVISORY

**Якорь:** `.nocowboy/rules/lazy-senior.md` — YAGNI → reuse → stdlib → native → existing dep → one-liner → minimum; safety-инварианты не сокращаются.

**GAP:** машинного гейта нет. Правило живёт в промпте; `ponytail-review` ищет переинжиниринг, но не блокирует коммит.

---

## Качество

### P9. Тест проверяет код, а не наоборот — ADVISORY

При падении теста сначала выясняется, сломан ли **код**; тест меняется только если само утверждение устарело.

**Якоря:** `.nocowboy/rules/integrity-no-false-positives.md`; typecheck-гейт в `.husky/pre-commit` (`bun turbo typecheck --force`, quality ratchet, i18n-тесты); test-директивы в `verify`-директивах фич.

**GAP:** нельзя автоматически отличить «код сломан» от «тест устарел». Решение принимает агент; гейт проверяет только зелёность.

### P10. Владение и происхождение заявлены и проверены — ENFORCED

Происхождение движка и класс владения каждым файлом — задекларированы и сверяются с кодом; дрейф валит гейт.

**Якоря:**
- `scripts/engine-manifest.ts` → `--check`: exit 1 при дрейфе относительно git/package.json/backport ledger.
- `scripts/ownership-manifest.ts` → `--check` (sync + valid) и `--check-staged` (каждый staged-путь классифицирован); подключено в `.husky/pre-commit`.
- `docs/adr/008-independent-harness.md` — ADR-008: declared provenance + ownership policy; определяющий модуль — источник истины.

**Гейт:** `bun run scripts/engine-manifest.ts --check`; `bun run scripts/ownership-manifest.ts --check` (pre-commit дополнительно `--check-staged`).

**Предотвращает:** ложные claim'ы «мы = upstream tag X» и незакоммиченный shared-core файл без класса владения.

---

## Надёжность

### P11. Процессы умирают с приложением — ENFORCED

Верификатор запускается в отдельной process group (`detached: true`), поэтому обязан быть зарегистрирован и вычищен вместе с владельцем.

**Якоря:**
- `audit.ts` → `registerVerifier()`: durable-запись `<pgid>.json` с `pgid`, `appPid`, kernel `starttime` (защита от переиспользования pgid).
- `audit.ts` → `reapStaleVerifiers()`: убивает группу только если `appPid` мёртв и `starttime` совпадает; SIGTERM → SIGKILL.
- `audit.ts` → `installVerifierReaper()`: reap на старте (`void reapStaleVerifiers()`) + на `exit`, `beforeExit`, `SIGHUP`, `SIGTERM`, `SIGINT`, `SIGQUIT`, `SIGABRT`.
- `audit.ts` → `run()` вызывает `await reapStaleVerifiers()` на старте.

**Гейт:** закрытие TUI/приложения не оставляет `verify-roadmap --all` в процессах (durable registry покрывает даже SIGKILL, когда обработчики не успевают выполниться).

**Предотвращает:** орфанные верификаторы после закрытия GUI (инцидент 2026-11-05).

---

## Поверхность человека

### P12. Интерфейс человека принадлежит харнессу — ENFORCED by construction

Любое решение от модели (`suggest`/`question`) рендерится одним футер-пикером: описания опций + всегда доступное поле свободного ответа. Модель поставляет контент, но не формат UI.

**Якоря:**
- `packages/opencode/src/nocowboy/suggestion/tool.ts` → `question.ask({ blocking: true, questions: [{ ... custom: true }] })`; ответы обрабатываются как выбор опции либо свободный текст.
- `question` и `suggest` используют общий `Question.ask`; отдельный `SuggestBar` удалён.

**Гейт:** by construction — у `suggest` нет собственного рендера; `custom: true` гарантирует свободный ввод.

**Предотвращает:** модель выбирает формат UI → расхождение поверхностей и потерянные свободные ответы.

---

## Честные дыры

- **P8, P9 — ADVISORY (промпт).** Машинного гейта нет: lazy-senior и «тест проверяет код» держатся на дисциплине агента.
- **Нет автоматической проверки, что этот документ не разошёлся с кодом.** Кандидат: `scripts/principles-check.ts` по образцу ADR-008 — `--check` сверяет, что каждый ENFORCED-якорь существует (файл + символ), и валит гейт при дрейфе. До его появления этот документ проверяется вручную.
- Якоря названы идентификаторами, а не строками, но переименование функции всё равно может разойтись с текстом — поэтому кандидат выше нужен как гейт, а не как пожелание.
