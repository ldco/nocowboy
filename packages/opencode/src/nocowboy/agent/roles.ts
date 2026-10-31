/**
 * Agent role predicates shared by the planner-specific wiring: the plan-file
 * reminder (session/prompt.ts) and the `plan_exit` tool exposure
 * (tool/registry.ts) must agree on who owns the plan contract.
 *
 * Only `planner` plans. `architect` designs and answers questions; giving it the
 * plan reminder or a `plan_exit` tool makes it debate "use the plan or not"
 * instead of answering.
 */
export const PLAN_AGENT = "planner"

export function isPlanningAgent(name: string): boolean {
  return name.trim().toLowerCase() === PLAN_AGENT
}
