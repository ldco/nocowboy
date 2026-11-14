/**
 * Structurally complete service stubs for tests that need a layer but exercise
 * one member of it.
 *
 * A partial object pretending to be a service hides which members exist: a
 * member added to the interface later silently becomes `undefined` at runtime,
 * and the cast that made the object fit disabled the check that would have
 * caught it. These stubs implement every member; an unused one dies loudly.
 */
import { Effect } from "effect"
import type { Agent } from "../../src/agent/agent"
import type * as Truncate from "../../src/tool/truncate"

function notStubbed(name: string): Effect.Effect<never> {
  return Effect.die(new Error(`${name} is not stubbed in this test`))
}

/** Truncate service whose `output` passes text through unchanged. */
export function truncateStub(): Truncate.Interface {
  return {
    output: (text: string) => Effect.succeed({ content: text, truncated: false }),
    cleanup: () => notStubbed("Truncate.cleanup"),
    write: () => notStubbed("Truncate.write"),
    limits: () => notStubbed("Truncate.limits"),
  }
}

/**
 * The tool runtime tolerates a missing agent; `Agent.Interface.get` promises an
 * `Info` and cannot say "none". One generic boundary carries that gap so the
 * stub itself stays a complete interface.
 */
function noAgent<T>(): Effect.Effect<T> {
  return Effect.succeed(undefined) as Effect.Effect<T>
}

/** Agent service for suites that never resolve an agent. */
export function agentStub(): Agent.Interface {
  return {
    get: () => noAgent<Agent.Info>(),
    list: () => notStubbed("Agent.list"),
    defaultInfo: () => notStubbed("Agent.defaultInfo"),
    defaultAgent: () => notStubbed("Agent.defaultAgent"),
    generate: () => notStubbed("Agent.generate"),
  }
}
