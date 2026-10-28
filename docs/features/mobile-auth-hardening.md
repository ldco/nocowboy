# Non-local server access is safe by default

Roadmap item: `mobile-auth-hardening` (v1.7.0, phase `mobile`, P0).

## What changed

Mobile setup starts with `--hostname 0.0.0.0`, and until now that silently exposed an
unauthenticated, plain-HTTP server to the whole network. This change closes the four
gaps that made that exposure easy:

1. **Non-loopback binds require credentials.** `Server.listen` refuses a hostname that
   is not loopback when no password is configured. The operator must set
   `NOCOWBOY_SERVER_PASSWORD` or pass the new `--allow-insecure` flag explicitly.
   Loopback (`127.0.0.0/8`, `::1`, `localhost`) still starts without a password.
2. **Insecure startup is loud.** When `--allow-insecure` is used on a network address,
   the server prints a warning that names the actual risk (plain HTTP, file/command/
   session takeover by anyone on the network) and the supported alternative — keep the
   listener on `127.0.0.1` and forward it with
   `ssh -L <port>:127.0.0.1:<port> user@host`. The CLI's old one-line "unsecured" notice
   is now only used for loopback development, where it is accurate.
3. **Failed authentication is rate limited.** The real authorization middleware
   (`authorizationLayer` for typed routes and `authorizationRouterMiddleware` for raw
   routes/UI assets) keeps a per-client failure window. Five failed attempts within a
   minute block the client for a minute; the trip and every blocked request receive
   `429` with a `Retry-After` header. A successful login clears the client's history.
   Only failed attempts count, and the limiter is keyed by the request's remote address.
4. **Secrets are compared in constant time.** `ServerAuth.secureCompare` hashes both
   inputs with SHA-256 and calls Node's `crypto.timingSafeEqual`. Comparing fixed-size
   digests avoids the length-mismatch early return and hides the secret length. Both
   the username and password comparisons are always evaluated.

`--allow-insecure` is a shared network option (`src/cli/network.ts`), so `web`, `serve`,
`acp`, TUI external servers and the daemon wrappers all receive it through the existing
`resolveNetworkOptions` path. `Server.listen` also accepts the programmatic
`allowInsecure?: boolean` option.

## Why

The mobile flow needs a LAN-reachable server, but "reachable" must never mean "open".
A password is now mandatory for network binds, the remaining opt-out is explicit and
noisy, brute force is bounded, and credential comparison no longer leaks information.
Plain HTTP is still plain HTTP: TLS is not implemented in the Node http server here,
which is why the documented answer for remote access is an SSH tunnel rather than
exposing the port directly.

## Where

- `packages/opencode/src/server/auth.ts` — timing-safe comparison, bind policy
  (`isLoopbackHostname`, `assertSafeBind`, `InsecureBindError`), startup warning text,
  per-client auth rate limiter.
- `packages/opencode/src/server/server.ts` — enforces the bind policy in
  `Server.listen`, prints the insecure-startup warning, forwards `allowInsecure`.
- `packages/opencode/src/server/routes/instance/httpapi/middleware/authorization.ts` —
  wires the limiter into both real auth paths and returns `429`/`Retry-After`.
- `packages/opencode/src/cli/network.ts` — adds `--allow-insecure` and resolves it.
- `packages/opencode/src/cli/cmd/web.ts`, `serve.ts`, `tui/worker.ts` — pass the option
  through and keep the loopback-only warning honest.
- `packages/opencode/test/nocowboy/server-auth-hardening.test.ts` — acceptance tests.

Environment repairs needed to run the mandated checks in this worktree (the snapshot's
lockfile resolved `@effect/platform-node-shared@4.0.0-rc.113` against `effect@4.0.0-beta.65`,
and `packages/nutausik` imported `execa` without declaring it):

- `package.json` / `bun.lock`: pin `@effect/platform-node-shared` to `4.0.0-beta.65`.
- `packages/nutausik/package.json` / `bun.lock`: declare the already-used `execa@^8.0.1`.

## How verified

Acceptance tests exercise the real middleware and the real `Server.listen` path, not a
copy of the policy:

- AC1 — `Server.listen({ hostname: "0.0.0.0" | "::", port: 0 })` rejects with
  `InsecureBindError` mentioning `--allow-insecure` and `NOCOWBOY_SERVER_PASSWORD`.
- AC2 — `Server.listen({ hostname: "0.0.0.0", port: 0, allowInsecure: true })` prints a
  warning containing `SECURITY WARNING`, `plain HTTP`, `SSH tunnel`, and the password
  variable.
- AC3 — six failed Basic auth requests through the production `Authorization` middleware:
  the first four return `401`, the fifth trips the limiter and returns `429` with
  `Retry-After`; the sixth and even a correct credential are `429` while blocked.
- AC4 — the test asserts `auth.ts` uses `timingSafeEqual`, and `authorized` accepts the
  matching secret while rejecting a wrong password and a wrong username.
- AC5 — `Server.listen({ hostname: "127.0.0.1", port: 0 })` with no password starts and
  serves `GET /global/health` with `200`.

Command output (run from the worktree):

```
$ bun test test/nocowboy/server-auth-hardening.test.ts
 8 pass
 0 fail
 36 expect() calls
Ran 8 tests across 1 file. [5.39s]

$ bun test test/server/auth.test.ts test/server/httpapi-authorization.test.ts \
    test/server/httpapi-raw-route-auth.test.ts test/server/httpapi-mdns.test.ts \
    test/server/httpapi-cors.test.ts test/server/httpapi-listen.test.ts \
    test/nocowboy/cli/cmd/console.test.ts
 37 pass
 0 fail
 93 expect() calls
Ran 37 tests across 7 files. [29.59s]

$ bun turbo typecheck --force
 Tasks:    12 successful, 12 total
 Time:     29.31s

$ bun run scripts/quality-ratchet.ts
empty catch blocks: 0 without an explanation (scanned 1)
as-any: 56 (baseline 60)
✅ quality ratchet passed

$ bun run scripts/ownership-manifest.ts --check
✅ ownership manifest in sync: 11 owned, 22 adapted, 6 generated patterns, 7 call sites
```

Lint on the changed files with `bunx oxlint` is clean except for warnings that already
exist in untouched lines of `server.ts` (`_tag` naming and two legacy assertions).

## Not covered

- TLS termination in the Node http server. The change deliberately warns and points at
  SSH tunneling instead of implying that plain HTTP is safe.
- Persistence of rate-limit state across process restarts; the limiter is intentionally
  in-memory and per-server-instance.
