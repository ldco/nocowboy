# Docs why nocowboy

> Релиз v1.26.0. Один канонический документ: зачем нужен NoCowboy и чем он реально отличается.
> Не маркетинг: каждое утверждение — по коду или со ссылкой на публичный источник.

## Контекст

`docs/reference/competitive-analysis.md` — снимок от 2026-06-24, частично опровергнут кодом (superseded-строки).
`docs/что-такое-ноковбой.md` — исторический текст от 14 июля 2026 про OpenCode/Kilo/MiMo. Нет одного актуального
документа, который объясняет ценность NoCowboy и честно сравнивает с популярными харнессами, а не только с TUI.

## Что делает

- `docs/WHY_NOCOWBOY.md` (EN) + `docs/ru/WHY_NOCOWBOY.ru.md` (RU): проблема, для кого, что такое NoCowboy,
  чем отличается **по коду**, где проигрывает, как проверить.
- Заменяет/поглощает `docs/reference/competitive-analysis.md` и историческую часть `что-такое-ноковбой.md`;
  один источник истины, без двух противоречащих сравнений.
- Для каждого утверждения NoCowboy — code anchor (путь/функция/гейт); для конкурентов — публичный источник,
  дата проверки, метка `verified` / `public claim` / `unknown`.
- Таблица сравнения с **популярными** харнесами, не только нишевыми TUI: Codex, Claude Code, Cursor, Windsurf,
  Cline, Roo Code, Aider, OpenHands, Traycer, Kilo Code, Continue, Goose, Zed, GitHub Copilot CLI, Gemini CLI.
- Оси: тип (CLI/IDE/cloud), open source/лицензия, local/cloud, модели/провайдеры, BYOK, роли агентов,
  roadmap/backlog, audit/merge gate, память, MCP, skills/plugins, sandbox/permissions, worktrees, subagents,
  Russian/152-ФЗ, self-hosted/offline, TUI/IDE, цена.
- Честные слабые места (проверено по коду 2026-11-07, не повторять устаревшие утверждения):
  - **prompt quality:** промпты **есть** — 16 model-specific файлов в `packages/opencode/src/session/prompt/` (121 KB суммарно, включая `nocowboy-ru.txt`). Проблема не в отсутствии, а в отсутствии eval-корпуса/регрессии и в наследовании от форка; качество зависит от модели. Явного prompt caching (`cache_control`) в коде нет — только автоматический кэш провайдера, если он есть. Утверждение «architect prompt 2250 chars / промптов нет» — устарело.
  - **binary size:** измерено 162 MB linux-x64 и 111 MB darwin-arm64 (`packages/opencode/dist/...`). Причина — все tree-sitter WASM + embedded web UI + sidecars; отдельного size-budget гейта нет. Это цена offline single-binary; минус для скачивания/обновлений.
  - **first-run:** `nocowboy init` — интерактивный выбор провайдера/MCP/indexing; миграции NUTAUSIK идемпотентны (56 DDL, 185-строчный runner). Замера first-run нет; доминировать может indexing, а не миграция. Не повторять «30–90 s DB migration» без измерения.
  - **enterprise:** server auth — только Basic (один пароль); нет SSO/SAML/SCIM/OIDC, org/fleet, multi-user RBAC, central policy, compliance-сертификатов/SLA. Локальные permissions/attestations/152-ФЗ есть, но это не enterprise-grade.
- Ссылка на воспроизводимый бенчмарк (`docs-harness-benchmark`), а не только таблица.

## Точки кода

- `docs/WHY_NOCOWBOY.md`, `docs/ru/WHY_NOCOWBOY.ru.md`
- `docs/reference/competitive-analysis.md` (supersede/merge), `docs/что-такое-ноковбой.md` (historical)
- `README.md` (ссылка), `docs/README.md` (индекс)
- code anchors: `packages/opencode/src/nocowboy/*`, `scripts/*`, `.husky/*`, `packages/nutausik/*`

## AC

- Один канонический WHY-документ (EN) + русская версия; старые сравнения не противоречат ему.
- Таблица включает Codex, Claude Code, Cursor, Windsurf, Cline, Roo Code, Aider, OpenHands, Traycer, Kilo Code,
  Continue, Goose, Zed, Copilot CLI, Gemini CLI.
- У каждого утверждения NoCowboy есть code anchor; у конкурентов — источник и дата; метки честные.
- Слабые места перечислены без смягчения; нет маркетинговых обещаний.
- README и docs index ссылаются на документ; `docs:check` зелёный.

**Priority:** P1

**Version при импорте:** v1.26.0
