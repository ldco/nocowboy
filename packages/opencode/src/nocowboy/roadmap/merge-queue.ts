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
//
// Between the green verifier verdict and the first merge there is one optional
// gate: `review`, the batch-review seam. It sees the verified stack and may
// refuse, which stops the queue with nothing merged.
//
// The verifier itself is not trusted to be non-empty: `stackVerifyCommands`
// resolves the real commands from the items' own roadmap `verify` directives
// (plus an optional project verifier from the caller). An empty resolved list is
// a refusal — an unverified stack must never be treated as green.

import { compileVerifyTier } from "./verify-tier"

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
  /**
   * Batch-review gate. The stack is already verified, but the branches have not
   * merged yet: this is where the LLM review of the combined batch runs. A
   * refusal stops the queue before anything reaches the trunk, so a batch that
   * breaks a shared contract cannot land. Omitted means no semantic gate (the
   * deterministic verifier is still the contract).
   */
  review?: (input: { ids: string[]; merged: string[] }) => Promise<QueueStepOutcome>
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

    // Semantics before mechanics: the stack is green, so the combined diff is
    // now reviewable. A blocking finding stops the queue here, with the trunk
    // untouched; a `review` that cannot complete is a refusal, never a pass.
    if (input.review && green > 0) {
      const review = await input.review({ ids: remaining.slice(0, green), merged: [...merged] })
      if (!review.ok) return stopped(review, merged, failed, runs, bisectionRuns)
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

export interface StackVerifyResolution {
  ok: true
  /** The whole batch's commands: the project verifier first, then each item's own. */
  commands: string[]
  /** Per item, in batch order, the commands the item's own feature declares. */
  perItem: ReadonlyMap<string, readonly string[]>
  /** The caller-supplied project verifier, normalized (trimmed and deduped). */
  override: string[]
}

function normalizeCommands(commands: readonly string[] | undefined): string[] {
  const out: string[] = []
  for (const raw of commands ?? []) {
    const command = raw.trim()
    if (!command || out.includes(command)) continue
    out.push(command)
  }
  return out
}

/**
 * Resolve the stack verifier from the items themselves.
 *
 * The queue must not accept an empty verifier: a green stack with no commands
 * proves nothing, and the old caller-supplied list let a batch of items with no
 * runnable proof merge as "verified". The real commands are each item's own
 * roadmap `verify` directives (compiled exactly like `finish` compiles them); an
 * optional project verifier from the caller runs FIRST, so a project-wide gate
 * fails fast with its own output. A missing feature, an uncompileable directive
 * or an empty result is a refusal, not a silent pass.
 */
export function stackVerifyCommands(input: {
  ids: string[]
  features: ReadonlyMap<string, unknown>
  override?: readonly string[]
}): StackVerifyResolution | { ok: false; error: string } {
  if (input.ids.length === 0) return { ok: false, error: "the merge queue is empty" }
  const override = normalizeCommands(input.override)
  const perItem = new Map<string, readonly string[]>()
  for (const id of input.ids) {
    const feature = input.features.get(id)
    if (!feature) {
      return {
        ok: false,
        error: `"${id}" is not in docs/roadmap.json, so the merge stack has no verify directives for it; refusing to treat an unverified stack as green.`,
      }
    }
    const compiled = compileVerifyTier(feature, "stage")
    if (!compiled.ok) {
      return { ok: false, error: `the merge queue cannot verify "${id}": ${compiled.error}` }
    }
    perItem.set(id, compiled.commands.map((command) => command.cmd))
  }
  const commands = [...override]
  for (const id of input.ids) {
    for (const cmd of perItem.get(id) ?? []) if (!commands.includes(cmd)) commands.push(cmd)
  }
  if (commands.length === 0) {
    return {
      ok: false,
      error:
        "the merge queue has no stack verifier: the items declare no runnable verify directives and no project verifier was given; refusing to treat an unverified stack as green.",
    }
  }
  return { ok: true, commands, perItem, override }
}

/**
 * The commands one prefix of the stack must pass: the project verifier plus
 * every item in the prefix, in queue order. Prefix bisection calls this for each
 * probe, so a cross-item break (an earlier item's directive fails only once a
 * later item's code is stacked on top) is attributed to the right prefix.
 */
export function stackCommandsFor(resolved: StackVerifyResolution, ids: string[]): string[] {
  const out = [...resolved.override]
  for (const id of ids) {
    for (const cmd of resolved.perItem.get(id) ?? []) if (!out.includes(cmd)) out.push(cmd)
  }
  return out
}
