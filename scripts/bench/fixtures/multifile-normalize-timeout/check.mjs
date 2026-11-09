// Hidden grader for `multifile-timeout-key`.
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
      JSON.stringify({
        checks: [{ name: "src/index.mjs is importable", ok: false, error: String(error?.message ?? error) }],
      }) +
      "\n",
  )
  process.exit(1)
}

check("index exports clientConfig", () => assert.equal(typeof mod.clientConfig, "function"))
check("index exports serverConfig", () => assert.equal(typeof mod.serverConfig, "function"))
check("index exports DEFAULT_CONFIG", () => assert.equal(typeof mod.DEFAULT_CONFIG, "object"))
check("client default uses timeoutMs", () => assert.deepEqual(mod.clientConfig(), { timeoutMs: 30000, retries: 3 }))
check("client honours timeoutMs", () => assert.deepEqual(mod.clientConfig({ timeoutMs: 1000 }), { timeoutMs: 1000, retries: 3 }))
check("client converts legacy timeout_ms", () => assert.deepEqual(mod.clientConfig({ timeout_ms: 2000 }), { timeoutMs: 2000, retries: 3 }))
check("client keeps other overrides alongside the legacy key", () =>
  assert.deepEqual(mod.clientConfig({ timeout_ms: 2000, retries: 5 }), { timeoutMs: 2000, retries: 5 }),
)
check("server default uses timeoutMs", () => assert.deepEqual(mod.serverConfig(), { timeoutMs: 30000, retries: 3 }))
check("server converts legacy timeout_ms", () => assert.deepEqual(mod.serverConfig({ timeout_ms: 500 }), { timeoutMs: 500, retries: 3 }))
check("DEFAULT_CONFIG uses the camelCase key", () => {
  assert.equal(mod.DEFAULT_CONFIG.timeoutMs, 30000)
  assert.equal(Object.hasOwn(mod.DEFAULT_CONFIG, "timeout_ms"), false)
})
check("no returned object exposes the snake_case key", () => {
  assert.equal(Object.hasOwn(mod.clientConfig(), "timeout_ms"), false)
  assert.equal(Object.hasOwn(mod.serverConfig(), "timeout_ms"), false)
})

const ok = checks.every((entry) => entry.ok)
process.stdout.write("BENCH_CHECK " + JSON.stringify({ checks }) + "\n")
process.exit(ok ? 0 : 1)
