# Audit quality gate

**ID:** `audit-quality-gate`
**Version:** `v1.27.0`

## Зачем

«Лучший аудит» — это измеренное качество, а не маркетинг. До этого релиза метрики
(FPSR/DER/ADR, precision) существовали, но не было релизного гейта качества самого
аудита: домен или StackPack можно было объявить готовым, не доказав, что он не шумит.

Гейт отвечает на три вопроса одним прогоном:

1. **Что измерено** — каждый домен, каждый реализованный StackPack и каждый профиль
   (RISE, PM4, NoCowboy, mobile, Rust GUI) имеет clean+defect корпус? Если нет —
   это `unchecked` с причиной, а не зелёная строка.
2. **Насколько хорошо измерено** — precision/recall/FPSR выводятся из реального
   прогона (`runSemanticCorpus` + `scanStack` по корпусу пака), а не из констант.
3. **Не стало ли хуже** — сравнение с сохранённым трендом
   `scripts/audit-quality-baseline.json`.

## Что гейтит

Цели по умолчанию (`DEFAULT_QUALITY_TARGETS`):

| Метрика | Цель | Направление |
|---|---:|---|
| precision = 1 − FPSR | ≥ 0.5 | higher is better |
| recall = 1 − DER | ≥ 0.8 | higher is better |
| FPSR | ≤ 0.5 | lower is better |

Проект может поднять планку файлом `.nocowboy/audit-quality.json`
(`{"precision":0.9,"recall":0.95,"fpsr":0.05}`). `parseQualityTargets` строгий:
значение вне `[0,1]`, не-число и **любой ключ вне** `{precision, recall, fpsr}`
отклоняются, гейт падает. Опечатка вроде `{"precison":0.9}` — ошибка
`audit quality targets has an unknown field: precison`, а не тихий откат к
дефолтному полу. Та же строгость, что у `parseTargets` в `baseline.ts`. Тихо
ослабить гейт нельзя.

Итог гейта — три состояния, не два:

| Exit | Статус | Значение |
|---:|---|---|
| 0 | `pass` | каждая измеренная область достигла цели, регрессий нет, каждое confirmed-находка доказана |
| 1 | `fail` | метрика ниже цели, регрессия против тренда, неподтверждённая находка или нечитаемый тренд |
| 2 | `incomplete` | у обязательной области нет корпуса; для неё ничего не проверено |

`incomplete` — не «почти прошло». Именно поэтому он не 0: неизмеренная область не
даёт права называть релиз проверенным.

## Модель покрытия

`src/nocowboy/audit/quality-gate/coverage.ts` — одно место, где перечислены все
области.

- **Домены** — объединение `AUDIT_DOMAINS` (routing) и `SEMANTIC_DOMAINS`:
  security, api-db, devops, ui-ux, design, a11y, perf, deps, code-quality, legal,
  docs-config, rise, mcp, logic. Новый домен в routing без корпуса автоматически
  становится `unchecked`.
- **StackPacks** — все `implemented: true` из `stacks/catalog.ts` (47 паков).
  Каждый пак несёт собственный корпус (`StackPack.corpus`: clean + defect с
  ожидаемыми `(ruleId, path)`); `stack-corpus.ts` прогоняет его тем же `scanStack`,
  что и production, и считает счётчики. Conformance уже отказывает паку с пустым
  или противоречивым корпусом — гейт превращает тот же корпус в числа.
- **Языковые паки (в т.ч. shell)** — не входят в quality gate как scope. Это не
  домен и не StackPack: precision детерминированных правил измеряет
  `audit/precision` (clean+defect корпус, blocking policy с `fpBudget: 0`), а
  формальную корректность пака — `scripts/audit-conformance.ts`. Поэтому shell не
  добавлен в модель ниже: у него уже есть строгое измерение, и вторая, менее
  строгая копия была бы хуже. Подробности: `docs/features/audit-shell-pack.md`.
- **Профили** — RISE (6 столпов), NoCowboy (7 профилей артефактов), агрегированная
  строка `harness:self-audit` (CLI/TUI + MCP + library/SDK + web UI), PM4,
  mobile (Capacitor/Flutter/React Native) и Rust GUI (egui/iced/slint/Dioxus/
  Leptos/Tauri/rust-gui). Mobile и Rust GUI агрегируют корпуса своих паков, поэтому
  их метрики — это реальные прогоны правил, а не заявка.

Строка покрытия:

```ts
{ kind: "domain" | "stack" | "profile", target, cases, cleanCases, defectCases,
  status: "covered" | "unchecked", reason, metrics: { precision, recall, fpsr, der, adr } | null }
```

`covered` требует **и** clean, **и** defect кейс. Одна половина корпуса — уже
`unchecked` с причиной (`no clean corpus case` / `no defect corpus case`). Метрики
без корпуса не выводятся вообще: `metrics: null`.

### Как добавить корпус домену

