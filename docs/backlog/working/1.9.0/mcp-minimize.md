# Свернуть MCP к минимуму: nutausik ядром, легаси убрать, community → opt-in

Конфиг `packaging/config/nocowboy.json` заявляет 13 MCP с `enabled: true`, но установлен только
`nutausik`; `git` живёт через npx/uvx, `hooks` падает (-32000 connection closed), остальные first-party
(`@nocowboy/mcp-<name>`) не установлены → Disabled. Цель: минимум процессов и точек отказа на старте,
максимальный коэффициент цена/эффективность.

## Что делает
- `enabled: true` по умолчанию оставить **только `nutausik`** (ядро NoCowboy: память/задачи/сессии).
- **git** — убрать MCP-обёртку, оставить native `src/git/*` (покрывает без отдельного процесса).
- **Убрать легаси** из конфига и `packaging/mcp-servers/`: ralph, puppetmaster, score-engine,
  ncp-validator, plugin-registry (каскад не использует; puppetmaster уже пустышка после v1.4.4).
- **constitution + contract-guard** — решить: встроить проверки в native (`complete_task`) или удалить.
  Пакет не установлен → сейчас это мёртвая декларация.
- **hooks** — чинить порт 9212 или признать native hooks достаточными и убрать `hooks` из конфига.
- **community (context7/sqlite/puppeteer)** — `enabled: false`, запуск on-demand **из TUI** (start/stop в
  Info-табе/диалоге MCP), а не только CLI. Сейчас в TUI есть только `toggle` (enable/disable-флаг),
  процесс поднимается лишь через `nocowboy mcp start <name>` — нужна кнопка start/stop процесса.

## Точки кода
- `packaging/config/nocowboy.json` — дефолтный MCP-список (13 серверов, порты 9200–9213).
- `packaging/mcp-servers/` — first-party (constitution, contract-guard, git, hooks, ncp-validator, plugin-registry, puppetmaster, ralph, score-engine).
- `packages/opencode/src/nocowboy/mcp/{launcher,ports}.ts` — автодетект first-party через `require.resolve`.
- `packages/opencode/src/nocowboy/nutausik-auto-wire.ts` — авто-wire nutausik.

## AC
- Холодный старт поднимает максимум 1–2 MCP-процесса (nutausik + по необходимости), не 13.
- Легаси-серверы удалены из конфига и `packaging/mcp-servers/`; конфиг не врёт про «работает».
- `git` работает native-инструментом, MCP-обёртка не порождает процесс.
- community-серверы стартуют on-demand **из TUI** (start/stop), не занимают порт в простое; `toggle` не подменяет запуск процесса.
- `nocowboy mcp status` отражает реальность (нет Disabled-деклараций без пакета).