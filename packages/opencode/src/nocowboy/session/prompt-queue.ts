import { Effect } from "effect"
import { MessageV2 } from "@/session/message-v2"
import { MessageID, SessionID } from "@/session/schema"

type Slot = {
  readonly seq: number
  readonly version: number
  readonly previous: Promise<void>
  readonly done: PromiseWithResolvers<void>
  readonly tail: Promise<void>
}

type Target = {
  readonly base: MessageID
  readonly extras: ReadonlySet<MessageID>
}

export namespace NoCowboySessionPromptQueue {
  const tails = new Map<SessionID, Promise<void>>()
  const versions = new Map<SessionID, number>()
  const targets = new Map<SessionID, Target>()
  // Monotonic arrival counter per session. latest holds the seq of the most
  // recently enqueued slot; activeSince snapshots latest at the moment the
  // currently running slot actually started. hasFollowup returns true only when
  // a newer slot was enqueued after the active one began running.
  const latest = new Map<SessionID, number>()
  const activeSince = new Map<SessionID, number>()
  // Nesting depth of handoff chains in flight. A routed turn is not a turn the
  // user may take over: a prompt queued while a hop runs waits for the chain to
  // finish instead of breaking the hop mid-work (the P0 where the routed task
  // never reached the target). Tracked per session as a depth so nested
  // sections cannot clear each other.
  const handoff = new Map<SessionID, number>()
  let seq = 0

  /** @internal - test-only helper */
  export function _hasInternalState(sessionID: SessionID): boolean {
    return (
      versions.has(sessionID) ||
      targets.has(sessionID) ||
      latest.has(sessionID) ||
      activeSince.has(sessionID) ||
      handoff.has(sessionID)
    )
  }

  const version = (sessionID: SessionID) => versions.get(sessionID) ?? 0
  const settle = (promise: Promise<void>) =>
    promise.then(
      () => undefined,
      () => undefined,
    )

  export function cancel(sessionID: SessionID) {
    return Effect.sync(() => {
      if (!tails.has(sessionID)) {
        versions.delete(sessionID)
        targets.delete(sessionID)
        latest.delete(sessionID)
        activeSince.delete(sessionID)
        handoff.delete(sessionID)
        return
      }
      versions.set(sessionID, version(sessionID) + 1)
    })
  }

  /**
   * The queue generation. A cancelled prompt queue bumps it; a handoff chain
   * snapshots it before running a hop so a bump is a USER abort (drop the hop,
   * say so) while an unchanged generation after an empty hop is a preemption
   * (nothing ran, put the hop back).
   */
  export function generation(sessionID: SessionID): number {
    return version(sessionID)
  }

  /** True when the queue was cancelled after `generation` was snapshotted. */
  export function cancelledSince(sessionID: SessionID, generation: number): boolean {
    return version(sessionID) !== generation
  }

  /**
   * Run `effect` as a handoff chain: the session turn belongs to the routed
   * agent until the chain ends. While a chain is active a newer prompt does
   * NOT make the running turn yield (`handoffActive` is true), so a hop is
   * never preempted mid-work; the queued prompt runs right after the chain
   * releases the slot it was enqueued behind.
   */
  export function handoffScope<A, E, R>(sessionID: SessionID, effect: Effect.Effect<A, E, R>) {
    return Effect.acquireUseRelease(
      Effect.sync(() => {
        handoff.set(sessionID, (handoff.get(sessionID) ?? 0) + 1)
      }),
      () => effect,
      () =>
        Effect.sync(() => {
          const depth = (handoff.get(sessionID) ?? 1) - 1
          if (depth > 0) handoff.set(sessionID, depth)
          else handoff.delete(sessionID)
        }),
    )
  }

  /**
   * Exempt an injected user message from being hidden by scope().
   * Called after internal follow-ups or compaction markers are persisted so
   * they are visible without also unhiding unrelated prompts queued mid-turn.
   */
  export function retarget(sessionID: SessionID, id: MessageID) {
    const current = targets.get(sessionID)
    if (!current) return
    const extras = new Set(current.extras)
    extras.add(id)
    targets.set(sessionID, { base: current.base, extras })
  }

