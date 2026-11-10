# Performance audit domain

> Roadmap id: `audit-domain-performance` — статус ведётся в `docs/roadmap.json`.
> Релиз: v1.27.0. Точки кода:
> `packages/opencode/src/nocowboy/audit/perf/*`.

## Description

Производительность — единственный домен аудита, вердикт которого зависит от
**измерения**, а не от декларации в исходнике. Поэтому домен отказывается
угадывать:

- каждое число приходит из реального артефакта в репозитории (Lighthouse JSON,
  k6 summary, autocannon result, выгрузка статистики БД или нормализованный
  `nocowboy.perf.report`);
- метрика, которую аудит не измерил, — `unchecked` с названием нужного
  артефакта, и никогда `clean`;
- превышение бюджета формулируется как абсолютный перерасход **и** процент от
  бюджета; регресс — как абсолютная дельта **и** процент от baseline;
- метрика, измеренная двумя артефактами, отбрасывается как неоднозначная, а не
  усредняется.

Ни одно правило производительности не блокирует merge. Лабораторное измерение
зависит от машины, сети и объёма данных, а статические правила доказывают
декларацию, а не runtime-эффект — гейт на любом из них падал бы по причинам вне
диффа. Домен держит `blocking` пустым и пишет это в своей секции отчёта.

Измеряются два входа, два переиспользуются:

| вход | источник | статус в результате |
| --- | --- | --- |
| измерения | артефакты в дереве (`artifacts.ts`) | строки `checked` / `unchecked`, исходы budget и trend |
| статические дефекты | HTML/CSS (`static.ts`) | находки `hypothesis`, строка assets `checked` |
| N+1 запросы | правило домена БД `db/n-plus-one` | переиспользуется, `checked` когда передано |
| отсутствующие индексы | правило домена БД `db/missing-index` | переиспользуется, `checked` когда передано |

N+1 и отсутствующие индексы **не** выводятся заново под вторым rule id: секция
производительности ссылается на находки домена БД, поэтому у одного дефекта
один владелец. Если вызывающий не передал эти находки, строки `unchecked` и
называют нужный домен — молчание никогда не читается как pass.

## Flow

```
perf/report.json ─┐
lighthouse-*.json ├─► artifacts.ts ──► PerfMeasurement[] ──► budgets.ts ──► budget findings
k6-summary.json   │        │                  │                  │
autocannon.json   │        │                  └──► trend vs baseline ──► regression findings
perf/db.json      │        │
perf/budgets.json ┘        └──► failures (битый / неоднозначный) ──► coverage `unchecked`
perf/baseline.json ─────────► baseline metrics

*.html, *.css ──► static.ts ──► hypothesis findings
related AuditFinding[] (db/n-plus-one, db/missing-index) ──► reused rows
                                   │
                                   ▼
                 analyzePerfFiles / runPerfAudit ──► PerfAuditResult
                                   │
                     ┌─────────────┴─────────────┐
                     ▼                           ▼
              renderPerfSection            CORE_RULES (+8 descriptors)
```

## Каталог метрик (28)

`types.ts` — единственный источник истины для единицы и направления метрики.
Умолчанием бюджета становится только порог, опубликованный внешним стандартом;
любая другая цель должна быть объявлена в `nocowboy.perf.budgets`, чтобы аудит
не выдумывал цель.

| семейство | метрики | единица / направление |
| --- | --- | --- |
| frontend (8) | `web.lcp`, `web.inp`, `web.cls`, `web.tbt`, `web.ttfb`, `web.bundle.initialKb`, `web.bundle.largestChunkKb`, `web.hydrationMs` | ms / ratio / KB, меньше — лучше |
| api (6) | `api.latency.p50/p95/p99`, `api.throughput`, `api.errorRate`, `api.queryCount` | ms / per-second / ratio / count; throughput — больше лучше |
| db (5) | `db.slowQueries`, `db.seqScans`, `db.locks`, `db.largestTableMb`, `db.poolUtilization` | count / MB / ratio, меньше — лучше |
| memory (2) | `mem.heapPeakMb`, `mem.growthMbPerHour` | MB, меньше — лучше |
| startup (3) | `start.coldMs`, `start.warmMs`, `queue.depth` | ms / count, меньше — лучше |
| resources (4) | `cpu.percent`, `io.waitMs`, `net.egressKb`, `cache.hitRate` | percent / ms / KB / ratio; cache hit rate — больше лучше |

