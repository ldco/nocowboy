import { rewriteVerifyPath } from "../verify-drift"

/** A shallow copy of a feature with its verify paths moved through the stage's rename map. */
export function featureWithRenamedVerify(feature: unknown, renames: Map<string, string>): unknown {
  if (!feature || typeof feature !== "object" || renames.size === 0) return feature
  const row = feature as { verify?: unknown }
  if (!Array.isArray(row.verify)) return feature
  const verify = row.verify.map((entry) => {
    if (typeof entry === "string") {
      let command = entry
      for (const [from, to] of renames) command = command.split(from).join(to)
      return command
    }
    if (!entry || typeof entry !== "object") return entry
    const item = { ...(entry as Record<string, unknown>) }
    if (typeof item.path === "string") {
      const next = rewriteVerifyPath(item.path, renames)
      if (next) item.path = next
    }
    if (item.type === "cmd" && typeof item.command === "string") {
      let command = item.command
      for (const [from, to] of renames) command = command.split(from).join(to)
      item.command = command
    }
    return item
  })
  return { ...(feature as Record<string, unknown>), verify }
}

// ── Metrics-instrumented public entry points ───────────────────────────────
//
// Phase boundaries are exactly these operations, so the wrappers record them in
// one place instead of scattering telemetry through the transaction code. The
// sink is failure-isolated and optional; without a roadmap goal nothing is
// written and behaviour is unchanged.

