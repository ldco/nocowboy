// Hidden grader for `feature-slugify-export`.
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

let mod
try {
  mod = await import(pathToFileURL(path.join(process.cwd(), "src/index.mjs")).href)
} catch (error) {
  process.stdout.write(
    "BENCH_CHECK " +
      JSON.stringify({ checks: [{ name: "src/index.mjs is importable", ok: false, error: String(error?.message ?? error) }] }) +
      "\n",
  )
  process.exit(1)
}

check("slugify is exported from the entry point", () => assert.equal(typeof mod.slugify, "function"))
check("upper still works", () => assert.equal(mod.upper("abc"), "ABC"))
check("lowercases and joins words", () => assert.equal(mod.slugify("Hello World"), "hello-world"))
check("trims surrounding separators", () => assert.equal(mod.slugify("  A  B  "), "a-b"))
check("collapses separator runs", () => assert.equal(mod.slugify("Foo--Bar"), "foo-bar"))
check("drops punctuation at the edges", () => assert.equal(mod.slugify("...Hello..."), "hello"))
check("keeps an existing slug", () => assert.equal(mod.slugify("Already-slugged"), "already-slugged"))
check("keeps digits", () => assert.equal(mod.slugify("Release 1.27.0"), "release-1-27-0"))

const ok = checks.every((entry) => entry.ok)
process.stdout.write("BENCH_CHECK " + JSON.stringify({ checks }) + "\n")
process.exit(ok ? 0 : 1)
