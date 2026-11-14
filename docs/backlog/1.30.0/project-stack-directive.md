# Project stack directive: StackPack-знание в промпт агента

> Релиз v1.30.0 (P1). Источник: концепция «Сбер-Агент», критерий 1 — управление контекстом и спецификация стека. Детекция стека в репозитории уже есть; дыра в последней миле — до агента-разработчика она не доходит.

## Контекст

В репозитории уже живёт StackPack-архитектура (`packages/opencode/src/nocowboy/audit/stacks/`):

- `packs/` — **46 паков** (sveltekit, nextjs, nuxt, astro, remix, react, solid, express, fastify,
  hono, koa, nest, bun, rails, laravel, phoenix, spring, dotnet, fastapi, go, rust, actix, axum,
  dioxus, egui, iced, leptos, slint, gin, echo, fiber, gorm, prisma, drizzle, sqlalchemy, pydantic,
  php-runtime, tauri, flutter, capacitor, react-native, mobile-shared, rust-gui, shared);
- `catalog.ts` — `STACK_CATALOG`, `STACK_RULES`, `implementedStackIds`, приоритеты P0/P1/P2;
- `detect.ts` — `detectStacks` и `readStackDetectionInput`: детекция **по package root**
  (монорепо), сигнал с evidence (`dependency` / `config` / `convention`); стек, который
  детектирован, но не запакован, попадает в `unsupported` и рендерится `unchecked`, а не
  тихим «clean»;
- у каждого пака `semantic: { focus, idioms, contextRecipe }` — тип `StackPromptRecipe`
  (`stacks/types.ts`), то есть prompt-рецепты по стекам уже написаны;
- `audit/semantic/prompt.ts` → `renderStackPrompt` уже рендерит эти рецепты в текст;
- `audit/context/stackpack.ts` — границы стека: `serverOnly` / `clientOnly` / `routeFiles` /
  `envPublic` / `envPrivate` (например `NEXT_PUBLIC_*`, `+page.server.ts`, `$env/*/private`);
- `stacks/local.ts` — локальные паки `.nocowboy/audit/stacks/<id>/stack.json` (P2-расширение).

Потребитель всего этого — только audit. В `session/system.ts` из стека инжектится ровно
одна вещь — `SvelteRunes.directiveFor` (`nocowboy/svelte-runes.ts`), частный случай, который
дублирует знание `sveltekit`-пака. Агент-разработчик не получает ни детектированный стек,
ни рамки (`envPublic`/`serverOnly`), ни идиомы. Дыра — не в детекции, а в последней миле:
детекция → промпт агента.

## Что делает

1. **Рендер блока «Project stack» из существующей детекции — без нового детектора.**
   Новый модуль берёт `readStackDetectionInput(dir)` → `detectStacks(...)` (оба из
   `audit/stacks/detect.ts`) и prompt-рецепты детектированных стеков из `scanStack`
   (`prompts: StackPromptSection[]`) либо из каталога. Блок: `id + title`, 2–3 `idioms`
   (жёсткие рамки проекта), при наличии — `envPublic`/`serverOnly` из
   `audit/context/stackpack.ts`; команды `build` / `test` / `typecheck` — простым чтением
   `scripts` ближайшего `package.json` (manifest-парсер паков `scripts` не несёт).
   Бюджет: **≤ 12 строк**, не более 2 стеков на блок.
2. **Инжекция в системный промпт агента.** В `session/system.ts`, рядом с Svelte-директивой,
   через тот же TTL-кэш окружения. Детекции нет — блока нет; проект без манифеста блок не
   получает.
3. **Монорепо.** По одному package root на строку блока; в приоритете корни, содержащие
   текущий файл/репозиторий. Стек без пака печатается как «detected, no pack», а не исчезает.
4. **Устранить раздвоение, а не закрепить.** `SvelteRunes` — временный дубликат `sveltekit`-пака.
   Добавить паку формулировку директивы для агента (поле `semantic.agentDirective` либо
   маппинг из `idioms`), после чего `nocowboy/svelte-runes.ts` удаляется. В этом тикете —
   миграция и тест сверки «директива агента для Svelte-проекта приходит из пака»; удаление
   файла — только когда сверка зелёная.
5. **Override — существующий механизм.** Локальный пак `.nocowboy/audit/stacks/<id>/stack.json`
   (P2) и выключение блока в конфиге. Новую секцию конфига с дублирующими полями не вводить.
6. **`.cowboyrules`.** В `RulesMigrator.LEGACY_RULE_FILE` (`nocowboy/rules-migrator.ts`) сейчас
   только `.nocowboyrules`. Признать legacy-именами также `.cowboyrules` и `.cowboyrules.md`:
   концепция называет файл именно так.

## Точки кода

- `packages/opencode/src/nocowboy/audit/stacks/detect.ts` — `detectStacks`, `readStackDetectionInput` (переиспользуются)
- `packages/opencode/src/nocowboy/audit/stacks/catalog.ts` — `STACK_CATALOG`, `implementedStackIds`
- `packages/opencode/src/nocowboy/audit/stacks/scan.ts` — `scanStack` → `prompts: StackPromptSection[]`
- `packages/opencode/src/nocowboy/audit/semantic/prompt.ts` — `renderStackPrompt` (образец рендера)
- `packages/opencode/src/nocowboy/audit/context/stackpack.ts` — границы `envPublic` / `serverOnly`
- `packages/opencode/src/nocowboy/audit/stacks/local.ts` — `LOCAL_STACKS_DIR = .nocowboy/audit/stacks`
- `packages/opencode/src/session/system.ts` — инжекция блока в `environment()`
- `packages/opencode/src/nocowboy/svelte-runes.ts` — временный дубликат пака, подлежит миграции
- `packages/opencode/src/nocowboy/rules-migrator.ts` — legacy-имена файлов правил
- `packages/opencode/test/nocowboy/agent-stack-directive.test.ts` — новый тест

## AC

- [ ] Блок «Project stack» строится из `detectStacks`; второго детектора или второго реестра стеков в диффе нет (тест структуры: новые парсеры lockfile/manifest не появляются).
- [ ] SvelteKit / Next.js / Nuxt проект получает свои `idioms` и рамки (`$env/*/private`, `NEXT_PUBLIC_*`) в промпте; блок ≤ 12 строк на всех фикстурах (считается тестом).
- [ ] Монорепо с двумя паками печатает оба корня; детектированный стек без пака печатается как «detected, no pack», а не исчезает.
- [ ] Проект без манифеста блок не получает; проект без детекции — поведение промпта не изменилось (тест).
- [ ] Директива агента для Svelte-проекта приходит из `sveltekit`-пака: тест сверки зелёный, затем `nocowboy/svelte-runes.ts` удалён без потери содержания (AC фиксирует порядок).
- [ ] Локальный пак `.nocowboy/audit/stacks/<id>/stack.json` участвует в блоке (фикстура).
- [ ] `.cowboyrules` и `.cowboyrules.md` подхватываются как legacy-правила (тест `rules-migrator`).
- [ ] `bun run typecheck` и `bun run test` зелёные.

**Priority:** P1

**Version при импорте:** v1.30.0

## Связь

`docs/features/audit-stack-packs.md` (архитектура паков), `docs/features/audit-stack-js-ts-frameworks.md` и `audit-stack-python-go-rust.md` / `audit-stack-jvm-php-ruby-dotnet.md` / `audit-stack-mobile.md` / `audit-stack-tauri-elixir-phoenix.md` (наборы паков), `docs/features/audit-context-engine.md` (границы контекста), `reply-guardrails` (правила из паков — тот же источник знания, но на проверке ответа).
