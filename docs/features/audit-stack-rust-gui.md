# Rust GUI StackPacks: egui, iced, Slint, Dioxus, Leptos и платформенный слой

Rust-стек аудита знал только серверные фреймворки (Axum/Actix) и SQLx. GUI —
другой класс: immediate-mode против retained, webview против нативного окна,
DSL против Rust, SSR против бинарника. Общие серверные правила эту модель не
покрывают, а «нет правил» раньше означало «нет строки в отчёте» — то есть
молчаливый clean. Этот item добавляет шесть StackPack'ов, cross-framework
правила платформенного слоя и матрицу упаковки по таргетам, где отсутствие
артефакта — `unchecked`, а не `clean`.

Каждый пак — это данные плюс исполняемые матчеры: один модуль в
`audit/stacks/packs/`, одна строка в `defaultStackPackLoaders()`, одна строка
каталога, переведённая из `implemented: false` в `implemented: true`.
Конформность прогоняется при регистрации: пак без детекции, фикстур, корпуса или
semantic-рецепта не регистрируется вообще.

## Что появилось

| пак | детекция | правил | что ловит |
|---|---|---|---|
| `egui` | `Cargo.toml` объявляет `egui`/`eframe` | 4 | блокировка в `App::update`, принудительный scale factor 1.0, кнопка с пустым label, worker без `request_repaint` |
| `iced` | `Cargo.toml` объявляет `iced` | 3 | блокировка в `update`, блокировка в `view`, `mouse_area` вместо контрола |
| `slint` | `Cargo.toml` объявляет `slint`, либо файл `*.slint` | 3 | нет лицензии в манифесте, `TouchArea` без `accessible-role`, блокирующий Rust-callback |
| `dioxus` | `Cargo.toml` объявляет `dioxus` | 3 | блокировка при рендере `#[component]`, кликабельный `div` без роли, время/random в `rsx!` |
| `leptos` | `Cargo.toml` объявляет `leptos` | 3 | блокировка в `#[server]`, кликабельный `div` без роли, время/random в `view!` |
| `rust-gui` | любая GUI-зависимость (`egui`, `eframe`, `iced`, `slint`, `dioxus`, `leptos`, `gpui`, `relm4`, `gtk4`, `gtk`, `winit`, `wgpu`, `tauri`) | 5 | `unsafe` без `// SAFETY:`, `transmute`, блокировка в event loop (winit/gtk), IME обойдён, размер окна в физических пикселях |

`gpui`, `relm4 / gtk-rs` и `winit / wgpu` остаются в каталоге как
`implemented: false`, `kind: "framework"`: проект на них детектируется и
попадает в отчёт `unchecked` с именем фреймворка. При этом `rust-gui` для них
всё равно детектируется и его cross-framework правила выполняются — «нет
отдельного пака» не превращается в «нет проверки».

`tauri` — отдельный, уже слитый пак (`audit-stack-tauri-elixir-phoenix`):
capabilities/CSP/IPC/updater проверяет он, и Tauri-проект получает два
`checked`-ряда (`tauri` + `rust-gui`). Границу между ними держит
`stacks/scan.ts`: JSON разрешён как вход правил, а cross-framework правила
Rust-стороны продолжают читать только Rust-исходники.

## Правила

### egui / eframe (`egui`)

| правило | severity | срабатывает на |
|---|---|---|
| `blocking-ui-thread` | error | `std::thread::sleep`, `std::fs::*`, `TcpStream::connect`, `Command(..).output()/status()`, `reqwest::blocking` внутри тела `fn update(...)` файла с `eframe::App`/`egui::Context` |
| `scale-factor-override` | warning | `with_scale_factor_override(1.0)` у `ViewportBuilder` |
| `button-empty-label` | warning | `.button("")`, `Button::new("")`, `Button::new(String::new())` |
| `thread-without-repaint` | warning | `impl eframe::App` + `std::thread::spawn` и ни одного `request_repaint` в файле |

### iced (`iced`)

| правило | severity | срабатывает на |
|---|---|---|
| `blocking-in-update` | error | блокирующий вызов в теле `fn update(...)` файла с `iced` |
| `blocking-in-view` | error | блокирующий вызов в теле `fn view(&self ...)` |
| `mouse-area-as-control` | warning | `mouse_area(...)` в файле с `on_press`/`on_release` |

### Slint (`slint`)

| правило | severity | срабатывает на |
|---|---|---|
| `license-undeclared` | error | `Cargo.toml`: `[package]` без `license`/`license-file` и `slint*` в `[dependencies]`/`[build-dependencies]`/`[target.*.dependencies]` |
| `touch-area-no-accessible-role` | warning | `TouchArea { ... clicked => ... }` без `accessible-role` |
| `callback-blocking` | error | блокирующий вызов в теле Rust-callback'а `ui.on_*(...)` |

