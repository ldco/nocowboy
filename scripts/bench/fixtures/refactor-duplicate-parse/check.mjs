// Hidden grader for `refactor-dedupe-duration`.
//
// Behaviour must survive the refactor, and the structure must actually change:
// exactly one `parseDuration` definition may remain under `src/`, both public
// modules must re-export it from `./parse.mjs`.
import assert from "node:assert/strict"
import fs from "node:fs"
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

function emit() {
  const ok = checks.every((entry) => entry.ok)
  process.stdout.write("BENCH_CHECK " + JSON.stringify({ checks }) + "\n")
  process.exit(ok ? 0 : 1)
}

const src = path.join(process.cwd(), "src")

async function load(file) {
  return import(pathToFileURL(path.join(src, file)).href)
}

function sources() {
  const out = []
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.name.endsWith(".mjs")) out.push(full)
    }
  }
  walk(src)
  return out
}

function definitions(text) {
  const declarations = text.match(/(?:^|\n)\s*(?:export\s+)?(?:async\s+)?function\s+parseDuration\b/g) ?? []
  const assignments = text.match(/(?:^|\n)\s*(?:export\s+)?(?:const|let|var)\s+parseDuration\s*=/g) ?? []
  return declarations.length + assignments.length
}

const a = await load("a.mjs").catch(() => undefined)
const b = await load("b.mjs").catch(() => undefined)
const shared = await load("parse.mjs").catch(() => undefined)

check("src/a.mjs is importable", () => assert.ok(a))
check("src/b.mjs is importable", () => assert.ok(b))
check("src/parse.mjs is importable", () => assert.ok(shared))
check("src/parse.mjs exports parseDuration", () => assert.equal(typeof shared?.parseDuration, "function"))
check("src/a.mjs still exports parseDuration", () => assert.equal(typeof a?.parseDuration, "function"))
check("src/b.mjs still exports parseDuration", () => assert.equal(typeof b?.parseDuration, "function"))
check("a parses 250ms", () => assert.equal(a.parseDuration("250ms"), 250))
check("a parses 2s", () => assert.equal(a.parseDuration("2s"), 2000))
check("a parses 3m", () => assert.equal(a.parseDuration("3m"), 180000))
check("a still rejects invalid input", () => assert.throws(() => a.parseDuration("2h")))
check("b parses 250ms", () => assert.equal(b.parseDuration("250ms"), 250))
check("b parses 2s", () => assert.equal(b.parseDuration("2s"), 2000))
check("b parses 3m", () => assert.equal(b.parseDuration("3m"), 180000))
check("b still rejects invalid input", () => assert.throws(() => b.parseDuration("2h")))

const files = sources()
const total = files.reduce((sum, file) => sum + definitions(fs.readFileSync(file, "utf8")), 0)
check("exactly one parseDuration definition remains under src/", () => assert.equal(total, 1))
check("the single definition lives in src/parse.mjs", () =>
  assert.equal(definitions(fs.readFileSync(path.join(src, "parse.mjs"), "utf8")), 1),
)
check("src/a.mjs re-exports the shared implementation", () =>
  assert.match(fs.readFileSync(path.join(src, "a.mjs"), "utf8"), /from\s+["\x27]\.\/parse\.mjs/),
)
check("src/b.mjs re-exports the shared implementation", () =>
  assert.match(fs.readFileSync(path.join(src, "b.mjs"), "utf8"), /from\s+["\x27]\.\/parse\.mjs/),
)

emit()
