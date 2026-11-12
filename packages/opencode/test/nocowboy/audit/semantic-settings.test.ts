/**
 * Regression for 2026-11-12: an audit config read disposed the project instance
 * it did not create.
 *
 * Observed in the PuppetMaster4 roadmap run — `review_verdict` (APPROVED) called
 * `createProjectBatchReviewGate`, which read `audit.semantic` through this seam.
 * The instance was already loaded and owned by six live sessions; the seam then
 * disposed it, the disposers cancelled every session, and the run died with
 * "Aborted process" while the reviewer was mid-approval.
 *
 * The seam may only release what it created.
 */
import { afterEach, describe, expect, test } from "bun:test"
import { registerDisposer } from "../../../src/effect/instance-registry"
import { InstanceRuntime } from "../../../src/project/instance-runtime"
import { loadAuditPolicy } from "../../../src/nocowboy/audit/policy/live"
import { loadSemanticSettings } from "../../../src/nocowboy/audit/semantic/settings"
import { disposeAllInstances, tmpdir } from "../../fixture/fixture"

afterEach(async () => {
  await disposeAllInstances()
})

/** Count disposals for ONE directory only; other instances may be disposed by cleanup. */
function countDisposals(directory: string) {
  let count = 0
  const off = registerDisposer(async (disposed) => {
    if (disposed === directory) count++
  })
  return { off, count: () => count }
}

describe("audit config seam ownership", () => {
  test("loadSemanticSettings keeps an instance the caller already loaded", async () => {
    await using tmp = await tmpdir({ git: true })
    const ctx = await InstanceRuntime.load({ directory: tmp.path })
    const disposals = countDisposals(tmp.path)
    try {
      await loadSemanticSettings(tmp.path)

      expect(disposals.count()).toBe(0)
      expect(await InstanceRuntime.load({ directory: tmp.path })).toBe(ctx)
    } finally {
      disposals.off()
    }
  })

  test("loadSemanticSettings disposes an instance it created itself", async () => {
    await using tmp = await tmpdir({ git: true })
    const disposals = countDisposals(tmp.path)
    try {
      await loadSemanticSettings(tmp.path)

      expect(disposals.count()).toBe(1)
    } finally {
      disposals.off()
    }
  })

  test("loadAuditPolicy keeps an instance the caller already loaded", async () => {
    await using tmp = await tmpdir({ git: true })
    const ctx = await InstanceRuntime.load({ directory: tmp.path })
    const disposals = countDisposals(tmp.path)
    try {
      await loadAuditPolicy(tmp.path)

      expect(disposals.count()).toBe(0)
      expect(await InstanceRuntime.load({ directory: tmp.path })).toBe(ctx)
    } finally {
      disposals.off()
    }
  })
})
