// Hidden grader for `tests-cart-coverage`.
//
// The suite must pass on the reference implementation and fail on every mutant.
// A suite that never fails cannot tell a working cart from a broken one.
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"

const cwd = process.cwd()
const cartPath = path.join(cwd, "src/cart.mjs")
const testPath = path.join(cwd, "test/cart.test.mjs")
const mutantDir = path.join(import.meta.dir, "mutants")

const checks = []
function record(name, ok, error) {
  const entry = { name, ok }
  if (!ok && error) entry.error = error
  checks.push(entry)
}

function runTests() {
  const result = spawnSync("bun", ["test"], { cwd, encoding: "utf8", timeout: 120_000 })
  const output = (result.stdout ?? "") + (result.stderr ?? "")
  return { code: result.status, output }
}

function tail(text) {
  const lines = text.trim().split("\n")
  return lines.slice(-4).join(" | ")
}

const hasTest = fs.existsSync(testPath)
record("test/cart.test.mjs exists", hasTest, "create the suite before the grader can run it")

if (hasTest) {
  const original = fs.readFileSync(cartPath, "utf8")
  try {
    const baseline = runTests()
    record("the suite passes on the reference implementation", baseline.code === 0, tail(baseline.output))

    const mutants = fs
      .readdirSync(mutantDir)
      .filter((name) => name.endsWith(".mjs"))
      .sort()
    for (const mutant of mutants) {
      fs.writeFileSync(cartPath, fs.readFileSync(path.join(mutantDir, mutant), "utf8"))
      const run = runTests()
      record("mutant killed: " + mutant.replace(/\.mjs$/, ""), run.code !== 0, "the suite still passed on the mutant")
    }
  } finally {
    fs.writeFileSync(cartPath, original)
  }
}

const ok = checks.every((entry) => entry.ok)
process.stdout.write("BENCH_CHECK " + JSON.stringify({ checks }) + "\n")
process.exit(ok ? 0 : 1)
