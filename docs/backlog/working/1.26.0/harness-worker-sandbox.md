# Harness worker sandbox

> Релиз v1.26.0. Worktree изолирует файлы, но не execution. Worker не должен видеть прод.

## Контекст

Roadmap-item выполняется в `git worktree`, но процесс наследует окружение хоста:
`DATABASE_URL`, `*_PROD_*`, cloud-креды и сеть. Это не sandbox. `/sandbox` есть,
но это ручная команда, не режим roadmap-прогона.

## Что делает

- Вводит профиль worker'а для roadmap/autopilot:
  - env scrub: `*_PROD_*`, `DATABASE_URL`, `*_DATABASE_URL`, `AWS_*`, `GCP_*`,
    `AZURE_*`, `GOOGLE_APPLICATION_CREDENTIALS`, `KUBECONFIG`;
  - модельные ключи остаются — без них агент не работает;
  - network allowlist: package registry + явно разрешённые хосты, остальное deny;
  - optional Docker для item'ов с `risk: high`;
  - `/sandbox` становится режимом `worktree start`, а не отдельной командой.
- Профиль (`mode`, `network`, `env_scrubbed`) пишется в proof-артефакт.
- Если политику нельзя применить — fail closed для `risk: high`, warning для обычных.
- `off` — только human waiver с owner/reason/expires; audit #2 флагает waiver.

## Точки кода

- `packages/opencode/src/nocowboy/permission/*` — env/network policy
- `packages/opencode/src/nocowboy/tool/worktree.ts`, `roadmap/task-worktree.ts`
- `packages/opencode/src/config/*` — схема `sandbox`
- `.nocowboy/command/sandbox.md`
- тесты: `test/nocowboy/worker-sandbox.test.ts`, `test/nocowboy/permission/*`

## AC

- В окружении worker'а нет перечисленных prod/cloud переменных; тест с фейковым env.
- Network deny по умолчанию, allowlist — явный; тест на разрешённый/запрещённый хост.
- Docker-режим не даёт доступа к хосту, только worktree mount; ограничение задокументировано.
- `risk: high` без sandbox не мержится; профиль записан в proof.
- `/sandbox` — режим worktree start, не отдельный ручной путь.
- Typecheck/тесты зелёные.

**Priority:** P2

**Version при импорте:** v1.26.0
