# harness-worker-sandbox — worktree isolation plus execution isolation

Status: implemented on `task/harness-worker-sandbox`.

A task worktree isolates **files**: the worker edits a branch in its own
directory. It did not isolate **execution**: the worker shell inherited the host
environment (`DATABASE_URL`, `*_PROD_*`, cloud credentials) and the host
network. `/sandbox` existed, but as a separate manual branch workflow that no
roadmap run used.

This item makes execution isolation part of `worktree(action="start")` and
records the applied profile in the merge proof.

## Profile

A profile is resolved once, at start, and stored in
`.nocowboy/worktrees/.sessions/<id>.sandbox.json` (git-excluded).

```jsonc
{
  "mode": "git" | "docker" | "off",
  "network": { "mode": "allowlist", "allow": ["registry.npmjs.org", "..."] },
  "env_scrubbed": ["DATABASE_URL", "AWS_ACCESS_KEY_ID", "..."],
  "docker": { "image": "oven/bun:1", "workdir": "/workspace" },  // docker only
  "waiver": { "owner": "...", "reason": "...", "expires": "..." } // off only
}
```

Config (`nocowboy.json`):

```jsonc
{
  "sandbox": {
    "mode": "auto",                       // auto | git | docker | off
    "network": { "allow": ["example.com", "*.internal.example"] },
    "docker": { "image": "oven/bun:1" },
    "waiver": { "owner": "nikita", "reason": "hotfix", "expires": "2026-12-31" }
  }
}
```

`auto` is only an input: an ordinary item resolves to `git`, a `risk: high` item
to `docker`. A profile never stores `auto`.

### Env scrub

Never passed to a worker:

| Shape | Examples |
|-------|----------|
| exact | `DATABASE_URL`, `GOOGLE_APPLICATION_CREDENTIALS`, `KUBECONFIG` |
| prefix | `AWS_*`, `GCP_*`, `AZURE_*` |
| contains | `*_PROD_*` |
| suffix | `*_DATABASE_URL` |

