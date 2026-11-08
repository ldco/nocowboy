# Harness item pipeline

> Релиз v1.26.5. Ревьюер стартует по тикету сразу после его воркера, а не после всего батча. Батч остаётся единицей планирования, но не барьером ревью.

## Контекст

История решения:

- `0173a50a21` (25 окт) — параллельные изолированные батчи: один worktree и один worker на item, все worker-вызовы в одном сообщении, merge'ы сериализованы, roadmap-метаданные остаются в trunk, ветка несёт код + `docs/features/<id>.md`.
- `7b866770fd` (27 окт) — батч строится по `depends_on`; один item = один worker end to end.
- `autopilot.txt:234` — «Review the whole batch in ONE message»: это **инструкция диспетчеризации** (запустить всех ревьюеров одним сообщением), а не совместное интеграционное ревью. Каждый reviewer работает в своём worktree и не видит соседние ветки; его контракт — AC, тесты, `docs/features/<id>.md`, ограниченность диффа. Статус roadmap он не судит.

Следствие: текущий барьер «весь батч → review» заставляет быстрый тикет ждать самого медленного воркера и **не даёт** межтикетной гарантии. Межтикетная защита — это `depends_on`, сериализованный rebase/merge, merge-queue (стек-верификация + бисекция), merge-gate, level-A verify и audit #2. Семантический batch-review — отдельный тикет 1.27.0 (`audit-batch-review.md`).

## Что делает

1. **Конвейер на item.** Харнесс владеет стадиями item: worker завершился → сразу `in_review` → reviewer этого item → `review_verdict` → при PASS approve + постановка в merge-queue → при FAIL резюм того же worker'а.
2. **Кондуктор — только исключения.** Модель не опрашивает батч и не ждёт всех; она получает компактное событие: merged / rejected с findings / conflict / blocked.
3. **Батч остаётся для выбора и лимита конкурентности.** `depends_on` и ширина W по-прежнему определяют, какие item'ы можно держать в полёте.
4. **Ревьюер не становится интеграционным.** Тикет явно фиксирует: per-item review не заменяет `audit-batch-review` (1.27.0) и не отменяет merge-queue.
5. **Бюджет ревью сохраняется.** PASS или fix + re-review, максимум два цикла; дальше `blocked` с точной находкой.

**Порядок включения.** Только после `harness-merge-queue-default` + `harness-auto-merge-on-pass`. Если включить per-item pipeline раньше, single-item `finish` после merge соседа объявит stale review: `reviewed_tree` = B0+B, rebased tree = B0+A+B, и `finish` считает code drift устаревшим (проверено git-симуляцией). Очередь re-anchor'ит стек после верификации; без неё ранний вердикт станет невалидным.

## Точки кода

- `packages/opencode/src/nocowboy/session/autopilot.ts` — состояние item'а, события кондуктору
- `packages/opencode/src/nocowboy/autopilot/autopilot.txt` — протокол: убрать барьер «весь батч → review», оставить per-item конвейер
- `packages/opencode/src/nocowboy/roadmap/worker-session.ts` — резюм worker/reviewer по `task_id`
- `packages/opencode/src/nocowboy/tool/worktree.ts` — `review`/`approve` в конвейере
- `packages/opencode/src/tool/review_verdict.ts` — вердикт привязан к текущему tree

## AC

- [ ] Быстрый item A проходит review и merge, пока медленный item B ещё работает; A не ждёт B.
- [ ] Ревьюер по-прежнему работает в worktree item'а; `review_verdict` пишется против того же tree; approve без актуального вердикта отказывает.
- [ ] Тот же worker/reviewer резюмится по `task_id`; два цикла ревью сохранены.
- [ ] Кондуктор не опрашивает статусы; он получает событие и вмешивается только на исключении.
- [ ] В полёте не больше W item'ов; провайдер и локальные ресурсы ограничены.
- [ ] Контрактные тесты EN/RU промптов фиксируют отсутствие барьера и отсутствие «joint review» как интеграционной гарантии.
- [ ] Пайплайн не включается, пока merge-queue + auto-merge не зелёные; иначе тест на stale review падает.

**Priority:** P0

**Version при импорте:** v1.26.5

## Связь

- `harness-auto-merge-on-pass.md` — PASS сразу ставит item в merge-queue.
- `harness-merge-queue-default.md` — настоящая межтикетная проверка стека.
- `harness-batch-touch-map.md` — дешёвый детерминированный precheck пересечений.
- `docs/backlog/1.27.0/audit-batch-review.md` — LLM-ревью объединённого диффа; не дублируется здесь.
