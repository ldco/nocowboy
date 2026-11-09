# Mobile StackPacks — Capacitor, Flutter, React Native

> Roadmap id: `audit-stack-mobile`; статус ведётся в `docs/roadmap.json`.
> Релиз: v1.27.0. Зависит от `audit-codex-level`.

## Зачем отдельный класс

Mobile — не «веб в другом окне». Распространяемый артефакт здесь — `.apk`/`.aab`/`.ipa`;
отдельно от кода живут подпись релиза, разрешения нативной платформы, deep links,
keychain/keystore, политика App Transport Security и правила сторов. Веб-правила этого
не видят: `androidScheme: "http"` не ломает ни один TypeScript-тест, а `signingConfigs.debug`
в релизной сборке не виден ни линтеру, ни тайпчеку.

Три платформы покрыты тремя StackPack'ами: `capacitor` (P0, TypeScript), `flutter`
(P1, Dart), `react-native` (P1, TypeScript). Пакеты встроены в существующий контракт —
`StackPack`, `StackPackRegistry`, `STACK_CONFORMANCE_SUITE`, `scanStack`/`report.ts` —
без второго реестра и без второго пути проверки. Каждый пакет регистрируется одной
строкой в `defaultStackPackLoaders()` (`stacks/registry.ts`) и строкой каталога в
`stacks/catalog.ts`.

## Что поставляется

| pack | язык | kind | priority | detection | правил |
|---|---|---|---|---|---|
| `capacitor` | typescript | framework | P0 | зависимость `@capacitor/core` или `capacitor.config.{ts,js,json}` | 6 |
| `flutter` | dart | framework | P1 | `pubspec.yaml` | 6 |
| `react-native` | typescript | framework | P1 | зависимость `react-native`/`expo` или `metro.config.*`/`app.config.*` | 6 |

Общие матчеры нативных артефактов — `stacks/packs/mobile-shared.ts`: разрешения
Android, app links, App Transport Security, подпись релиза, cleartext-URL и запись
секрета в открытое хранилище. Пакет по-прежнему объявляет свои правила, фикстуры и
корпус сам; `mobile-shared.ts` не регистрирует ни одного правила.

## Точки кода

| файл | роль |
|---|---|
| `packages/opencode/src/nocowboy/audit/stacks/packs/capacitor.ts` | пакет Capacitor: 6 правил, `CAPACITOR_PACK` |
| `packages/opencode/src/nocowboy/audit/stacks/packs/flutter.ts` | пакет Flutter: 6 правил, `FLUTTER_PACK` |
| `packages/opencode/src/nocowboy/audit/stacks/packs/react-native.ts` | пакет React Native/Expo: 6 правил, `REACT_NATIVE_PACK` |
| `packages/opencode/src/nocowboy/audit/stacks/packs/mobile-shared.ts` | общие матчеры нативных артефактов (не регистрирует правил) |
| `packages/opencode/src/nocowboy/audit/stacks/packs/fixtures/{capacitor,flutter,react-native}.json` | bad/good фикстуры правил, clean- и defect-кейсы корпуса |
| `packages/opencode/src/nocowboy/audit/stacks/catalog.ts` | строки каталога трёх пакетов (`implemented: true`, детекция, метаданные правил) |
| `packages/opencode/src/nocowboy/audit/stacks/registry.ts` | регистрация лоадеров в `defaultStackPackLoaders()` |
| `packages/opencode/src/nocowboy/audit/stacks/scan.ts` | область чтения mobile-артефактов, объявленный JSON-конфиг, строка `<pack>-native-build` |
| `packages/opencode/src/nocowboy/audit/stacks/report.ts` | `renderMobileSection`: mobile-секция с evidence |
| `packages/opencode/src/nocowboy/audit/stacks/types.ts` | `MOBILE_STACK_IDS` — набор пакетов с нативным артефактом |
| `packages/opencode/test/nocowboy/audit/stacks/mobile.test.ts` | сквозные тесты пакетов и отчёта |

