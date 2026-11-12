# Harness lock reaper

> Релиз v1.27.0 (P0). Лок и его брейкер, пережившие процесс или падение машины, снимаются до первого ожидания; всё, что процесс держит, освобождается на выходе.

## Контекст

Ночью машина упала во время двух параллельных finish-прогонов. После ребута в
`~/.local/state/nocowboy/locks` остались 11 `.lock` + 2 `.breaker`, у всех
владельцев PID мёртв: `5c4f62ff…` pid 1418601 (bootId прошлой загрузки),
`6fcb6be8…` pid 50961, `63a7acc4…` pid 90945, `14341c9e…` pid 129914 и ещё
несколько от 14 июля, 24 сентября, 21 октября, 2 и 6 ноября. Один мёртвый PID
(3390287) держал два лока. Локи переживают процесс месяцами.

В проекте то же самое в миниатюре: `<git-common-dir>/nocowboy-state/locks/trunk.lock`
с мёртвым владельцем. Смертельный дефект (`reclaim()` выбрасывал токен) уже
исправлен в `925e2126`, но остались два пробела:

1. **Никто не чистит каталог состояния при старте.** Лок снимается только когда
   кто-то пытается его взять и только по правилам stale — до этого он висит.
2. **Release живёт только в `finally`.** Сигнал, `process.exit` и жёсткий обрыв
   `finally` не выполняют; лок остаётся, и следующий acquirer ждёт pid-детекцию
   или окно stale.

Legacy-формат (`meta.json` + `heartbeat`, пишет `Flock` в
`~/.local/state/nocowboy/locks`) при этом читается file-lock как «held без
владельца»: `owner.json` нет, возраст считается только по каталогу, а heartbeat
обновляется отдельным файлом.

## Что делает

1. **Legacy-владелец читается.** `readOwner` — `owner.json`, иначе `meta.json`
   (`token/pid/hostname→host/bootId/createdAt→at`). Возраст лока =
   `now − max(mtime каталога, mtime heartbeat)`.
2. **Reaper при старте секции.** `reapStaleLocks(stateDir)` — один раз на процесс
   на каталог, перед первым acquire: снимает `*.reclaim`/`*.breaker` с мёртвым
   владельцем или возрастом > `staleMs`, снимает каталоги с
   `inspectDirLock(...).stale`. Живой лок и живой брейкер не трогает.
3. **Release на выходе.** `releaseAllHeldSync()` снимает каталог только если
   `readOwner(dir)?.token` совпадает с токеном из `held`. Хук один раз:
   `process.once("exit")` + SIGINT/SIGTERM/SIGHUP; сигнал re-raise только если
   хук был единственным слушателем (`listenerCount === 1`), чтобы не забрать
   управление у других обработчиков.
4. Reaper подключён в `withTrunkLock`, `withTrunkLockSync` и в очередь раннеров.

## Точки кода

- `packages/opencode/src/nocowboy/workspace/file-lock.ts` — `readOwner`, `lockAgeMs`, `inspectDirLock`, `reapStaleLocks`, `releaseAllHeldSync`, `installExitHook`
- `packages/opencode/src/nocowboy/roadmap/trunk-lock.ts` — reaper перед acquire в обоих входах
- `packages/opencode/src/nocowboy/roadmap/runner-queue.ts` — reaper перед локом очереди
- `packages/opencode/test/nocowboy/file-lock.test.ts` — тесты

Часть реализации уже лежит в ветке `wip/harness-lock-reaper` (коммит `3fd84f4d34`,
база `703b61864f`; typecheck был зелёный, тестов нет) — брать её как старт, не
переписывать. Ветка отстаёт от `master`, а `trunk-lock.ts` и `file-lock.ts`
менялись после её базы: при взятии в работу сначала rebase и разбор конфликтов.
Относительно списка ниже не реализованы reaper в `runner-queue.ts` и все тесты.

## AC

- [ ] Убитый SIGKILL держатель: второй процесс получает лок не позже `staleMs`, без `LockTimeout`.
- [ ] Лок с чужим `bootId` переизбирается немедленно.
- [ ] Legacy-лок (`meta.json` + `heartbeat`, мёртвый PID) переизбирается; legacy-лок с живым PID и свежим heartbeat — `held`, не отбирается.
- [ ] Два процесса одновременно переизбирают один лок: ровно один побеждает, никто не поллит собственный свежий лок.
- [ ] `releaseAllHeldSync` снимает свой лок и не снимает чужой (сверка токена).
- [ ] Хук не забирает управление у другого SIGTERM-слушателя.
- [ ] Reaper не удаляет живой лок и живой брейкер (регресс: два реапера не удаляют свежие локи друг друга).

**Priority:** P0

**Version при импорте:** v1.27.0

## Связь

`harness-stale-lock-recovery` (1.26.6), ADR `docs/adr/2026-11-09-lock-format-single-source.md`.
