# Audit model policy

> Релиз v1.27.0. Аудит — это агенты; без явной политики моделей невозможно ни качество, ни стоимость, ни 152-ФЗ. Сейчас модели задаются per-agent и глобально, но **audit-специфичной политики нет**.

## Контекст

Эффективные дефолты в этом проекте задаёт `nocowboy.json`, а не hardcoded fallback:

| Роль | Global key | Project key | Effective |
|---|---|---|---|
| **architect** | `agent.architect.model` = `deepseek/deepseek-v4-pro` | `agent.architect.model` = `deepseek/deepseek-v4-pro` | Pro (project win) |
| planner | `agent.planner.model` = `deepseek/deepseek-flash` | `agent.planner.model` = `deepseek/deepseek-flash` | Flash |
| worker | `agent.worker.model` = `deepseek/deepseek-flash` | `agent.worker.model` = `deepseek/deepseek-flash` | Flash |
| **reviewer** | `agent.reviewer.model` = `openrouter/qwen/qwen3.8-flash` | `agent.reviewer.model` = `openrouter/qwen/qwen3.8-flash` | Qwen Flash |
| auto | `agent.auto.model` = `deepseek/deepseek-flash` | `agent.auto.model` = `deepseek/deepseek-flash` | Flash |
| compaction / summary / title / nocowboy | — | `agent.<name>.model` = `deepseek/deepseek-flash` | Flash |
| top-level `model` / `small_model` | — | `model` / `small_model` = `deepseek/deepseek-flash` | Flash |

**Architect не особенный.** У него, как и у planner/worker/reviewer/auto, сейчас **два одинаковых ключа** — global и project; project перекрывает global. Это и есть дублирование, а не «два источника» по замыслу. После `config-single-source-of-truth` остаётся один ключ в global.

**Направление:** модели — глобальные пользовательские настройки (см. `config-single-source-of-truth.md`); project override — только явный opt-in. Audit-модели читают global config, не project.

Hardcoded fallbacks в `packages/opencode/src/nocowboy/agent/index.ts` (`deepseek-v4-flash`, `moonshotai/kimi-k3`, `deepseek-v4-pro`) применяются **только если конфиг не задаёт** `agent.<name>.model`/глобальный `model`. Это не эффективные дефолты и их нельзя выдавать за текущую политику.

**Authority:** `docs/backlog/1.27.0/config-single-source-of-truth.md`. Audit-модели читают effective значение из этого authority; hardcoded per-agent fallback'и удаляются, `resolveModel` возвращает source.

Конфиг уже позволяет:

- `agent.<name>.model` / `fallback_model` (`config/agent.ts`);
- глобальный `model`, `subagent_model` (`config/config.ts`);
- `review.cross_model` — reviewer из другого семейства + second phase (пример: author `deepseek` → reviewer `qwen`; author `qwen` → reviewer `deepseek`);
- `audit.verify.model` / `agent` / `allow_repro` / `repro_timeout_ms`;
- `budget.max_cost_usd` / `max_tokens` / `on_exceed` / `downgrade_model`.

Но для `project-audit` нет:

- модели детектора по домену (`audit.semantic`/`audit.domains` в схеме отсутствует);
- жёсткого правила «verifier ≠ detector по vendor»;
- политики egress/152-ФЗ для кода, уходящего в модель;
- audit-бюджета на прогон/домен/батч;
- записи model identity/prompt hash в отчёт.

## Vision / image input

Снимок `packages/opencode/src/provider/models-snapshot.json` (models.dev) и capability-поля `attachment`/`modalities.input`:

| Модель | Картинки |
|---|---|
| `deepseek/deepseek-flash` (V4.1 Flash 1017) | **да** (`text,image`) |
| `deepseek/deepseek-v4-flash` | **да** |
| `deepseek/deepseek-v4-flash-vision-exp` | **да** (vision-exp) |
| `deepseek/deepseek-v4-pro` | **нет** (`text` only) |
| `openrouter/qwen/qwen3.8-flash` | **да** (`text,image,video`) |
| `moonshotai/kimi-k3`, `kimi-k3.1-pro`, `kimi-k2.6`, `kimi-k2.7-code` | **да** (`text,image,video`) |
| custom `kimi-for-coding/*` | **не объявлено** — задать `attachment: true` / `modalities.input` |
| openai | 45/51 моделей с image (GPT-4o/5.x, o3, …) |
| anthropic | 17/17 (Claude 4/5) |
| google | 32/36 (Gemini 3.x, Gemma 4) |
| openrouter | 245/375 |

Правила:

