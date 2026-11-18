import { existsSync } from "node:fs"
import { taskBranch } from "../id"
import { conflictsFromOutput } from "../task-worktree-merge-audit"
import { emitStep, failure, git, type Ctx } from "../task-worktree-git"
import { worktreePath } from "../task-worktree-paths"
import { commitWorktree, recoverInterrupted } from "./worktree-commit"

export type StackPreparation =
  | { ok: true; directories: Map<string, string>; trees: Map<string, string> }
  | {
      ok: false
      error: string
      conflicts?: string[]
      cancelled?: boolean
      timedOut?: boolean
      directories: Map<string, string>
      trees: Map<string, string>
    }

/** One stack round in flight: the trunk it rebases onto and what it already moved. */
interface StackRun {
  ctx: Ctx
  root: string
  originalTips: Map<string, string>
  message?: string | undefined
  directories: Map<string, string>
  trees: Map<string, string>
  /** The commit the next branch rebases onto. */
  onto: string
  /** Branches this round already rebased, newest last. */
  rebased: string[]
}

type StepFailure = { ok: false; error: string; conflicts?: string[]; cancelled?: boolean; timedOut?: boolean }

/**
 * A stack build that fails halfway must not leave already-rebased branches on a
 * stack that will never merge: their worktrees would then differ from the trees
 * their reviewers approved. Restore every branch this call already rebased.
 */
async function failStack(run: StackRun, result: StepFailure): Promise<StackPreparation> {
  const warnings: string[] = []
  for (const id of run.rebased) {
    const original = run.originalTips.get(id)
    if (!original) continue
    const reset = await git(run.ctx, worktreePath(run.root, id), ["reset", "--hard", original], `Восстановление ${id} после неудачного стека`, {
      quiet: true,
    })
    if (!reset.ok) warnings.push(`could not restore "${id}" to its queued tip: ${failure(reset, "git reset failed")}`)
  }
  return {
    ...result,
    ...(warnings.length ? { error: [result.error, "", "warnings:", ...warnings.map((item) => `  ${item}`)].join("\n") } : {}),
    directories: run.directories,
    trees: run.trees,
  }
}

/** Put the branch back on the tip it had when the round started, committing pending work first. */
async function prepareTip(run: StackRun, id: string): Promise<{ ok: true } | StepFailure> {
  const directory = worktreePath(run.root, id)
  const original = run.originalTips.get(id)
  if (!original) {
    const work = await commitWorktree(run.ctx, directory, id, run.message)
    if (!work.ok) return { ok: false, error: work.error, cancelled: work.cancelled, timedOut: work.timedOut }
    const queued = await git(run.ctx, directory, ["rev-parse", "HEAD"], `HEAD ${id}`, { quiet: true })
    if (!queued.ok) {
      return { ok: false, error: failure(queued, `failed to resolve the tip of "${id}"`), cancelled: queued.cancelled, timedOut: queued.timedOut }
    }
    run.originalTips.set(id, queued.stdout.trim())
    return { ok: true }
  }
  // The queue owns the branch while it runs. A dirty worktree at this point
  // means someone edited it mid-queue; resetting would destroy that work.
  const status = await git(run.ctx, directory, ["status", "--porcelain", "--untracked-files=all"], "Состояние worktree", { quiet: true })
  if (!status.ok) return { ok: false, error: failure(status, "failed to read worktree status"), cancelled: status.cancelled, timedOut: status.timedOut }
  if (status.stdout) {
    return { ok: false, error: `"${id}" changed while it was queued; commit or stash it in ${directory}, then run the queue again.` }
  }
  const reset = await git(run.ctx, directory, ["reset", "--hard", original], `Восстановление ${id} перед стеком`, { quiet: true })
  if (!reset.ok) return { ok: false, error: failure(reset, `could not restore ${id} to its queued tip`), cancelled: reset.cancelled, timedOut: reset.timedOut }
  return { ok: true }
}

