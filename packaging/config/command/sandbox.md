---
description: "Start a roadmap worktree with execution isolation (env scrub, network allowlist, Docker) and review/merge it through worktree actions"
when: "Before starting a roadmap/autopilot worker, or when a risk: high item needs Docker execution isolation."
---

# /sandbox — isolation mode of `worktree start`

`/sandbox` is not a separate branch workflow. It starts (or re-attaches) the
item's worktree with an execution-isolation profile:

```
worktree(action="start", id="<item-id>", sandbox="<mode>")
```

| Mode | What it does |
|------|--------------|
| `auto` | Default. Files-only git isolation; Docker for `risk: high` items. |
| `git` | Worktree isolation only — files isolated, execution is not. |
| `docker` | Worker commands run in a container whose only mount is the worktree. No network, no host filesystem. |
| `off` | Disabled, allowed only with a human waiver (`sandbox.waiver = { owner, reason, expires }`). Completion audit reports it. |

The profile is decided once, at start, and recorded in the merge proof:
`mode`, `network` and `env_scrubbed`.

## What the profile applies

- **Env scrub** — these never reach the worker: `*_PROD_*`, `DATABASE_URL`,
  `*_DATABASE_URL`, `AWS_*`, `GCP_*`, `AZURE_*`,
  `GOOGLE_APPLICATION_CREDENTIALS`, `KUBECONFIG`. Model/provider keys stay:
  without them the agent cannot run.
- **Network** — deny by default; the allowlist is the package registry
  (`registry.npmjs.org`, `registry.yarnpkg.com`, `registry.npmmirror.com`,
  `bun.sh`, `github.com`, …) plus `sandbox.network.allow` from the config.
  Loopback is not egress.
- **Docker** — the container gets exactly one bind mount, the worktree
  (`<worktree>:/workspace`), `--network=none`, a read-only root filesystem, no
  docker socket, no capabilities. Limitation: the git metadata directory lives
  outside the worktree, so `git` commands are unavailable inside the container;
  the harness commits and merges on the host. Dependencies must already be
  present or vendor-prefetched, because the container has no egress.

## Fail-closed rules

- `risk: high` never runs in `git` mode and never merges without a docker
  profile or a live human waiver.
- Docker unavailable + `risk: high` → start is refused with a precise reason.
- Docker unavailable + ordinary item → warning, degrade to `git`, never silent.

## Lifecycle

Do not create `nocowboy-sandbox/*` branches. The worktree is the isolation:

1. `/sandbox <item-id> [mode]` → `worktree(action="start", …)`.
2. Inspect changes → `worktree(action="status")`.
3. Reviewer passes → `worktree(action="review")` then `worktree(action="approve")`.
4. The harness finishes and merges; completion-audit promotes to done.
5. Discard → `worktree(action="abort", id="<item-id>")`.

## Config

```json
{
  "sandbox": {
    "mode": "auto",
    "network": { "allow": ["example.com", "*.internal.example"] },
    "docker": { "image": "oven/bun:1" },
    "waiver": { "owner": "nikita", "reason": "hotfix only", "expires": "2026-12-31" }
  }
}
```