- UI/UX-специалист `project-audit` обязан работать на **vision-capable** модели: ему нужны скриншоты/состояния.
- `architect` на `deepseek-v4-pro` **не видит картинки** — не использовать его для визуального аудита.
- Custom-модели без `modalities` считаются text-only; включать image явно.
- TUI model info / audit report должны показывать image-capability, чтобы не гадать.

## Что делает

1. **Роли и модели.** Зафиксировать:
   - detector/analyst per domain — `audit.domains.<domain>.model` (fallback `audit.semantic.model`, затем глобальный);
   - specialist per domain/stack — `audit.domains.<domain>.specialist_model` (опционально);
   - verifier — `audit.verify.agent` + `audit.verify.model`, **обязательно другой vendor/семейство**, чем detector;
   - synthesis/report — `audit.report.model` (опционально; дефолт — detector).
2. **Жёсткие правила.**
   - Один и тот же vendor/model не может быть одновременно detector и verifier для одной находки.
   - Если модель недоступна/лимит — `unchecked`, не `clean`; fallback фиксируется.
   - Per-domain override разрешён; дефолт один и тот же только если vendor-различие соблюдено.
3. **Egress / 152-ФЗ.**
   - Список разрешённых провайдеров для audit-контекста; foreign egress по умолчанию запрещён, если проект в 152-ФЗ-режиме.
   - Redaction перед отправкой (секреты, PII, `.env`, токены); `hide_prompt_training_models` учитывается.
   - Локальные/domestic модели — first-class; политика per-project.
4. **Стоимость.**
   - Бюджет на прогон, домен, батч, item: `max_cost_usd`, `max_tokens`, `max_calls`, `wall_ms`.
   - `on_exceed`: `downgrade`/`abort`/`skip` (не молчаливый `clean`).
   - Отчёт: токены/стоимость/время по доменам и моделям.
5. **Identity и воспроизводимость.**
   - В отчёт: provider/model/version, prompt hash, requirement/slice hash, temperature/limits.
   - Повторный прогон того же HEAD + конфига должен быть объяснимо сравним; расхождения — в отчёт.
6. **Модельная матрица по умолчанию (предложение, не хардкод).**
   - detector/analyst: `deepseek/deepseek-flash` (или `deepseek-v4-pro` для high-risk доменов, если доступна);
   - verifier: `openrouter/qwen/qwen3.8-flash` — **другой vendor**, чем detector; override через `audit.verify.model`;
   - specialists: per-domain; DeepSeek/Qwen mix; security/API-DB — reasoning-модель; UI/UX/design — модель с vision/UX, если применимо;
   - synthesis/report: `deepseek/deepseek-flash` или сильнейшая доступная.

## Точки кода

- `packages/opencode/src/nocowboy/agent/index.ts` — дефолты/резолв моделей
- `packages/opencode/src/config/config.ts` — `audit`, `review`, `budget`
- `packages/opencode/src/config/agent.ts` — `model`/`fallback_model`
- `packages/opencode/src/nocowboy/audit/semantic/*` — `SemanticAgent` model wiring
- `packages/opencode/src/nocowboy/audit/verify/*` — verifier model/agent
- новый `packages/opencode/src/nocowboy/audit/policy/*` — egress/budget/model matrix
- `docs/backlog/1.26.0/audit-semantic-live-agent.md`, `audit-semantic-live-verifier.md`

## AC

- [ ] `audit.domains.<domain>.model` и `audit.verify.model` реализованы; **эффективные** дефолты (из `nocowboy.json`, не hardcoded fallback) задокументированы.
- [ ] Hardcoded fallbacks в `agent/index.ts` описаны отдельно и не выдаются за текущую политику.
- [ ] Detector и verifier не могут быть одной моделью/вендором для одной находки; тест/валидация.
- [ ] Egress-политика: foreign провайдер запрещён в 152-ФЗ-режиме; redaction перед отправкой; тест с секретом.
- [ ] Бюджет на прогон/домен/батч; `on_exceed` управляемый; `unchecked` при исчерпании, не `clean`.
- [ ] Отчёт содержит provider/model/version, prompt hash, токены/стоимость/время по доменам.
- [ ] UI/UX-специалист использует vision-capable модель; `deepseek-v4-pro` не назначается на визуальный аудит; image-capability видна в TUI/отчёте.
- [ ] Fallback-модель и поведение при недоступности описаны и протестированы.
- [ ] Модельная матрица по умолчанию зафиксирована в docs; изменение — через конфиг, не код.
- [ ] `bun run typecheck`, профильные тесты — зелёные.

- `config-single-source-of-truth.md` — effective model/agent settings и source.

**Priority:** P1

**Version при импорте:** v1.27.0
