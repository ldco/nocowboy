# Semantic Audit Corpus

**ID:** `audit-semantic-corpus`
**Status:** `done`
**Version:** `v1.26.0`

## Зачем

Precision-корпус (`audit/precision`) измеряет только детерминированные правила. LLM-находки
идут в hypothesis и проверяются adversarial verifier'ом, но их FP/FN не были измерены —
доверие к semantic-ревью было верой, а не инженерией.

Этот корпус измеряет **semantic-слой до того, как ему разрешено что-то блокировать**:

- кейсы с известным дефектом (`verdict: "defect"`, `expectedClaims`);
- чистые кейсы (`verdict: "clean"`), которые не должны давать confirmed-находок;
- **known-FP fixtures** — чистые кейсы, где зафиксирован правдоподобный ложный claim,
  который verifier обязан отклонить.

## Метрики

Все счётчики берутся из одного прогона корпуса; арифметика чистая и детерминированная.

| Метрика | Формула | Направление |
|---|---|---|
| **FPSR** | `falsePositives / findings` | lower is better |
| **DER** | `escapedDefects / (escapedDefects + caughtDefects)` | lower is better |
| **ADR** | `adversarialConfirmed / adversarialTotal` | higher is better |

`falsePositives` — любой произведённый claim, который не является известным дефектом,
независимо от вердикта verifier'а: отклонённый ложный claim всё равно показывает
неточность детектора, а подтверждённый — тем более. `falseConfirmations` считается
отдельно и громче.

## Корпус

`src/nocowboy/audit/semantic/corpus/cases.json` — 51 кейс: **23 clean, 28 defect**.

- **Домены:** security (ASVS/CWE), legal (152-ФЗ: consent/retention/локализация/PII в
  логах), devops (infra-адаптеры: bucket, privileged container), API/DB (N+1,
  транзакции), code-quality, logic.
- **StackPack:** Next.js, SvelteKit, Nuxt, React, Express, Fastify, Nest, Hono, Koa,
  FastAPI, net/http, Gin, Axum.
- **RISE/PM4:** Reliable, Intuitive, Secure, Efficient, KISS, zero-BC; отдельный
  PM4-профиль (`rise/pm4-native-gates`) с нативными гейтами `check`, `lint`,
  `validate:pm4`, `validate:ui`, `validate:deps`, `test:security`, `test:budgets`.
- **NoCowboy:** CLI/TUI, MCP service, library/SDK, web UI, indexing, telemetry,
  self-audit харнесса.

JSON, а не TypeScript, по той же причине, что и precision-корпус: аудит сканирует
собственный исходник, а строковые литералы фикстур были бы видны детекторам.

## Как устроен прогон

`runSemanticCorpus()`:

1. Берёт реальный `runSemanticSubsystem` — тот же runner, что в production.
2. Semantic agent **инжектится**. Reference agent отдаёт claims, зафиксированные в
   `cases.json`; тесты подменяют его деградировавшим. Живой моделью корпус не ходит:
   network и model calls в тестах запрещены.
3. Findings проходят через настоящий `verifyFindings` из `audit/verify`. Verifier тоже
   инжектится: corpus verifier подтверждает claim ровно тогда, когда корпус объявил его
   известным дефектом.
4. TypeScript/Python/Go используют shipping language packs. Rust и YAML пока не имеют
   пака, поэтому корпус подаёт corpus-local pack с тем же контрактом — кейс остаётся
   checked, а не превращается в молчаливую дыру.
5. Нативные гейты PM4-кейса **не переписываются**: кейс объявляет `nativeGates`
   (`script` + argv), а корпус принимает инжектируемый `SemanticGateRunner` той же формы,
   что и PM4 gate runner. Фейковый runner в тесте возвращает exit 0 и доказывает, что все
   семь гейтов проходят; без runner'а каждый гейт честно `not-run`, никогда `clean`.
   Провал гейта делает `ok=false` и блокирует promotion всех scope'ов.
6. Счётчики агрегируются по домену и по semantic rule (`semantic/<language>`).

## Гейт promotion

`evaluatePromotion()` возвращает решение по каждому домену и правилу. Scope может стать
blocking только при полном corpus-доказательстве:

- есть хотя бы один clean-кейс и один defect-кейс;
- `falsePositives === 0`;
- `falseConfirmations === 0`;
- `escapedDefects === 0`;
- ни один объявленный нативный гейт не провален (`nativeGates.failed === 0`).

Один false positive навсегда оставляет scope в hypothesis. Verifier soundness глобальна:
одно ложное подтверждение где угодно блокирует promotion всех scope'ов, потому что
verifier — один компонент для всех.

## Тренд

- Артефакт: `.nocowboy/audit/semantic-corpus.json` (`--trend <path>` переопределяет).
- Формат: `{ "version": 1, "runs": [...] }`, append-only.
- **Без таймстемпов**: повторный прогон того же корпуса тем же агентом/verifier'ом
  побайтово идентичен. `id` записи — SHA-256 от сравниваемого payload'а.
- Повторный идентичный прогон идемпотентен: запись не дублируется.
- `compareSemanticTrend()` — регрессионный гейт: `fpsr`/`der` не могут вырасти, `adr` —
  упасть.

## Одна команда

```bash
cd packages/opencode
bun run audit semantic-corpus
```

Печатает FPSR/DER/ADR, таблицу доменов и правил с promotion-вердиктом и сохраняет тренд.
Флаги: `--json`, `--no-persist`, `--trend <path>`, `--gate`.

`--gate` завершает прогон с кодом 1 при регрессе метрик относительно прошлой записи,
ложном подтверждении или unchecked-кейсе.

## Доказательство

- `cd packages/opencode && bun run typecheck` — чисто.
- `bun run script/test-runner.ts nocowboy/audit` — 59 файлов, включая
  `test/nocowboy/audit/semantic/corpus.test.ts`.
- `bun run audit semantic-corpus` — 51 кейс, findings 31, FPSR 9.7% (3/31),
  DER 0.0% (0/28), ADR 100.0% (28/28), native gates 0 run / 7 not run (CLI не
  подключает production-runner); 3 known-FP fixtures отклонены verifier'ом;
  promotion заблокирован для security/legal/devops и semantic/typescript|yaml.
- `bun scripts/audit-baseline-guard.ts` — OK.

## AC → evidence

| AC | Доказательство |
|---|---|
| 1. Одна команда, метрики сохраняются | `bun run audit semantic-corpus`; тест `one-command corpus run and persisted trend` проверяет путь `.nocowboy/audit/semantic-corpus.json`, идемпотентность и отсутствие таймстемпов |
| 2. Known FP ловится, clean не даёт confirmed, legal/security/devops/API-DB есть | тесты `known false-positive fixtures are caught`, `clean cases produce no confirmed finding`, `covers every domain...` |
| 3. FP > 0 блокирует promotion, тренд доступен | тесты `promotion gate`, `--gate fails when the current run regresses...`, `compareSemanticTrend` |
| 4. Регрессионный тест метрик | тест `a new prompt/model that adds a false positive and drops a defect degrades the metrics` |
| PM4 native gates | тесты `PM4 native gates pass through the injected fake runner`, `declared native gates are not-run without a runner`, `a failing native gate fails the run...` |

## Файлы

- `src/nocowboy/audit/semantic/corpus/{corpus,run,metrics,trend,render,cli,index}.ts`
- `src/nocowboy/audit/semantic/corpus/cases.json`
- `src/cli/cmd/audit.ts` — команда `audit semantic-corpus`
- `test/nocowboy/audit/semantic/corpus.test.ts`
