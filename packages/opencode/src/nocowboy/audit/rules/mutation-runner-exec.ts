/**
 * Validation and temp-copy execution behind the RENAR Rule 5 runner.
 *
 * Split from `mutation-runner.ts` so the public factory stays small, the
 * validation and execution phases each stay under the structure limits, and
 * the safety invariant (write only under `mkdtemp`, remove in `finally`) lives
 * in one place.
 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, isAbsolute, join, relative, resolve } from "node:path"
import { MUTATION_KINDS, normalizeRepoPath, type Mutation, type MutationResult } from "./renar"

interface MutantCopyInput {
  mutation: Mutation
  originalPath: string
  tempPath: string
  testCommand: string
}

interface CommandResult {
  exitCode: number
  output: string
}

interface MutationExecutor {
  run(copy: MutantCopyInput): CommandResult | Promise<CommandResult>
}

interface PreparedMutation {
  repoPath: string
  originalPath: string
  original: string
  first: number
}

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

export function prepareMutation(
  mutation: Mutation,
  root: string,
  detailLimit: number,
): { result: MutationResult } | { prepared: PreparedMutation } {
  if (!(MUTATION_KINDS as readonly string[]).includes(mutation.kind)) {
    return { result: invalid(mutation.id, `invalid mutation kind: ${String(mutation.kind)}`, detailLimit) }
  }
  if (!mutation.find) return { result: invalid(mutation.id, "mutation has an empty find fragment", detailLimit) }
  if (mutation.find === mutation.replace) {
    return { result: invalid(mutation.id, "mutation find and replace are identical", detailLimit) }
  }
  if (!mutation.testCommand.trim()) {
    return { result: invalid(mutation.id, "mutation has an empty test command", detailLimit) }
  }
  const repoPath = normalizeRepoPath(mutation.path)
  if (!repoPath) return { result: invalid(mutation.id, "mutation has an empty path", detailLimit) }
  const originalPath = resolve(root, repoPath)
  if (!isWithin(root, originalPath)) {
    return {
      result: invalid(mutation.id, `mutation path escapes the repository root: ${mutation.path}`, detailLimit),
    }
  }
  let original: string
  try {
    original = readFileSync(originalPath, "utf-8")
  } catch (error) {
    return {
      result: invalid(mutation.id, `cannot read ${mutation.path}: ${errorMessage(error)}`, detailLimit),
    }
  }
  const first = original.indexOf(mutation.find)
  if (first === -1) {
    return {
      result: invalid(
        mutation.id,
        `fragment not found in ${mutation.path}: ${JSON.stringify(mutation.find)}`,
        detailLimit,
      ),
    }
  }
  if (original.indexOf(mutation.find, first + mutation.find.length) !== -1) {
    return {
      result: invalid(
        mutation.id,
        `fragment occurs more than once in ${mutation.path}; a mutation must be unambiguous: ${JSON.stringify(mutation.find)}`,
        detailLimit,
      ),
    }
  }
  return { prepared: { repoPath, originalPath, original, first } }
}

export async function executeMutation(
  mutation: Mutation,
  prepared: PreparedMutation,
  options: MutationExecutor,
  parent: string,
  detailLimit: number,
): Promise<MutationResult> {
  const mutated =
    prepared.original.slice(0, prepared.first) +
    mutation.replace +
    prepared.original.slice(prepared.first + mutation.find.length)

  let tempRoot: string
  try {
    mkdirSync(parent, { recursive: true })
    tempRoot = mkdtempSync(join(parent, "nocowboy-mutant-"))
  } catch (error) {
    return invalid(mutation.id, `cannot create a temp copy: ${errorMessage(error)}`, detailLimit)
  }

  const tempPath = resolve(tempRoot, prepared.repoPath)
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
      originalPath: prepared.originalPath,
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
}
