# Audit domain rise architecture

> Релиз v1.26.0. RISE + KISS — архитектурный контракт, применимый к ЛЮБОМУ ПО: вебу, CLI/TUI, MCP-сервису,
> библиотеке, десктопу, мобильному, данным/ML. PM4 — один из профилей, а не определение RISE.

## Контекст

RISE родился в PuppetMaster4 (веб): S-столп там сформулирован через CSRF, cookies, CSP/HSTS, rate limit, egress ledger,
152-ФЗ. Для веба это правильно, но как **универсальный** контракт харнесса это слишком узко: NoCowboy — это CLI/TUI
и MCP-сервис, а не сайт. Нужно переписать RISE в терминах свойств, а конкретику вынести в **профили артефакта**.

## Универсальные определения (tool-agnostic)

- **R — Reliable:** детерминированность, fail-closed, восстановимость, идемпотентность, атомарность записей,
  отсутствие потери данных, наблюдаемость, ограниченные ресурсы, корректный shutdown/resume.
- **I — Intuitive / Lazy DX:** предсказуемость, обнаруживаемость, композируемость, низкое трение; один owner,
  config-as-data, канонические примитивы, ясные ошибки, документация, воспроизводимость.
- **S — Secure:** границы доверия, least privilege, secure-by-default, управление секретами, валидация входа
  на границах, кодирование выхода, authn/authz там, где применимо, защита данных, supply chain, аудит-логи,
  threat model. Web-специфика — не определение, а профиль.
- **E — Efficient:** измеряемые бюджеты, отсутствие лишней работы, эффективное использование CPU/памяти/сети/диска,
  производительность как гейт, без overengineering.
- **KISS:** native platform first, минимум зависимостей, никаких изобретённых абстракций; сущность допустима ⟺
  кормит RISE; DEFER ≠ excess.
- **Zero-BC:** удалять, а не мостить; никаких alias/bridge/legacy-путей.
- **SOLID честно:** SRP/ISP/DIP — да; OCP — сознательно нет (zero-BC); LSP — через контракты.

## Профили (инстанцирование RISE)

- **Web** (PM4/SvelteKit/Next/Nuxt/Phoenix): CSRF, cookies, CSP/HSTS, CORS, XSS, rate limit, egress ledger, 152-ФЗ.
- **CLI/TUI** (NoCowboy): terminal escape injection, untrusted output, секреты в argv/logs/history, права конфигов,
  sandbox плагинов, сигналы, дочерние процессы, подпись обновлений.
- **Service/MCP** (NUTAUSIK): transport auth, schema инструментов, per-tool permissions, rate limit, sandbox,
  лимиты ресурсов, egress, prompt/tool injection, audit logs.
- **Library/SDK** (plugin/sdk): API surface, semver, направление зависимостей, отсутствие глобального состояния,
  error contracts, supply chain.
- **Desktop** (Tauri + Rust native GUI: egui/iced/slint/Dioxus/Leptos/gpui/relm4): capabilities/CSP/IPC/updater для webview; a11y, high-DPI, IME, платформенная интеграция, упаковка/подпись/нотаризация, лицензии — для native.
- **Mobile:** Capacitor/Flutter/React Native; secure storage (Keychain/Keystore), deep links, cert pinning, WebView/bridge, permissions, push, offline, store privacy/152-ФЗ.
- **Data/ML:** provenance, PII, supply chain моделей, prompt injection, eval/drift.
- **Embedded/OS:** memory safety, лимиты ресурсов, подписанные обновления.

## Что проверяем

- Универсальные детерминированные проверки: размер файлов/функций, dependency direction, no `any`/suppressions/non-null,
  пустые catch, config-as-data, BC-alias, идемпотентность, необъявленные deps, layout/asset waste, дублирование.
- Профильные проверки: web (CSRF/CSP/cookies), CLI/TUI (escape injection/secrets), service/MCP (tool schema/permissions),
  library (semver/API), desktop (capabilities), data (PII/provenance).
- Semantic: архитектурные смелы, overengineering, границы, error paths, self-healing, DX.
- Вручную: architecture sign-off, ADR review, two-agent attestation — witness/дата.

## Точки кода

- новый `packages/opencode/src/nocowboy/audit/rules/architecture/*`
- `packages/opencode/src/nocowboy/audit/semantic/prompts/rise.md`
- `packages/opencode/src/nocowboy/audit/precision/corpus/rise/`
- профили: `audit/stacks/profiles/{web,cli,mcp,library,desktop,data}.ts`
- источник канона: PM4 `docs/architecture/pm4-pillars.md`, `docs/contributing/pm4-style-rules.md`

## AC

- Каждый столп RISE и KISS имеет универсальные проверки и corpus-кейсы.
- Минимум два профиля реализованы: web (PM4) и CLI/TUI+MCP (NoCowboy); остальные — явные заготовки.
- PM4-правила A–G отображены на проверки; web-специфика не выдаётся за универсальную.
- Домен применяется к любому проекту; отчёт по столпам и профилю.
- Clean-кейсы без FP; «compliant» не выдаётся без проверки; тест на каждый столп и zero-BC.

**Priority:** P1

**Version при импорте:** v1.26.0