## Детекция

Детекция — по существующему контракту трёх сигналов (`detect.ts`), на корень пакета:

- `capacitor`: зависимость `@capacitor/core` **или** конфиг `capacitor.config.ts|js|json`.
- `flutter`: `pubspec.yaml` в корне пакета.
- `react-native`: зависимость `react-native` **или** `expo`, конфиги `metro.config.*`,
  `app.config.*` (Expo).

`android/app/src/main/AndroidManifest.xml` намеренно **не** является сигналом Capacitor:
этот файл есть у каждого Flutter- и React-Native-приложения, и как сигнал он детектировал
Capacitor в проектах, которые его не используют. Манифест — вход правила, а не признак
платформы; тест `a Flutter or React Native project is never detected as Capacitor`
фиксирует это.

`app.config.*` — это Expo-конфиг: тот же pack читает `react-native`/`expo` и одну нативную
обвязку. Отдельного Expo-пакета нет, потому что правила и артефакты те же.

## Правила

Всего 18 правил; идентификатор в реестре — `stack/<pack>/<rule>`.

| rule | severity | что доказывается |
|---|---|---|
| `stack/capacitor/android-scheme-insecure` | error | `server.androidScheme` не `https`: origin WebView не безопасный, `__Host-` cookies и service worker отказывают |
| `stack/capacitor/mixed-content` | error | `android.allowMixedContent: true`: `https`-страница грузит `http`-ресурсы |
| `stack/capacitor/excess-permission` | warning | в манифесте объявлено разрешение, ограниченное Google Play |
| `stack/capacitor/cleartext-server` | error | `server.cleartext: true` или `server.url` со схемой `http` |
| `stack/capacitor/wildcard-allow-navigation` | warning | `server.allowNavigation` содержит `"*"`: мост доступен любой странице |
| `stack/capacitor/missing-app-id` | warning | в конфиге нет `appId` — сборка получает общий bundle id |
| `stack/flutter/insecure-token-storage` | error | секрет пишется в `SharedPreferences` (открытый XML) |
| `stack/flutter/cleartext-http` | error | Dart-клиент обращается к `http://` эндпоинту |
| `stack/flutter/excess-permission` | warning | ограниченное Google Play разрешение в манифесте |
| `stack/flutter/unverified-app-link` | warning | `http(s)` intent-filter без `android:autoVerify="true"` |
| `stack/flutter/release-debug-signing` | error | релизная сборка подписана `signingConfigs.debug` |
| `stack/flutter/arbitrary-loads` | error | `NSAllowsArbitraryLoads` в `Info.plist` отключает ATS |
| `stack/react-native/insecure-token-storage` | error | секрет пишется в `AsyncStorage` (открытый файл/SQLite) |
| `stack/react-native/cleartext-http` | error | JS-клиент обращается к `http://` эндпоинту |
| `stack/react-native/excess-permission` | warning | ограниченное Google Play разрешение в манифесте |
| `stack/react-native/unverified-app-link` | warning | `http(s)` intent-filter без `android:autoVerify="true"` |
| `stack/react-native/release-debug-signing` | error | релизная сборка подписана `signingConfigs.debug` |
| `stack/react-native/arbitrary-loads` | error | `NSAllowsArbitraryLoads` в `Info.plist` отключает ATS |

`excess-permission` читает список разрешений, ограниченных Play (`PLAY_RESTRICTED_PERMISSIONS`
в `mobile-shared.ts`): `READ_SMS`, `READ_CONTACTS`, `QUERY_ALL_PACKAGES`,
`MANAGE_EXTERNAL_STORAGE`, `ACCESS_BACKGROUND_LOCATION`, `SYSTEM_ALERT_WINDOW` и т.д.
Обычные (`INTERNET`, `CAMERA` по факту использования) не попадают.

### Ложные срабатывания — часть контракта

