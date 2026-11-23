# Принципы NoCowboy (Harness Principles)

Не манифест. Каждый принцип — либо **ENFORCED** (его нарушение ломает гейт), либо честно помечен **ADVISORY**. Если принцип нельзя проверить командой — это лозунг, а не принцип.

Три опоры: **Качество · Эффективность · Честность**.

Якоря указаны стабильными идентификаторами (функции, переменные, пути), а не номерами строк: строки дрейфуют, имена — нет.

---

## Честность

### P1. Статус = доказательство — ENFORCED

`DONE` существует только если все `verify`-директивы фичи проходят. Проверяются статусы `done` **и** `merged` (последние — чтобы аудит мог доказать, что смерженная работа достойна промоушена).

**Якоря:**
- `scripts/verify-roadmap.ts` → `main()`: активная `done`-фича без прошедшего аудита (`feature.review?.audit?.ok !== true`) отклоняется; `runVerify()` прогоняет каждую директиву; при любом провале печатается машинночитаемая строка `FAIL <id>` и `main()` возвращает `1` (`process.exit(main())`).
- `scripts/lib/roadmap-types.ts` → `AUDITED_STATUSES = ["done", "merged"]` и `selectVerification()`: в скоуп попадают только фичи с `verify.length > 0`.
- `packages/opencode/src/nocowboy/roadmap/audit.ts` → инвариант промоушена: PASS, не продвинувший **каждый** проверенный merged пункт (`missing`), принудительно превращается в FAIL — «the state cannot silently diverge».

**Гейт:** `bun run scripts/verify-roadmap.ts --all` (или `roadmap_audit(action="run")`).

**Предотвращает:** ложный DONE, на котором строят дальше.

### P2. Неполное ≠ провал ≠ успех — ENFORCED

Прерванный аудит (SIGKILL/OOM, timeout, cancel) не продвигает и не откатывает пункты: он оставляет их в `merged` с вердиктом «incomplete».

**Якоря:**
- `audit.ts` → `verifierInterrupted` = `timedOut || cancelled || (code > 128 && code <= 192)` (128+n — смерть от сигнала); `returnOnly` возвращает пустой список при прерывании; предупреждение содержит «its verdict is incomplete, so no merged item was returned».
- `audit.ts` → `shouldVerifyReviewed`: прерванный верификатор не запускает до-проверку merged директив и не назначает виновных.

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

Открытие таба/сайдбара ничего не запускает. Аудит #2 запускает только harness: в конце прогона (когда не осталось стартуемой работы) и в pre-flight нового прогона.

**Якоря:**
- `packages/opencode/src/nocowboy/plugins/sidebar-roadmap.tsx`: «Opening this tab must only read and render the roadmap. There is deliberately no manual audit trigger». Кнопки `[Аудит]` и `alt+a` нет.
- `packages/opencode/src/session/prompt.ts` → `RoadmapAudit.runIfDue(...)` — единственный автоматический триггер, и только при активной цели.
- `/roadmap-audit` — аварийная команда для повторного запуска на том же HEAD после фикса.
- `packages/opencode/src/cli/cmd/tui/context/i18n-catalog.ts` → ключи `roadmap.auditAutoRun` и `roadmap.auditAutoNextRun`.

**Гейт:** монтирование сайдбара не порождает процесс верификатора.

**Предотвращает:** призрак-аудит при открытии таба.

### P8. Семь ступеней (lazy senior) — ADVISORY

**Якорь:** `.nocowboy/rules/lazy-senior.md` — YAGNI → reuse → stdlib → native → existing dep → one-liner → minimum; safety-инварианты не сокращаются.

**GAP:** машинного гейта нет. Правило живёт в промпте; `ponytail-review` ищет переинжиниринг, но не блокирует коммит.

---
### P14. Полный тест-сьют — milestone-событие — ENFORCED

Полный сьют не переисполняется на неизменном чистом дереве: повтор сообщает
`proved` и не запускает файлы. Провал, таймаут и грязное дерево всегда
перезапускают; CI (`--ci`) — всегда полный прогон.