1. Добавить домен в `SEMANTIC_DOMAINS` (если его ещё нет в `AUDIT_DOMAINS`) и в
   `cases.json`: один `clean` кейс (без `claims` или с pinned known-FP) и один
   `defect` кейс (`expectedClaims` обязателен).
2. Прогнать `bun run audit semantic-corpus` — парсер строгий, битый кейс падает на
   загрузке, а не измеряется как чистый.
3. `bun run audit quality-gate` покажет домен как `covered`.

### Как добавить корпус паку

Пак уже обязан иметь `corpus.clean` и `corpus.defect` — иначе он не пройдёт
`scripts/audit-conformance.ts` и не зарегистрируется. Ничего дополнительно
регистрировать не нужно: `measureStackCorpus()` обходит все реализованные паки.

## Тренд и регрессии

Артефакт: `scripts/audit-quality-baseline.json` (`{ "version": 1, "runs": [...] }`,
append-only). Формат намеренно без таймстемпов: одинаковый прогон даёт одинаковые
байты, а повторная запись с тем же `id` идемпотентна — CI-перезапуск не растит файл.

`id` — SHA-256 от сравниваемого payload (targets + overall + scopes + gaps).
Запись содержит по строке на каждую измеренную область (`cases`, `cleanCases`,
`defectCases`, `precision`, `recall`, `fpsr`).

### Какая запись становится планкой

Планка — **последний принятый прогон**, а не последний запущенный. Гейт
дописывает запись только при `status === "pass"`:

- `pass` — запись добавлена, и она же становится точкой сравнения следующего
  прогона (идемпотентно: тот же `id` не растит файл);
- `fail` или `incomplete` — артефакт **не меняется**. Иначе регрессировавший
  прогон сам стал бы новой планкой: следующий идентичный запуск сравнился бы
  сам с собой и вернул 0 — гейт держался бы ровно один запуск. Теперь регрессия
  продолжает блокировать, пока метрики не исправлены, и только исправленный
  прогон сдвигает планку.

Отдельный артефакт `semantic-corpus.json` (`.nocowboy/audit/semantic-corpus.json`)
— это история прогонов корпуса, а не ratchet: он пишется при каждом прогоне с
включённым гейтом (`--no-gate` не пишет ничего). Его семантика не изменилась.

Это чистое решение в пользу варианта «записывать только принятый прогон» вместо
варианта «писать статус в запись и фильтровать по нему»: формат записи и её `id`
остаются прежними, миграция не нужна, а инвариант «планка = последний принятый
прогон» выражен самим содержимым файла.

Правила сравнения (`compareQualityBaseline`):

- precision или recall упали, FPSR вырос → `regression` → релиз блокируется;
- область была `covered`, а стала `unchecked` → `coverage regression` → блок;
- область впервые измерена → попадает в `newScopes` и **не** считается улучшением
  (в отчёте: «scopes without a previous run: N (unchecked, not "improved")»);
- нечитаемый/битый файл тренда → гейт падает (`trend: stored trend is unreadable`),
  а не притворяется, что регрессий не было.

Запись делает только гейт (`audit quality-gate`) и только для принятого прогона;
отчёт только читает тренд: сгенерировать release-report дважды нельзя «сдвинуть»
baseline.

## Инвариант evidence

