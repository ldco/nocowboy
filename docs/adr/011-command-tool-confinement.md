# ADR-011: Command tools are confined by one rule — a provable root and no provable escape

**Status:** Accepted
**Date:** 2026-11-09
**Author:** NoCowboy Worker
**Related:** `packages/opencode/src/nocowboy/workspace/lease.ts`
(`assertToolAllowed`, `requireLease`, `commandEscapes`, `redirectTargets`,
`isReadOnlyCommand`, `assertTrunkStable`), `packages/opencode/src/tool/tool.ts`
(the gate runs before every `Tool.define` body),
`packages/opencode/src/nocowboy/tool/background-process.ts`,
`packages/opencode/src/tool/shell.ts`, `packages/opencode/src/tool/task.ts`
(`registerSubagent`). Release v1.27.1.

## Context

The workspace lease made the trunk belong to one active roadmap run. It listed
mutating tools explicitly (`bash`, `task`, `worktree`, `roadmap_audit`, the write
tools) and let everything else through. `background_process` was not on the list,
so a subagent could start any command with any `workdir` — including the trunk —
and the gate never saw it. In the 2026-11-09 incident a model, refused by the
lease, reached the same effect through `background_process` plus `bun -e` with
escaping.

The same gate had the opposite failure. A subagent's mutating `bash` carries no
file paths to prove, so it was refused outright — a worker could not run `rm
.tmp-*`, `mkdir` or `git add` inside the very worktree it was given.

Two defects, one cause: the gate classified *tools* instead of *effects*, and it
had no way to prove where a command actually writes. A first implementation of
the effect rule still let write-hiding command forms through as "read-only":
`find -exec/-delete`, redirects through a descriptor prefix (`2>/abs`), a
redirect attached to the previous word (`hi>/abs`), and `git config --global`
(which writes `~/.gitconfig` without naming an absolute path). Those are
classified correctly now; this ADR states only what the code enforces.

## Decision

**One rule for every command tool.** `bash` and `background_process` are gated by
the same predicate, and its unit is the command, not the tool name:

1. **Read-only command** (`isReadOnlyCommand`) — pass.
2. **Mutating command, run owner** — pass.
3. **Mutating command, subagent** — allowed **iff** both hold, otherwise refused:
   - **provable root**: the isolation root (`args.workdir` resolved against the
     instance directory, else the instance directory itself) is inside the item
     worktree the subagent was registered with (`registerSubagent`);
   - **no provable escape**: no argument, `cd` target, redirect target or
     `git config` scope named by the command resolves outside that worktree.
4. **Mutating command, anybody else** — refused with `WorkspaceLocked`.

`background_process` joins the gate with its action as the classifier: `start`
is mutating (it launches an arbitrary command that outlives the call and cannot
be proven read-only), while `list`, `status`, `logs`, `stop` and `restart` only
inspect or signal a process this session already owns and stay read-only.

### What the read-only classifier refuses

An unknown command is a write. Beyond that, these read-looking forms are writes:

- **`find` actions that execute or write**: `-exec`, `-execdir`, `-ok`,
  `-okdir`, `-delete`, `-fprint`, `-fprint0`, `-fprintf`, `-fls`. A plain walk
  (`-name`, `-print`, `-type`, `-maxdepth`) stays read-only.
- **Redirects**: `>`, `>>`, `&>`, `&>>`, with or without a descriptor prefix
  (`2>`), attached to the previous word (`hi>/abs`) or spaced. A descriptor
  duplication (`2>&1`, `>&2`, `>&-`) writes no file and is not a redirect. An
  operator inside quotes is literal text, not a redirect. A redirect whose
  target is in `DEVICE_SINKS` writes no workspace file and is allowed.
- **`git` subcommands that mutate**: every `git` subcommand is mutating unless
  it is one of these queries — `status`, `log`, `diff`, `show`, `rev-parse`,
  `blame`, `ls-files`, `cat-file`, `merge-base`, `describe`, `shortlog`,
  `check-ignore`, `ls-tree`, `show-ref`, `for-each-ref`, `rev-list`, `grep`;
  `branch` unless `-d/-D/-m/-M/-c/-C`; `worktree list`; `remote` only bare
  (which lists) or with `-v`/`show`/`get-url`; `reflog` only bare or `show`;
  `tag` unless `-d/-D/-a/-A/-s/-f`; `stash list`/`show`; `config` only with
  `--get`/`--list`/`-l`.
