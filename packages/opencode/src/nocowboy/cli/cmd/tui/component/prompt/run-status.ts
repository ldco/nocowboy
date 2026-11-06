const WRITE_TOOLS = new Set(["write", "edit", "patch", "apply_patch", "search_replace"])

export type RunStatusKey =
  | "status.thinking"
  | "status.working"
  | "status.writing"
  | "status.agentWorking"
  | "status.agentsWorking"

export function runStatusKey(input: {
  statusType: "idle" | "busy" | "retry"
  runningTool?: string
  busyChildren: number
}): RunStatusKey | undefined {
  if (input.statusType === "idle") return undefined
  if (input.busyChildren > 0)
    return input.busyChildren === 1 ? "status.agentWorking" : "status.agentsWorking"
  if (input.runningTool && WRITE_TOOLS.has(input.runningTool)) return "status.writing"
  if (input.statusType === "retry") return "status.working"
  return "status.thinking"
}
