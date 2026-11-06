/**
 * Production RENAR Rule 5 mutation runner.
 *
 * The audit core (`renar.ts`) never spawns a process: the runner is an injected
 * seam so tests are deterministic. This module is the default implementation:
 * it applies one source mutation, runs the targeted test command, and restores
 * the file in a `finally` block. Every dependency — filesystem and command
 * execution — is injectable as well, so the runner itself is testable without
 * touching a real repository or running a suite.
 *
 * Safety: a mutation is applied only when its `find` fragment occurs exactly
 * once. An ambiguous fragment is `invalid` instead of silently mutating the
 * wrong occurrence. A failed restore is surfaced as `invalid`, never swallowed.
 */

import { readFileSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import type { Mutation, MutationResult, MutationRunner } from "./renar"

export interface MutationCommandResult {
  exitCode: number
  output: string
}

/** Filesystem seam. Paths are absolute. */
export interface MutationRunnerFileSystem {
  read(path: string): string
  write(path: string, content: string): void
}

export type MutationTestCommand = (input: {
  mutation: Mutation
  absolutePath: string
}) => MutationCommandResult | Promise<MutationCommandResult>

export interface CommandMutationRunnerOptions {
  /** Repository root used to resolve repo-relative mutation paths. */
  root: string
  /** Test command. Defaults to `bun test <mutation.testPath>` in `root`. */
  run?: MutationTestCommand
  /** Filesystem. Defaults to `node:fs`. */
  fs?: MutationRunnerFileSystem
  /** Maximum characters of test output kept in `detail`. */
  detailLimit?: number
}

const DEFAULT_DETAIL_LIMIT = 4000

function truncate(value: string, limit: number): string {
  const text = value.trim()
  if (text.length <= limit) return text
  return `${text.slice(0, limit)}\n… (truncated ${text.length - limit} chars)`
}

function defaultRun(root: string, detailLimit: number): MutationTestCommand {
  return async ({ mutation }) => {
    const proc = Bun.spawn(["bun", "test", mutation.testPath], {
      cwd: root,
      stdout: "pipe",
      stderr: "pipe",
    })
    const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()])
    const exitCode = await proc.exited
    return { exitCode, output: truncate(`${stdout}\n${stderr}`, detailLimit) }
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Build a mutation runner. The command executes only after the mutation is
 * written; the original content is restored even when the command throws.
 */
export function createCommandMutationRunner(options: CommandMutationRunnerOptions): MutationRunner {
  const root = resolve(options.root)
  const detailLimit = options.detailLimit ?? DEFAULT_DETAIL_LIMIT
  const fs: MutationRunnerFileSystem = options.fs ?? {
    read: (path) => readFileSync(path, "utf-8"),
    write: (path, content) => writeFileSync(path, content),
  }
  const run = options.run ?? defaultRun(root, detailLimit)

  return {
    async run(mutation: Mutation): Promise<MutationResult> {
      const invalid = (detail: string): MutationResult => ({
        mutationId: mutation.id,
        verdict: "invalid",
        detail: truncate(detail, detailLimit),
      })

      if (!mutation.find) return invalid("mutation has an empty find fragment")
      if (mutation.find === mutation.replace) return invalid("mutation find and replace are identical")

      const absolutePath = resolve(root, mutation.path)
      let original: string
      try {
        original = fs.read(absolutePath)
      } catch (error) {
        return invalid(`cannot read ${mutation.path}: ${errorMessage(error)}`)
      }

      const first = original.indexOf(mutation.find)
      if (first === -1) return invalid(`fragment not found in ${mutation.path}: ${JSON.stringify(mutation.find)}`)
      if (original.indexOf(mutation.find, first + mutation.find.length) !== -1) {
        return invalid(
          `fragment occurs more than once in ${mutation.path}; a mutation must be unambiguous: ${JSON.stringify(mutation.find)}`,
        )
      }

      const mutated =
        original.slice(0, first) + mutation.replace + original.slice(first + mutation.find.length)
      let outcome: MutationResult
      let restoreError: string | undefined
      try {
        fs.write(absolutePath, mutated)
        const result = await run({ mutation, absolutePath })
        outcome = {
          mutationId: mutation.id,
          verdict: result.exitCode === 0 ? "survived" : "killed",
          detail: truncate(result.output || `targeted test exited ${result.exitCode}`, detailLimit),
        }
      } catch (error) {
        outcome = invalid(`mutation execution failed: ${errorMessage(error)}`)
      } finally {
        try {
          fs.write(absolutePath, original)
        } catch (error) {
          restoreError = errorMessage(error)
        }
      }

      if (restoreError) {
        return {
          mutationId: mutation.id,
          verdict: "invalid",
          detail: `failed to restore ${mutation.path} after the mutation: ${restoreError}`,
        }
      }
      return outcome
    },
  }
}
