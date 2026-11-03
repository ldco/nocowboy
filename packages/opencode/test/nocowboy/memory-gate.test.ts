import { afterEach, describe, expect, test } from "bun:test"
import { IndexingWorker } from "../../src/nocowboy/indexing-worker-client"
import { McpLifecycle } from "../../src/nocowboy/mcp/lifecycle"
import { MemoryBudget } from "../../src/nocowboy/budget"
import { tmpdir } from "../fixture/fixture"

const envKey = "NOCOWBOY_MCP_DIR"
const original = process.env[envKey]

afterEach(async () => {
  await IndexingWorker.shutdown().catch(() => undefined)
  MemoryBudget.stop()
  if (original === undefined) delete process.env[envKey]
  else process.env[envKey] = original
})

describe("heavy-subsystem gate", () => {
  test("refuses a new indexing worker and a new MCP proxy past the ceiling", async () => {
    await using tmp = await tmpdir()
    process.env[envKey] = tmp.path
    // 1 MiB can never be satisfied by a running Bun process: the gate is up.
    MemoryBudget.configure({ max_rss_mb: 1, warn_at_percent: 80 })

    const warnings: { code: string; message: string }[] = []
    const engine = IndexingWorker.create(tmp.path, tmp.path, {
      status() {},
      telemetry() {},
      warning(item) {
        warnings.push(item)
      },
      log() {},
      failure() {},
    })

    const error = await engine.init({ enabled: false, embedderProvider: "openai", indexingMaxRssMb: 1 }).then(
      () => undefined,
      (err: unknown) => err,
    )
    expect(error).toBeInstanceOf(Error)
    expect((error as Error).message).toContain("Memory budget exceeded")
    expect(warnings).toHaveLength(1)
    expect(warnings[0]?.code).toBe("memory-budget")
    expect(warnings[0]?.message).toContain("code indexing")
    expect(warnings[0]?.message).toContain("Memory budget exceeded")

    const mcpError = await McpLifecycle.startOne("blocked-test", "node -e 0", 19999).then(
      () => undefined,
      (err: unknown) => err,
    )
    expect(mcpError).toBeInstanceOf(Error)
    expect((mcpError as Error).message).toContain('refusing to start MCP server "blocked-test"')
  }, 20_000)
})
