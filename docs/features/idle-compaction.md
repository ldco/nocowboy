# Idle compaction — свёртка простаивающего длинного контекста

Долгий диалог (200K+ токенов), оставленный на простое, автоматически сворачивается
в summary, и следующее сообщение уходит в модель как **summary + сохранённый
хвост**, а не как вся история. Это заимствование idle compaction из Claude Code:
пока сессия простаивает, prompt-cache провайдера истекает, и следующий запрос
платит за полный повтор истории. Свёртка во время простоя переносит эту плату в
дешёвый вызов summary.

## Что делает

- **Триггер:** сессия простаивает `compaction.idle.idle_ms` (по умолчанию 5 минут)
  И контекст выше окна сжатия → создаётся compaction-маркер и summary.
- **Следующее сообщение использует summary:** `MessageV2.filterCompacted`
  ставит маркер + summary в начало запроса и выбрасывает свёрнутый head.
  `idle-компакция` фиксирует `cacheExpired` (по `compaction.idle.cache_ttl_ms`),
  то есть тик срабатывает тогда, когда кэш промпта уже истёк и полный re-send
  был бы максимально дорогим.
- **Раздельные пороги:** `threshold_percent` — главная сессия,
  `subagent_threshold_percent` — сабагент. Окно сабагента всегда
  `min(своё окно, окно родителя)`: сабагент может только **понижать** окно,
  повысить родительское он не может.
- **Защита от зацикливания:** при неизвестном лимите контекста
  (`model.limit.context === 0`) окно не вычисляется, и тик явно возвращает
  `unknown-context` — ни одного вызова модели. Дополнительно тик не повторяется,
  если в хвосте истории уже есть summary или незавершённый compaction-маркер.

## Конфиг

```jsonc
{
  "compaction": {
    "auto": true,
    "idle": {
      "enabled": true,                 // по умолчанию true; auto:false выключает и idle
      "idle_ms": 300000,               // 5 минут; 0 выключает триггер
      "cache_ttl_ms": 300000,          // предполагаемый TTL prompt-cache для отчёта cacheExpired
      "threshold_percent": 80,         // главная сессия (по умолчанию 80%)
      "subagent_threshold_percent": 60 // сабагент; выше родительского окна будет урезано
    }
  }
}
```

Если `threshold_percent` не задан, окно совпадает с обычным порогом
автокомпакции (`NoCowboySessionOverflow.limit`), включая context profile.
`idle_ms: 0` или `enabled: false` не запускают watcher вовсе.

## Где это живёт

- `packages/opencode/src/nocowboy/session/idle-compaction.ts` — чистый модуль:
  `settings`, `window` (раздельные пороги + clamp родителя), `decide`
  (явный guard unknown-context), `alreadyCompacted`, `latestTokens`,
  `promptCacheExpired`. Часы инжектируются через `now`, поэтому тесты
  детерминированы — без 200K-промптов и без десятиминутных sleep.
- `packages/opencode/src/session/compaction.ts` — `SessionCompaction.idle()`
  и `awaitIdle`/`idleInFlight`: резолвит окно родителя по зарегистрированной
  parent-сессии, создаёт маркер с `idle: true`, генерирует summary и
  публикует `Compacted`.
- `packages/opencode/src/session/prompt.ts` — `watchIdle()`: после каждого хода
  один watcher на сессию ждёт `Activity.waitUntilIdle` и делает один тик.
  Следующий пользовательский ход перевзводит watcher; простаивающая сессия не
  опрашивается бесконечно. Если пользователь пришёл, пока idle-компакция ещё
  генерирует summary, loop присоединяется к ней (`awaitIdle`) вместо запуска
  второй компакции.
- `packages/opencode/src/config/config.ts` — схема `compaction.idle`.
- `packages/opencode/src/session/message-v2.ts` — `CompactionPart.idle`
  (маркер того, что сжатие инициировано простоем).

## Проверка

```bash
cd packages/opencode
bun test test/nocowboy/idle-compaction.test.ts
bun test test/session/compaction.test.ts \
         test/nocowboy/session-compaction-safety.test.ts \
         test/nocowboy/session-prompt-compaction-safety.test.ts \
         test/nocowboy/session-compaction-cap.test.ts \
         test/nocowboy/compaction-payload-recovery.test.ts \
         test/nocowboy/session-compaction-chunks.test.ts \
         test/nocowboy/context-profile.test.ts \
         test/nocowboy/session/activity.test.ts
bun run typecheck
```

| AC | Доказательство |
| --- | --- |
| Простаивающая 200K+ сессия сворачивается; следующее сообщение использует summary | `idle-compaction.test.ts` — «compacts an idle 200K+ session and the next turn uses the summary»: тик даёт `compacted: true`, маркер несёт `idle: true`, а `filterCompacted` начинается с маркера + summary и не содержит свёрнутый первый ход |
| Компакция не зацикливается на модели без известного лимита контекста | `decide` → `unknown-context` при `window: undefined/0` + интеграционный «does not compact (and cannot loop) on a model with an unknown context limit» (два тика подряд, ни summary, ни маркера) |
| Сабагент не может повысить окно родителя, только понизить | чистые `window`-тесты (lower → 40K, raise → clamp до 100K) + интеграционные «a subagent may lower the inherited window» и «a subagent cannot raise the inherited window» |

Прогон: `idle-compaction.test.ts` — 16 pass / 0 fail; связанные compaction-suites —
124 pass / 0 fail; `bun run typecheck` (turbo, 14 tasks) — clean.

## Остаточный риск

Watcher стартует в конце хода и живёт в scope prompt-слоя. Если процесс завершится
между созданием маркера и summary, маркер останется в истории; следующий
пользовательский ход обработает его как обычную compaction-задачу (восстановление),
а idle-тик такой маркер повторно не запускает.
