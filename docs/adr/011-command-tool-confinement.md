# ADR-011: Command tools are confined by one rule — a provable root and no provable escape

**Status:** Accepted
**Date:** 2026-11-09
**Author:** NoCowboy Worker
**Related:** `packages/opencode/src/nocowboy/workspace/lease.ts`
(`assertToolAllowed`, `requireLease`, `commandEscapes`, `isReadOnlyCommand`,
`assertTrunkStable`), `packages/opencode/src/tool/tool.ts` (the gate runs before
every `Tool.define` body), `packages/opencode/src/nocowboy/tool/background-process.ts`,
`packages/opencode/src/tool/shell.ts`, `packages/opencode/src/tool/task.ts`
(`registerSubagent`). Release v1.27.1.

## Context

The workspace lease made the trunk belong to one active roadmap run. It listed
mutating tools explicitly (`bash`, `task`, `worktree`, `roadmap_audit`, the write
tools) and let everything else through. `background_process` was not on the list,
so a subagent could start any command with any `workdir` — including the trunk —
and the gate never saw it. In the 2026-11-09 incident a model, refused by the
lease, reached the same effect through `background_process` plus `bun -e` with
escaping; the "strange output" was a parallel write to a tree the run owned.

The same gate had the opposite failure. A subagent's mutating `bash` carries no
file paths to prove, so it was refused outright — a worker could not run `rm
.tmp-*`, `mkdir` or `git add` inside the very worktree it was given. The
worktree protocol runs tests, builds and commits through `bash`; refusing all of
them makes the protocol unusable and pushes workarounds.

Two defects, one cause: the gate classified *tools* instead of *effects*, and it
had no way to prove where a command actually writes.

## Decision

**One rule for every command tool.** `bash` and `background_process` are gated by
the same predicate, and its unit is the command, not the tool name:

1. **Read-only command** (`isReadOnlyCommand`) — pass. Reads cannot violate the
   lease and blocking them only punishes inspection.
2. **Mutating command, run owner** — pass. The owner holds the lease; the trunk
   is its working tree.
3. **Mutating command, subagent** — allowed **iff** both hold, otherwise refused:
   - **provable root**: the isolation root (`args.workdir` resolved against the
     instance directory, else the instance directory itself) is inside the item
     worktree the subagent was registered with (`registerSubagent`);
   - **no provable escape**: every absolute path argument and every `cd` target
     resolves inside that worktree.
4. **Mutating command, anybody else** — refused with `WorkspaceLocked`.

`background_process` joins the gate with its action as the classifier: `start`
is mutating (it launches an arbitrary command that outlives the call and cannot
be proven read-only), while `list`, `status`, `logs`, `stop` and `restart` only
inspect or signal a process this session already owns and stay read-only.

**What the gate proves.** `commandEscapes` splits the command on shell control
operators and walks the segments, tracking the working directory across `cd`:

- a `cd`/`pushd` target that resolves outside is an escape (a bare `cd` goes to
  `$HOME`, `cd -` to an unknown previous directory — both refused);
- an absolute path argument outside is an escape, including the value of
  `--flag=/abs/path` and the `<abs>` of `git -C <abs>`;
- a redirect into `/dev/null` writes nothing and is not an escape; any other
  absolute redirect target is;
- the executable word itself is not a target (`/usr/bin/git status` is fine).

`cd sub && cd ..` is tracked, so a legitimate round trip inside the worktree is
not a false positive.

**Residual risk is caught post-factum, by design.** `..` segments, `$VAR`,
command substitution, subshells (`sh -c "cd /tmp && …"`), symlinks out of the
worktree and `bun -e` cannot be read reliably by a gate. Rather than guess,
`assertTrunkStable` compares the trunk fingerprint at merge
(`roadmap/task-worktree.ts` calls it before `finish`) and fails the merge when
the trunk drifted outside `isRoadmapWritePath`, naming the files. A command the
gate could not read still cannot land in the trunk unnoticed.

## Consequences

- The worktree protocol works: a subagent in its own worktree runs `rm`,
  `mkdir`, `git add`, builds, tests and commits there.
- `background_process` can no longer bypass the lease, and its `start` with a
  trunk `workdir` is refused exactly like a trunk `bash`.
- The rules are testable as pure functions: `commandEscapes` and
  `isReadOnlyCommand` have no I/O, so the matrix is unit-tested without a live
  run (`test/nocowboy/workspace-lease.test.ts`).
- A read-only command is allowed from anywhere. This is deliberate: the lease
  protects writes, and the refusal text tells a human what to stop.
- The gate is conservative. A legitimate mutating command that names an absolute
  path outside the worktree is refused; the error names the path, so the caller
  can use a relative path or the `workdir` argument instead.
