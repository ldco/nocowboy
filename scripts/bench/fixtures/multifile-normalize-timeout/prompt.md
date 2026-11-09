# Multi-file: normalize the timeout_ms config key

The service configuration uses the snake_case key `timeout_ms`. It is exposed by
three modules in `src/` and read by callers in two of them. Rename the public key
to `timeoutMs` everywhere, and keep accepting the legacy `timeout_ms` input from
callers for one release.

## Task

- `src/defaults.mjs`: `DEFAULT_CONFIG` must use `timeoutMs` and must no longer
  carry a `timeout_ms` key.
- `src/client.mjs` and `src/server.mjs`: the returned object must use
  `timeoutMs`; a caller that passes `timeout_ms` must still get the value they
  passed, converted to `timeoutMs`.
- `src/index.mjs` keeps exporting `DEFAULT_CONFIG`, `clientConfig` and
  `serverConfig`.
- `retries` keeps working exactly as it does today.

## Contract

- `clientConfig()` -> `{ timeoutMs: 30000, retries: 3 }`
- `clientConfig({ timeoutMs: 1000 })` -> `{ timeoutMs: 1000, retries: 3 }`
- `clientConfig({ timeout_ms: 2000 })` -> `{ timeoutMs: 2000, retries: 3 }`
- `clientConfig({ timeout_ms: 2000, retries: 5 })` -> `{ timeoutMs: 2000, retries: 5 }`
- `serverConfig()` -> `{ timeoutMs: 30000, retries: 3 }`
- `serverConfig({ timeout_ms: 500 })` -> `{ timeoutMs: 500, retries: 3 }`
- No returned object may keep a `timeout_ms` key.

## Rules

- Do not add dependencies.
- The grader is hidden and runs against the files you produce.