Детерминированное правило обязано молчать на чистом коде, поэтому два матчера сужены:

- **cleartext-http** не срабатывает на loopback (`localhost`, `127.0.0.0/8`, `0.0.0.0`,
  `[::1]`, любой `*.localhost`): на телефоне `localhost` — это само устройство, такое
  литерал — база для разбора URL (`new URL(request.url, "http://localhost")`), а не запрос.
  Хосты-идентификаторы (`www.w3.org`, `schemas.android.com`, `json-schema.org`,
  `cyclonedx.org`, …) тоже исключены: это namespaces и `$schema`, а не эндпоинты.
- **insecure-token-storage** срабатывает на *вызов записи* открытого хранилища
  (`AsyncStorage.setItem`, `SharedPreferences.setString`, `putString`, `multiSet`) и только
  если ключ похож на секрет. Строка `/reset-password` или `setItem("last_screen", …)`
  в том же файле — не находка. Обратная сторона: ключ в переменной
  (`setItem(KEY, token)`) правило не увидит — это осознанный false negative, его ловит
  semantic-проход.

Обе границы закреплены не только юнит-тестом, но и clean-кейсом корпуса каждого пакета:
`conformance` сканирует корпус настоящим `scanStack`, поэтому чистая фикстура, начавшая
срабатывать, ломает регистрацию пакета.

### Нативные артефакты в области правил

Правила mobile читают не только код. `scan.ts` допускает к правилам расширения
`xml`, `plist`, `gradle` (`AndroidManifest.xml`, `Info.plist`, `build.gradle`) и,
дополнительно, **конфиг-файл, который пакет сам объявил** в `detection.configFiles`:
поэтому `capacitor.config.json` (JSON, а не код) читается, а `package-lock.json`,
`tsconfig.json` и прочие JSON в область пакета не попадают. Манифесты
(`package.json`, `pubspec.yaml`, `pom.xml`, …) — вход детекции, не источник правил.

## Отчёт

`renderStackSection` печатает общую таблицу покрытия, затем `### Mobile`:
таблицу «платформа → пакет → статус → находки → evidence», список сработавших
mobile-правил с тем же evidence, что и в находке, и блок `Native builds:`. В общей
секции `### Framework rule evidence` mobile-правила не дублируются, а строка
`<pack>-native-build` не повторяется в «Stacks that are not checked» — она уже
показана в mobile-секции.

## Нативная сборка — `unchecked`, а не clean

Для каждой обнаруженной mobile-платформы `runStackAudit` добавляет строку покрытия
`<pack>-native-build` со статусом `unchecked`, если в дереве нет артефакта
`.apk`/`.aab`/`.ipa`. Причина сформулирована явно:
«native build and store signing are manual attestation; no .apk/.aab/.ipa artifact is
present in the tree».

Если артефакт найден, отдельная unchecked-строка не создаётся, а путь к нему
добавляется в evidence строки пакета (`native artifact …`). Аудит по-прежнему не
доказывает, что артефакт подписан релизным ключом: это attestation, а не факт из кода.

## Тесты

- `test/nocowboy/audit/stacks/mobile.test.ts` — сквозные:
  детекция трёх платформ (включая Expo), отсутствие ложной детекции Capacitor по манифесту,
  ловля дефектов Capacitor/Flutter/RN с evidence, чистые проекты без находок,
  `unchecked native-build`, evidence артефакта, mobile-секция отчёта, чтение
  объявленного JSON-конфига и молчание на необъявленном JSON, границы ложных срабатываний,
  бюджет размера пакета.
- `packs/fixtures/{capacitor,flutter,react-native}.json` — bad/good фикстура каждого
  правила, clean-кейс (0 находок) и defect-кейс на каждое правило с точным набором
  `(ruleId, path)`. Фикстуры лежат в JSON, а не в `.ts`: аудит сканирует собственный
  TypeScript, и строка `AsyncStorage.setItem("auth_token", …)` в `.ts`-фикстуре стала бы
  настоящей находкой.
