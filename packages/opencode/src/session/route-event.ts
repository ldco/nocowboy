import { Schema } from "effect"
import { BusEvent } from "@/bus/bus-event"

/**
 * The hub wrote its `#route:` directive inside a code fence that opens the
 * reply. The handoff still runs (a blocked chain is worse than a styling
 * mistake), but the shape is a prompt bug and the user must be able to see it:
 * twenty chains stopped silently on this distinction before the recovery
 * existed (2026-11-15).
 */
export const RouteDirectiveFenced = BusEvent.define(
  "route.directive.fenced",
  Schema.Struct({
    /** The agent the recovered directive handed the turn to. */
    agent: Schema.String,
    /** Why the directive was executed even though it sat in a fence. */
    reason: Schema.String,
  }),
)
