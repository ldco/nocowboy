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

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, isAbsolute, join, relative, resolve } from "node:path"
import { tmpdir } from "node:os"
import {
  MUTATION_KINDS,
  normalizeRepoPath,
  type Mutation,
  type MutationResult,
  type MutationRunner,
} from "./renar"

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

function truncate(value: string, limit: number): string {
  const text = value.trim()
  if (text.length <= limit) return text
  return `${text.slice(0, limit)}\n… (truncated ${text.length - limit} chars)`
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function invalid(mutationId: string, detail: string, limit: number): MutationResult {
  return { mutationId, verdict: "invalid", detail: truncate(detail, limit) }
}

/** True when `child` is strictly inside `parent`, not equal and not outside. */
function isWithin(parent: string, child: string): boolean {
  const rel = relative(parent, child)
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel)
}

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
      if (!(MUTATION_KINDS as readonly string[]).includes(mutation.kind)) {
        return invalid(mutation.id, `invalid mutation kind: ${String(mutation.kind)}`, detailLimit)
      }
      if (!mutation.find) return invalid(mutation.id, "mutation has an empty find fragment", detailLimit)
      if (mutation.find === mutation.replace) {
        return invalid(mutation.id, "mutation find and replace are identical", detailLimit)
      }
      if (!mutation.testCommand.trim()) return invalid(mutation.id, "mutation has an empty test command", detailLimit)

      const repoPath = normalizeRepoPath(mutation.path)
      if (!repoPath) return invalid(mutation.id, "mutation has an empty path", detailLimit)
      const originalPath = resolve(root, repoPath)
      if (!isWithin(root, originalPath)) {
        return invalid(mutation.id, `mutation path escapes the repository root: ${mutation.path}`, detailLimit)
      }
      let original: string
      try {
        original = readFileSync(originalPath, "utf-8")
      } catch (error) {
        return invalid(mutation.id, `cannot read ${mutation.path}: ${errorMessage(error)}`, detailLimit)
      }

      const first = original.indexOf(mutation.find)
      if (first === -1) {
        return invalid(
          mutation.id,
          `fragment not found in ${mutation.path}: ${JSON.stringify(mutation.find)}`,
          detailLimit,
        )
      }
      if (original.indexOf(mutation.find, first + mutation.find.length) !== -1) {
        return invalid(
          mutation.id,
          `fragment occurs more than once in ${mutation.path}; a mutation must be unambiguous: ${JSON.stringify(mutation.find)}`,
          detailLimit,
        )
      }

      const mutated =
        original.slice(0, first) + mutation.replace + original.slice(first + mutation.find.length)

      let tempRoot: string
      try {
        mkdirSync(parent, { recursive: true })
        tempRoot = mkdtempSync(join(parent, "nocowboy-mutant-"))
      } catch (error) {
        return invalid(mutation.id, `cannot create a temp copy: ${errorMessage(error)}`, detailLimit)
      }

      const tempPath = resolve(tempRoot, repoPath)
      if (!isWithin(tempRoot, tempPath)) {
        return invalid(mutation.id, `mutation path escapes the temp directory: ${mutation.path}`, detailLimit)
      }
      let outcome: MutationResult
      let cleanupError: string | undefined
      try {
        mkdirSync(dirname(tempPath), { recursive: true })
        writeFileSync(tempPath, mutated, "utf-8")
        const result = await options.run({
          mutation,
          originalPath,
          tempPath,
          testCommand: mutation.testCommand,
        })
        outcome = {
          mutationId: mutation.id,
          verdict: result.exitCode === 0 ? "survived" : "killed",
          detail: truncate(result.output || `mapped test exited ${result.exitCode}`, detailLimit),
        }
      } catch (error) {
        outcome = invalid(mutation.id, `mutation execution failed: ${errorMessage(error)}`, detailLimit)
      } finally {
        try {
          rmSync(tempRoot, { recursive: true, force: true })
        } catch (error) {
          cleanupError = errorMessage(error)
        }
      }

      if (cleanupError) {
        return invalid(mutation.id, `failed to remove the temp copy ${tempRoot}: ${cleanupError}`, detailLimit)
      }
      return outcome
    },
  }
}
