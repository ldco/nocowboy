/**
 * Production RENAR Rule 5 mutation runner.
 *
 * The audit core (`renar.ts`) never touches a file: the mutation runner is an
 * injected seam so tests are deterministic. This module is the safe default:
 * it copies the changed file into a fresh temporary directory, applies the
 * deterministic mutation there, runs the mapped test command through an
 * injected executor, and removes the temporary directory. The real worktree is
 * only read — never written.
 *
 * The executor receives the temp copy path and the mapped `testCommand`. A real
 * executor must run the test against that copy (a sandbox, overlay, or test
 * harness that honors `tempPath`); the helper guarantees the mutation never
 * leaks into the repository.
 *
 * Safety properties:
 *   - the `find` fragment must occur exactly once; ambiguity is `invalid` and
 *     nothing is written;
 *   - the mutation is written only under a `mkdtemp` directory;
 *   - the temp directory is removed in a `finally` block;
 *   - a failed cleanup or executor crash is surfaced as `invalid`, never
 *     swallowed.
 */

import { resolve } from "node:path"
import { tmpdir } from "node:os"
import type { Mutation, MutationResult, MutationRunner } from "./renar"
import { executeMutation, prepareMutation } from "./mutation-runner-exec"

export interface MutationCommandResult {
  exitCode: number
  output: string
}

/** Everything an executor needs to run the mapped test against the temp copy. */
export interface MutantCopy {
  mutation: Mutation
  /** Absolute path of the original repository file (read-only). */
  originalPath: string
  /** Absolute path of the mutated temporary copy. */
  tempPath: string
  /** The mapped test command. */
  testCommand: string
}

/** Injectable test executor. Runs the command against `copy.tempPath`. */
export type MutantTestRunner = (copy: MutantCopy) => MutationCommandResult | Promise<MutationCommandResult>

export interface TempCopyMutationRunnerOptions {
  /** Repository root used to resolve repo-relative mutation paths. */
  root: string
  /** Test executor. Required: only the caller knows how to run its suite. */
  run: MutantTestRunner
  /** Parent directory for the temp copy. Defaults to `os.tmpdir()`. */
  tempDir?: string
  /** Maximum characters of test output kept in `detail`. */
  detailLimit?: number
}

const DEFAULT_DETAIL_LIMIT = 4000

/**
 * Build a runner that applies a mutation to a temp copy and delegates the test
 * command to `run`.
 */
export function createTempCopyMutationRunner(options: TempCopyMutationRunnerOptions): MutationRunner {
  const root = resolve(options.root)
  const parent = resolve(options.tempDir ?? tmpdir())
  const detailLimit = options.detailLimit ?? DEFAULT_DETAIL_LIMIT

  return {
    async run(mutation: Mutation): Promise<MutationResult> {
      const outcome = prepareMutation(mutation, root, detailLimit)
      if ("result" in outcome) return outcome.result
      return executeMutation(mutation, outcome.prepared, options, parent, detailLimit)
    },
  }
}
