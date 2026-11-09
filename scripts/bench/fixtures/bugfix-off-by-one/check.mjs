// Hidden grader for `bugfix-inclusive-range`.
//
// Runs with the produced repository as cwd and prints one BENCH_CHECK line.
import assert from "node:assert/strict"
import path from "node:path"
import { pathToFileURL } from "node:url"

const checks = []
function check(name, fn) {
  try {
    fn()
    checks.push({ name, ok: true })
  } catch (error) {
    checks.push({ name, ok: false, error: String(error?.message ?? error) })
  }
}

const modulePath = pathToFileURL(path.join(process.cwd(), "src/range.mjs")).href

let mod
try {
  mod = await import(modulePath)
} catch (error) {
  process.stdout.write(
    "BENCH_CHECK " +
      JSON.stringify({
        checks: [{ name: "src/range.mjs is importable", ok: false, error: String(error?.message ?? error) }],
      }) +
      "\n",
  )
  process.exit(1)
}

check("range(1, 4) includes end", () => assert.deepEqual(mod.range(1, 4), [1, 2, 3, 4]))
check("range(3, 3) is a single element", () => assert.deepEqual(mod.range(3, 3), [3]))
check("range(-1, 1) spans zero", () => assert.deepEqual(mod.range(-1, 1), [-1, 0, 1]))
check("range(2, 1) is empty", () => assert.deepEqual(mod.range(2, 1), []))

const ok = checks.every((entry) => entry.ok)
process.stdout.write("BENCH_CHECK " + JSON.stringify({ checks }) + "\n")
process.exit(ok ? 0 : 1)
