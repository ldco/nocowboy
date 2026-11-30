# NC-4: headless-импорт бэклога через человеческий маркер (аналог .run-go)

## Контекст

Импорт `docs/backlog/` → `docs/roadmap.json` в NoCowboy закрыт от CLI
unconditionally (`backlog-import-guard.ts`): после инцидентов 2026-11-13
(84 тикета мышью) и 2026-11-14 (47 тикетов через pty) единственный вход —
кнопка в TUI с one-shot approval-токеном в памяти процесса.

Для оператора-человека это нормально, но для формальной автоматизации
воркфлоу (пакета «тикет → импорт → прогон») нужен headless-канал: чтобы
импорт мог запускать скрипт, а не только TUI. При этом нельзя повторять
ошибку 2026-11-14 — псевдо-TTY-подтверждение.

## Что делает

- `nocowboy roadmap import --approval <path> [--scope <scope>]` — headless-канал
  импорта.
- Человеческое подтверждение — не TTY/pipe, а **файл-маркер** вне репо
  (аналог `.run-go` в NOCOWBOY-OPS): JSON `{"scope": <scope>, "issuedAt": <ms>}`,
  созданный оператором вручную в `~/.cache/nocowboy/`; имя маркера привязано
  к корню репозитория, TTL 120 сек от issuedAt.
- Маркер одноразовый и fail-closed: любая попытка чтения (успех, mismatch,
  истечение) потребляет его; повторный импорт без свежего маркера невозможен.
- TUI-кнопка и approval-токен в памяти НЕ трогаются: два пути сосуществуют,
  headless слабее только там, где человек сам создал маркер.

## Критерий

`nocowboy roadmap import --approval <marker>` (без TUI) с созданным оператором
маркером переносит тикеты из `docs/backlog/` в `docs/roadmap.json` и
`docs/backlog/working/`; без маркера, с протухшим или неверного scope — отказ
со ссылкой на guard, exit 1.

## Проверка

```bash
grep -n "approval" packages/opencode/src/cli/cmd/roadmap.ts
bun test test/nocowboy/backlog-import-guard.test.ts
```
