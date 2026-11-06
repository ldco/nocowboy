import { afterEach, describe, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { runRatchet } from "../../../../../../scripts/quality-ratchet"
import { UNSAFE_RULES } from "../../../../src/nocowboy/audit/rules/unsafe"

const roots: string[] = []
const REPO_ROOT = resolve(import.meta.dir, "../../../../../..")
const SCRIPT = join(REPO_ROOT, "scripts", "quality-ratchet.ts")

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "nocowboy-ratchet-"))
  roots.push(root)
  return root
}

function write(root: string, path: string, content: string): string {
  const full = join(root, path)
  mkdirSync(dirname(full), { recursive: true })
  writeFileSync(full, content, "utf-8")
  return full
}

function zeroBaseline(): Record<string, number> {
  const baseline: Record<string, number> = { "empty-catch-uncommented": 0, "as-any": 0 }
  for (const rule of UNSAFE_RULES) baseline[rule.id] = 0
  return baseline
}

function writeBaseline(root: string, baseline: Record<string, number>): string {
  return write(root, "scripts/quality-baseline.json", JSON.stringify(baseline, null, 2) + "\n")
}

describe("ratchet growth enforcement", () => {
  test("a new unsafe finding above baseline fails", () => {
    const root = tempRoot()
    const baseline = writeBaseline(root, zeroBaseline())
    write(root, "packages/opencode/src/unsafe.ts", "export function read(value: string | null) { return value! }\n")

    const result = runRatchet({ root, baselinePath: baseline })
    expect(result.ok).toBe(false)
    expect(result.current["non-null-assertion"]).toBe(1)
    expect(result.problems.join("\n")).toContain("non-null-assertion grew from 0 to 1")
    expect(result.problems.join("\n")).toContain("packages/opencode/src/unsafe.ts:1")
  })

  test("the script exits 1 on growth", () => {
    const root = tempRoot()
    const baseline = writeBaseline(root, zeroBaseline())
    write(root, "packages/opencode/src/unsafe.ts", "export function read(value: string | null) { return value! }\n")
    const child = spawnSync("bun", [SCRIPT], {
      env: { ...process.env, QUALITY_RATCHET_ROOT: root, QUALITY_RATCHET_BASELINE: baseline },
      encoding: "utf-8",
    })
    expect(child.status).toBe(1)
    expect(child.stderr).toContain("quality ratchet failed")
  })

  test("shrinkage updates the baseline", () => {
    const root = tempRoot()
    const baseline = writeBaseline(root, zeroBaseline())
    write(root, "packages/opencode/src/unsafe.ts", "export function read(value: string | null) { return value! }\n")

    const grown = runRatchet({ root, baselinePath: baseline, update: true })
    expect(grown.current["non-null-assertion"]).toBe(1)

    rmSync(join(root, "packages/opencode/src/unsafe.ts"))
    const shrunk = runRatchet({ root, baselinePath: baseline, update: true })
    expect(shrunk.current["non-null-assertion"]).toBe(0)
    expect(JSON.parse(readFileSync(baseline, "utf-8"))["non-null-assertion"]).toBe(0)
  })
})

describe("existing rules keep their behaviour", () => {
  test("an unexplained empty catch fails regardless of baseline", () => {
    const root = tempRoot()
    const baseline = writeBaseline(root, zeroBaseline())
    write(root, "packages/opencode/src/catch.ts", "export function f() { try { work() } catch {} }\n")
    const result = runRatchet({ root, baselinePath: baseline })
    expect(result.ok).toBe(false)
    expect(result.current["empty-catch-uncommented"]).toBe(1)
    expect(result.problems.join("\n")).toContain("empty catch block(s) without an explanation")
  })

  test("an explained empty catch passes", () => {
    const root = tempRoot()
    const baseline = writeBaseline(root, zeroBaseline())
    write(root, "packages/opencode/src/catch.ts", "export function f() { try { work() } catch { /* absence is expected */ } }\n")
    expect(runRatchet({ root, baselinePath: baseline }).ok).toBe(true)
  })

  test("as-any may not grow but is allowed at its baseline", () => {
    const root = tempRoot()
    const file = "packages/opencode/src/any.ts"
    write(root, file, "export const x = value as any\n")
    const zero = writeBaseline(root, zeroBaseline())
    const failed = runRatchet({ root, baselinePath: zero })
    expect(failed.ok).toBe(false)
    expect(failed.problems.join("\n")).toContain("as-any grew from 0 to 1")

    const allowed = writeBaseline(root, { ...zeroBaseline(), "as-any": 1 })
    expect(runRatchet({ root, baselinePath: allowed }).ok).toBe(true)
  })
})

describe("current tree", () => {
  test("has no findings above the committed baseline", () => {
    const result = runRatchet({ root: REPO_ROOT })
    expect(result.ok).toBe(true)
    expect(result.problems).toEqual([])
    expect(result.baseline["empty-catch-uncommented"]).toBe(0)
    for (const rule of UNSAFE_RULES) {
      expect(result.current[rule.id] ?? 0).toBeLessThanOrEqual(result.baseline[rule.id] ?? 0)
    }
  })

  test("the committed baseline records every unsafe rule", () => {
    const baseline = JSON.parse(readFileSync(join(REPO_ROOT, "scripts", "quality-baseline.json"), "utf-8"))
    for (const rule of UNSAFE_RULES) expect(typeof baseline[rule.id]).toBe("number")
    expect(existsSync(SCRIPT)).toBe(true)
  })
})