`src/nocowboy/audit/quality-gate/evidence.ts` — второй замок поверх verifier'а.
Confirmed-находка обязана иметь непустой `evidence` и непустой `repro` (команда,
шаги или attestation, приложенная verifier'ом). Нарушения собираются списком,
`assertEvidenceInvariant()` падает, а гейт добавляет каждое нарушение в
`blocking`. Hypothesis-находки инвариантом не связаны: они ещё ничего не
утверждают.

Проверено на собственном корпусе: 37 confirmed-находок, 0 нарушений.

## Self-audit в release-отчёте

`release-report.ts` строит секцию `## Audit quality gate (self-audit)` для
`release` и `full` вариантов. В секции:

- статус, цели и overall-метрики;
- таблицы доменов, StackPack-корпусов и профилей (cases / precision / recall /
  FPSR / covered|unchecked);
- нативные гейты: PM4 (7 объявлены) и NoCowboy (6 объявлены) — `declared/run/
  failed/not run`;
- `### Unchecked scopes (no corpus, never a pass)` — каждая неизмеренная область с
  причиной;
- `### Skipped measurements` — что объявлено, но не исполнялось;
- `### Release blocking` — причины, по которым релиз не пройдёт.

Отчёт не пишет тренд (детерминизм), поэтому байты отчёта не зависят от порядка
запусков.

## Точки входа

```bash
# гейт (0 pass / 1 fail / 2 incomplete), пишет тренд
bun run audit:quality-gate

# только отчёт, без записи
bun run audit:quality-gate --no-gate --json

# release-report с секцией self-audit
bun run audit:release-report --version <v> --date <YYYY-MM-DD>

# полный отчёт проекта — та же секция (buildAuditReport variant=full)
bun run audit:full-report
```

`packaging/publish.sh` вызывает `audit:quality-gate` сразу после
`audit:budget:enforce` и до сборки: метрика ниже цели, регрессия или неизмеренная
область останавливают публикацию до дорогих шагов.

## Честные границы

- **Домены:** все 14 обязательных доменов имеют clean+defect корпус — после этой
  работы `unchecked`-доменов нет.
- **Паки:** все 47 реализованных паков измеряются своим корпусом. 16 записей
  каталога объявлены, но не реализованы (нет пака — нет корпуса по определению;
  stack-отчёт показывает их `unchecked`): ansible, django, docker, effect, gpui,
  ktor, mcp-sdk, node, opentelemetry, relm4, sqlite-libsql, sqlx, symfony, traefik,
  tree-sitter, winit.
- **Нативные гейты** не исполняет корпус: PM4 объявляет 7 гейтов в кейсе, NoCowboy
  — 6 в `NOCOWBOY_NATIVE_GATES`. Без runner'а они `not run` и попадают в
  `Skipped measurements`; выдуманного «passed» нет. Их исполняет release-путь.
- **Нативные артефакты** (APK/AAB/IPA, подписанные бандлы Rust GUI) входят в
  метрики только если audit-прогон их увидел; иначе строка `mobile …` /
  `rust-gui …` уходит в skipped с причиной.
- **Корпус — фикстуры, не внешние проекты.** Precision измеряется на курируемых
  clean/defect кейсах; живой проект может дать другую картину. Это ограничение
  метода, а не скрытая допущение.
- **Языковые правила измеряются не здесь.** Shell-пак (5 правил) и остальные
  языковые паки имеют clean+defect кейсы в `audit/precision/corpus.json` и
  blocking-постуру с `fpBudget: 0`; качество пака подтверждает
  `bun run scripts/audit-conformance.ts`. Quality gate про них ничего не
  утверждает — и не притворяется, что утверждает.

## Тесты

- `test/nocowboy/audit/quality-gate/quality-gate.test.ts` — цели, per-domain/per-pack
  метрики, CLI-гейт и строгий парсер порогов (включая неизвестный ключ →
  `unknown field: precison`).
- `test/nocowboy/audit/quality-gate/coverage.test.ts` — каждый домен и пак
  измерены; профили RISE/PM4/NoCowboy/mobile/Rust GUI; пак без корпуса →
  `unchecked`, не clean.
- `test/nocowboy/audit/quality-gate/gate.test.ts` — ниже цели → fail; регрессия
  против тренда → fail; отсутствие корпуса → incomplete; инвариант evidence;
  нечитаемый тренд → fail.
- `test/nocowboy/audit/quality-gate/trend.test.ts` — запись/чтение файла,
  идемпотентность, регрессия/улучшение, coverage regression, строгий парсер,
  CLI пишет baseline и блокируется засеянным худшим baseline, а повторный тот же
  регрессировавший прогон снова даёт exit 1 (артефакт не перезаписан).
- `test/nocowboy/audit/quality-gate/report.test.ts` — секция self-audit в
  release-report и отображение `unchecked` как incomplete.
- `test/nocowboy/audit/languages/shell.test.ts` — shell-пак: детекция, правила и
  их clean-близнецы, отсутствие FP на комментариях/echo/quoted-аргументах,
  чистый `packaging/publish.sh` и precision-постура.

## AC → evidence

| AC | Доказательство |
|---|---|
| Каждый домен имеет корпус и целевые метрики | `coverage.test.ts` — 14/14 `covered`; `cases.json` 73 кейса (36 clean / 37 defect) |
| Каждый реализованный StackPack измерен | `coverage.test.ts` — 47/47, `totals.caughtDefects === totals.adversarialTotal` |
| Регресс блокирует релиз, тренд сохраняется | `gate.test.ts` (regression → fail), `trend.test.ts` (файл, идемпотентность, coverage regression, seeded worse baseline → exit 1, повторный регрессировавший прогон → снова exit 1, артефакт не перезаписан) |
| Self-audit включён в release-отчёт | `report.test.ts` — секция `## Audit quality gate (self-audit)`, профили и native gates |
| Инвариант evidence | `gate.test.ts` — confirmed без evidence/repro → violation → fail |
| Отсутствие корпуса — не pass | `coverage.test.ts` + `gate.test.ts` — `unchecked` → `incomplete`, exit 2 |

## Файлы

- `packages/opencode/src/nocowboy/audit/quality-gate/{core,coverage,stack-corpus,profiles,baseline,evidence,release,self-audit,index}.ts`
- `packages/opencode/src/nocowboy/audit/semantic/corpus/{corpus.ts,cases.json}` — домены и кейсы
- `packages/opencode/src/nocowboy/audit/release-report.ts` — секция self-audit
- `packages/opencode/src/cli/cmd/audit.ts` — `audit quality-gate --baseline`
- `scripts/audit-quality-baseline.json` — тренд
- `packaging/publish.sh`, `package.json` — релизный шаг
