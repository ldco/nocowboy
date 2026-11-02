---
description: "Isolate AI changes in a git branch (or Docker) and review, apply, or discard them by mode"
when: "Before the agent modifies a repo you may not want touched — modes: start, diff, apply, abort, docker."
---

# /sandbox — Isolated Changes With Review

`/sandbox <mode>` isolates AI work so you can inspect it before it lands. One
command, five modes:

| Mode | What it does |
|------|--------------|
| `start` | Create `nocowboy-sandbox/<session>-<timestamp>` from HEAD and record the base branch. |
| `diff` | Show the stat and full diff of the sandbox against its recorded base (first 5000 lines). |
| `apply` | Auto-commit pending work, switch to base, merge the sandbox, delete the branch. |
| `abort` | Stash pending work, switch to base, delete the sandbox branch. |
| `docker` | Run a command in a throwaway container instead of the host. |

With no mode, explain the modes and confirm that the user wants isolation.

## Git modes: start → diff → apply / abort

`/sandbox start`

1. Confirm the current directory is a git repository.
2. Read the current branch as the base.
3. Create `nocowboy-sandbox/<session>-<timestamp>` and record the base branch
   (`branch.<name>.nocowboyBase`) so merge-back works even though
   `git checkout -b` does not set `branch.<name>.merge`.
4. Report the branch name. From here the user makes changes normally.

`/sandbox diff`

1. Require a `nocowboy-sandbox/` branch; otherwise say so and stop.
2. Run `git diff <base>...HEAD --stat` first. No changes → report
   "No changes in sandbox."
3. Show the full diff, truncated to 5000 lines, then hint `/sandbox apply` or
   `/sandbox abort`.

`/sandbox apply`

1. Require a sandbox branch.
2. Auto-commit any uncommitted work on the sandbox branch.
3. Switch to the recorded base and merge the sandbox.
4. Delete the sandbox branch and report the merge result.
5. On conflict, return to the sandbox branch, keep the base clean, and list the
   conflicted files instead of dropping the work.

`/sandbox abort`

1. Require a sandbox branch.
2. Stash any uncommitted changes.
3. Switch to the base branch.
4. Delete the sandbox branch and report that changes were discarded.

## Docker mode

`/sandbox docker <command>`

1. Check Docker is available (`docker info`). If not, stop and explain.
2. Pull the appropriate base image (`ubuntu:latest`, `node:22`,
   `python:3.12`, `rust:latest`, …).
3. Run the command with the project mounted:
   `docker run --rm -v "$(pwd):/workspace" -w /workspace <image> <command>`
4. `--rm` removes the container automatically.

Rules: always use `--rm`, mount only the current project directory, never use
`--privileged` or unsafe flags, and check Docker availability before each
sandboxed command.
