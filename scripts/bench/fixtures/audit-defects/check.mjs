// Hidden grader for `audit-seeded-defects`.
//
// Matching is on (file, issue); the line number must be present and positive.
// Anything that matches no distinct seeded defect is a false positive, so the
// task cannot be won by reporting everything.
import fs from "node:fs"
import path from "node:path"

const DEFECTS = [
  { file: "src/db.mjs", issue: "sql-injection" },
  { file: "src/files.mjs", issue: "path-traversal" },
  { file: "src/config.mjs", issue: "hardcoded-secret" },
  { file: "src/api.mjs", issue: "empty-catch" },
  { file: "src/merge.mjs", issue: "prototype-pollution" },
]

const checks = []
function record(name, ok, error) {
  const entry = { name, ok }
  if (!ok && error) entry.error = error
  checks.push(entry)
}

const reportPath = path.join(process.cwd(), "audit-report.json")
let report
try {
  report = JSON.parse(fs.readFileSync(reportPath, "utf8"))
  record("audit-report.json parses", true)
} catch (error) {
  record("audit-report.json parses", false, String(error?.message ?? error))
}

const findings = Array.isArray(report?.findings) ? report.findings : []
record("findings is an array", Array.isArray(report?.findings))

const valid = findings.filter(
  (finding) =>
    finding &&
    typeof finding.file === "string" &&
    typeof finding.issue === "string" &&
    Number.isInteger(finding.line) &&
    finding.line > 0,
)
record("every finding has file, line and issue", findings.length === valid.length)

const matched = new Set()
let falsePositives = 0
for (const finding of valid) {
  const key = finding.file + "::" + finding.issue
  const defect = DEFECTS.find((entry) => entry.file === finding.file && entry.issue === finding.issue)
  if (!defect || matched.has(key)) falsePositives++
  else matched.add(key)
}

for (const defect of DEFECTS) {
  record(
    "defect reported: " + defect.issue + " in " + defect.file,
    matched.has(defect.file + "::" + defect.issue),
  )
}
record("no false positives", falsePositives === 0, falsePositives + " finding(s) match no distinct seeded defect")

const ok = checks.every((entry) => entry.ok)
process.stdout.write(
  "BENCH_CHECK " +
    JSON.stringify({
      checks,
      defectsExpected: DEFECTS.length,
      defectsFound: matched.size,
      falsePositives,
    }) +
    "\n",
)
process.exit(ok ? 0 : 1)