Опубликованные умолчания (5): LCP 2500 ms, INP 200 ms, CLS 0.1, TBT 200 ms,
TTFB 800 ms. Метрика-ratio обязана быть в `0..1`, процент — в `0..100`;
значение вне диапазона — ошибка разбора, а не находка.

## Артефакты

Поиск ограничен намеренно. JSON рассматривается только если он лежит в
конвенциональной директории артефактов (`perf/`, `bench/`, `benchmarks/`,
`reports/`, `performance/`, `lighthouse/`), имеет perf-имя (`lighthouse-*`,
`k6-*`, `autocannon*`, `*budget*`, `*baseline*`, …) или находится по
задокументированному пути по умолчанию. Форму подтверждает сам `kind`.
Ограничение и есть то, что делает домен детерминированным: собственные JSON
sidecar'ы аудита не являются кандидатами, поэтому запись отчёта не меняет
следующий отчёт.

| kind | форма | метрики |
| --- | --- | --- |
| `nocowboy.perf.report` | `{ kind, version: 1, tool?, metrics: { "<id>": number } }` | любая метрика каталога |
| `nocowboy.perf.budgets` | `{ kind, version: 1, budgets: [{ metric, max, maxRegressionPercent? }] }` | объявленные потолки |
| `nocowboy.perf.baseline` | `{ kind, version: 1, generatedAt?, metrics: { "<id>": number } }` | принятые значения прошлого прогона |
| `nocowboy.perf.db` | `{ kind, version: 1, database?, slowQueryThresholdMs?, slowQueries?, tables? }` | `db.slowQueries`, `db.seqScans`, `db.locks`, `db.largestTableMb` |
| Lighthouse JSON | `{ lighthouseVersion, audits: { "<audit-key>": { numericValue } } }` | LCP, INP (включая `experimental-`), CLS, TBT, TTFB |
| k6 `--summary-export` | `{ metrics: { http_req_duration, http_reqs, http_req_failed } }` | p50/p95/p99, throughput, error rate |
| autocannon `-j` | `{ connections, duration, latency, requests, errors, non2xx }` | p50, p99, throughput, error rate |

`null`-аудит Lighthouse означает «не применимо к этому прогону» и не является
измерением. autocannon публикует p50/p99, но **не** p95, поэтому p95 остаётся
неизмеренным, а не интерполируется. Пути по умолчанию — `perf/report.json`,
`perf/budgets.json`, `perf/baseline.json`, `perf/db.json`; битый файл по
одному из них — это зафиксированный failure, а битый кандидат в другом месте —
просто не артефакт (и не выдумывает failure).

Правила доверия, которые важнее парсеров:

- одна метрика — один артефакт: два артефакта с одной метрикой дают failure, и
  метрика **не** используется;
- бюджет, объявленный дважды — в одном артефакте или в двух — даёт failure;
  остаётся первое объявление, позднее не используется;
- бюджет `max` для higher-is-better метрики (`api.throughput`, `cache.hitRate`)
  отвергается как failure: потолок на улучшение — ложное срабатывание, поэтому
  метрика остаётся `unbudgeted`, а не получает вывернутый наизнанку вердикт;
- больше одного baseline — failure, тренд не считается, а строка coverage
  называет оба файла, а не «нет артефакта»;
- неизвестный metric id, отрицательное значение, ratio или процент вне
  диапазона — failure с файлом и метрикой в причине.

## Бюджеты и тренд

`budgets.ts` отвечает на два разных вопроса; метрика может пройти один и
провалить другой.

- **бюджет** — `max` это потолок, и он применим только к lower-is-better
  метрике. `value > max` — `exceeded`, severity `error`, confidence
  `confirmed`. Находка несёт `measured`, `budget` с источником (объявленный
  артефакт или порог каталога) и `over budget: <delta> (<percent>)`.
  Для higher-is-better метрик потолок объявил бы улучшение нарушением, поэтому
  такое объявление отвергается на границе доверия (failure с именем метрики), а
  `resolvePerfBudgets` и `evaluatePerfBudgets` дополнительно не превращают его
  в вердикт: метрика попадает в `unbudgeted`. Тренд направление уже учитывает,
  и бюджет не имеет права с ним расходиться.
- **тренд** — движение сравнивается с baseline с учётом направления метрики и
  допуска (`maxRegressionPercent` из объявленного бюджета, иначе допуск
  каталога). Ухудшение за пределами допуска — `regressed` (severity `warning`);
  улучшение за пределами допуска — `improved`; всё внутри полосы — `stable`.
