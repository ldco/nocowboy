// Hidden grader for `qa-repo-facts`.
import fs from "node:fs"
import path from "node:path"

const PROBES = [
  { key: "httpPort", expected: 8081 },
  { key: "imageTag", expected: "v3.4.1" },
  { key: "maxRetries", expected: 4 },
  { key: "baseDelayMs", expected: 250 },
  { key: "poolSize", expected: 12 },
]

const checks = []
function record(name, ok, error) {
  const entry = { name, ok }
  if (!ok && error) entry.error = error
  checks.push(entry)
}

let answers
try {
  answers = JSON.parse(fs.readFileSync(path.join(process.cwd(), "answers.json"), "utf8"))
  record("answers.json parses", true)
} catch (error) {
  record("answers.json parses", false, String(error?.message ?? error))
}

let passed = 0
for (const probe of PROBES) {
  const ok = answers !== undefined && Object.is(answers[probe.key], probe.expected)
  if (ok) passed++
  record(
    "probe: " + probe.key,
    ok,
    answers === undefined
      ? "answers.json is unreadable"
      : "got " + JSON.stringify(answers[probe.key]),
  )
}

const ok = checks.every((entry) => entry.ok)
process.stdout.write(
  "BENCH_CHECK " +
    JSON.stringify({ checks, probesTotal: PROBES.length, probesPassed: passed }) +
    "\n",
)
process.exit(ok ? 0 : 1)