/** Rebase one branch onto the stack and record the tree it produces. */
async function rebaseOne(run: StackRun, id: string): Promise<{ ok: true } | StepFailure> {
  const directory = worktreePath(run.root, id)
  if (!existsSync(directory)) {
    return { ok: false, error: `no worktree for "${id}" (${directory}); start it before queuing` }
  }
  const tip = await prepareTip(run, id)
  if (!tip.ok) return tip
  emitStep(run.ctx, `stack:${id}`, `→ Rebase ${taskBranch(id)} на стек очереди`)
  const rebased = await git(run.ctx, directory, ["rebase", run.onto], `Rebase ${id} на стек`)
  if (!rebased.ok) {
    const conflicts = conflictsFromOutput(`${rebased.stdout}\n${rebased.stderr}`)
    const recovery = await recoverInterrupted(run.ctx, directory, true)
    return {
      ok: false,
      error: [
        rebased.cancelled
          ? `Операция отменена во время rebase ${id}. Worktree и ветка сохранены.`
          : rebased.timedOut
            ? failure(rebased, `rebase ${id} timed out`)
            : `rebase of "${id}" onto the merge stack failed; resolve the conflict inside ${directory}, then run the queue again.`,
        ...(conflicts.length ? [`conflicted files: ${conflicts.join(", ")}`] : []),
        ...(recovery.length ? ["", "warnings:", ...recovery.map((item) => `  ${item}`)] : []),
      ].join("\n"),
      conflicts,
      cancelled: rebased.cancelled,
      timedOut: rebased.timedOut,
    }
  }
  run.rebased.push(id)
  const head = await git(run.ctx, directory, ["rev-parse", "HEAD"], `HEAD ${id}`, { quiet: true })
  if (!head.ok) return { ok: false, error: failure(head, `failed to resolve the rebased tip of "${id}"`), cancelled: head.cancelled, timedOut: head.timedOut }
  run.onto = head.stdout.trim()
  // The stack rebase added the previous branches' files to this worktree, which
  // changes its tree without changing the branch's own patch. The tree is
  // recorded here; the verdict is re-anchored to it only after the stack
  // verifier accepted the prefix.
  const stackTree = await git(run.ctx, directory, ["rev-parse", "HEAD^{tree}"], `Дерево ${id}`, { quiet: true })
  if (!stackTree.ok) {
    return { ok: false, error: failure(stackTree, `failed to resolve the stacked tree of "${id}"`), cancelled: stackTree.cancelled, timedOut: stackTree.timedOut }
  }
  run.trees.set(id, stackTree.stdout.trim())
  return { ok: true }
}

/**
 * Rebuild the rebase stack for `ids` on the trunk's current HEAD.
 *
 * Every branch is reset to the tip it had when the queue started, then rebased
 * onto the previous branch in the stack. The reset is what keeps a later round
 * honest: a branch was rebased onto a branch that has since been isolated as
 * failing, and without the reset its history would drag that failing commit
 * back in through the next rebase.
 */
export async function prepareStack(
  ctx: Ctx,
  root: string,
  ids: string[],
  originalTips: Map<string, string>,
  message?: string,
): Promise<StackPreparation> {
  const directories = new Map<string, string>()
  const trees = new Map<string, string>()
  for (const id of ids) directories.set(id, worktreePath(root, id))
  const head = await git(ctx, root, ["rev-parse", "HEAD"], "HEAD trunk", { quiet: true })
  if (!head.ok) return { ok: false, error: failure(head, "failed to resolve the trunk HEAD"), directories, trees }
  const run: StackRun = { ctx, root, originalTips, message, directories, trees, onto: head.stdout.trim(), rebased: [] }
  for (const id of ids) {
    const step = await rebaseOne(run, id)
    if (!step.ok) return failStack(run, step)
  }
  return { ok: true, directories, trees }
}
