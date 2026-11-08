# Harness multi runner

> Релиз v1.26.5 (P2). Многопроцессный режим — только как раннеры одной очереди с единственным писателем trunk, а не как N независимых кондукторов.

## Контекст

Пять независимых инстансов по 4 item'а — это пять писателей в одну машину состояний: дубликат claim, потерянные обновления `roadmap.json`, откат чужого metadata-коммита, гонки merge-queue, общий кэш/БД, rate limit провайдера. Это уже разобрано и не повторяется здесь как «решение».

Масштабирование по умолчанию — один координатор с W слотами (`harness-slot-pool.md`). Многопроцессность нужна только если W в одном процессе упирается в потолок; тогда процессы должны быть **взаимозаменяемыми раннерами**, а не хозяевами плана.

## Что делает

1. **Общая durable-очередь.** Item claim с lease/TTL и heartbeat; атомарный захват (можно переиспользовать паттерн `agent-teams/task-list.ts` или SQLite `UPDATE ... WHERE`).
2. **Единственный писатель trunk.** Короткий мьютекс/lease только вокруг `finish`, `roadmap_audit`, metadata-записи; раннеры пишут только свои worktree.
3. **Один глобальный merge-queue.** Порядок merge'ей общий; audit #2 покрывает merge'и всех раннеров.
4. **Crash recovery.** Истёкший lease item'а возвращается в очередь; worktree сироты подбирается/абортится по политике.
5. **UI/статус.** Видно, какой раннер какой item держит; попытка второго владельца отклоняется.
6. **Opt-in.** Дефолт остаётся «один координатор»; multi-runner включается флагом.

## Точки кода

- `packages/opencode/src/nocowboy/session/goal.ts`, `session/autopilot.ts` — состояние прогона/раннера
- `packages/opencode/src/nocowboy/roadmap/worker-session.ts` — claim/lease
- `packages/opencode/src/nocowboy/roadmap/task-worktree.ts` — finish/audit под мьютексом
- `packages/opencode/src/nocowboy/agent-teams/task-list.ts` — атомарный claim как референс

## AC

- [ ] N процессов-раннеров берут разные item'ы; гонка не даёт дубликата claim.
- [ ] Только один процесс пишет trunk; `roadmap.json` не теряет обновления.
- [ ] Убитый раннер: lease истекает, item возвращается, сиротский worktree обрабатывается.
- [ ] Merge-queue глобальная; audit #2 покрывает все merge'и.
- [ ] Режим opt-in; дефолт — один координатор; без `harness-workspace-lease` не включается.

**Priority:** P2

**Version при импорте:** v1.26.5

## Связь

- `harness-workspace-lease.md` — предусловие.
- `harness-slot-pool.md` — очередь слотов.
- `harness-merge-queue-default.md` — глобальная очередь merge'ей.
