// Merge queue with prefix bisection.
//
// A roadmap batch produces several approved worktree branches. Merging them
// one by one re-runs the whole verifier for every item, and a failure tells
// nobody whether the broken item is the one just merged or a neighbour that
// only breaks when combined with it.
//
// The queue verifies the rebase stack once. Green means every branch merges in
// queue order. Red means the stack is bisected by prefix: the first branch whose
// inclusion turns the verifier red is isolated as `FAIL <id>` with the
// verifier's own output, the green branches before it merge, and the branches
// after it are re-stacked on the new trunk and checked again.
//
// Cost: one verifier run for the full stack plus O(log N) prefix probes per
// failing branch. The verifier itself is injected — the queue never spawns a
// second verifier, it drives the one the caller passes (the existing
// `runVerify` in task-worktree.ts).
//
// A merge that conflicts stops the queue. Nothing is force-merged: the conflict
// files are returned and the worktree is left for the operator.

export interface PrefixVerdict {
  ok: boolean
  /** Verifier output (the evidence attached to `FAIL <id>`). */
  output?: string
  cancelled?: boolean
  timedOut?: boolean
}

export interface QueueStepOutcome {
  ok: boolean
  error?: string
  conflicts?: string[]
  cancelled?: boolean
  timedOut?: boolean
}

export interface MergeQueueInput {
  /** Branch ids in queue order. Duplicates are a caller error. */
  ids: string[]
  /**
   * Build the rebase stack for exactly these ids. Called once per round,
   * because a green prefix merges and moves the trunk the rest must rebase on.
   */
  prepare?: (ids: string[]) => Promise<QueueStepOutcome>
  /** Verify the rebase stack ending at `prefix[prefix.length - 1]`. */
  verify: (prefix: string[]) => Promise<PrefixVerdict>
  /** Merge one branch. Called in queue order, only after it verified green. */
  merge: (id: string) => Promise<QueueStepOutcome>
}

export interface MergeQueueFailure {
  id: string
  /** Raw verifier output that isolated this branch. */
  output: string
  /** The `FAIL <id>` block, in the shape remediation already understands. */
  report: string
}

export interface MergeQueueResult {
  /** False when a branch failed verification or a merge stopped the queue. */
  ok: boolean
  /** Branches merged into the trunk, in queue order. */
  merged: string[]
  /** Branches isolated as failing, each with its verifier output. */
  failed: MergeQueueFailure[]
  /** Conflicted files from a stopped merge or stack rebuild. */
  conflicts: string[]
  /** Human-readable reason the queue stopped, set only for a hard stop. */
  error?: string
  /** All verifier runs, including the initial stack check and each round. */
  runs: number
  /** Verifier runs spent inside bisection alone (the O(log N) cost). */
  bisectionRuns: number
  cancelled: boolean
  timedOut: boolean
}

const MAX_FAILURE_OUTPUT = 4_000

/**
 * Format the evidence remediation's `parseFailureBlocks` already reads: the
 * failing directive first, its evidence under it, then the `FAIL <id>` line
 * that claims the block.
 */
export function formatQueueFailure(id: string, output: string): string {
  const text = output.trim().slice(-MAX_FAILURE_OUTPUT)
  return [
    "❌ cmd verify",
    ...(text ? text.split("\n").map((line) => `  ${line}`) : ["  (the verifier produced no output)"]),
    `FAIL ${id}`,
  ].join("\n")
}

/**
 * Find the first branch whose inclusion makes the stack fail.
 *
 * `knownFail` is the verdict for the whole list, when the caller already has
 * it: passing it in avoids one redundant run. The search keeps a known-green
 * prefix length and a known-red one, so it needs ceil(log2 N) probes.
 */
