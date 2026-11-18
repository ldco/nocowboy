import type { SandboxRecord } from "@/nocowboy/sandbox/store"
import type { SandboxSection } from "../merge-artifact"

/** The sandbox profile as it is recorded in the merge-proof artifact. */
export function sandboxSection(record: SandboxRecord): SandboxSection {
  return {
    mode: record.profile.mode,
    network: record.profile.network,
    env_scrubbed: [...record.profile.env_scrubbed],
    ...(record.profile.docker ? { docker: { ...record.profile.docker } } : {}),
    ...(record.profile.waiver ? { waiver: { ...record.profile.waiver } } : {}),
    applied_by: record.applied_by,
    at: record.at,
  }
}
