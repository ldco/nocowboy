# Harness worker sandbox

> Релиз v1.26.0. Worktree изолирует файлы, но не execution. Worker не должен видеть прод.

## Контекст

Roadmap-item выполняется в `git worktree`, но процесс worker'а наследует окружение
хоста: `DATABASE_URL`, `*_PROD_*`, `AWS_*`, `GCP_*`, `AZURE_*`, сеть и домашние
креды. Это не sandbox, а только отдельная директория.

`/sandbox` умеет git-branch и docker, но это ручная команда, не режим roadmap-прогона.
`audit-domain-security` и `audit-domain-devops` (1.26.0) проверяют **код проекта**,
а не execution-среду агента — это другой слой.

Видео прямо называет это обязательным: «жёсткие рамки: песочница, отсутствие доступа
к прод-базе».

## Что делает

- Вводит профиль worker'а для roadmap/autopilot:
  - env scrub по умолчанию: `*_PROD_*`, `DATABASE_URL`, `*_DATABASE_URL`,
    `AWS_*`, `GCP_*`, `AZURE_*`, `GOOGLE_APPLICATION_CREDENTIALS`,
    `KUBECONFIG`, `DOCKER_HOST` (список в конфиге, не хардкод в коде);
  - модельные ключи (`OPENROUTER_API_KEY`, `DEEPSEEK_API_KEY`, …) остаются —
    без них агент не работает;
  - network allowlist: package registry + явно разрешённые хосты; остальное deny;
  - optional Docker profile для item'ов с `risk: high` (нет доступа к хосту,
    только worktree mount);
  - `/sandbox` становится режимом `worktree start` (`sandbox: "process" | "docker" | "off"`),
    а не отдельной командой, о которой надо помнить.
- Профиль записывается в `docs/attestations/verifies/<id>.json` (или review/verify
  artifact): `sandbox: {mode, network, env_scrubbed}`.
- Если политику нельзя применить (нет docker, нет allowlist-конфига) — fail closed
  для `risk: high`, warning для обычных item'ов.
- Off — только явный human waiver с owner/reason/expires; audit #2 флагает waiver.

## Точки кода

- `packages/opencode/src/nocowboy/permission/*` — env/network policy
- `packages/opencode/src/nocowboy/tool/worktree.ts`, `roadmap/task-worktree.ts` — start/finish
- `.nocowboy/command/sandbox.md`, `packages/opencode/src/nocowboy/sandbox-diff.ts`
- `packages/opencode/src/config/*` — схема `sandbox` профиля
- тесты: `test/nocowboy/worker-sandbox.test.ts`, `test/nocowboy/permission/*`

## AC

- В окружении worker'а нет перечисленных prod/cloud переменных; тест с фейковым env.
- Network deny по умолчанию, allowlist — явный; тест на разрешённый/запрещённый хост.
- Docker-режим запускает item без доступа к хосту, только worktree mount; ограничение
  задокументировано, если docker недоступен.
- `sandbox`-профиль записан в proof-артефакт; `off` без waiver запрещён.
- `risk: high` без sandbox не мержится.
- `/sandbox` больше не отдельный ручной путь: режим worktree start.
- Typecheck/тесты зелёные.

**Priority:** P1

**Version при импорте:** v1.26.0
