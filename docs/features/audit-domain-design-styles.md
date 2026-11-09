# Design/styles audit domain (`audit-domain-design-styles`)

> Roadmap id: `audit-domain-design-styles` — статус ведётся в `docs/roadmap.json`.
> Release: v1.27.0. Человекочитаемая пара к
> `packages/opencode/src/nocowboy/audit/design/*` и
> `packages/opencode/test/nocowboy/audit/design/*`.

## Description

CSS/HTML были вне аудита: не проверялись дизайн-токены, хардкод-цвета и
отступы, типографика, темы, варианты компонентов, адаптивные брейкпоинты,
CSS-архитектура и визуальные регрессии. Домен закрывает эту дыру
детерминированным source-проходом: он читает стили, разметку и артефакты
скриншотов, переданные вызывающей стороной, и доказывает факты о них. Браузер
не запускается, скриншоты не снимаются.

Домен — **проход полного отчёта**, как legal и code quality. Его находки
рендерятся в собственной секции `## Design & Styles` и **не попадают** в поток
находок merge-gate и в ratchet: гипотеза о дизайне не может блокировать merge,
а merge-gate не платит за обход дерева.

Три слоя, один контракт:

| слой | файл | ответственность |
|---|---|---|
| каталог | `design/catalog.ts` | 25 rule id, язык регистрации (`css`/`any`), scope, зоны |
| детектор | `design/detect.ts` | чистый `detect(input)`: источники на входе, находки + coverage на выходе |
| адаптер | `design/run.ts` | `runDesignAudit(root, options)`: читает дерево через общий asset-классификатор |

`design/index.ts` — публичный barrel. Парсер (`design/parse.ts`) — небольшой
детерминированный CSS/SCSS-ридер: комментарии и строковые литералы
маскируются, поэтому `}` внутри `content: "}"` не сдвигает границу блока;
вложенность схлопывается в составной селектор; cascade layers и theme-scopes
сохраняются; конструкция, которую парсер не структурирует, пропускается, а не
интерпретируется.

## Rules

Каждое собственное правило зарегистрировано в `CORE_RULES` через `DESIGN_RULES`
(ключ `(language, ruleId)`, append-only, **не блокирующее**). Общие CSS-детекторы
переиспользуются, а не копируются.

### Собственные правила (25)

| zone | rule id | дефект | confidence |
|---|---|---|---|
| tokens | `design/token/hardcoded-radius` | литерал `border-radius` вместо токена | hypothesis |
| tokens | `design/token/hardcoded-shadow` | литерал `box-shadow`/`text-shadow` | hypothesis |
| tokens | `design/token/hardcoded-font` | литеральный стек `font-family` | hypothesis |
| tokens | `design/token/duplicate` | один root-токен объявлен дважды в файле | hypothesis |
| tokens | `design/token/drift` | root-токен с конкурирующими значениями между файлами | hypothesis |
| typography | `design/typography/hardcoded-size` | литеральный `font-size` при наличии типографических токенов | hypothesis |
| typography | `design/typography/line-height` | `line-height` меньше 1 / меньше кегля / меньше 100% | confirmed |
| typography | `design/typography/long-measure` | мера `max-width` больше 90ch | hypothesis |
| typography | `design/typography/inconsistent-scale` | два кегля отличаются меньше чем на 1px | hypothesis |
| color-contrast | `design/color/contrast` | пара foreground/background ниже WCAG AA 4.5:1 (3:1 для крупного текста) | confirmed |
| themes | `design/theme/unpaired-foreground` | theme-scope меняет фон без переднего плана (или наоборот) | hypothesis |
| interaction-states | `design/state/missing-focus-visible` | стиль `:hover` есть, `:focus`/`:focus-visible` — нигде | hypothesis |
| interaction-states | `design/state/focus-outline-removed` | outline фокуса убран без замены | confirmed |
| components | `design/component/inconsistent-variant` | соседние варианты расходятся по appearance-свойству | hypothesis |
| breakpoints | `design/layout/ad-hoc-breakpoint` | больше четырёх различных ширин media-query | hypothesis |
| overflow | `design/layout/root-overflow-hidden` | `overflow: hidden` на `:root`/`html`/`body` | hypothesis |
| z-index | `design/layout/z-index-extreme` | `z-index` ≥ 9999 или < 0 | hypothesis |
| z-index | `design/layout/z-index-scale` | больше восьми различных ненулевых `z-index` | hypothesis |
| specificity | `design/css/id-selector` | id-селектор в стилях | confirmed |
| specificity | `design/css/high-specificity` | пять и более class-level компонентов в селекторе | confirmed |
| dead-css | `design/css/duplicate-declaration` | конкурирующие литеральные объявления в одном блоке | confirmed |
| dead-css | `design/css/redundant-declaration` | одинаковое объявление повторено в блоке | confirmed |
| dead-css | `design/css/empty-rule` | style-правило с пустым блоком | confirmed |
| cascade-layers | `design/css/important-outside-layer` | `!important` вне любого объявленного `@layer` | hypothesis |
| visual-regression | `design/visual/regression` | смена размера, pixel diff выше 0.1% или разные digest | confirmed |

