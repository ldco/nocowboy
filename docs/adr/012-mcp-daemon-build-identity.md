# ADR-012: The MCP daemon records its build and is replaced only by a newer one

**Status:** Accepted
**Date:** 2026-11-09
**Author:** NoCowboy Worker
**Related:** `packages/opencode/src/index.ts` (`__nutausik` branch),
`packages/opencode/src/nocowboy/mcp/lifecycle.ts` (`doStart`, `startOne`,
`stopOne`, `readBuild`, `replacement`),
`packages/opencode/src/nocowboy/mcp/launcher.ts`,
`packages/opencode/src/nocowboy/build-identity.ts` (`order`, `parseBuildId`,
`compareVersion`), `packages/nutausik/src/mcp/index.ts` (`startMcpServer`,
`serverInfo`), `packages/nutausik/src/version.ts`. Release v1.27.1.

## Context

On 2026-11-09 the shared NUTAUSIK MCP daemon (`pid 7200`, started
2026-11-08 18:57) outlived a harness upgrade and kept executing the old code
from a deleted inode — `/proc/7200/exe -> …/nocowboy (deleted)`. The schema fix
`initFreshSchema → initSchema` was committed at 02:23 and the binary rebuilt at
03:21, yet the daemon still ran the pre-fix code. Databases on
`schema_version=37` failed every call with `no such column: feature_id`, while
NoCowboy's own database and `~/.nutausik` on v39 worked — NUTAUSIK "sometimes
worked", which made the cause look like a data bug instead of a process bug.

`McpLifecycle` verified a pid and its argv only. Both survive an upgrade: the
pid is the same process and the argv is the same command string. `NUTAUSIK_VERSION`
is a static `'0.5.0'`, so even the version reported in `serverInfo` cannot
distinguish two harness builds. The only treatment was a manual
`nocowboy mcp stop nutausik` + `nocowboy mcp start nutausik`, which had to be
repeated after every upgrade.

## Decision

**1. Build identity travels in-band.** `packages/opencode/src/index.ts` passes
`BuildIdentity.id()` into `startMcpServer({ version })` in the hidden
`__nutausik` branch. `startMcpServer` accepts an optional version and defaults to
`NUTAUSIK_VERSION`, so the standalone npm package keeps its package version. The
daemon reports the id as `serverInfo.version` in the MCP `initialize` result.

**2. The lifecycle records the build out-of-band.** `McpLifecycle.doStart` writes
a sidecar `<name>.build` in `mcpDir()` containing `BuildIdentity.id()` at the
moment the proxy was spawned; `stopOne` removes it with the pid file. The sidecar
is the only evidence that exists independently of the live process.

**3. `startOne` replaces only a provably older daemon.** Before returning
"running", `startOne` compares the sidecar with this process's build through
`BuildIdentity.order(recorded, current)`:

| Recorded vs current | Order | `startOne` |
|---|---|---|
| no sidecar | — | **replace** (see below) |
| different version | `older` / `newer` | replace only when older |
| same version, release builds | build time decides | replace only when older |
| same version, source builds | commit ancestry decides | replace only when the recorded commit is an ancestor |
| same id | `same` | keep |
| unorderable (foreign id shape, unknown commit, release vs source of the same version) | `unknown` | **keep**, log both ids |

Release builds order by version, then by the embedded ISO build time. Source
builds order by version, then by commit ancestry as this repository sees it
(`git merge-base --is-ancestor`); a checkout that does not contain the recorded
commit answers `unknown` rather than guessing. The replacement runs under the
existing single-flight guard, so concurrent callers still spawn one process.

**4. Direction is a safety property, not a convenience.** Replacing on every
difference would let an older harness kill a newer daemon and roll it back, and
two live builds would replace each other's daemon on every call. The rule is
therefore *never downgrade*: a newer daemon is kept even though the caller's
code is older, and an unorderable daemon is kept with the skew logged. The manual
escape hatch (`nocowboy mcp stop <name>`) remains for the case the ordering
cannot decide.

**5. A missing sidecar is provably older.** The sidecar ships with every build
that can write it; a running proxy without one was started by a build that
predates this mechanism. Its absence is therefore evidence, not ignorance, and
it is replaced once.

**6. A restart is safe because the daemon is stateless.** The proxy is a thin
HTTP front end: one POST per call, no session state a restart loses. The port is
kept in `ports.json`, so the URL does not change. `startOne` waits for the old
pid to disappear before spawning the replacement (otherwise the new proxy races
the dying listener for the port) and waits for the new process to accept
connections; if it does not, the error names the server and the port instead of
returning a false "running".

## Residual risk — what this does not guarantee

1. **An older daemon can survive when the ordering is unknown.** A source build
   whose commit this checkout cannot resolve (a different clone, a shallow
   history), a release and a source build of the same version, or a build id that
   does not parse all yield `unknown`, and the daemon is kept. That is
   deliberate — replacing on an unprovable direction is the downgrade and the
   oscillation — but it means the incident is not impossible, only detected for
   provable cases. The manual `mcp stop` remains the escape hatch.
2. **Two live harnesses converge only through the ordering.** The daemon serves
   the build that started it until a provably newer harness replaces it, and a
   client that reads `serverInfo.version`, sees a different id and keeps calling
   anyway is not stopped by this mechanism. A first-time replacement (a daemon
   without a sidecar) is not serialized across processes: two harnesses starting
   at the same moment can each replace the daemon once. From the next call on
   every side sees a recorded build and the ordering is one-directional, so the
   daemon settles on the newest provable build instead of alternating.
3. **The sidecar is a local file.** It records what *this* `mcpDir()` wrote. A
   shared home across two machines, or a manually edited sidecar, is trusted as
   evidence; the pid and argv checks remain the liveness signal.
4. **`serverInfo.version` is advisory.** It makes the build visible in-band, but
   nothing forces a client to reject a mismatch; it is the input for that
   decision, not the enforcement of it.

## Consequences

- After an upgrade, the first `startOne` replaces the provably older daemon; no
  human runs `mcp stop` and no manual `kill` is needed.
- A downgrade is refused: an older harness keeps a newer daemon and logs the
  skew, and the daemon settles on the newest provable build instead of
  alternating between two live builds.
- `test/nocowboy/mcp-build-id.test.ts` reproduces the incident against a real
  proxy (older → replaced, older caller → keeps the newer daemon, unorderable →
  no replacement, missing sidecar → replaced once).
  `test/nocowboy/nutausik-mcp-inband.test.ts` proves the in-band signal by
  spawning `__nutausik` and reading `serverInfo.version` from the handshake.
  `test/nocowboy/build-identity.test.ts` pins the ordering rules, including the
  source-build ancestry case against a real temporary repository.
