# NoCowboy — Roadmap

> **Только планируемое.** Что уже сделано → [CHANGELOG.md](CHANGELOG.md). Идеи на будущее → [BACKLOG.md](BACKLOG.md).
> **Версионирование:** x.y.z — z только для багфиксов. Роадмап планирует x.y.0.
> **Единственный источник:** `docs/roadmap.json`. `.md` файлы генерируются автоматически.
> **Правило:** DONE-пункт обязан иметь verify-директивы. Если регрессия ломает verify — DONE недействителен.

<!-- AUTO-GENERATED from docs/roadmap.json. Do not edit manually. -->

## v0.11.0 — Quality & Infrastructure — verification loop как DEFAULT behavior

- 🚫 Turso — production SQLite для multi-machine sync
  > Event-sourcing фундамент есть (src/sync/). Turso multi-machine — НЕ РЕАЛИЗОВАН. ADR: Phase 1 blocked.
  > **Блокер:** drizzle-orm/libsql has no subpath — @libsql/client (v0.17.4) установлен, но не может быть интегрирован через Drizzle ORM. Ждём drizzle-orm/libsql export. Подробнее: docs/reference/turso-database-adoption.md
  - src/sync/turso-sync.ts — push/pull sync engine
  - CLI: tausik turso setup/sync/status
  - turso секция в NutausikConfig (url, authToken, syncInterval)
  `verify:file packages/opencode/src/sync/turso-sync.ts`
- 🚫 Vector store switcher UI
  > BLOCKED (2026-10-07 autopilot). Требуется live-верификация + архитектурное изменение; prior attempt (dump 2026-10-06) был реализован и затем ОТКАЧЕН как небезопасный. Что нужно: (1) цепочка конфиг→переиндексация без рестарта (KiloIndexing.reload/onConfigUpdated + чистый детектор indexing-config-key + подписка на global.config.updated), корректность которой наблюдаема только на запущенном индексаторе; (2) БЕЗОПАСНАЯ очистка старого индекса: KiloIndexing.init() резолвится на track() до реальной сборки, а кэш держит один manager на ключ `${directory}\0${root}` — поэтому наивный clearIndexData после reload попадёт в НОВЫЙ manager (нарушает инвариант спеки №2 «старый индекс не удаляется до успешного построения нового»). Корректный дизайн требует захваченного дескриптора СТАРОГО стора (backend+identity) и удаления по нему, затем live end-to-end проверки. Риск потери данных при неверной проводке. Spec: .nocowboy/specs/vector-store-switcher.md.
  - Config→reindex chain без рестарта
  - Безопасная очистка старого backend после rebuild
  - Rollback-тест
