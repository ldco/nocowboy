# Unsafe patterns and resource leaks

Eight AST rules extend the quality ratchet beyond empty `catch` and `as any`.
Each rule is a separate matcher in
`packages/opencode/src/nocowboy/audit/rules/unsafe.ts`, emits a contract-valid
`AuditFinding`, and has its own baseline entry.

```
bun scripts/quality-ratchet.ts            # verify (exit 1 on growth)
bun scripts/quality-ratchet.ts --update   # accept the current numbers
```

The ratchet runs in the pre-commit hook after the typecheck. Its engine stays in
`scripts/quality-ratchet.ts`; the matchers live with the audit rules so the CLI
catalog and the ratchet share one registry (`CORE_RULES`).

## Rules

| rule | finding | pass condition |
|---|---|---|
| `non-null-assertion` | `value!` | a null check, `??`, or optional chaining |
| `floating-promise` | promise-returning statement (`fetch`, `Promise.*`, `.then`/`.finally` chain) with no `await`, `void`, or rejection handler | the promise is awaited, voided, or ends in `catch`/`then(onFulfilled, onRejected)` |
| `unawaited-async-call` | expression statement calling a locally declared `async` (or `Promise`-returning) function | the call is awaited, voided, assigned, returned, or has a rejection handler |
| `process-exit` | `process.exit(...)` outside an entrypoint | entrypoints (`index`/`main`/`cli`, `bin/`, `cli/cmd/`, `entrypoints/`) may exit; libraries return an error/code |
| `raw-child-process` | value import, `require`, or dynamic import of `child_process` outside the seam | `packages/opencode/src/util/process.ts` and `packages/core/src/cross-spawn-spawner.ts`; type-only imports are ignored |
| `spawn-without-cleanup` | `spawn(...)` whose handle is never `kill`ed/`unref`ed/`disconnect`ed, or whose result is not stored | the handle is cleaned in its scope or returned to its owner; the seam file is exempt |
| `listener-without-removal` | `on`/`addListener`/`prependListener`/`addEventListener` with no matching removal in the same function scope | a matching `off`/`removeListener`/`removeAllListeners`/`removeEventListener` exists; `once` self-removes and is not matched |
| `timer-without-clear` | `setTimeout`/`setInterval` whose handle is not cleared | `clearTimeout`/`clearInterval` on the handle, `unref()`, or returning the handle to its owner |

Every matcher is syntactic and deterministic: it needs no type checker, which
keeps the hook fast. A hit is a confirmed occurrence of the pattern, not a proof
that the program is wrong, so each rule is a reviewed baseline. The count may
only go down; `--update` records the current tree and shows up as a reviewed
diff in `scripts/quality-baseline.json`.

## Orphan MCP proxy

The reference failure: an MCP proxy spawned detached without an idle exit lived
for 1d10h. `spawn-without-cleanup` makes that class visible at the call site —
a bare or unmanaged `spawn` produces a finding with `path:line`. The surviving
MCP lifecycle code cleans up with `child.unref()`, so it is accepted.

## Scope

`packages/opencode/src`, `packages/core/src`, `packages/llm/src` — shipping code,
not tests or vendored files.

## Tests

`packages/opencode/test/nocowboy/audit/unsafe/` holds a fail and a pass fixture
for each rule (including the orphan MCP proxy pair), rule-scope tests
(entrypoints, process seams, type-only imports), and ratchet tests: growth fails
with exit code 1, shrinkage is recorded by `--update`, and the existing empty
`catch`/`as any` rules keep their behaviour.