**Якоря:**
- `packages/opencode/script/test-runner.ts` → reuse-ветка до `acquireLock()`
  (полный сьют = `patterns.length === 0`) и write-ветка после `failures`.
- `packages/opencode/src/nocowboy/test-discipline.ts` → `shouldReuseFullSuiteProof`,
  `shouldWriteFullSuiteProof`, `cleanWorkingTree`, `writeFullSuiteProof`.
- `packages/opencode/src/nocowboy/roadmap/verify-proof-cache.ts` → `codeTree()` —
  ключ дерева переиспользуется (ADR-031 D2).

**Гейт:** `bun test test/nocowboy/test-discipline.test.ts`; признак нарушения —
повторный полный прогон на том же чистом HEAD платит минуты вместо `proved`.

**Предотвращает:** недели на перезапуск зелёного сьюта на неизменном коде.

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

### P13. Харнесс не убивает и не перезапускает свой продукт — ENFORCED

Продукт — источник доказательств. Любое его завершение или перезапуск по ресурсной причине уничтожает уже сделанную работу: незавершённые tool call и сабагенты помечаются `Interrupted by a restart`, контекст пересобирается за счёт пользователя. Давление памяти обрабатывается деградацией (SIGUSR2 на 95% доли, отказ на checkpoint, троттлинг `memory.high`), а не завершением процесса. Убийство допустимо только по инициативе человека, ядром (OOM) или на выходе после завершения продукта.

**Якоря:**
- `packages/opencode/src/nocowboy/harness/memory-watch.ts` → `decidePressure` возвращает только `warn`/`none`; `SAVE_RATIO` и SIGTERM-ветка удалены.
- `packages/opencode/src/nocowboy/harness/launcher.ts` → `supervisor` делает не более одного ретрая и только на крахе: ненулевой код ниже 128, с сохранённой сессией (`CRASH_RESTART_LIMIT`); сигнал (128 и выше — SIGTERM/SIGINT/SIGKILL) не ретраится никогда.
- `packages/opencode/src/session/checkpoint.ts` → `start` пишет durable-строку в `run_checkpoint` до вызова инструмента, `finish` закрывает её на любом выходе; `settleInterrupted` прикрепляет `metadata.resumable` из осиротевшей строки и закрывает её.
- `packages/opencode/src/nocowboy/session/memory-admission.ts` → `awaitAdmission` при исчерпании окна возвращает `ok:false`; `requestRestart` удалён; шаг отказывается, сессия живёт.
- `docs/adr/017-continuity-invariant.md` — инвариант и карта путей с решениями.

**Гейт:** `bun run continuity:gate` (вызывается из `.husky/pre-commit`).

**Предотвращает:** цикл «растёт память → SIGTERM на 99% → рестарт → Interrupted by a restart» (измерен 2026-11-12: 4.75 → 5.81 GB за восемь минут, 5823 события `memory.events high`).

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

- **P14 — частота (test-after-every-edit) ADVISORY.** Механизм ловит только точный повтор полного сьюта на неизменном дереве; детектор «после каждой правки» требует семантики широты диффа, которой у раннера нет, поэтому частотная дисциплина держится `.nocowboy/rules/test-discipline.md` (три скорости Speed 1/2/3).
- **P8, P9 — ADVISORY (промпт).** Машинного гейта нет: lazy-senior и «тест проверяет код» держатся на дисциплине агента.
- **Нет автоматической проверки, что этот документ не разошёлся с кодом.** Кандидат: `scripts/principles-check.ts` по образцу ADR-008 — `--check` сверяет, что каждый ENFORCED-якорь существует (файл + символ), и валит гейт при дрейфе. До его появления этот документ проверяется вручную.
- Якоря названы идентификаторами, а не строками, но переименование функции всё равно может разойтись с текстом — поэтому кандидат выше нужен как гейт, а не как пожелание.
