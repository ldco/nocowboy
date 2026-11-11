# Sandbox Execution

A roadmap/autopilot worker runs in a task worktree. Files are isolated by git;
execution isolation comes from the worker sandbox profile applied by
`worktree(action="start")`.

## Modes

| Mode | Execution isolation |
|------|---------------------|
| `auto` | Git isolation; Docker for `risk: high`. |
| `git` | Files only — no execution isolation. |
| `docker` | Container with the worktree as its only mount, no network. |
| `off` | Human waiver only (`owner`, `reason`, `expires`); completion-audit reports it. |

## What the profile guarantees

- Production/cloud variables are scrubbed (`*_PROD_*`, `DATABASE_URL`,
  `*_DATABASE_URL`, `AWS_*`, `GCP_*`, `AZURE_*`,
  `GOOGLE_APPLICATION_CREDENTIALS`, `KUBECONFIG`). Model keys stay.
- Egress is deny-by-default with the package-registry allowlist plus
  `sandbox.network.allow`.
- Docker mode mounts only the worktree: no host filesystem, no docker socket,
  no network. Git metadata is outside the mount, so run git through the harness,
  not inside the container.

## Rules

- Never run the worker with `DATABASE_URL`, cloud credentials or production
  variables in its environment.
- Never fall back to an unsandboxed run for a `risk: high` item.
- Do not mount the host root, the docker socket or extra volumes by hand; use
  the sandbox profile so the merge proof records what was applied.
