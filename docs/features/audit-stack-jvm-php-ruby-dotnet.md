# JVM / PHP / Ruby / .NET StackPacks — audit

Архитектура StackPack'ов (см. `docs/features/audit-stack-packs.md`) и наборы
JS/TS, Python/Go/Rust уже поставлены. Этот item закрывает оставшиеся крупные
стеки: JVM (Spring Boot), PHP (Laravel, Laravel Octane, RoadRunner, FrankenPHP,
Swoole), Ruby (Rails) и .NET (ASP.NET Core).

Каждый пак — это данные плюс исполняемые matcher'ы: один модуль в
`audit/stacks/packs/`, строка в `defaultStackPackLoaders()`, строка в каталоге
(`implemented: true`), пара bad/good фикстур, corpus и семантический рецепт.
Второго реестра, второго conformance-гейта и второго `scanStack` не появилось:
всё идёт через существующие `StackPackRegistry`, `STACK_CONFORMANCE_SUITE` и
`report.ts`.

## Что поставлено

| pack | язык | kind | detection (dependencies / config / convention) | правил |
|---|---|---|---|---|
| `spring-boot` | java | framework | `spring-boot-starter-web`, `spring-boot-starter-webflux` | 4 |
| `laravel` | php | framework | `laravel/framework`, `artisan` | 3 |
| `laravel-octane` | php | framework | `laravel/octane`, `config/octane.php`, `octane-worker.php` | 3 |
| `roadrunner` | php | runtime | `spiral/roadrunner-worker` / `-http` / `roadrunner` / `-cli`, `.rr.yaml`, `rr.yaml` | 3 |
| `frankenphp` | php | runtime | `dunglas/frankenphp`, `dunglas/frankenphp-symfony`, `Caddyfile.frankenphp`, `frankenphp-worker.php` | 3 |
| `swoole` | php | runtime | `ext-swoole`, `openswoole/core`, `swoole/swoole`, `swoole*.php` | 3 |
| `rails` | ruby | framework | `rails`, `config/application.rb` | 3 |
| `dotnet` | csharp | framework | `Microsoft.AspNetCore.App`, `Microsoft.NET.Sdk.Web` | 4 |

Итого 8 паков и 26 правил. Четыре PHP-рантайма живут в одном модуле
`packs/php-runtime.ts`: matcher у них общий (worker-модель одна), а detection
spec, фикстуры и corpus — свои у каждого, поэтому правило не может
разъехаться между RoadRunner, FrankenPHP, Swoole и Octane.

## Правила

Все matcher'ы path-aware: правило читает один файл (`path` + `source`) и
возвращает совпадения с номером строки и доказательством. Реестровый id —
`stack/<pack>/<rule>`.

### Java / Kotlin — Spring Boot (`spring-boot`)

| правило | severity | срабатывает на |
|---|---|---|
| `jpa-n-plus-one` | error | вызов Spring Data finder'а внутри `for` / `while` / Kotlin `forEach { }` |
| `admin-route-no-auth` | error | `@*Mapping` с путём `/admin` в файле без `@PreAuthorize`/`@Secured`/`@RolesAllowed` |
| `field-injection` | warning | `@Autowired`/`@Inject` на поле, а не на конструкторе |
| `unvalidated-request-body` | warning | параметр `@RequestBody` без `@Valid`/`@Validated` в его объявлении |

Транзакции, профили, actuator и конфигурация security-фильтра — семантические
focus-пункты пака: им нужен граф бинов и фильтр-чейн, а не текстовый шаблон.

### PHP — Laravel (`laravel`)

| правило | severity | срабатывает на |
|---|---|---|
| `mass-assignment` | error | `create/update/fill/forceFill/firstOrCreate($request->all()|input())` или `$guarded = []` |
| `env-outside-config` | warning | `env('KEY')` в PHP-файле вне `config/` (исключены `vendor/`, `tests/`, `storage/`) |
| `csrf-except-wildcard` | error | `$except` в `VerifyCsrfToken.php` с элементом, содержащим `*` |

`env()` внутри `config/` — норма: `config:cache` грузит именно эти файлы.
Точное исключение (`['stripe/webhook']`) не является wildcard'ом и не
репортится; шаблон (`['api/*']`, `['*']`) — репортится.

### Ruby — Rails (`rails`)

| правило | severity | срабатывает на |
|---|---|---|
| `n-plus-one` | error | чтение ассоциации (`where/find_by/each/count/size/...`) у переменной блока `each/map/collect/find_each` |
| `strong-params` | error | `create/update/new(params[...])` или `params.permit!` |
| `csrf-skip` | error | `skip_before_action :verify_authenticity_token` |

Правило N+1 разрешает переменную блока (`|post|` → `post.comments.count`) и
молчит, если в файле есть `includes`/`preload`/`eager_load`.

