import { describe, expect, test } from "bun:test"
import path from "path"
import { Effect, Layer } from "effect"
import { LSP, isTaskWorktreePath } from "@/lsp/lsp"
import { CrossSpawnSpawner } from "@nocowboy/core/cross-spawn-spawner"
import { provideTmpdirInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

const it = testEffect(Layer.mergeAll(LSP.defaultLayer, CrossSpawnSpawner.defaultLayer))

async function write(file: string, text = "") {
  await Bun.write(file, text)
  return file
}

describe("LSP task-worktree scope", () => {
  test("the root tsconfig excludes task worktrees from the trunk program", async () => {
    const raw = await Bun.file(path.join(import.meta.dir, "../../../../tsconfig.json")).text()
    expect(raw).toContain(".nocowboy/worktrees")
  })

  test("recognizes worktrees under the repository root, not only the session directory", () => {
    const ctx = {
      directory: "/repo/packages/opencode",
      worktree: "/repo",
      project: { id: "test", vcs: "git" },
    } as never
    expect(isTaskWorktreePath("/repo/.nocowboy/worktrees/b-58/src/task.ts", ctx)).toBe(true)
    expect(isTaskWorktreePath("/repo/packages/opencode/src/task.ts", ctx)).toBe(false)
    // A session rooted *inside* a worktree owns that worktree's files.
    const worker = { directory: "/repo/.nocowboy/worktrees/b-58", worktree: "/repo/.nocowboy/worktrees/b-58", project: {} } as never
    expect(isTaskWorktreePath("/repo/.nocowboy/worktrees/b-58/src/task.ts", worker)).toBe(false)
  })

  it.live("hasClients() refuses files inside .nocowboy/worktrees", () =>
    provideTmpdirInstance(
      (dir) =>
        LSP.Service.use((lsp) =>
          Effect.gen(function* () {
            const file = path.join(dir, ".nocowboy", "worktrees", "b-58", "src", "task.ts")
            expect(yield* lsp.hasClients(file)).toBe(false)
          }),
        ),
      { config: { lsp: true } },
    ),
  )

  it.live("hasClients() still accepts other .nocowboy files", () =>
    provideTmpdirInstance(
      (dir) =>
        LSP.Service.use((lsp) =>
          Effect.gen(function* () {
            const file = path.join(dir, ".nocowboy", "plans", "notes.ts")
            expect(yield* lsp.hasClients(file)).toBe(true)
          }),
        ),
      { config: { lsp: true } },
    ),
  )

  it.live("touchFile() spawns no client for a worktree file", () =>
    provideTmpdirInstance(
      (dir) =>
        LSP.Service.use((lsp) =>
          Effect.gen(function* () {
            const file = yield* Effect.promise(() =>
              write(path.join(dir, ".nocowboy", "worktrees", "b-58", "src", "task.ts"), "export const x = 1\n"),
            )
            yield* lsp.touchFile(file)
            expect((yield* lsp.status()).length).toBe(0)
            expect((yield* lsp.diagnostics())).toEqual({})
          }),
        ),
      { config: { lsp: true } },
    ),
  )

  it.live("stopWithin() shuts down and removes clients for a finished worktree", () =>
    provideTmpdirInstance(
      (dir) =>
        LSP.Service.use((lsp) =>
          Effect.gen(function* () {
            const sub = path.join(dir, "nested")
            yield* Effect.promise(async () => {
              await write(path.join(sub, "package.json"), "{}\n")
              await write(path.join(sub, "bun.lock"), "{}\n")
              await write(path.join(sub, "index.ts"), "export const x = 1\n")
            })
            yield* lsp.touchFile(path.join(sub, "index.ts"))
            const before = yield* lsp.status()
            expect(before.length).toBe(1)
            expect(before[0]!.root).toBe("nested")

            const stopped = yield* lsp.stopWithin(sub)
            expect(stopped).toBe(1)
            expect((yield* lsp.status()).length).toBe(0)

            // The session's own root is never torn down by a cleanup call.
            expect(yield* lsp.stopWithin(dir)).toBe(0)
          }),
        ),
      { config: { lsp: true } },
    ),
  )
})