Лицензия Slint — не формальность: GPL-3.0, коммерческая лицензия и
royalty-free исключение требуют явного выбора, поэтому правило читает манифест,
а не догадывается. Это единственное правило с `inputs: ["manifest"]`; ран сам
выдаёт манифест только паку, который его объявил (см. «Контракт входа»).

### Dioxus (`dioxus`)

| правило | severity | срабатывает на |
|---|---|---|
| `blocking-in-component` | error | блокирующий вызов в теле функции, помеченной `#[component]` |
| `div-click-no-role` | warning | `div { … onclick: … }` в файле с `rsx!`, без `role:`/`tabindex:` в свойствах этого `div` |
| `nondeterministic-in-rsx` | warning | `rand::`/`SystemTime::now` внутри `rsx! { … }` (SSR ≠ hydration) |

### Leptos (`leptos`)

| правило | severity | срабатывает на |
|---|---|---|
| `blocking-in-server-fn` | error | блокирующий вызов в `#[server]`-функции |
| `div-click-no-role` | warning | `<div on:click=…>` без `role=`/`tabindex=` в атрибутах того же тега внутри `view!` |
| `nondeterministic-in-view` | warning | `rand::`/`SystemTime::now` внутри `view! { … }` |

CSRF и авторизация `#[server]`-функций остаются в semantic-рецепте: правило
над текстом не видит middleware-стек и не должно делать вид, что видит.

### Платформенный слой (`rust-gui`)

| правило | severity | срабатывает на |
|---|---|---|
| `unsafe-without-safety` | warning | `unsafe { … }` без `// SAFETY:` на строке выше или первой непустой строке внутри блока |
| `transmute` | warning | `transmute`/`transmute_copy` (в т.ч. `std::mem::`) |
| `blocking-in-event-loop` | error | блокирующий вызов внутри `fn window_event(...)` (winit) или `.connect_*(...)` (gtk) |
| `ime-bypassed` | warning | `WindowEvent::KeyboardInput` + чтение `event.text` без `WindowEvent::Ime` |
| `physical-window-size` | warning | `with_inner_size`/`set_inner_size(…PhysicalSize…)` |

Тайминги/анимации, focus order, упаковка на уровне упаковщика и шрифты/Unicode —
semantic focus: текстовое правило там дало бы ложные срабатывания.

## Контракт входа: манифест — не исходник

Манифест (`Cargo.toml`, `package.json`) — это вход детекции, а не код. До этого
item'а `scan.ts` никогда не отдавал манифест правилам: правило, читающее
`Cargo.toml`, не запускалось на реальном ране вовсе.

Теперь `StackRule.inputs?: readonly StackRuleInput[]` (`"source" | "manifest"`)
объявляет класс файла, а `scan.ts` добавляет манифест в набор файлов **только**
паку, у которого есть правило с `inputs: ["manifest"]`. Пак без такого
объявления манифест не получает, поэтому лицензионное правило не может тихо
прочитать файл, который ран не выбирал. Конформность (`checkInputs`) требует,
чтобы фикстура manifest-правила имела путь манифеста: иначе матчер доказывался
бы на классе файла, которого он никогда не получит.

## Упаковка и таргет-матрица

`rustGuiTargetMatrix` превращает пути репозитория (и содержимое build/CI-файлов,
ограниченное 40 файлами) в статус по шести таргетам: `windows`, `macos`,
`linux`, `wasm`, `android`, `ios`.

- `checked` — в репозитории есть артефакт или шаг упаковки/подписи:
  `.wxs`/`.iss`/`.appxmanifest`, `.entitlements`/`Info.plist`, `.desktop`,
  `Trunk.toml`, `AndroidManifest.xml`, `.xcodeproj`, либо строка CI
  (`macos-latest`, `notarytool`, `pc-windows-msvc`, `wasm32-unknown-unknown`,
  `cargo-ndk`, …).
- `unchecked` — с причиной `no <target> bundle, installer or signing step in the
  repository`. Отсутствие артефакта **никогда** не рендерится как clean.

Сигналы путей — только файлы упаковки: каталог `src/windows/` — это код
управления окнами, а не установщик Windows, и таргет он не подтверждает.

Матрица считается в `runAuditWorkflow` только когда среди детектированных
стеков есть Rust GUI (`rustGuiDetected`), поэтому обычный репозиторий не
получает секцию из шести `unchecked`-строк.

## Отчёт

`release-report.ts` печатает `## Rust GUI` после секции StackPacks:

```
## Rust GUI

targets: 1 checked, 5 unchecked.

| target | status | evidence |
| --- | --- | --- |
| macos | checked | .github/workflows/release.yml: runs-on: macos-latest; … |
| windows | unchecked | no windows bundle, installer or signing step in the repository |
```

Evidence уже выполненных framework-правил остаётся в `## Stack packs`
(`### Framework rule evidence`), чтобы не дублировать находки: GUI-секция
отвечает на другой вопрос — есть ли артефакт под каждый таргет.

