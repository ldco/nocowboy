/**
 * Contract-drift allowlist.
 *
 * An allowlist entry is a written decision, not a mute button: every entry
 * names the rule, the exact target and *why* the drift is intentional. A
 * justification is mandatory and must be a real sentence; `validateAllowlist`
 * turns a missing one into an error before the audit runs, so the list cannot
 * silently rot into a blanket suppression.
 *
 * The list is calibrated to real output: every entry below suppresses exactly
 * one finding (the test suite asserts the count). There are no wildcards and
 * no whole-rule entries.
 */

export interface ContractAllowlistEntry {
  ruleId: string
  target: string
  justification: string
}

const MIN_JUSTIFICATION_LENGTH = 20

/**
 * Harness-internal tools that operate on state the session already owns.
 *
 * They do not request a permission key because the caller is the harness
 * itself: the orchestrator, the roadmap conductor or the agent runtime. They
 * are not user-facing resource boundaries, so the tool↔permission contract
 * deliberately leaves them unbound.
 */
export const CONTRACT_ALLOWLIST: readonly ContractAllowlistEntry[] = [
  {
    ruleId: "contract/tool-permission",
    target: "goal_set",
    justification: "Session-goal control invoked by the orchestrator; it writes only the caller's own goal state.",
  },
  {
    ruleId: "contract/tool-permission",
    target: "goal_clear",
    justification: "Session-goal control invoked by the orchestrator; it clears only the caller's own goal state.",
  },
  {
    ruleId: "contract/tool-permission",
    target: "plan_exit",
    justification: "Plan-mode transition; the mode and its tools are already gated by the agent configuration.",
  },
  {
    ruleId: "contract/tool-permission",
    target: "team_spawn",
    justification: "Starts subagent sessions that inherit the caller's permission rules; it grants no new resource access.",
  },
  {
    ruleId: "contract/tool-permission",
    target: "worktree",
    justification: "Creates and removes directories under the harness-owned .nocowboy/worktrees path; no user path is touched.",
  },
  {
    ruleId: "contract/tool-permission",
    target: "completion_audit",
    justification: "Verifies the roadmap files the operator already owns; it reads and promotes only roadmap metadata.",
  },
  {
    ruleId: "contract/tool-permission",
    target: "complete_task",
    justification: "Dispatcher bookkeeping; it writes the task record the agent already owns and nothing else.",
  },
  {
    ruleId: "contract/tool-permission",
    target: "check",
    justification: "Runs the project's configured diagnostics and reports them; it does not mutate user files.",
  },
  {
    ruleId: "contract/tool-permission",
    target: "escalate",
    justification: "Routes a blocker note to a human or the backlog; it records text and touches no repository file.",
  },
  {
    ruleId: "contract/tool-permission",
    target: "invalid",
    justification: "Placeholder for malformed tool calls; it performs no work and reaches no resource.",
  },
  {
    ruleId: "contract/tool-permission",
    target: "task_status",
    justification: "Read-only status query for a background task the caller already spawned in this session.",
  },
  {
    ruleId: "contract/tool-permission",
    target: "review_verdict",
    justification:
      "Reviewer-only proof writer; it records the verdict in the harness-owned .nocowboy staging path and can touch no user file. The binding is the reviewer-only registration in the tool registry.",
  },
  {
    ruleId: "contract/tool-permission",
    target: "suggest",
    justification: "Presents a choice to the human; the human decision is itself the gate, so a second key is redundant.",
  },
]

/** Validate every entry; returns human-readable errors, empty when valid. */
export function validateAllowlist(entries: readonly ContractAllowlistEntry[]): string[] {
  const errors: string[] = []
  const seen = new Set<string>()
  for (const [index, entry] of entries.entries()) {
    const label = `allowlist[${index}]`
    if (!entry.ruleId?.trim()) errors.push(`${label} has no ruleId`)
    if (!entry.target?.trim()) errors.push(`${label} has no target`)
    if (!entry.justification?.trim()) {
      errors.push(`${label} has no justification`)
    } else if (entry.justification.trim().length < MIN_JUSTIFICATION_LENGTH) {
      errors.push(`${label} justification is too short to be a written reason`)
    }
    const key = `${entry.ruleId}\u0000${entry.target}`
    if (seen.has(key)) errors.push(`${label} duplicates ${entry.ruleId} / ${entry.target}`)
    seen.add(key)
  }
  return errors
}

/** Index for O(1) lookup; throws when the list is invalid. */
export function createAllowlist(entries: readonly ContractAllowlistEntry[]) {
  const errors = validateAllowlist(entries)
  if (errors.length > 0) throw new Error(`invalid contract allowlist: ${errors.join("; ")}`)
  const index = new Set(entries.map((entry) => `${entry.ruleId}\u0000${entry.target}`))
  return (ruleId: string, target: string): boolean => index.has(`${ruleId}\u0000${target}`)
}