### Переиспользуемые asset-правила (7)

`asset/css-hardcoded-color`, `asset/css-magic-spacing`, `asset/css-important`,
`asset/css-z-index`, `asset/css-unused-selector`, `asset/css-unused-token`,
`asset/css-undefined-token` выполняются доменом через `scanCssFile` /
`scanCssProject` и названы в coverage-ledger. Повторное объявление создало бы
два написания одного факта.

## Coverage: молчаливый clean невозможен

`DesignResult.coverage` — ledger из 15 зон (`tokens`, `typography`,
`color-contrast`, `themes`, `semantic-colors`, `interaction-states`,
`components`, `breakpoints`, `overflow`, `z-index`, `specificity`,
`cascade-layers`, `dead-css`, `visual-regression`, `font-performance`). Каждая
зона — строка с одним статусом:

| статус | значение |
|---|---|
| `checked` | поверхность существует и проход её исследовал |
| `empty` | в scope нет стилей (причина: `no stylesheets in scope`) |
| `unchecked` | поверхность доказать нельзя (нет тёмной темы, неразрешённые цветовые пары, нет брейкпоинтов, нет usage-корпуса, нет артефактов скриншотов, …) с причиной |
| `manual` | `font-performance`: бинарные шрифты не читаются; размер и subsetting требуют аттестации |

Filesystem-адаптер добавляет два списка честности:

- `unread` — стили, которые классификатор не смог прочитать (`too-large` больше
  2 МБ, `unreadable`); названы в отчёте и никогда не считаются clean;
- `excluded` — файлы, исключённые общим asset-scope (`fixture`/`generated`/
  `backlog`), поэтому fixture-стиль не становится дефектом.

`runDesignAudit` может принять `snapshots`; детерминированный проход сам
скриншоты не снимает. Без артефактов зона `visual-regression` — `unchecked`, а
каждый id снапшота назван в `coverage.uncoveredVisuals`.

## Report section

`renderDesignSection` выдаёт `## Design & Styles`: строку на зону, счётчики
checked/empty/unchecked/manual и сравнённых снапшотов, затем поимённо каждую
unchecked-зону, manual-контроль, снапшот без артефакта, нечитаемый стиль и
группу исключённых файлов, и blocking-постуру. Не выполненный проход печатает
`Not run: the audit workflow did not execute the design pass.` — секция не
исчезает.

Wiring: `runAuditWorkflow({ design: true })` заполняет
`AuditWorkflowResult.design`. Release-report, `audit full --report` и
`runFullAuditReport` включают проход; merge-gate — никогда. CLI `audit full`
включает его только для `--report`/`--out`.

## Code points

```
packages/opencode/src/nocowboy/audit/design/
  index.ts          публичный barrel (detect, runDesignAudit, правила, типы)
  catalog.ts        25 registry-дескрипторов, blocking-eligible набор
  types.ts          rule ids, DesignInput/DesignResult, coverage, unread/excluded
  parse.ts          CSS/SCSS-парсер, селекторы, специфичность
  tokens.ts         сбор/resolve токенов, literal radius/shadow/font, duplicate/drift
  typography.ts     кегль, line-height, мера, шкала
  color.ts          парсер цветов, WCAG-контраст, semantic-токены, theme pairing
  states.ts         покрытие hover/focus/active/disabled, два a11y-правила
  components.ts     варианты компонентов по appearance-свойствам
  layout.ts         брейкпоинты, root overflow, z-index
  architecture.ts   id/специфичность, дубли объявлений, пустые правила, layers
  snapshots.ts      сравнение артефактов (digest, RGBA, diffRatio)
  coverage.ts       15-зонный ledger и причины unchecked/empty
  emit.ts           единая фабрика находок (severity/confidence)
  report.ts         секция `## Design & Styles`
  run.ts            filesystem-адаптер через общий asset-классификатор