- **`bun` subcommands**: only `test`, `typecheck`, `lint`, `run <verifier
  script>` are reads; `bun install`, `bun x`, `bun pm` are writes.
- **Process substitution** (`$(...)`, backticks) counts as a write: it can hide
  one.

### What the escape analysis refuses

`commandEscapes` walks the command segment by segment, tracking the working
directory across `cd`/`pushd`, and reports:

- a `cd`/`pushd` whose target resolves outside (a bare `cd` goes to `$HOME`,
  `cd -` to an unknown previous directory — both reported);
- an absolute path argument outside, including a `--flag=/abs` value and the
  `<abs>` of `git -C <abs>`;
- an absolute redirect target outside, in every form of the previous section;
- `git config --global` and `git config --system`, which write outside the
  repository entirely (`~/.gitconfig`, `/etc/gitconfig`) and name no absolute
  path.

`DEVICE_SINKS` is exactly `/dev/null`, `/dev/zero`, `/dev/urandom`,
`/dev/random`, `/dev/stdin`, `/dev/stdout`, `/dev/stderr`, `/dev/tty`. The gate
cannot tell a read from a write target, so it names the devices that are not
workspace files instead of pretending to parse the command: `dd if=/dev/zero`
must not be refused. Any other `/dev` path is treated as an escape.

`cd sub && cd ..` is tracked, so a legitimate round trip inside the worktree is
not a false positive.

## Residual risk — what stays a real hole

These are **not** enforced by the gate. Naming them is part of the contract.
The allowlist itself means "cannot change a working tree", not "pure read":
`git branch <name>` and `git tag <name>` are allowed and create refs in the
shared repository (residual 3).

1. **`..` segments, `$VAR`, command substitution, subshells and symlinks out**
   are not parsed. A command the gate cannot read is not refused. Its *effect on
   the trunk* is caught at merge: `assertTrunkStable` compares the trunk
   fingerprint and fails the merge when the trunk drifted outside
   `isRoadmapWritePath`, naming the files.
2. **Writes outside the trunk are not caught at all.** `assertTrunkStable`
   compares the trunk only. A subagent that writes `~/.npmrc` through
   `npm config set`, a `sh -c` subshell, `bun -e`, or a program with a hardcoded
   home path changes no trunk file and is not detected. The gate's claim is
   "no *provable* write outside the worktree", not "no write".
3. **Shared `.git` metadata is outside the lease.** `git config --local` /
   `--worktree` (gated as mutating, then allowed by the root proof) and the
   allowed `git branch <name>` / `git tag <name>` write the repository's shared
   `.git` directory — config and refs. They cannot change a working tree, which
   is what the lease protects; they are not drift and `assertTrunkStable` does
   not look at them.
4. **Read-only commands run unconfined.** `cat /etc/passwd` passes from anywhere.
   The lease protects writes; reads are outside its contract.
5. **A second local instance confined to a worktree may write that worktree.**
   The trunk is what the lease protects; item worktrees are isolated from it.
6. **The gate is conservative, not complete.** An unknown command counts as a
   write, and a mutating command that names an absolute path outside is refused
   even if that path was only an input. The refusal names the path, so the caller
   can use a relative path or the `workdir` argument.

## Consequences

- The worktree protocol works: a subagent in its own worktree runs `rm`,
  `mkdir`, `git add`, `find -delete`, builds, tests and commits there.
- `background_process` can no longer bypass the lease, and its `start` with a
  trunk `workdir` is refused exactly like a trunk `bash`.
- The classifier and the escape analysis are pure functions
  (`isReadOnlyCommand`, `commandEscapes`), so the matrix is unit-tested without a
  live run, and the gate-level behaviour is tested with a real lease and a
  registered subagent (`test/nocowboy/workspace-lease.test.ts`).
