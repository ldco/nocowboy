# Harness workspace lease

> Релиз v1.26.5. Пока идёт roadmap-прогон, trunk принадлежит ему: второй инстанс и его субагенты не могут писать в основную рабочую копию.

## Контекст

Сегодня запрет «не меняй, пока идёт прогон» живёт только в тексте промпта. Это не защита:

- цели хранятся по сессии (`goalFile(sessionID)` в `session/goal.ts`), поэтому новый инстанс может взвести свою roadmap-цель;
- `worktree start` идемпотентен: при существующем worktree он просто переподключается (`task-worktree.ts`) — проверки владельца нет;
- `finish` пишет `docs/roadmap.json` через read-modify-write, а при откате делает `git reset --mixed <preDocsHead>`; при чужом коммите между этими точками можно снести чужую запись;
- 2026-11-07: незакоммиченный перенос доков в trunk заблокировал три finish подряд на ~9 часов (лог `2026-11-07T101048.log`, 21:19 / 22:55 / 02:56).

Промпт не может быть единственным гейтом: нужен машинный lease на уровне выполнения инструментов.

## Что делает

1. **Trunk lease.** Активный roadmap-прогон берёт эксклюзивный `Flock` (`packages/core/src/util/flock.ts`, уже кросс-процессный) на время прогона. Ключ лока — путь общего git-dir (`git rev-parse --git-common-dir`), сам lock-файл `Flock` держит в своём state-каталоге; `staleMs` и интервал heartbeat конфигурируемы для длинного прогона. `Flock` держится на heartbeat: держатель обязан запускать `startHeartbeat`; после падения лок переиспользуется по `staleMs` (60 с по умолчанию), а `pid`/`bootId` в метаданных позволяют отличить мёртвого владельца от живого.
2. **Метаданные рядом с локом.** `ownerSession`, `pid`, `bootId`, `runId`, `worktree`, `since`, `heartbeatAt`. Метаданные — для UI и сообщения об ошибке; авторитет — lock-dir + token + heartbeat, метаданные только информативны.
3. **Permission gate.** Мутирующие инструменты (`edit`, `write`, `patch`, `apply_patch`, bash, классифицированный как пишущий, `worktree start|finish|abort|queue`, агентский `roadmap import`, `roadmap_audit`) проверяют: держит ли этот процесс trunk lease, либо работает ли сессия в своём арендованном item-worktree. Read-only (`read`, `grep`, `glob`, `git status/log/diff`, тесты) проходят всегда. Для bash у не-владельца — консервативный allowlist; неизвестная команда считается пишущей и отклоняется.
4. **Субагенты.** Наследуют lease родителя, но ограничены своим `directory`; worker без `directory` получает отказ, а не молча пишет в trunk.
5. **Второй инстанс.** Получает типизированную ошибку `WorkspaceLocked { owner, since, runId, worktree }` и read-only режим. TUI показывает бейдж и владельца; ввод в мутирующем режиме отклоняется.
6. **Force unlock.** `/unlock --force` сначала останавливает прогон, потом снимает лок. Двух писателей не бывает.
7. **Детектор дрейфа.** Перед каждой стадией/merge — отпечаток trunk: `HEAD` + `git status --porcelain=v2` + tree hash. Изменился вне ожидаемых roadmap-метаданных — прогон останавливается сразу с точным списком путей, а не через восемь часов.
8. **Легальный выход.** Второй инстанс может работать в своём изолированном worktree/ветке; trunk пишет только держатель lease, merge — позже.

## Точки кода

- `packages/core/src/util/flock.ts` — кросс-процессный лок
- `packages/opencode/src/permission/index.ts`, `permission/evaluate.ts`, `permission/rule.ts` — гейт мутирующих инструментов
- `packages/opencode/src/nocowboy/session/goal.ts`, `session/autopilot.ts` — захват/удержание lease прогоном
- `packages/opencode/src/nocowboy/roadmap/task-worktree.ts` — finish/queue под lease, drift fingerprint
- `packages/opencode/src/nocowboy/tool/worktree.ts`, `tool/roadmap-audit.ts` — действия под lease
- TUI sidebar/session — бейдж владельца и read-only состояние

## AC

- [ ] Два процесса: A держит прогон; `edit`/`write`/`patch`/мутирующий bash/`worktree start|finish|abort`/агентский `roadmap import` из B отклоняются типизированной ошибкой; read-only инструменты работают; неизвестная bash-команда у B отклоняется.
- [ ] Субагент с `directory` item-worktree пишет там; worker без `directory` отклоняется.
- [ ] Падение A освобождает `flock`; устаревший metadata-файл не блокирует новый прогон и не даёт двух владельцев.
- [ ] Force unlock сначала отменяет прогон; после этого лок снят; два писателя невозможны.
- [ ] Дрейф trunk вне разрешённых roadmap-путей останавливает прогон до merge и перечисляет файлы.
- [ ] TUI показывает владельца и read-only; запрет не зависит от того, прочитала ли модель промпт.
- [ ] Тесты: кросс-процессный захват, stale metadata, область субагента, drift.

**Priority:** P0

**Version при импорте:** v1.26.5

## Связь

- `harness-slot-pool.md` — пул слотов работает под тем же lease.
- `harness-multi-runner.md` — многопроцессный режим возможен только после этого тикета.
- `harness-audit-scope.md` — запись roadmap под общим trunk-мьютексом.
