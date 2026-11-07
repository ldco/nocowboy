/**
 * Builds `dist/sw.js` from `public/sw.js`.
 *
 * Two things can only be known after `vite build`: the hashed asset names and
 * the build version. This script reads the built `index.html`, derives the shell
 * precache list through `src/pwa/cache-policy.ts` (which rejects anything
 * data-bearing), bundles the worker together with its policy imports, and
 * injects both values.
 *
 * Run by `bun run build` after Vite; it is not a standalone dev command.
 */
import { createHash } from "node:crypto"
import path from "node:path"
import { buildShellPrecache } from "../src/pwa/cache-policy"

const appDir = path.resolve(import.meta.dir, "..")
const distDir = path.join(appDir, "dist")
const entry = path.join(appDir, "public", "sw.js")

const indexFile = Bun.file(path.join(distDir, "index.html"))
if (!(await indexFile.exists())) {
  throw new Error(`web UI build output is missing: ${path.join(distDir, "index.html")}`)
}

const html = await indexFile.text()
const precache = buildShellPrecache(html)

// Every precached URL must exist on disk, otherwise `cache.add` would fail
// install on a device and the app would never become offline-capable.
const missing: string[] = []
for (const url of precache) {
  const file = path.join(distDir, url === "/" ? "index.html" : url.slice(1))
  if (!(await Bun.file(file).exists())) missing.push(`${url} -> ${path.relative(appDir, file)}`)
}
if (missing.length > 0) throw new Error(`precache entries missing from dist:\n${missing.join("\n")}`)

const version = createHash("sha256").update(html).update(JSON.stringify(precache)).digest("hex").slice(0, 12)

const result = await Bun.build({
  entrypoints: [entry],
  target: "browser",
  format: "iife",
  minify: false,
  sourcemap: "none",
})

if (!result.success) {
  throw new Error(`service worker bundle failed:\n${result.logs.map(String).join("\n")}`)
}

const output = result.outputs.find((file) => file.path.endsWith(".js"))
if (!output) throw new Error("service worker bundle produced no JS output")

const source = (await output.text())
  .replaceAll("__SW_VERSION__", version)
  .replace("__SW_PRECACHE__", JSON.stringify(precache))

if (source.includes("__SW_VERSION__") || source.includes("__SW_PRECACHE__")) {
  throw new Error("service worker bundle still contains unreplaced placeholders")
}

// Fail at build time instead of on a phone: a syntax error here silently
// disables offline launch. Parse (never execute) the generated bundle through
// the transpiler so a compromised build input cannot run as code.
new Bun.Transpiler({ loader: "js" }).transformSync(source)

await Bun.write(path.join(distDir, "sw.js"), source)

console.log(`Wrote dist/sw.js (version ${version}, ${precache.length} precached entries, ${source.length} bytes)`)
for (const url of precache) console.log(`  precache ${url}`)