Model and provider keys (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`,
`MOONSHOT_API_KEY`, …) stay: without them the agent cannot run. Names and hosts
are matched with the existing `src/util/wildcard.ts` matcher — the same one the
permission layer uses — not with a second pattern engine. Enforcement is
in the shell tool (`src/tool/shell.ts`): when the session directory is a managed
task worktree with a recorded profile and the mode is not `off`, `scrubEnv`
replaces the merged process/plugin environment. A session outside a managed
worktree is untouched.

### Path resolution

`sandboxForWorktree` walks up from the session cwd to the nearest
`<root>/.nocowboy/worktrees/<id>` ancestor, so a session started in
`<worktree>/packages/opencode` still gets the scrub and the egress guard. A test
covers the nested path; a path outside the managed root resolves to no profile.

### Network

Deny by default. The allowlist is the package registry and code forges
(`registry.npmjs.org`, `registry.yarnpkg.com`, `registry.npmmirror.com`,
`bun.sh`, `github.com`, `codeload.github.com`, `raw.githubusercontent.com`,
`objects.githubusercontent.com`) plus `sandbox.network.allow`. Loopback is not
egress. `networkViolation` inspects explicit URLs and scp remotes before a shell command
runs and throws with the denied host and the effective allowlist. `webfetch`
checks the requested URL host against the same allowlist, and `websearch` is
denied for a sandboxed worker (the search provider host is not on the worker
allowlist). This is a boundary guard, not a kernel firewall: a command that
reconstructs a host at runtime is not detectable there (Docker mode is the hard
control).

### Docker mode (`risk: high`)

`dockerRunArgs` produces:

- exactly **one** bind mount: `<worktree>:/workspace` (no host root, no docker
  socket, no extra volumes);
- `--network=none`, `--read-only` root filesystem, `--tmpfs /tmp`;
- `--cap-drop=ALL`, `--security-opt=no-new-privileges`, PID/memory/CPU limits;
- the worker command as `sh -lc <command>` with cwd mapped into `/workspace`.

The shell tool wraps every worker command in that invocation. If Docker is
unavailable, a `risk: high` item is refused with a precise reason; an ordinary
item degrades to `git` with a warning, never silently.

**Documented limitation:** the container mounts only the worktree. The git
metadata directory lives outside it, so `git` commands are unavailable inside
the container; the harness commits, rebases and merges on the host. The
container also has no egress, so dependencies must already be installed or
vendor-prefetched before starting a Docker-mode item.

### Waiver (`off`)

`off` is legal only with `sandbox.waiver = { owner, reason, expires }`; all three
are validated and the expiry must still be in the future at start **and** at
merge. A missing/expired waiver refuses the start or the merge. Audit #2 reads
the proof and reports every merged item whose profile mode is `off` with the
waiver owner and expiry.

## Enforcement points

| Point | File | Behaviour |
|-------|------|-----------|
| profile decision | `src/nocowboy/sandbox/policy.ts` | pure, fail-closed rules |
| start | `src/nocowboy/roadmap/task-worktree.ts` `start()` | resolves, refuses high-risk without docker, records the profile |
| shell | `src/tool/shell.ts` | env scrub, network guard, docker wrapper |
| webfetch / websearch | `src/tool/webfetch.ts`, `src/tool/websearch.ts` | URL host allowlist; websearch denied |
| merge gate | `task-worktree.ts` `finish()` | high-risk requires docker profile; waiver re-validated |
| proof | `src/nocowboy/roadmap/merge-artifact.ts` | `sandbox` section in the v2 artifact |
| audit #2 | `src/nocowboy/roadmap/audit.ts` | reports sandbox waivers |
| command | `.nocowboy/command/sandbox.md` | `/sandbox` is a `worktree start` mode |

Fail-closed matrix:

| Situation | Ordinary item | `risk: high` |
|-----------|---------------|--------------|
| docker unavailable | warning, `git` profile | **refused** |
| mode `git` requested | allowed | **refused** (files only) |
| profile cannot be recorded | warning, continue | **refused** |
| `off` without/expired waiver | **refused** | **refused** |
| merge without profile | honest `applied_by: "finish"` fallback | **refused** |

The fallback exists only for an ordinary worktree started before this feature;
it records `applied_by: "finish"` and warns that the worker already ran without
execution isolation. A high-risk item has no fallback.

## Proof artifact field

`docs/attestations/merge-audits/<id>.json` gains a `sandbox` section:

```jsonc
"sandbox": {
  "mode": "git" | "docker" | "off",
  "network": { "mode": "allowlist", "allow": ["..."] },
  "env_scrubbed": ["..."],
  "docker": { "image": "oven/bun:1", "workdir": "/workspace" },
  "waiver": { "owner": "...", "reason": "...", "expires": "..." },
  "applied_by": "start" | "finish",
  "at": "<iso timestamp>"
}
```

`finish` writes it from the stored record; reconcile refuses to reconstruct a
proof when the record is missing. A malformed section is refused by
`validateArtifactProof`.

## Acceptance criteria → evidence

| AC | Evidence |
|----|----------|
| 1. Worker env lacks prod/cloud variables; fake-env test proves the scrub | Unit: `worker-sandbox.test.ts` → `env scrub` (all listed shapes; model keys survive). Integration: `tool/shell.test.ts` → `worker sandbox enforcement` starts a real worktree with `start(...)`, sets `DATABASE_URL`/`AWS_SECRET_ACCESS_KEY`/`ANTHROPIC_API_KEY` in the parent env, and asserts the spawned process sees the two prod values as `null` and the model key intact. Protects `src/tool/shell.ts` `shellEnv` (`return scrubEnv(merged).env`); mutation check: removing that line fails the test. |
| 2. Network deny by default, explicit allowlist; allowed + denied host tests | Unit: `worker-sandbox.test.ts` → `network policy` (registry allowed via defaults, `internal.example.com`/`*.corp.example.com` allowed, `evil.example.com` denied). Integration: `tool/shell.test.ts` asserts `touch marker && curl https://evil.example.com` is refused before spawning (marker absent) and an allowlisted URL passes; `tool/webfetch.test.ts` asserts a denied host throws before the transport and an allowlisted localhost host fetches through the injected server. Protects the pre-spawn guard in `shell.ts` execute() and the guard in `webfetch.ts`; mutation checks: disabling either guard fails its test. |
| 3. Docker exposes only the worktree mount; limitation documented | `worker-sandbox.test.ts` → `docker isolation arguments` (exactly one mount `worktree:/workspace`, `--network=none`, `--cap-drop=ALL`, no `--privileged`, no `docker.sock`; cwd outside the mount throws). Limitation: "Docker mode" section above and `packaging/config/instructions/sandbox.md`. |
| 4. `risk: high` without a sandbox does not merge; profile in proof | `worker-sandbox.test.ts` → `worktree start and merge gate`: start refused when Docker is unavailable; finish refused when the profile is `git` or missing; successful high-risk finish asserts `artifact.sandbox.mode === "docker"`, `network`, `env_scrubbed`, `docker.workdir`. |
| 4b. Audit #2 flags an active waiver | `roadmap-audit-tool.test.ts` → `audit #2 reports an active sandbox waiver from the merge proof` writes a v2 artifact with `sandbox.mode: "off"` and a waiver, then asserts the audit warns `sandbox waiver(s) in effect` with owner and expiry. Mutation check: removing the warning block fails the test. |
| 5. `/sandbox` is a `worktree start` mode | `worker-sandbox.test.ts` → `/sandbox is a worktree start mode` (the worktree tool parameter schema accepts `sandbox: "docker"` and rejects `"host"`; both command files contain `worktree(action="start"` and state it is not a separate branch workflow). |
| 6. Typecheck and tests green | `bun run typecheck`; `script/test-runner.ts nocowboy/worker-sandbox nocowboy/permission`; touched suites (task-worktree, worktree-tool, roadmap-merge-queue, merge-artifact, archive, roadmap-checklist, roadmap-audit-tool, config, shell). |

## Files

- `packages/opencode/src/nocowboy/sandbox/policy.ts` — env/network/docker/waiver policy
- `packages/opencode/src/nocowboy/sandbox/store.ts` — durable per-worktree profile
- `packages/opencode/src/nocowboy/sandbox/docker.ts` — availability probe
- `packages/opencode/src/nocowboy/roadmap/task-worktree.ts` — start/finish gates, proof
- `packages/opencode/src/nocowboy/roadmap/merge-artifact.ts` — `sandbox` proof section
- `packages/opencode/src/nocowboy/roadmap/audit.ts` — waiver report
- `packages/opencode/src/nocowboy/tool/worktree.ts` — `sandbox` start parameter
- `packages/opencode/src/tool/shell.ts` — enforcement boundary
- `packages/opencode/src/tool/webfetch.ts`, `websearch.ts` — egress allowlist at the tool boundary
- `packages/opencode/src/config/config.ts` — `sandbox` schema
- `.nocowboy/command/sandbox.md`, `packaging/config/command/sandbox.md`,
  `packaging/config/instructions/sandbox.md`, `packaging/config/instructions/ru/sandbox.md`
- `packages/opencode/test/nocowboy/worker-sandbox.test.ts`

## Residual risks

- The git-mode network guard is a command-string check, not a firewall; a
  dynamically constructed host escapes it. Docker mode is the hard control.
- Docker mode cannot run git inside the container (git metadata is outside the
  mount) and has no egress; both are documented, not hidden.
- Shell integration keys off the worktree directory and the staged record. A
  user who deletes the record inside `.nocowboy/worktrees/.sessions/` disables
  enforcement for that worktree; high-risk items still cannot merge without the
  record.
