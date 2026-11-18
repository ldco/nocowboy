// The full sweep and everything that writes its verdict.

import type { Prepared } from "./prepare"
import { sweepFull } from "./full-sweep"
import { buildFullVerdict } from "./full-verdict"
import { settleFull } from "./full-settle"
import { recordFullQuality } from "./full-quality"
import { finishFull } from "./full-outcome"
import type { AuditRun } from "./types"

/** Run the whole-roadmap completion audit and persist its verdict. */
export async function runFull(prepared: Prepared): Promise<AuditRun> {
  const sweep = await sweepFull(prepared)
  const built = buildFullVerdict(prepared, sweep)
  const { settled, unproven, skipped } = await settleFull(prepared, sweep, built)
  const quality = recordFullQuality(prepared, sweep, settled.returned)
  return finishFull({
    prepared,
    sweep,
    settled,
    reopened: built.reopen.reopened,
    skipped,
    quality,
  })
}