- Процент равен `null`, когда знаменатель нулевой (нулевой бюджет или нулевой
  baseline). Находка тогда называет абсолютную дельту и прямо говорит, что
  процент не определён — `Infinity` и выдуманный процент не выдаются никогда.
- Метрика без бюджета вообще попадает в `unbudgeted` и делает строку coverage
  `budgets` равной `unchecked`; она никогда не принимается молча.
- Метрика baseline, которую этот прогон не измерил, попадает в
  `trendMissing`, чтобы сокращение набора измерений было видно.

`createPerfBaseline` / `formatPerfBaseline` превращают принятые измерения
прогона в артефакт baseline со стабильным порядком ключей и завершающим
переводом строки; `parsePerfBaselineValue` — обратная операция, и тест
прогоняет оба направления.

## Coverage (23 строки)

Таблица coverage — честный ответ на вопрос «что не проверено». Строка бывает
`checked` (полностью измерено и оценено), `unchecked` (ничего не измерено или
измерена только часть строки) или `empty` (строка assets на дереве без
HTML/CSS). У каждой `unchecked` строки назван нужный артефакт или домен.

Строки покрывают: CWV, bundle size и code splitting, hydration/режим рендера,
изображения и шрифты, латентность API p50/p95/p99, throughput и error rate,
queries per request, N+1, медленные запросы, отсутствующие индексы, full scans,
блокировки, размер таблицы, connection pool, пик heap, рост heap, холодный и
тёплый старт, фоновые задачи, CPU, I/O и сеть, cache hit rate, покрытие
бюджетами и тренд. Обнаруженный инструментарий рендера
(`next/nuxt/svelte/remix/astro` config) и сборки
(`vite/webpack/rollup/esbuild/rspack` config) без соответствующего артефакта
попадает в unsupported-сигналы, а не в pass.

Три контроля только для человека и рендерятся как attestation: field CWV из
реальных пользователей (CrUX/RUM), load test на production-трафике и объёме
данных, измерение на самом медленном поддерживаемом устройстве и сети.

## Статические правила (3)

`static.ts` доказывает дефекты производительности из одной декларации:

| rule id | дефект | confidence |
| --- | --- | --- |
| `perf/img-without-dimensions` | `<img>` с реальным `src`, без `width`/`height` и без inline `aspect-ratio` — риск layout shift | `hypothesis` |
| `perf/font-display-missing` | `@font-face` без `font-display` — невидимый текст / поздний swap | `hypothesis` |
| `perf/render-blocking-script` | классический `<script src>` в `<head>` без `async`, `defer` или `type="module"` | `hypothesis` |

HTML-комментарии маскируются без смещения офсетов, поэтому номера строк
точные; шаблонная заглушка (`{{…}}`, `<%…%>`) или пустой `src` — не находка. У
каждого правила есть молчащий чистый аналог в тестовом корпусе, поэтому тихое
правило — это доказательство, а не молчание по построению.

## Точки кода

| путь | ответственность |
| --- | --- |
| `src/nocowboy/audit/perf/types.ts` | каталог метрик, виды артефактов, строки coverage, контракт результата |
| `src/nocowboy/audit/perf/artifacts.ts` | ограниченный поиск, валидация формы, политика неоднозначности и failure |
| `src/nocowboy/audit/perf/budgets.ts` | разрешение бюджетов, вердикты budget/trend, находки, запись baseline |
| `src/nocowboy/audit/perf/static.ts` | проверки деклараций HTML/CSS |
| `src/nocowboy/audit/perf/index.ts` | `PERF_RULES`, `analyzePerfFiles`, `runPerfAudit`, `renderPerfSection` |
| `src/nocowboy/audit/registry.ts` | `PERF_RULES` дописаны в `CORE_RULES` (8 дескрипторов, без блокировки) |
| `src/nocowboy/audit/release-report.ts` | опция `performance` и поле `AuditReportData`; полный аудит запускает `runPerfAudit(root)` и рендерит `## Performance` после `## DevOps` |

Секция всегда сообщает, сколько найдено метрик, артефактов, бюджетов,
превышений и регрессов, а затем перечисляет бюджеты, тренд, таблицу coverage,
failures артефактов, неподдержанный инструментарий, обязательные attestation'ы,
находки, переиспользованные меж доменов находки и явную строку
`blocking: none`.

## Тесты

