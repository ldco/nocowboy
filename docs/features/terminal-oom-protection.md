# Terminal OOM protection

**Feature of the harness, not a machine tweak.** A development machine is
*always* short of memory. When the kernel runs out, it kills one process — and
if that process is the terminal or NoCowboy, the work is gone and the session
has to be rebuilt. This feature removes both from that selection.

## The problem, measured

```
07:46:43  app-org.wezfurlong.wezterm@…: Main process exited, code=killed, status=9/KILL
          Consumed 50min CPU over 5h50m, 7.5G memory peak
```

- The kernel OOM killer ignores `ManagedOOMPreference` — that property only
  applies to `systemd-oomd`. The kernel picks the **highest badness**, which is
  a mix of `oom_score_adj` and process size.
- Lowering `oom_score_adj` (making a process *less* killable) requires
  `CAP_SYS_RESOURCE`; a user process can only raise its own score.
- `systemd-run --user -p OOMScoreAdjust=-500` is rejected
  (`Unknown assignment: OOMScoreAdjust`).

So the strongest unprivileged measures are:

1. **No hard caps anywhere.** `MemoryMax` is an OOM killer for its cgroup, so
   the harness sets only `MemoryHigh` (throttle) per instance and on the slice.
   A throttled instance is slow; a killed one is lost.
2. **A soft ceiling for the terminal** (`memory.high` = 8% RAM) so it cannot
   grow into the biggest process.
3. **A fallback victim**: without privileges the product child is marked
   `+1000` while the supervisor stays low, so a kernel kill restarts the
   session instead of ending it.

## Without root (works today)

Two unprivileged layers are always active:

1. **Fallback victim** — the product child is marked `+1000` while the
   supervisor stays low, so a kernel kill restarts the session. The mark is
   skipped automatically when the process already has a negative score, i.e.
   when the root guard is actually protecting it (detected from
   `/proc/self/oom_score_adj`, not from a file on disk).
2. **Terminal memory ceiling** — the user `oom-guard.timer` reads the harness
   registrations and sets `memory.high` = 8% RAM on each registered terminal,
   so no terminal can grow into the biggest process.

## The feature: root OOM guard

For the guarantee, install the guard once:

```bash
bash scripts/tools/install-terminal-guard.sh
```

Elevation is requested by the script itself: in a desktop session `pkexec`
shows the system polkit dialog and **the human enters the password there**;
without a display it falls back to `sudo` in the terminal. An agent cannot
authorise root by itself — the confirmation is always the human's.

What it installs:

| Artifact | Purpose |
|---|---|
| `/usr/local/lib/nocowboy/terminal-guard.sh` | applies `oom_score_adj=-1000` to **every registered terminal**, the compositor and every NoCowboy process (supervisor, product, PSI watcher); keeps each terminal at 8% RAM through `memory.high` |
| `/etc/systemd/system/nocowboy-terminal-guard.service` | one-shot runner |
| `/etc/systemd/system/nocowboy-terminal-guard.timer` | every 10 s, because the terminal unit gets a new UUID on every launch |

### Any terminal, several at once

There is no hard-coded `wezterm-gui`. Each harness, on start, walks its own
process tree until it leaves `harness.slice`, finds the emulator above the shell
(WezTerm, Yakuake, GNOME Terminal, Konsole, Kitty, Alacritty, foot, xterm,
Ptyxis, …) and writes a registration to
`$XDG_RUNTIME_DIR/nocowboy/terminals/<pid>.json`.

The root guard reads every registration on every user session and protects all
of them. Two harnesses in WezTerm and Yakuake at the same time produce two
registrations and two protected terminals; a terminal closed by the user has its
registration removed on the next pass. A built-in name list is only a fallback
for harnesses started before this feature.

`-1000` means "never choose this process". Under real pressure the kernel
reclaims and throttles the protected processes and takes memory from
disposable ones (browsers, chat clients). Nothing NoCowboy-related stops —
neither the terminal nor the session.

The guard is idempotent; re-running the installer updates the script and the
timer. It can be removed with:

```bash
sudo systemctl disable --now nocowboy-terminal-guard.timer
sudo rm -f /etc/systemd/system/nocowboy-terminal-guard.{service,timer} /usr/local/lib/nocowboy/terminal-guard.sh
```

## Visibility

`bun scripts/tools/harness-status.ts` prints:

```
oom guard: installed=yes enabled=yes  terminal adj=-1000 score=0  nocowboy adj=-1000 score=0
```

`installed` means the unit file exists; `enabled` means it is linked into
`timers.target` and will actually run. An installed-but-disabled timer protects
nothing, and the status warns about exactly that.

When the guard is missing it prints the exact install command, so an operator
never has to remember it. `--assert` keeps checking the share/watcher
invariants; the guard state is reported as a warning because CI and non-root
hosts legitimately run without it.

## Review state lives in the database

A review verdict is not a repository artifact: `.nocowboy/` is gitignored, so a
status file would be local and invisible in diffs. Verdicts are stored in the
product database `~/.local/share/nocowboy/storage/nocowboy.db`
(tables `review_verdict` and `review_verdict_event`) next to tasks and events.

```bash
bun scripts/tools/review-verdict.ts record <feature> rejected --finding "P0 ..."
bun scripts/tools/review-verdict.ts record <feature> pending-review
bun scripts/tools/review-verdict.ts record <feature> approved
bun scripts/tools/review-verdict.ts open
```

`review-gate.ts --check` runs in pre-commit and blocks while any feature is
`rejected`. A machine without the database (fresh checkout, CI) fails open: no
recorded verdict, nothing to enforce.

## Tests

- `test/nocowboy/harness-launcher.test.ts` — no `MemoryMax` in the scope argv,
  `ensureSlicePool` clears a hard cap, pool is 40% of RAM.
- `test/nocowboy/harness-oom-victim.test.ts` — the child is marked as the
  fallback victim, failures are reported not thrown.
- `test/nocowboy/harness-status-gate.test.ts` — share/watcher invariants.