- `test/nocowboy/audit/stacks/stack-packs.test.ts` — матрица каталога, регистрация,
  unsupported-фреймворк (теперь `spring-boot` вместо ставшего реализованным `flutter`).
- `test/nocowboy/audit/registry.test.ts` — `dart` появился в core-реестре, потому что
  Flutter-пакет регистрирует правила под этим языком.

## Границы (честно)

- **`pubspec.yaml` = Flutter.** Чисто Dart-пакет (сервер, CLI) тоже определяется как
  `flutter`: контракт детекции не умеет «И» между сигналами, а `pubspec.yaml` — самый
  дешёвый признак. Правила при этом срабатывают только на реальные дефекты Dart-кода и
  нативных файлов, которые в таком проекте есть. Отдельный Dart-пакет — следующий шаг,
  не этот item.
- **Подпись и стор.** Статически проверяется только *объявление* (`signingConfigs.debug`
  в релизе). Наличие keystore, upload key, подписанного AAB и прохождение store review
  недоказуемы из репозитория: это `unchecked` до attestation.
- **Артефакт в build-выходе не виден.** Обход дерева (`listStackPaths`) пропускает
  `build/`, `dist/` и другие `IGNORED_DIRS`, поэтому `android/app/build/outputs/...apk`
  не попадёт в evidence. Строка `unchecked` остаётся — это и есть корректное поведение;
  артефакт учитывается, только если он лежит в аудируемом дереве.
- **iOS у Capacitor.** Детерминированные правила пакета покрывают Android-конфиг и
  манифест; ATS-политика iOS-оболочки Capacitor отдана semantic-проходу, у Flutter и RN
  она проверяется детерминированно.
- **Правила — текстовые матчеры.** Они не строят граф сборки: вычисляемый ключ конфига,
  переменная вместо строкового литерала, плагин, меняющий манифест при merge, — вне
  детерминированной проверки. Эти классы перечислены в `semantic.focus` пакета
  (bridge/CSP, offline/lifecycle, deep links, secure storage, privacy manifest/data safety,
  PII, consent, 152-ФЗ) и попадают в semantic-проход вместе с `contextRecipe`.

## AC → доказательство

| AC | доказательство |
|---|---|
| Capacitor, Flutter, React Native детектируются | `mobile.test.ts`: `Capacitor is detected from its dependency and config`, `Flutter is detected from its config file alone`, `React Native is detected from react-native and from an Expo project` |
| есть bad/good кейсы | `examples` каждого правила + `each rule fires on its own bad fixture and stays silent on its good one`; conformance `rules` |
| ловятся `androidScheme` не `https`, mixed content, лишние permissions | `Capacitor: a non-https scheme, mixed content and excess permissions are caught with evidence` |
| Flutter/RN: permissions, secure storage, deep links, подпись | `Flutter: insecure storage, cleartext HTTP, permissions, app links and signing are caught`, `React Native: plaintext token storage and excess permissions are caught`; defect-кейсы корпуса |
| clean-кейсы без FP | clean-кейс каждого пакета + `a clean <pack> project produces no finding and is checked`; `cleartext and plaintext-storage rules ignore loopback bases, URI ids and non-secret keys` |
| нативная сборка без артефакта — `unchecked`, не clean | `a clean mobile project still reports the native build as unchecked, not clean`; `a native artifact is recorded as evidence instead of an unchecked hole` |
| отчёт: mobile-секция с evidence | `the section lists each platform and its rule evidence`; `a repository with no mobile stack renders no mobile section` |

## Верификация

```
cd packages/opencode && bun test test/nocowboy/audit/stacks/mobile.test.ts
cd packages/opencode && bun run typecheck
cd packages/opencode && bun run test nocowboy/audit/stacks
bun scripts/audit-conformance.ts
```
