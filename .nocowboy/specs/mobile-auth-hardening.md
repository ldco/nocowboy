---
feature_id: "mobile-auth-hardening"
status: "spec"
---

# Spec: Non-local server access is safe by default

## Feature
- **ID:** `mobile-auth-hardening`
- **Description:** Binding to 0.0.0.0 must not be silently unsafe: require a password off-loopback, rate-limit failed auth, compare secrets in constant time, and warn honestly.
- **Acceptance criteria:** `docs/roadmap.json` → `acceptance_criteria`

## Technical context
`src/server/auth.ts` compared username/password with `===`; `src/server` had no rate limiter; `src/cli/cmd/web.ts` only warned and still started; `src/server/server.ts` is node:http.

## Files to change

| File | Change |
|------|--------|
| `packages/opencode/src/server/auth.ts` | Timing-safe compare, loopback classifier, `assertSafeBind`, `InsecureBindError`, warning text, failure limiter |
| `packages/opencode/src/server/server.ts` | Enforce the bind policy in `listen`, print the warning, keep policy and auth layer on the same password |
| `.../httpapi/middleware/authorization.ts` | Apply the limiter on both typed and raw paths, answer 429 + Retry-After |
| `packages/opencode/src/cli/network.ts`, `cli/cmd/{web,serve}.ts`, `tui/worker.ts` | `--allow-insecure` flag plumbing and honest loopback messages |

## Implementation steps

1. SHA-256 both secrets and compare with `crypto.timingSafeEqual`; compare both fields before combining.
2. Refuse non-loopback hostnames without a password unless `allowInsecure`; include the flag and env var in the error.
3. Warn with the risk and the SSH-tunnel alternative when the insecure path is taken.
4. Count failures per client address; 429 with Retry-After once the budget is spent; clear on success.

## Edge cases
- `::`, `[::1]`, `::ffff:` forms; unparsable hostnames fail safe (treated as non-loopback).
- Requests without credentials count as failures.
- Loopback development without a password keeps working unchanged.