  /**
   * True when a newer prompt was enqueued after the currently running slot
   * began. This is a state question — "is the user already waiting?" — and it
   * stays true while a handoff chain owns the turn: the queued prompt exists,
   * it simply cannot start until the chain releases the slot. Autopilot,
   * suggestions and questions ask it so they never block a user who has
   * already typed something.
   */
  export function hasFollowup(sessionID: SessionID): boolean {
    const l = latest.get(sessionID) ?? 0
    const a = activeSince.get(sessionID) ?? 0
    return l > a
  }

  /**
   * True while a routed hop chain owns the session turn.
   *
   * A handoff chain is not a turn the user may take over: the routed task was
   * explicitly handed this work, and yielding between steps is what silently
   * dropped it whenever the user typed while the hop ran. runLoop therefore
   * breaks on a queued prompt only when no chain is active. The queued prompt
   * is never lost — it waits behind the slot and runs as soon as the chain ends.
   */
  export function handoffActive(sessionID: SessionID): boolean {
    return (handoff.get(sessionID) ?? 0) > 0
  }

  export function scope(sessionID: SessionID, messages: MessageV2.WithParts[]) {
    const target = targets.get(sessionID)
    if (!target) return messages

    const hidden = new Set(
      messages
        .filter((item) => item.info.role === "user" && item.info.id > target.base && !target.extras.has(item.info.id))
        .map((item) => item.info.id),
    )
    const visible = messages.filter((item) => {
      if (item.info.role === "user") return !hidden.has(item.info.id)
      if (item.info.role === "assistant") return !hidden.has(item.info.parentID)
      return true
    })

    // When a user prompt is queued mid-turn, its time_created falls in the
    // middle of the prior turn's messages (a later assistant step in that turn
    // was written after the queue event). Ordering by time_created alone puts
    // the queued prompt before the prior turn's final assistant reply, which
    // makes the next request end with an assistant message and trips Anthropic's
    // prefill rejection. Move the target user message (and any injected
    // follow-ups) plus their own turn's assistant messages to the end so the
    // request always ends with the queued user prompt (or its latest assistant
    // step).
    const ownsID = (id: MessageID) => id === target.base || target.extras.has(id)
    const owns = (item: MessageV2.WithParts) => {
      if (item.info.role === "user") return ownsID(item.info.id)
      if (item.info.role === "assistant") return ownsID(item.info.parentID)
      return false
    }
    const before: MessageV2.WithParts[] = []
    const after: MessageV2.WithParts[] = []
    for (const item of visible) (owns(item) ? after : before).push(item)
    if (after.length === 0) return visible
    return [...before, ...after]
  }

  export function enqueue<A, E>(
    sessionID: SessionID,
    target: MessageID,
    work: Effect.Effect<A, E>,
    cancelled: Effect.Effect<A, E>,
  ): Effect.Effect<A, E> {
    return Effect.acquireUseRelease(
      Effect.sync(() => {
        const mine = ++seq
        latest.set(sessionID, mine)
        const previous = tails.get(sessionID) ?? Promise.resolve()
        const done = Promise.withResolvers<void>()
        // Keep later queued prompts moving; each caller still observes its own failure.
        const tail = settle(previous).then(() => done.promise)
        tails.set(sessionID, tail)
        return { seq: mine, version: version(sessionID), previous, done, tail } satisfies Slot
      }),
      (slot) =>
        Effect.promise(() => settle(slot.previous)).pipe(
          Effect.flatMap(() => {
            if (slot.version !== version(sessionID)) return cancelled
            // Snapshot the latest seq at the moment this slot actually starts
            // running. hasFollowup compares against this value so the slot only
            // breaks when something newer than itself arrives.
            activeSince.set(sessionID, latest.get(sessionID) ?? slot.seq)
            return Effect.acquireUseRelease(
              Effect.sync(() => {
                targets.set(sessionID, { base: target, extras: new Set() })
              }),
              () => work,
              () =>
                Effect.sync(() => {
                  if (targets.get(sessionID)?.base === target) targets.delete(sessionID)
                }),
            )
          }),
        ),
      (slot) =>
        Effect.sync(() => {
          slot.done.resolve()
          if (tails.get(sessionID) !== slot.tail) return
          tails.delete(sessionID)
          versions.delete(sessionID)
          targets.delete(sessionID)
          latest.delete(sessionID)
          activeSince.delete(sessionID)
          handoff.delete(sessionID)
        }),
    )
  }
}