### C# — .NET / ASP.NET Core (`dotnet`)

| правило | severity | срабатывает на |
|---|---|---|
| `ef-n-plus-one` | error | запрос через `DbContext`-получатель (`_db`, `db`, `context`, `ctx`, `ApplicationDbContext`, `database`) внутри `for`/`foreach`/`while` |
| `admin-route-no-auth` | error | `[HttpGet("admin/...")]`/`[Route("admin/...")]` в файле без `[Authorize]` |
| `async-void` | error | объявление `async void Method(` |
| `sync-over-async` | warning | `SomethingAsync().Result`, `GetAwaiter().GetResult()`, `task.Wait()` |

`ef-n-plus-one` намеренно требует DbContext-получатель: `order.Items.Where(...)`
в цикле — это LINQ-to-Objects, работа в памяти, а не N+1. `sync-over-async`
не считает `response.Result` (свойство DTO) блокировкой Task'а.

### Долгоживущие PHP-воркеры (`roadrunner`, `frankenphp`, `swoole`, `laravel-octane`)

| правило | severity | срабатывает на |
|---|---|---|
| `worker-state-leak` | error | запись данных запроса в `self::$x` / `static::$x` / `$GLOBALS[...]` / `static $x` |
| `blocking-in-worker` | warning | `sleep`/`usleep`/`time_nanosleep`/`time_sleep_until` (кроме `->sleep()`, `::sleep()`) |
| `missing-graceful-shutdown` | error | `while (true)` без выхода **или** Swoole-сервер без shutdown/signal-хука |

Тесты и `Console/`, `migrations/`, `seeders/` не считаются воркер-кодом:
`sleep()` в тесте — не блокировка воркера.

## Детекция

Пак детектируется по манифесту пакетного корня, конфиг-файлу или конвенции
пути — тем же `detect.ts`/`manifest.ts`, что и остальные паки. Для этого item
парсер манифестов получил два недостающих формата:

- **Gradle** (`build.gradle`, `build.gradle.kts`) — координата
  `group:artifact:version` в `implementation/api/compileOnly/runtimeOnly/
  kapt/ksp/annotationProcessor/testImplementation/classpath`; именем
  зависимости считается artifact, как `artifactId` в Maven. Это даёт Spring
  Boot и (в будущем) любой пак, объявленный только в Gradle.
- **`*.csproj`** — кроме `PackageReference` читаются `FrameworkReference`
  (`Microsoft.AspNetCore.App`) и SDK проекта (`<Project Sdk="Microsoft.NET.Sdk.Web">`):
  ASP.NET Core приложение часто не имеет ни одного `PackageReference`.

`pom.xml` (artifactId), `composer.json` (require/require-dev) и `Gemfile`
(`gem "..."`) уже поддерживались. Detection per package root: монорепо с
`apps/api` (Spring) и `apps/web` (Next.js) даёт два стека с разными корнями.

## Неподдержанное — `unchecked`, никогда `clean`

Каталог различает `implemented: true` (пак есть) и `implemented: false` у
`kind: "framework"` — это `UnsupportedStack`, который отчёт печатает как
`unchecked` с именем фреймворка и причиной `unsupported-stack`.

В этом item такой строкой стал **Ktor** (`ktor-server-core`, Kotlin):
`build.gradle.kts` с Ktor детектируется, пака нет, значит проект получает
`unchecked`-зону `ktor`, а не «чисто». Symfony (`symfony/framework-bundle`) и
Phoenix (`mix.exs`) остаются declared-but-absent по тем же правилам.

## Языковое покрытие не подменяется стековым

Отдельное следствие регистрации: правила StackPack'а регистрируются в общем
реестре под своим языком (`java`, `php`, `ruby`, `csharp`), чтобы finding нёс
правильный язык. Но стековое правило исполняется только при детектированной
стеке, поэтому оно **не** доказывает, что язык проверяется целиком.

Реестр теперь различает два вопроса:

- `registry.language("java")` — «есть ли правило с таким языком» (да, правило
  Spring-пака); finding сохраняет язык;
- `registry.hasLanguagePack("java")` — «есть ли языковой пак»; только это
  считается покрытием в `buildReportCoverage` (`withRules`, `known`,
  `withoutRules`) и в проверке полноты diff-прогона (`examined`).

Без этого разделения Java-проект без Spring выглядел бы покрытым правилами,
которые никогда не запускались, — ложный clean. Языковые паки java/php/ruby/
csharp (полный набор language-wide правил) в этот item не входят: Ruby и C#
покрыты существующими database/contract правилами, Java и PHP — только
стековыми, и отчёт говорит об этом прямо (`java: no registered rule` рядом с
`spring-boot: checked`).