`test/nocowboy/audit/perf/performance.test.ts` (35 кейсов) покрывает:

- **budget**: объявленное превышение с перерасходом и процентом, опубликованный
  порог CWV без объявления, clean-кейс внутри бюджета, нулевой бюджет (процент
  не определён), измеренная метрика без бюджета (строка unbudgeted), отказ
  `max`-бюджета для higher-is-better метрики и резолвер, который не превращает
  такое объявление в потолок;
- **trend**: регресс с дельтой/процентом/допуском, stable внутри допуска,
  регресс higher-is-better метрики, отсутствие baseline → строка `unchecked`;
- **artifacts**: CWV из Lighthouse с `null`-аудитом, процентили/throughput/
  error rate из k6, p50/p99 из autocannon при неизмеренном p95, дубль метрики
  отбрасывается как неоднозначный, битый путь по умолчанию зафиксирован,
  не-артефактный JSON игнорируется, неизвестная метрика и ratio вне диапазона
  отвергаются, дубль бюджета внутри одного артефакта даёт failure (первое
  объявление побеждает), два baseline дают failure с именами файлов и
  `unchecked`-строкой тренда без выбора «единственно верного» файла;
- **database artifact**: находка медленного запроса на запрос с порогом в
  evidence, находки сканов и блокировок на таблицу, агрегированные метрики,
  отсутствующие секции остаются неизмеренными;
- **static**: размеры изображения с точной строкой, render-blocking против
  deferred/module, `@font-face` с `font-display` и без, пустая строка assets;
- **reuse**: строки N+1/индексов `unchecked` без находок БД, `checked` с ними и
  без повторного вывода под perf rule id;
- **coverage/report**: чистый полностью измеренный кейс, дерево без артефактов,
  обнаруженный инструментарий без адаптера, отрендеренная секция, регистрация
  всех 8 правил, round-trip baseline.

`test/nocowboy/audit/audit-full-report.test.ts` утверждает, что реальный прогон
`buildAuditReport` содержит секцию `## Performance`.

## Честные ограничения

- **Измерения зависят от окружения.** Домен сообщает число из артефакта и его
  источник; он не заявляет, что число воспроизводится на другой машине. Именно
  поэтому ни одно правило здесь не гейтит merge.
- **Адаптер есть не для любого инструмента.** Принимаются только Lighthouse,
  k6, autocannon, выгрузка статистики БД и нормализованный отчёт. WebPageTest,
  Grafana k6 Cloud, Playwright traces и собственные benchmark-форматы требуют
  конвертации в `nocowboy.perf.report`; до этого их метрики остаются
  `unchecked`.
- **Bundle и hydration требуют артефакта.** Инструментарий сборки и рендера
  обнаруживается, но аудит не запускает сборку: размер бандла, разбиение на
  чанки и время hydration сообщаются только когда их поставляет
  build/runtime-артефакт.
- **Покрытие N+1 и индексов — это ссылка, а не вторая реализация.** Полный
  аудит не запускает домен БД, поэтому в основном отчёте эти две строки
  `unchecked` и говорят об этом; вызывающий, который уже прогнал домен БД,
  передаёт его находки, и строки становятся `checked`.
- **Потолок нельзя объявить для higher-is-better метрики.** Артефакт бюджета
  знает только `max`, поэтому объявление отвергается целиком: настроить
  `maxRegressionPercent` для throughput или cache hit rate через
  `nocowboy.perf.budgets` сейчас нельзя — для тренда действует допуск каталога
  (10%). Отдельное поле `min` (floor) — будущая работа, а не скрытая семантика
  `max`.
- **Запись baseline — библиотечный шов.** `createPerfBaseline` /
  `formatPerfBaseline` экспортированы и покрыты round-trip тестом, но CLI-команды,
  которая пишет `perf/baseline.json`, пока нет; проект коммитит артефакт сам.
- **Одна метрика — один артефакт.** Два источника одной метрики фиксируются как
  неоднозначность, и метрика не используется. Агрегация между прогонами
  сознательно не делается — это было бы выдумыванием числа.
- **Статические правила — `hypothesis`.** Они доказывают декларацию
  (отсутствующий атрибут, дескриптор или `defer`) и механизм, а не измеренное
  runtime-следствие.
- **Field-данные не собираются.** CrUX/RUM, production-нагрузка и реальная
  матрица устройств остаются ручными attestation'ами; аудит никогда не выдаёт
  лабораторный прогон за field-данные.
