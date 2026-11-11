# Sandbox-исполнение

Worker roadmap/autopilot выполняется в task-worktree. Файлы изолирует git;
изоляцию исполнения даёт профиль sandbox, который применяет
`worktree(action="start")`.

## Режимы

| Режим | Изоляция исполнения |
|-------|---------------------|
| `auto` | Git-изоляция; Docker для `risk: high`. |
| `git` | Только файлы — исполнение не изолировано. |
| `docker` | Контейнер, единственный mount — worktree, сети нет. |
| `off` | Только human waiver (`owner`, `reason`, `expires`); completion-audit сообщает о нём. |

## Что гарантирует профиль

- Prod/cloud-переменные вычищаются (`*_PROD_*`, `DATABASE_URL`,
  `*_DATABASE_URL`, `AWS_*`, `GCP_*`, `AZURE_*`,
  `GOOGLE_APPLICATION_CREDENTIALS`, `KUBECONFIG`). Модельные ключи остаются.
- Egress запрещён по умолчанию; allowlist — package registry плюс
  `sandbox.network.allow`.
- Docker-режим монтирует только worktree: нет host-файловой системы, docker
  socket и сети. Git-метаданные лежат вне mount, поэтому git запускается через
  harness, а не внутри контейнера.

## Правила

- Никогда не запускай worker с `DATABASE_URL`, cloud-кредами или
  production-переменными в окружении.
- Никогда не откатывайся к запуску без sandbox для `risk: high`.
- Не монтируй host root, docker socket или лишние тома вручную; используй
  профиль sandbox, чтобы merge-proof записал применённую политику.
