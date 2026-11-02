---
description: "Run a feature through the complete pipeline: roadmap → spec → worker → test → docs → reviewer → DONE"
mode: all
when: "When a roadmap feature should run the whole roadmap -> spec -> worker -> test -> docs -> reviewer pipeline end to end."
---
# /pipeline &lt;feature-id&gt;

Run a feature through the complete development pipeline.

## Process

### 1. Validate
- Read `docs/roadmap.json` — find feature by ID
- If feature doesn't exist: add it with status `planned`
- If spec doesn't exist (`.nocowboy/specs/<id>.md`): **run planner first** (stop here, user must approve spec)

### 2. Implementation
- Run `task(worker, <id>)` — implement per spec
- Wait for completion

### 3. Verify
- Run tests: `bun test` for changed files
- Create `docs/features/<id>.md`
- Run `task(reviewer, <id>)` — verify against acceptance criteria

### 4. Complete
- Mark `status: done` in `docs/roadmap.json`
- Report: what was built, typecheck result, test result, spec link

## Flags
- `--fast` — skip planner/spec (only if spec already exists)
- `--planner-only` — only write spec, stop before worker
- `--dry-run` — show what would be done without executing