- 🚫 Obsidian integration — connect NoCowboy to Obsidian vault via MCP
  > BLOCKED (2026-10-07 autopilot). Требуется manual/live Obsidian. Интеграция = установить плагин obsidian-local-rest-api (MIT, built-in MCP server) и добавить MCP-запись в nocowboy.json (анализ — NUTAUSIK memory #51). Репозиторного кода нет (audit 2026-10-06: 'planned — no code'). AC1 явно 'ручная проверка MCP' — без запущенного Obsidian vault + плагина неверифицируемо. AC2 (ошибка коннектора не блокирует остальные MCP) — свойство MCP fault-isolation (per-client catch в src/mcp/index.ts), отдельного теста нет. Что нужно: живой Obsidian + плагин для AC1; при желании — тест MCP-isolation для AC2.
  - MCP-запись в nocowboy.json
  - Коннектор list/read vault
  - Тест изоляции ошибок MCP

---

## v0.12.0 — Autonomous Agent Loop + Subagent Reliability — Goal Agent, Agent Teams, subagent watchdog, TUI polish

- 🚫 SkillOpt Integration — Self-Evolving Agent Skills (Microsoft Research)
  > Интеграция Microsoft SkillOpt (v0.2.0, MIT) в NoCowboy. SkillOpt-Sleep: nightly self-evolution агента через harvest NUTAUSIK сессий, bounded edits к SKILL.md, validation gate. MCP сервер (паттерн Copilot/Devin), NUTAUSIK Harvest Bridge, /sleep CLI команда, nocowboy backend. 22 задачи, ~92h, 5 фаз. Полный pipeline: init → dry-run → run → status → adopt → schedule. BLOCKED (2026-10-07 autopilot): требуется ВНЕШНИЙ пакет Microsoft SkillOpt (v0.2.0) — отсутствует в репозитории/окружении; AC3 verify = 'ручная проверка'; AC4 требует внешнего раннера `python3 -m skillopt_sleep.experiments.run_experiment`. Mock-only pipeline без реального SkillOpt был бы не интеграцией. Что нужно: установленный/доступный SkillOpt-Sleep toolchain + человеческая валидация gate. Audit 2026-10-06: 'external package absent'; dump тоже держал его blocked.
  - MCP сервер (TypeScript wrapper вокруг python3 -m skillopt_sleep mcp)
  - NUTAUSIK Harvest Bridge (конвертация nocowboy сессий → TaskRecord JSON)
  - /sleep CLI команда в TUI (status/dry-run/run/adopt/schedule)
  - nocowboy backend для SkillOpt (использует провайдеров NoCowboy вместо API ключей)
  - Post-session hook (автоматический harvest+mine после сессии)
  - Skill Framework Bridge (перезагрузка скиллов после adopt)
  - Benchmark validation (SearchQA, gbrain-evals, deterministic experiment)
  `verify:file docs/features/skillopt-integration.md`

---

## v1.0.0-alpha — Alpha Release — internal testing, all features done, no critical bugs

- 🚫 Manual smoke test — основные сценарии пройдены
  > Проверить: init, /sandbox, /share, /ollama, /forget, roadmap verify
  > **Блокер:** Нужен ручной прогон в терминале; в автономной среде недоступен.
  `verify:agent`

---

## v1.0.0-rc — Release Candidate — user testing, performance, docs complete

- 🚫 Alpha feedback incorporated
  > Все фидбеки от alpha-тестеров обработаны и исправлены
  > **Блокер:** Фидбек alpha-тестеров недоступен.
- 🚫 Пользовательское тестирование — 5+ тестеров
  > 5+ человек прогнали основные сценарии. Баги записаны.
  > **Блокер:** Внешние тестеры не запускались.
  `verify:agent`
- 🚫 Performance testing — startup < 500ms, memory < 200MB
  > Холодный старт: < 500ms. RSS: < 200MB  BLOCKED (2026-10-07 autopilot): depends on `rc-user-testing-complete`, which is BLOCKED (needs real user RC testing/feedback — an external human input unavailable to an autonomous run). Cannot be completed honestly without it.
  - Починить benchmark (RSS/exit code)
  - Пороги 500ms/200MB
  - Fail при отсутствии зависимостей
- 🚫 Все известные issues закрыты или имеют миграционный план
  > **Блокер:** Нет полного инвентаря issues и их закрытия.
- 🚫 Документация обновлена — CHANGELOG, ROADMAP, README
  > BLOCKED (2026-10-07 autopilot): depends on `rc-user-testing-complete`, which is BLOCKED (needs real user RC testing/feedback — external human input). Cannot be completed honestly without it.
  - generate-docs из JSON
  - --check в pre-commit
  - Убрать ложные roadmap-утверждения
  `verify:file docs/README.md`

---

## v1.0.0 — Production Release — all tests green, npm published, roadmap verified

- 🚫 RC feedback incorporated
  > Все фидбеки от RC-тестеров обработаны
  > **Блокер:** Фидбек beta-тестеров недоступен.
- 🚫 All tests green — 0 failures, 0 flaky
  > **Блокер:** Полный прогон тестов не продемонстрирован как релизный гейт.
  `verify:cmd bun run test 2>&1 | tail -5`
- 🚫 Roadmap verified — 100% DONE features pass verify
  > BLOCKED (2026-10-07 autopilot): depends on `release-all-tests-green`, which is BLOCKED (depends on `rc-all-issues-resolved` -> `rc-user-testing-complete`, both BLOCKED). Cannot be completed honestly without unblocking the RC testing chain.
  - Убрать | tail без pipefail из verify-roadmap
  - Проверять exit code
  - Полный прогон verify
  `verify:cmd bun run scripts/verify-roadmap.ts`
- 🚫 npm publish — @nocowboy v1.0.0
  > npm publish --tag latest. Binary: nocowboy-linux-x64@1.0.0
  > **Блокер:** Релизные гейты не выполнены.
  `verify:cmd npm view @nocowboy/nocowboy version 2>/dev/null`

---

## v1.7.0 — Mobile: NoCowboy is operable from a phone — an embedded responsive client with typed and dictated prompts, an installable PWA shell, safe non-local access over a tailnet, and a resumable event stream

- ⬜ Embedded web UI bundle: the binary serves a real SPA at /
  > Checked before adding (2026-10-28): serveUIEffect exists at src/server/shared/ui.ts:56 and imports nocowboy-web-ui.gen.ts; ConsoleAssets only matches /console; script/build.ts:88-91 are stubs; packages/app is absent; no index.html exists anywhere outside node_modules; src/cli/cmd/web.ts opens localhost and would show 404.
  `verify:file packages/app/package.json`
  `verify:grep packages/opencode/script/build.ts buildWebConsole`
  `verify:test packages/opencode/test/nocowboy/web-ui-embed.test.ts`
- ⬜ Responsive web client: run and approve sessions from a phone
  > Checked before adding (2026-10-28): the HTTP surface is complete (groups/session.ts, permission.ts, question.ts, project.ts, event.ts) and the SDK client exists at packages/sdk/js. packages/ui has the components but no application; packages/app was removed. No responsive client, no approval UI and no project switcher exist anywhere in the repo.
  `verify:file packages/app/src/app.tsx`
  `verify:test packages/app/test/session-flow.test.ts`
- ⬜ Non-local server access is safe by default
  > Checked before adding (2026-10-28): src/server/auth.ts compares username/password with ===; no rate limiter exists in src/server (grep rateLimit/rate-limit returns only session-export uploader/config); src/cli/cmd/web.ts warns only when NOCOWBOY_SERVER_PASSWORD is empty and still starts; server/server.ts uses node:http with no TLS options.
  `verify:file packages/opencode/src/server/auth.ts`
  `verify:test packages/opencode/test/nocowboy/server-auth-hardening.test.ts`
- ⬜ Phone access without opening a port: tailnet detection and QR handoff
  > Checked before adding (2026-10-28): no tailscale, qrcode or qrcode-terminal reference exists in the repo; src/cli/cmd/web.ts only prints localhost/LAN/mDNS addresses; no QR output anywhere.
  `verify:file packages/opencode/src/cli/cmd/web.ts`
  `verify:test packages/opencode/test/nocowboy/web-access-tailnet.test.ts`
- ⬜ Installable PWA shell for the mobile client
  > Checked before adding (2026-10-28): no manifest.json, no service worker and no PWA references exist outside ownership-manifest.ts and engine-manifest.ts (unrelated files).
  `verify:file packages/app/public/manifest.webmanifest`
  `verify:file packages/app/public/sw.js`
  `verify:test packages/app/test/pwa.test.ts`
- ⬜ Push notifications when a session needs a human
  > Checked before adding (2026-10-28): no webpush, VAPID, PushSubscription or notification service exists in packages/. Existing SSE events for these kinds are already emitted (bus events permission.asked, question.asked, suggestion.shown), so only delivery is missing.
  `verify:file packages/opencode/src/nocowboy/webpush.ts`
  `verify:test packages/opencode/test/nocowboy/web-push.test.ts`
- ⬜ Event stream survives mobile reconnects (Last-Event-ID)
  > Checked before adding (2026-10-28): handlers/event.ts:eventData() sets id: undefined; no Last-Event-ID read and no event buffer exist in src/bus or src/server; the client-side refetch in web-control-client is still required as a second line of defence.
  `verify:test packages/opencode/test/nocowboy/event-resume.test.ts`
- ⬜ Remote relay fails loudly and has a real default gateway
  > Checked before adding (2026-10-28): sessions.ts:419 uses `?? ""`; import.ts:149 falls back to https://ingest.kilosessions.ai (foreign host); remote.ts handler turns any failure into a bare 401. Occurs regardless of the mobile UI work and blocks the no-VPN path.
  `verify:file packages/opencode/src/nocowboy-sessions/sessions.ts`
  `verify:test packages/opencode/test/nocowboy/remote-gateway.test.ts`
- ⬜ Wake the workstation from the phone (WoL sidecar)
  > Checked before adding (2026-10-28): no wake-on-lan, wakeonlan or magic-packet code exists in the repo, and no always-on sidecar package exists. Deliberately last: it only matters once the client and remote access work.
  `verify:file packages/wol-agent/src/index.ts`
  `verify:test packages/wol-agent/test/wake.test.ts`
- ⬜ Voice prompts from the phone: record, transcribe, edit, send
  > Checked before adding (2026-10-28): voice-input is DONE but TUI-only — src/nocowboy/components/voice-button.tsx spawns `ffmpeg -f pulse` and `ostt transcribe`, wired only from cli/cmd/tui/routes/{home,session}. experimental.speech_to_text_model is declared once (config.ts:403) and read nowhere. No audio/multipart endpoint exists in server/routes/instance/httpapi/groups; MediaRecorder, getUserMedia and SpeechRecognition appear nowhere in packages/. The `ai` SDK is already a dependency, so provider transcription needs no new package. Reuses the existing prompt submission path; does not duplicate voice-input.
  `verify:file packages/opencode/src/server/routes/instance/httpapi/handlers/voice.ts`
  `verify:test packages/opencode/test/nocowboy/voice-transcribe.test.ts`
  `verify:test packages/app/test/voice-input.test.ts`
- ⬜ Type a task from the phone: compose, keep the draft, send and walk away
  > Checked before adding (2026-10-28): both endpoints already exist — session.create (POST /session) and session.prompt_async (POST /session/{id}/prompt_async, returns 204 and starts the session if needed) in groups/session.ts; PromptPayload carries text/file/agent/subtask parts plus model and agent. No composer, draft persistence, visualViewport handling or attachment UI exists because packages/app is absent; the TUI input is not reusable in a browser.
  `verify:file packages/app/src/routes/composer.tsx`
  `verify:test packages/app/test/prompt-composer.test.ts`

---
