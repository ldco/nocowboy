import { remediationOf, type FailedDirective } from "@/nocowboy/roadmap/remediation"

/** One recorded repair plan; `kind` tells whether a human or the machine owns it. */
interface RoadmapRemediation {
  id: string
  kind: "human" | "machine"
  agents: string[]
  reason: string
  why?: string
  attempts: number
  failed: FailedDirective[]
}

function failedOf(record: { failed?: unknown }): FailedDirective[] {
  if (!Array.isArray(record.failed)) return []
  return record.failed
    .filter((item): item is { target: string; type?: unknown; output?: unknown } => {
      return !!item && typeof item === "object" && typeof (item as { target?: unknown }).target === "string"
    })
    .map((item) => ({
      type: ["file", "grep", "cmd", "unknown"].includes(String(item.type))
        ? (String(item.type) as FailedDirective["type"])
        : ("unknown" as const),
      target: String(item.target),
      ...(typeof item.output === "string" ? { output: item.output } : {}),
    }))
}

/** The recorded repair plans of a roadmap, one per feature that has one. */
export function remediationsOf(features: unknown[]): RoadmapRemediation[] {
  return features.flatMap((feature): RoadmapRemediation[] => {
    if (!feature || typeof feature !== "object") return []
    const id = typeof (feature as { id?: unknown }).id === "string" ? (feature as { id: string }).id : ""
    const record = remediationOf(feature)
    if (!id || !record) return []
    return [
      {
        id,
        kind: record.kind === "human" ? "human" : "machine",
        agents: (Array.isArray(record.agents) ? record.agents : []).filter((agent) =>
          ["architect", "planner", "worker", "reviewer"].includes(agent),
        ),
        reason: typeof record.reason === "string" ? record.reason : "",
        why: typeof record.why === "string" ? record.why : undefined,
        attempts: record.attempts,
        failed: failedOf(record),
      },
    ]
  })
}
