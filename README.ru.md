# NoCowboy

[English](README.md) · **Русский**

Сайт: [nocowboy.pro](https://nocowboy.pro)

<p align="center">
  <img src="logo/logo.svg" alt="NoCowboy" width="420">
</p>

<p align="center">
  <img alt="runtime: Bun 1.3.14 or newer" src="https://img.shields.io/badge/runtime-Bun%20%3E%3D1.3.14-000?style=flat-square">
  <img alt="TUI: SolidJS + OpenTUI" src="https://img.shields.io/badge/TUI-SolidJS%20%2B%20OpenTUI-4f46e5?style=flat-square">
  <img alt="лицензия: проприетарная" src="https://img.shields.io/badge/license-proprietary-black?style=flat-square">
</p>

Терминальный AI-харнесс для разработчиков. Рантайм Bun, TUI на SolidJS, ядро на TypeScript, поставка одним скомпилированным бинарником.

NoCowboy — кодинг-агент, который живёт в терминале. Он читает и редактирует файлы, запускает тесты, управляет вашей оболочкой и координирует субагентов — всё под вашим явным контролем. Без браузера, без Electron, без скрытого состояния. Имя — это тезис: **no cowboy coding**. Детерминированное исполнение, прозрачные границы команд и харнесс, который стоит прямо над вашей оболочкой, а не за песочницей абстракции.

NoCowboy — форк [Kilo Code](https://github.com/kilo-org/kilocode) (харнесс линии OpenCode). Движок, промпты, TUI, роли агентов и инструменты переработаны для разработчиков, которые работают с любым OpenAI-совместимым или локальным эндпоинтом, а не с одним вендором.

---

## Зачем NoCowboy?

### Ноль Electron-балласта

Весь харнесс — это программа на Bun, скомпилированная в один нативный бинарник через `bun build --compile`. Node.js в рантайме не нужен; рядом с бинарником поставляются сайдкары (грамматики tree-sitter, снимок каталога `models.dev`).

Запуск — не полная загрузка. `--version` и `--help` резолвятся из статического реестра команд без загрузки телеметрии, авторизации и базы, а любой другой вызов лениво импортирует только нужный модуль команды — за ~1400 модулей жадного графа никто не платит. См. `packages/opencode/src/cli/registry.ts`.

### Реактивное состояние терминала

TUI — это дерево компонентов SolidJS, отрисованное через [OpenTUI](https://github.com/sst/opentui) (`@opentui/solid`). Состояние живёт в мелкозернистых реактивных сторах; рендерер сравнивает обновления сигналов, а не пишет сырые ANSI-последовательности.

Поэтому раскладка alternate-screen остаётся стабильной: потоковые токены, карточки инструментов, сайдбар, диалоги и промпт объявлены, а не нарисованы императивно. Скролл, перенос и перекомпоновка — забота рендерера, а не ручной математики escape-последовательностей.

### Инструменты первого класса и нативный контроль процессов

Инструменты не прикручены сбоку — это интерфейс между агентом и вашей машиной:

- **Shell** — настоящий bash или powershell-инструмент с парсингом команд через tree-sitter, таймаутами и пофайловыми шаблонами разрешений (`packages/opencode/src/tool/shell.ts`).
- **PTY** — интеграция `bun-pty` и `node-pty` для интерактивных терминалов.
- **Фоновые задачи** — dev-серверы и вотчеры, запущенные и управляемые из TUI, а не `&`-фоном вручную.
- **LSP** — hover, определения и диагностика как инструмент.
- **Форматтеры**, **вотчер файлов**, **снимки** (undo и revert правок агента).
- **MCP** — клиенты Model Context Protocol, запускаемые и контролируемые харнессом.

Каждый вызов инструмента проходит через движок разрешений. Ограниченные роли — `architect` (без записи), `planner` (пишет только под `docs`), `reviewer` (только чтение) — обеспечиваются разрешениями, а не соглашением.

### Сжатие контекста и контроль стоимости

Длинные сессии не раздуваются молча. Харнесс уплотняет, прунит и бюджетирует контекст:

- `compaction.auto` и `compaction.prune` — автоматическое уплотнение и прунинг устаревшего вывода инструментов с настраиваемым вербатим-хвостом (`compaction.tail_turns`).
- `context_profile` — бюджетирование `compact`, `standard` или `deep`: какую часть большого окна модели задача может занять.
- `budget` — лимиты сессии `max_cost_usd` и `max_tokens` с `on_exceed: "downgrade" | "abort"`.
- `tool_output.max_lines` и `max_bytes` — слишком большой вывод инструмента пишется на диск и показывается превью, а не вставляется в промпт.
- Вотчдоги — таймауты простоя, первого события и зависания субагента прерывают молчащий провайдер вместо зависшего хода.

---

## Что нового в 1.27.0

- **Аудит-программа** — 13 routing-доменов (security, api-db, devops, ui-ux, design, a11y, perf, deps, code-quality, legal, docs-config, rise, mcp) и 47 реализованных StackPack'ов, один оркестратор с общим бюджетом и quality gate, который падает ниже измеренных целей precision и recall. См. [release notes](docs/releases/1.27.0.md).
- **Один словарь** — `scan`, `verify`, `merge-gate`, `completion-audit`, `project-audit`, `item-review`, `batch-review`; `merged` означает «ждёт completion-аудита». См. [терминологию аудита](docs/reference/audit-terminology.md).
- **Конфиг — единственный источник истины для моделей** — один резолвер, один путь записи, каждая поверхность называет слой, из которого пришло значение ([страница фичи](docs/features/config-single-source-of-truth.md)).
- **Наблюдаемая деградация памяти** — NUTAUSIK сообщает о недоступности вместо того, чтобы сертифицировать тишину ([страница фичи](docs/features/nutausik-memory-contract.md)).
- **Бенчмарк вместо рейтинга** — матрица харнессов публикует `not measured — reason` везде, где нет прогона с моделью ([бенчмарк](docs/analysis/harness-benchmark-2026-11-09.md)).

---

## Обзор архитектуры

```
  ┌──────────────────────────────────────────────────────────────────────┐
  │  CLI-вход — bun bin/nocowboy  →  src/index.ts (yargs)                 │
  │  ленивый реестр команд: за запуск грузится ровно один модуль команды  │
  └───────────────┬──────────────────────────────────────────────────────┘
                  │  $0 (без подкоманды)              one-shot           server
                  ▼                                   ────────           ──────
        ┌────────────────────┐                nocowboy run <msg>    nocowboy serve
        │  TUI  (SolidJS +   │                                      nocowboy web
        │  OpenTUI, сигналы) │                                      nocowboy attach <url>
        └─────────┬──────────┘
                  │  реактивный стор и шина событий
                  ▼
  ┌──────────────────────────────────────────────────────────────────────┐
  │  Цикл агента  —  session/processor.ts · session/prompt.ts             │
  │  выбор агента → системный промпт → стрим → вызовы → повтор           │
  └───────────┬───────────────────────────┬───────────────────────────────┘
              │                           │
              ▼                           ▼
  ┌───────────────────────┐   ┌───────────────────────────────────────────┐
  │  Стрим LLM (AI SDK)   │   │  Движок разрешений                        │
  │  session/llm.ts       │   │  allow, ask, deny; на инструмент и шаблон │
  │  каталог провайдеров  │   └───────────────┬───────────────────────────┘
  │  (снимок models.dev)  │                   │ одобрено
  └───────────────────────┘                   ▼
                                  ┌──────────────────────────────────────┐
                                  │  Реестр инструментов — tool/registry │
                                  │  read · grep · glob · edit · write · │
                                  │  patch · shell · task · webfetch ·   │
                                  │  MCP · LSP · background · skill ·    │
                                  └───────────────┬──────────────────────┘
                                                  ▼
                     shell и PTY · файловая система · LSP · MCP-процессы · git
```

**Зоны ответственности**

| Слой | Код | Ответственность |
|---|---|---|
| CLI | `packages/opencode/src/index.ts`, `cli/registry.ts`, `cli/cmd/*` | Разобрать argv, минимально загрузиться, выполнить одну команду (TUI, `run`, `serve`, …). |
| TUI | `packages/opencode/src/cli/cmd/tui/*` (компоненты, рендерер, клавиши) и `packages/opencode/src/nocowboy/cli/cmd/tui/*` (оболочка приложения, маршруты) | Реактивная отрисовка (SolidJS и OpenTUI), промпт, диалоги, сайдбар, клавиши. |
| Сессия | `packages/opencode/src/session/*` | Модель сообщений, цикл агента, стриминг, уплотнение, ретраи, передача разрешений. |
| Агент | `packages/opencode/src/agent/*` | Встроенные агенты, промпты, базовые разрешения, спавн субагентов. |
| Инструменты | `packages/opencode/src/tool/*` | Инструменты, отданные модели, и их исполнение. |
| Провайдеры | `packages/opencode/src/provider/*` | Каталог моделей (встроенный снимок `models.dev` и живое обновление) и обвязка SDK. |
| Ядро | `packages/core/src/*` | Общие примитивы: глобальные пути, флаги, схема конфига, файловая система, события. |
| Плагины и SDK | `packages/plugin`, `packages/sdk` | Публичная поверхность расширения (кастомные инструменты, хуки, TUI-плагины). |

---

## Требования и установка

**Требования**

- [Bun](https://bun.sh) **≥ 1.3.14** (закреплён как `packageManager` в `package.json`).
- **Linux x64** или **macOS arm64** для поставляемых release-бинарников. Матрица сборки в `packages/opencode/script/build.ts` также описывает цели Linux arm64 и musl, macOS x64 и Windows, но дефолтная release-сборка их отфильтровывает (блок `nocowboy_change`); на этих платформах запускайте `bun run dev` из исходников. Windows-запуски из исходников читают git-bash из `NOCOWBOY_GIT_BASH_PATH` (`packages/opencode/src/shell/shell.ts`).
- `git` в `PATH`.

**Установка из релизного архива**

Опубликованный архив самодостаточен: скомпилированный бинарник, рантайм-сайдкары,
`config/` и `install.sh`. Установщик проверяет `sidecars.manifest`, готовит файлы
во временном каталоге, меняет сайдкары до бинарника, добавляет `~/.nocowboy/bin`
в `PATH` и ставит дефолтный конфиг в `~/.config/nocowboy/` (`install.sh`).
Строка `VERSION` в репозиторном `install.sh` — шаблон: при сборке архива она
заменяется версией из `packages/opencode/package.json`
(`packages/opencode/script/build.ts:456`), так что файл в репозитории не является
заявлением о версии релиза.

```bash
tar -xzf nocowboy-linux-x64.tar.gz
cd nocowboy-linux-x64
./install.sh
nocowboy --version
```

**Запуск из исходников**

```bash
git clone https://github.com/ldco/nocowboy.git
cd nocowboy/app

bun install            # установка воркспейса (bun.lock)
bun run dev            # запуск TUI из исходников (bun --watch)
```

`bun run dev` выполняет `dev.sh`, который указывает Bun на `packages/opencode/src/index.ts` с перезагрузкой по watch.

**Сборка бинарника**

```bash
# релизные цели (linux-x64, darwin-arm64): dist/TARGET/bin/nocowboy
bun run --cwd packages/opencode build

# собрать только текущую платформу
bun run --cwd packages/opencode script/build.ts --single

# полная релизная сборка: typecheck + build + (на Linux) обновление ~/.nocowboy/bin
bun run release
```

**Связать команду `nocowboy`**

```bash
cd packages/opencode
bun link               # выставляет bin `nocowboy` глобально
nocowboy --version     # печатает версию сборки
```

На Linux `bun run release` также ставит свежий бинарник в ~/.nocowboy/bin; на других платформах сборка идёт только в `dist`.

**Первый запуск**

```bash
nocowboy init          # общесистемная настройка первого запуска (провайдеры, дефолты)
nocowboy auth login    # настроить AI-провайдера и учётные данные
nocowboy               # запустить TUI
```

---

## Конфигурация и окружение

### Файлы конфигурации

Конфиг — это JSONC. Файлы сливаются по приоритету; поздние источники побеждают.

**Глобальный** — ~/.config/nocowboy/ (уважает `XDG_CONFIG_HOME`):

```
config.json  →  nocowboy.json  →  nocowboy.jsonc     (низший → высший)
```

~/.config/nocowboy/nocowboy.jsonc создаётся при первой загрузке. Легаси TOML-файл `config` однажды мигрируется в `config.json`.

**Проектный** — ищется вверх от рабочего каталога до корня git-worktree:

```
nocowboy.jsonc | nocowboy.json          # корень проекта (и предки)
.nocowboy/nocowboy.jsonc | .nocowboy/nocowboy.json
.opencode/nocowboy.jsonc | .opencode/…  # совместимые с upstream пути
```

Проектный конфиг **недоверенный**: подстановка `{env:…}` отклоняется, а чтение `{file:…}` ограничено корнем проекта. Глобальный конфиг доверенный.

### Окружение

| Переменная | Эффект |
|---|---|
| `NOCOWBOY_CONFIG` | Путь к явному файлу конфигурации (доверенный). |
| `NOCOWBOY_CONFIG_CONTENT` | Встроенное содержимое конфига JSON или JSONC. |
| `NOCOWBOY_CONFIG_DIR` | Дополнительный каталог конфигурации. |
| `NOCOWBOY_TUI_CONFIG` | Путь к файлу конфигурации TUI. |
| `NOCOWBOY_DISABLE_PROJECT_CONFIG` | Игнорировать проектный конфиг целиком. |
| `NOCOWBOY_SERVER_PASSWORD` и `NOCOWBOY_SERVER_USERNAME` | Basic-аутентификация для `serve` и `attach`. |
| `NOCOWBOY_DISABLE_MODELS_FETCH`, `NOCOWBOY_MODELS_URL`, `NOCOWBOY_MODELS_PATH` | Управление источником каталога моделей. |
| `NOCOWBOY_DISABLE_AUTOUPDATE` | Отключить самообновление. |
| `NOCOWBOY_EXPERIMENTAL` | Включить экспериментальные возможности. |
| `NOCOWBOY_DB` | Переопределить путь к базе SQLite. |

Учётные данные провайдеров читаются из переменных окружения (или `nocowboy auth login`). Частые ключи: `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `DEEPSEEK_API_KEY`, `OPENROUTER_API_KEY`, `MOONSHOT_API_KEY`, `GEMINI_API_KEY` или `GOOGLE_API_KEY`, `MISTRAL_API_KEY`, `GROQ_API_KEY`, `XAI_API_KEY`. Полный список по провайдерам — во встроенном снимке `models.dev`: он готовится при сборке (`packages/opencode/script/nocowboy/models-snapshot.ts:64`) и поставляется как `models-snapshot.json` рядом с бинарником (`packages/opencode/script/build.ts:352`); парсер — `packages/opencode/src/nocowboy/provider/models-snapshot.ts:1`, живое обновление идёт через `packages/opencode/src/nocowboy/provider/models-refresh.ts:5`.

### Ключи конфигурации (поддерживаемое подмножество)

```jsonc
{
  "$schema": "https://nocowboy.dev/config.json",

  "model": "deepseek/deepseek-v4-flash",   // provider/model
  "small_model": "deepseek/deepseek-v4-flash",
  "subagent_model": "kimi-for-coding/kimi-k2.7-code",
  "default_agent": "auto",                  // основной агент, когда не задан другой

  "lang": "ru",                             // "ru" включает русские промпты и UI; "en" (по умолчанию)

  "agent": {
    "worker": { "mode": "all", "model": "deepseek/deepseek-v4-flash", "prompt": "./worker.md" }
  },

  "provider": {
    "my-endpoint": {
      "api": "https://example.com/v1",
      "npm": "@ai-sdk/openai-compatible",
      "env": ["MY_ENDPOINT_API_KEY"],
      "models": { "my-model": { "cost": { "input": 0.1, "output": 0.3 } } }
    }
  },

  "mcp": {
    "context7": { "type": "remote", "url": "http://127.0.0.1:9201/mcp", "enabled": true }
  },

  "permission": {
    "*": "allow",
    "bash": { "rm -rf /": "ask", "*": "allow" },
    "edit": { "*.env": "ask", "*": "allow" }
  },

  "compaction": { "auto": true, "prune": true, "tail_turns": 2 },
  "context_profile": "standard",            // "compact" | "standard" | "deep"
  "budget": { "max_cost_usd": 5, "on_exceed": "downgrade", "downgrade_model": "deepseek/deepseek-v4-flash" },
  "tools": { "webfetch": true, "websearch": false },
  "instructions": ["~/.config/nocowboy/instructions/*.md"],
  "plugin": ["./.nocowboy/plugin/my-plugin.ts"],
  "indexing": { "enabled": true }
}
```

Авторитетная схема — `packages/opencode/src/config/config.ts` (`Config.Info`); схема агента — `packages/opencode/src/config/agent.ts`. Проверить конфиг на предупреждения и ошибки: `nocowboy config check`.

---

## Рабочий процесс и справочник команд

### Интерактивный режим (TUI)

```bash
nocowboy                 # запустить TUI в текущем каталоге
nocowboy <project>       # запустить в каталоге проекта
```

Клавиши (лидер — `Ctrl+X`):

| Клавиши | Действие |
|---|---|
| `Tab` и `Shift+Tab` | Следующий и предыдущий агент |
| `Ctrl+P` | Палитра команд |
| `Ctrl+X`, затем `a` `m` `t` `l` `n` | Агенты, модели, темы, сессии, новая сессия |
| `Ctrl+X`, затем `b` `c` `s` | Сайдбар, уплотнить сессию, статус |
| `Enter` | Отправить |
| `Shift+Enter`, `Ctrl+J` | Перенос строки |
| `Ctrl+T` | Переключить вариант модели |
| `Ctrl+C` | Выход |

Встроенные агенты: **auto** (диспетчер, по умолчанию), **architect**, **planner**, **worker**, **reviewer**, **nocowboy** (собеседник). Роли, промпты и дефолтные модели задаются по агенту и переключаются по `Tab`.

### Headless и one-shot

```bash
nocowboy run "add a health endpoint and a test"          # один ход
nocowboy run --continue "now wire it into the router"    # продолжить последнюю сессию
nocowboy run -m deepseek/deepseek-v4-flash "refactor X"  # выбрать модель
nocowboy run --agent worker "fix the failing tests"      # выбрать агента
nocowboy run --format json "list open TODOs"             # поток сырых JSON-событий
nocowboy run --autopilot "drive the goal to completion"  # без человека до готовности или --max-turns
```

Флаги разрешений и ветвления: `--auto` (автоодобрять всё), `--dangerously-skip-permissions` (одобрять всё, что не запрещено явно), `--branch [name]` (создать git-ветку и переключиться на неё).

### Основные команды

| Команда | Назначение |
|---|---|
| `nocowboy init` | Первый запуск, общесистемная настройка. |
| `nocowboy auth login \| list \| logout` | Управление AI-провайдерами и учётными данными (алиас `providers`). |
| `nocowboy models [provider]` | Список доступных моделей. |
| `nocowboy agent create \| list` | Создать и перечислить агентов. |
| `nocowboy mcp add \| list \| start \| stop \| status \| logs \| install \| remove` | Управление MCP-серверами. |
| `nocowboy session list \| delete` | Управление сессиями. |
| `nocowboy config check` | Проверка конфигурации. |
| `nocowboy roadmap init \| generate \| verify \| import \| archive` | Управление роадмапом: импорт `docs/backlog`, архив завершённого, регенерация доков, верификация. |
| `nocowboy scan [full\|diff]` | Детерминированный скан (0 LLM): правила, граф, паки, ассеты, покрытие. Не аудит. |
| `nocowboy project-audit` | Проектный аудит: проход агента плюс скан по всему дереву. Ничего не промоутит. |
| `nocowboy completion-audit` | Completion-аудит (0 LLM): проверить смерженный транк и промоутить или вернуть каждый merged-элемент. |
| `nocowboy stats` | Статистика токенов и стоимости. |
| `nocowboy repomap` | Сгенерировать карту репозитория в стиле Aider. |
| `nocowboy export [sessionID]` и `nocowboy import <file>` | Перенос данных сессии в JSON. |
| `nocowboy upgrade [target]` | Самообновление. |
| `nocowboy debug …` | Подкоманды диагностики. |

### Серверный режим

```bash
nocowboy serve            # headless-сервер
nocowboy web              # сервер и веб-интерфейс
nocowboy attach <url>     # подключить TUI к запущенному серверу
```

### Слэш-команды (в TUI)

Команды workflow — это markdown-файлы. Проектные лежат в `.nocowboy/command/*.md`, глобальные — в ~/.config/nocowboy/command/*.md. Примеры в этом репозитории: `/pipeline` (роадмап → спека → worker → тест → reviewer → DONE), `/ponytail-review` (старшее ревью текущего диффа; режимы `audit` и `debt`), `/plan`, `/commit`, `/roadmap`, `/verify`, `/spec-contract`.

---

## Расширяемость и авторство инструментов

### Кастомные инструменты (плагины)

Плагин — модуль, возвращающий хуки; он может регистрировать инструменты, подписываться на события жизненного цикла и расширять TUI. Плагины находятся автоматически в каталоге plugin конфигурации с расширениями `ts` и `js` (и в `plugins`), либо объявляются явно в массиве `plugin`.

```ts
import type { Plugin } from "@nocowboy/plugin"
import { tool } from "@nocowboy/plugin"

export const MyPlugin: Plugin = async () => ({
  tool: {
    mint_ticket: tool({
      description: "Create a ticket in the internal tracker",
      args: {
        title: tool.schema.string().describe("Ticket title"),
        priority: tool.schema.enum(["low", "high"]).default("low"),
      },
      async execute(args, ctx) {
        ctx.metadata({ title: `mint ${args.title}` })
        return { title: args.title, output: `created ${args.title} (${args.priority})` }
      },
    }),
  },
})
```

Файл кладётся в `.nocowboy/plugin/my-tool.ts`. Контракт инструмента — `description`, `args` (схема Zod), `execute(args, context)` — определён в `packages/plugin/src/tool.ts`. `context` даёт `sessionID`, `directory`, `worktree`, `abort`, `metadata(...)` и `ask(...)` (запрос разрешения). Если плагин не в автообнаруживаемом каталоге, зарегистрируйте его в конфиге:

```jsonc
{ "plugin": [["./.nocowboy/plugin/my-tool.ts", { "someOption": true }]] }
```

### Кастомные агенты

Агенты — markdown-файлы (front-matter и системный промпт) в `.nocowboy/agent/*.md` или ~/.config/nocowboy/agent/*.md, либо встроенно в ключе `agent`. Каждый агент выбирает модель, промпт, роль (`primary`, `subagent`, `all`) и набор разрешений — именно так обеспечиваются read-only роли `architect` и `reviewer`.

### Кастомные команды

Слэш-команды — markdown-файлы в `.nocowboy/command/*.md` (проект) или ~/.config/nocowboy/command/*.md (глобально), с необязательным front-matter для `description` и `mode`. Тело — это промпт, который выполняет команда.

### MCP-серверы

Добавляйте MCP-серверы в ключе `mcp` (или `nocowboy mcp add`). Каждый сервер запускается и контролируется харнессом, а его инструменты попадают в общий реестр.

---

## Документация

- [`docs/README.md`](docs/README.md) — индекс документации.
- [`docs/WHY_NOCOWBOY.md`](docs/WHY_NOCOWBOY.md) и [`docs/ru/WHY_NOCOWBOY.ru.md`](docs/ru/WHY_NOCOWBOY.ru.md) — зачем NoCowboy: код-якоря, честные слабые места, датированная таблица сравнения.
- [`docs/ROADMAP.md`](docs/ROADMAP.md) и [`docs/CHANGELOG.md`](docs/CHANGELOG.md) — генерируются из `docs/roadmap.json`.
- [`docs/backlog/`](docs/backlog) — человеческий бэклог: один файл на идею, архивы `working` и `finished` ведёт харнесс.
- [`docs/features/`](docs/features) — одна страница на каждую выпущенную фичу.
- [`docs/reference/`](docs/reference) — playbook форка, манифест движка, глоссарий, заметки об архитектуре, [терминология аудита](docs/reference/audit-terminology.md).
- [`docs/releases/1.27.0.md`](docs/releases/1.27.0.md) — release notes 1.27.0 (что вышло, что нет).
- [`docs/features/docs-final-rewrite.md`](docs/features/docs-final-rewrite.md) — инвентаризация и верификация документации.
- [`docs/analysis/harness-benchmark-2026-11-09.md`](docs/analysis/harness-benchmark-2026-11-09.md) — воспроизводимый бенчмарк харнессов (без выдуманных оценок).
- [`docs/guides/mobile-1.7.0.md`](docs/guides/mobile-1.7.0.md) — как пользоваться мобильным клиентом (по-русски).
- [`docs/guides/autopilot.md`](docs/guides/autopilot.md) — автономные прогоны (`/goal`, `/roadmap`).

---

## Разработка

```bash
bun turbo typecheck                    # typecheck всех пакетов
bun run --cwd packages/opencode test   # тест-сьют (всегда изолированный раннер; сырой `bun test` делит воркеры и падает по таймауту 5 с)
bun scripts/verify-roadmap.ts          # проверить каждый DONE-пункт роадмапа против кода
bun run docs:check                     # проверить, что сгенерированные доки в синхроне
```

`docs/roadmap.json` — единственный источник истины для `ROADMAP.md` и `CHANGELOG.md`: регенерируйте через `bun run docs:gen`, вручную сгенерированные файлы не правят. Завершённые пункты уезжают в `docs/roadmap-finished.json`; все читатели объединяют оба файла, так что архивация — это разделение хранения, а не удаление. `docs/backlog/` — человеческий вход, из которого растёт роадмап; автоматизация никогда его не генерирует и не удаляет.

---

## Лицензия

NoCowboy — коммерческий продукт с закрытым исходным кодом. Все права защищены. Использование — только по коммерческой лицензии, см. [LICENSE.md](LICENSE.md). MIT-части, унаследованные от Kilo Code и opencode, перечислены в [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