packages/opencode/test/nocowboy/audit/design/design-styles.test.ts
docs/features/audit-domain-design-styles.md
```

Регистрация и вызов: `registry.ts` (`...DESIGN_RULES.map(registryDescriptor)`),
`workflow.ts` (опция `design`, результат `design`), `release-report.ts`
(`design: true`, секция), `full-report.ts` (полный отчёт), `cli/cmd/audit.ts`
(`audit full --report`).

## Tests

`packages/opencode/test/nocowboy/audit/design/design-styles.test.ts` (58 тестов):

- чистый корпус даёт ноль находок, и только доказуемое отсутствие становится
  `unchecked`/`manual`;
- каждое рекламируемое правило (собственное и переиспользуемое) имеет дефектный
  кейс, срабатывающий ровно этим rule id, с path, line, evidence, message, repro;
- каждое blocking-eligible собственное правило молчит на чистом корпусе;
- визуальное сравнение по байтам/digest/порогу, включая отсутствующий артефакт,
  который назван, а не признан совпавшим;
- границы парсера (скобки в строках/комментариях), схлопывание SCSS и
  детерминизм при разном порядке входа;
- границы точности: нет типографического токена — нет «хардкода» кегля;
  контраст считает порог AA 4.5:1; пара `var()`-fallback не считается дублем;
  `z-index: 9998` молчит, `9999` — срабатывает;
- регистр: каждое собственное правило зарегистрировано и не блокирует; каждый
  переиспользуемый id резолвится под `css`;
- содержимое секции отчёта, включая режим «не запускался»;
- filesystem-runner: находки с диска, чистый корпус, исключение fixture,
  слишком большой файл назван `too-large`, и wiring workflow off/on (`design`
  отсутствует без запроса и не попадает в основной поток находок).

Запуск:

```
cd packages/opencode && bun test test/nocowboy/audit/design/design-styles.test.ts
cd packages/opencode && bun run typecheck
```

## Honest limitations

- **Нет браузера и скриншотов.** Layout, hover/focus-рендеринг, computed styles
  и stacking contexts не измеряются. Визуальные регрессии сравниваются только
  когда внешний runner передал артефакты (`digest`, RGBA `pixels` или готовый
  `diffRatio`); иначе зона `unchecked`.
- **Нет бинарных шрифтов.** `font-performance` — `manual`: размер файла,
  `font-display` и subsetting из исходников не доказываются.
- **Нет симуляции каскада.** Специфичность считается приближённо (ids,
  class/attribute/pseudo-class, type); вес `:is()/:where()/:not()` и реальный
  порядок каскада не вычисляются. `cascade-layers` проверяет размещение
  `!important`, а не разрешённый порядок слоёв.
- **Контраст локальный.** Сравниваются только пары foreground/background в одном
  блоке; наследование, alpha-композиция над предками и `color-mix()` не
  разрешаются. Неразрешённые пары считаются и показываются как `unchecked`-зона.
- **Парсинг, не компиляция.** SCSS/Less-вложенность схлопывается; миксины,
  функции, `@extend` и динамические значения не раскрываются. Литерал в
  аргументе миксина всё равно остаётся литералом.
- **Гипотезы о замысле.** Хардкод-значения, асимметрия вариантов, зоопарк
  брейкпоинтов и z-index, парность тем и литеральные кегли могут быть
  намеренными; они репортятся как hypothesis и никогда не блокируют.
- **Корпус консервативен.** Unused-селекторы/токены требуют usage-корпуса из
  разметки/исходников; если его прочитать не удалось, зона `dead-css` —
  `unchecked`, а не «мёртвый код».
- **Scope-политика общая.** Файлы в fixtures, generated-выхлопе и
  `docs/backlog/` исключаются asset-классификатором, а стили больше 2 МБ
  называются `too-large`, а не парсятся.
- **Секция повторяет общие asset-находки.** Переиспользуемые `asset/css-*`
  правила попадают и в основной поток (asset-проход), и в design-секцию — это
  те же зарегистрированные правила, а не второй детектор; счётчики секции
  описывают покрытие домена, а не уникальность находок.