## Тесты

`packages/opencode/test/nocowboy/audit/stacks/rust-gui.test.ts`:

- детекция: egui, iced, slint, Dioxus, Leptos, Tauri и `rust-gui` из манифеста;
  Tauri-крейт даёт `checked` и для `rust-gui`, и для пака `tauri`; один
  `*.slint` детектирует Slint по конвенции;
- конформность: каждый новый пак проходит `STACK_CONFORMANCE_SUITE` против своей
  строки каталога; повторный вызов любого правила даёт тот же результат
  (регрессия на stateful-регексп);
- фикстуры: bad срабатывает, good молчит; набор обязательных правил item'а
  присутствует;
- находки: egui/iced/slint/dioxus/leptos/winit на реальных файловых наборах,
  включая `files` в покрытии и evidence первой строки;
- точность: кликабельный ребёнок не приписывается родительскому `div`; роль на
  самом `div` снимает находку в `rsx!` и `view!`; лицензионное правило молчит,
  если манифест не выбран ран'ом; `// SAFETY:` первой строкой внутри блока
  принимается;
- матрица: таргет без артефакта — `unchecked` с причиной; bundle/CI/подпись
  проверяют ровно свой таргет; `src/windows/mod.rs` таргет не подтверждает;
- workflow: матрица попадает в `runAuditWorkflow` и в отчёт; репозиторий без
  Rust GUI не получает матрицу.

## Честные ограничения

- Матчеры текстовые, без разрешения типов. `div-click-no-role` смотрит именно
  на `div`/`<div>`; кликабельный `span`/`li` без роли не репортится (правило
  названо по AC и не расширяется до «любого элемента», чтобы не обвинять
  кастомные компоненты, которые семантику задают сами).
- `#[component]`/`#[server]` распознаются по маркеру в пределах 240 символов
  перед блоком `fn`; макрос, отстоящий дальше (например, за длинным блоком
  doc-комментариев), правило не увидит.
- `ime-bypassed` специфичен для winit (`WindowEvent::Ime`). В gtk/egui IME,
  focus и keyboard navigation — semantic focus, а не текстовое правило.
- Правила применяются к `src/**/*.rs` (`isRustSource`), как и серверные Rust
  паки: `build.rs`, `tests/` и крейты без `src/` вне скоупа.
- Матрица упаковки — доказательство артефакта в репозитории. Подпись, которая
  делается во внешнем сервисе, или артефакт, не закоммиченный в репозиторий,
  остаётся `unchecked`; это осознанно — «не видели» не равно «чисто».
- Лицензия `gpui` (как и его API-стабильность) не проверяется правилом: пак
  объявлен `unchecked`, решение остаётся за человеком.
- CSRF/авторизация `#[server]` остаются semantic-рецептом: правило над текстом
  не видит middleware-стек. Capabilities/CSP Tauri проверяет отдельный пак.

## Проверка

```bash
cd packages/opencode && bun run typecheck
cd packages/opencode && bun test test/nocowboy/audit/stacks/rust-gui.test.ts
cd packages/opencode && bun run test test/nocowboy/audit/stacks
```

## Acceptance criteria → evidence

| AC | evidence |
|---|---|
| egui, iced, slint, Dioxus, Leptos, Tauri детектируются; есть bad/good кейсы | `rust-gui.test.ts` — «egui, iced, slint, Dioxus, Leptos and Tauri are detected from their manifests», «a .slint file alone detects Slint through its file convention», «every pack fires its bad fixture and stays silent on its good one» |
| Ловятся: blocking в UI, нет a11y, high-DPI/IME, лицензия Slint, unsafe/FFI, упаковка | «the packs declare the defects the item requires», «an egui app with blocking, an unnamed button and a forced scale is checked and reported», «iced reports blocking in update and in view; winit reports the event loop and IME», «Dioxus and Leptos report blocking render and an inaccessible click target», «the Slint licence rule reads the manifest the run selected», «the workflow carries the matrix and the stack report carries the evidence» |
| Clean без FP; без native-артефакта — `unchecked`, не clean | «clean Rust GUI projects produce no finding», «a clickable child is not attributed to its parent div», «a role on the clickable div suppresses the finding in both rsx and view», «a target without an artifact is unchecked with its reason», «a platform source module is not a packaged target», «a repository with no Rust GUI stack carries no target matrix» |
| Отчёт: Rust GUI-секция с evidence и target matrix | «the section renders the matrix with evidence and no clean claim for a missing artifact», «the workflow carries the matrix and the stack report carries the evidence» |

## Самоаудит репозитория

Ни одно правило не срабатывает на этом дереве: `packaging/nocowboy-daemon` не
объявляет GUI-зависимостей, а `*.slint`/GUI-исходников в репозитории нет —
детекция не находит стек, поэтому правила не запускаются вовсе. Новых записей в
baseline не добавлено.
