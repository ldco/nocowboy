/**
 * Default cap on automatic continuations within one turn, used when a goal does
 * not supply its own budget. A goal's `maxTurns` (the `/autopilot --max-turns`)
 * overrides it, so a long run is bounded by the goal budget rather than by this
 * constant.
 */
export const AUTO_CONTINUE_MAX = 8

/** Consecutive continuations on one unchanged stage before a stall warning. */
export const STALL_ESCALATE = 6
/** Consecutive continuations on one unchanged stage before the run stops. */
export const STALL_STOP = 12
