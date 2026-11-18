import { ROADMAP_PARALLEL_MAX } from "../goal"

/**
 * Width used in instruction text. Absent/zero/non-finite means sequential;
 * the stored goal's default (DEFAULT_ROADMAP_PARALLEL) is applied by callers.
 */
export function batchWidth(parallel?: number): number {
  const width = Math.floor(parallel ?? 1)
  if (!Number.isFinite(width) || width < 1) return 1
  return Math.min(width, ROADMAP_PARALLEL_MAX)
}