## Corpus и conformance

У каждого пака есть примеры (bad/good под одним путём), минимум один clean
кейс и по defect-кейсу на правило с точным ожидаемым набором `(rule, path)`.
`STACK_CONFORMANCE_SUITE` исполняет corpus через тот же `scanStack`, что и
репозиторный прогон, поэтому clean-кейс с finding'ом или defect-кейс без
ожидаемого правила валят регистрацию пака, а не отчёт.

Corpus намеренно содержит кейсы, доказывающие точность, а не только полноту:

- .NET: LINQ-to-Objects в цикле и свойство `Result` у DTO — ноль finding'ов;
- Laravel: именованное исключение CSRF и `config/services.php` с `env()` —
  ноль finding'ов, `bootstrap/app.php` с `env()` — finding;
- PHP-воркеры: `Coroutine::sleep()` и `tests/SlowTest.php` — ноль finding'ов;
- Spring: Kotlin `forEach` и Java `for` — finding; streaming-цикл без запроса —
  ноль finding'ов.

## Отчёт

Stack-секция (`renderStackSection`) печатает для каждого стека статус
(`checked` / `unchecked` / `empty`), число прочитанных файлов, число finding'ов,
список исполнившихся правил и evidence детекции (`pom.xml declares
spring-boot-starter-web`). Под таблицей — `### Framework rule evidence` с
правилом, путём и строкой-доказательством. Детектированный фреймворк без пака
попадает в `unchecked`-зону `stack:<id>` с причиной.

## AC → evidence

| AC | evidence |
|---|---|
| Spring Boot, Laravel, Rails, .NET, RoadRunner, FrankenPHP, Swoole, Octane детектируются, есть bad/good кейсы | `test/nocowboy/audit/stacks/jvm-php-ruby-dotnet.test.ts` — «JVM/PHP/Ruby/.NET detection» (Maven, Gradle, composer, Gemfile, csproj SDK, four runtimes); «every new pack's rule fires on its bad fixture and stays silent on its good one» |
| Ловятся JPA N+1, mass assignment, Rails N+1, EF N+1, отсутствие auth на admin | там же — «required defect classes» (Spring, Laravel, Rails, .NET) |
| State leakage / blocking / отсутствие graceful shutdown в long-lived PHP workers | там же — «long-lived PHP workers: state leakage, blocking and no graceful shutdown», «Swoole: a WebSocket server without a shutdown hook is flagged» |
| Clean-кейсы без FP; неподдержанный фреймворк — `unchecked` | там же — «clean Spring, Laravel, Rails, .NET and worker projects produce no finding», «.NET: a LINQ-to-Objects loop is not an EF round trip», «Ktor has no pack and is reported unchecked, never clean», «a framework with no pack stays unchecked instead of clean» |
| Отчёт: stack-секция с evidence | там же — «the report has a stack section with the finding and its evidence» |
| Языковое покрытие не подменяется стековым | `test/nocowboy/audit/registry.test.ts` — «a StackPack rule labels a finding but does not cover its language» |

## Команды

```
cd packages/opencode && bun test test/nocowboy/audit/stacks/jvm-php-ruby-dotnet.test.ts
cd packages/opencode && bun test test/nocowboy/audit/stacks/stack-packs.test.ts
cd packages/opencode && bun run typecheck
bun scripts/audit-conformance.ts
bun scripts/quality-ratchet.ts
```

## Ограничения

- Matcher'ы текстовые и намеренно узкие. Spring `admin-route-no-auth` молчит,
  если в файле есть любая security-аннотация (грубая, но безопасная
  эвристика); Rails N+1 молчит, если в файле есть `includes`, даже когда
  другой action в том же файле всё равно делает N+1; .NET N+1 не видит запрос
  через переменную `IQueryable`, объявленную вне цикла.
- `@GetMapping(ADMIN_PATH)` с константой не детектируется: правило читает
  строковый литерал.
- PHP-воркеры: state leak ищется только в присваиваниях от `$request/$session/
  $user/$auth`, а не в произвольном общем сервисе; blocking — только явные
  sleep-функции, не блокирующий I/O.
- Ktor, Symfony, Phoenix — declared-but-absent: `unchecked`, без правил.
- Diff-режим с `--fail-on-uncovered-changed` остаётся языковым: Java-файл в
  Spring-проекте считается непроверенным (нужен language pack), хотя
  Spring-пак его прочитал. Это консервативно (блокирует), а не ложно-зелено;
  stack-секция при этом честно показывает `checked` и число файлов.
- `scripts/structure-audit.ts` уже падает на транке (324 записи), и новые файлы
  паков добавляют к этому 4 записи file-length; baseline структуры —
  авторитетная trunk-операция, в этом item не трогается.