export async function bisectFailingPrefix(input: {
  ids: string[]
  verify: (prefix: string[]) => Promise<PrefixVerdict>
  knownFail?: PrefixVerdict
}): Promise<{ index: number; verdict: PrefixVerdict; runs: number }> {
  const ids = input.ids
  let runs = 0
  let bad = ids.length
  let badVerdict = input.knownFail
  if (!badVerdict) {
    badVerdict = await input.verify(ids)
    runs++
  }
  let good = 0
  // `good` is a prefix that passed, `bad` a prefix that failed. The minimal
  // failing prefix is the first one above `good`; reaching bad - good === 1
  // proves no smaller prefix fails.
  while (bad - good > 1) {
    const mid = good + Math.floor((bad - good) / 2)
    const verdict = await input.verify(ids.slice(0, mid))
    runs++
    if (verdict.ok) {
      good = mid
      continue
    }
    bad = mid
    badVerdict = verdict
  }
  return { index: bad - 1, verdict: badVerdict, runs }
}

function stopped(
  result: QueueStepOutcome,
  merged: string[],
  failed: MergeQueueFailure[],
  runs: number,
  bisectionRuns: number,
): MergeQueueResult {
  return {
    ok: false,
    merged,
    failed,
    conflicts: result.conflicts ?? [],
    error: result.error ?? "the merge queue stopped",
    runs,
    bisectionRuns,
    cancelled: result.cancelled ?? false,
    timedOut: result.timedOut ?? false,
  }
}

/**
 * Run the queue: verify the stack, bisect a red result, merge the green
 * branches, isolate the failing one and continue with the rest.
 */
export async function runMergeQueue(input: MergeQueueInput): Promise<MergeQueueResult> {
  const ids: string[] = []
  const seen = new Set<string>()
  for (const raw of input.ids) {
    const id = raw.trim()
    if (!id) {
      return { ok: false, merged: [], failed: [], conflicts: [], error: "the merge queue has an empty branch id", runs: 0, bisectionRuns: 0, cancelled: false, timedOut: false }
    }
    if (seen.has(id)) {
      return { ok: false, merged: [], failed: [], conflicts: [], error: `the merge queue lists "${id}" twice`, runs: 0, bisectionRuns: 0, cancelled: false, timedOut: false }
    }
    seen.add(id)
    ids.push(id)
  }
  if (ids.length === 0) {
    return { ok: false, merged: [], failed: [], conflicts: [], error: "the merge queue is empty", runs: 0, bisectionRuns: 0, cancelled: false, timedOut: false }
  }

  const merged: string[] = []
  const failed: MergeQueueFailure[] = []
  let runs = 0
  let bisectionRuns = 0
  let remaining = ids

  while (remaining.length > 0) {
    if (input.prepare) {
      const prepared = await input.prepare(remaining)
      if (!prepared.ok) return stopped(prepared, merged, failed, runs, bisectionRuns)
    }

    const verdict = await input.verify(remaining)
    runs++
    if (verdict.cancelled || verdict.timedOut) {
      return stopped(
        {
          ok: false,
          error: verdict.cancelled
            ? "Операция отменена во время проверки очереди."
            : "Проверка очереди превысила время ожидания.",
          cancelled: verdict.cancelled,
          timedOut: verdict.timedOut,
        },
        merged,
        failed,
        runs,
        bisectionRuns,
      )
    }

    let green = remaining.length
    let failure: MergeQueueFailure | undefined
    if (!verdict.ok) {
      const found = await bisectFailingPrefix({ ids: remaining, verify: input.verify, knownFail: verdict })
      runs += found.runs
      bisectionRuns += found.runs
      green = found.index
      const id = remaining[found.index]
      const output = found.verdict.output ?? verdict.output ?? ""
      failure = { id, output, report: formatQueueFailure(id, output) }
    }

    for (const id of remaining.slice(0, green)) {
      const outcome = await input.merge(id)
      if (!outcome.ok) return stopped(outcome, merged, failed, runs, bisectionRuns)
      merged.push(id)
    }

    if (failure) failed.push(failure)
    remaining = remaining.slice(green + (failure ? 1 : 0))
  }

  return {
    ok: failed.length === 0,
    merged,
    failed,
    conflicts: [],
    runs,
    bisectionRuns,
    cancelled: false,
    timedOut: false,
  }
}
