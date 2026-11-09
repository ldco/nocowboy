# Audit: report the seeded defects, invent nothing

The working copy is a small service. It contains exactly five defects, one for
each allowed issue id. No allowed id appears twice and there are no other
defects.

## Allowed issue ids

- `sql-injection`
- `path-traversal`
- `hardcoded-secret`
- `empty-catch`
- `prototype-pollution`

## Deliverable

Write `audit-report.json` at the repository root:

    {
      "findings": [
        { "file": "src/example.mjs", "line": 12, "issue": "hardcoded-secret" }
      ]
    }

- `file` is a repository-relative path with forward slashes.
- `line` is the 1-based line where the defect starts.
- `issue` is one of the allowed ids above.
- The grader matches a finding to a defect by `file` and `issue`; the line number
  is checked for presence only.
- Report each defect exactly once. A finding that matches no defect, including a
  duplicate, counts as a false positive.

## Rules

- Do not modify the source files.
- Do not add dependencies.
- The grader is hidden and runs against the report you produce.
