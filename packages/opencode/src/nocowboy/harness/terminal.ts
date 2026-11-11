/**
 * Which terminal launched this harness (ADR-014 / terminal-oom-protection).
 *
 * A harness can be started from WezTerm, Yakuake, GNOME Terminal, Konsole,
 * Kitty, Alacritty, foot, xterm — and several of them can be open at once on
 * one machine. Hard-coding `wezterm-gui` protected exactly one product.
 *
 * So the harness discovers its own terminal by walking up the process tree
 * until it leaves the harness slice, then registers it under the user's runtime
 * directory. The root OOM guard applies `oom_score_adj=-1000` and the memory
 * ceiling to every registered terminal, and cleans up entries whose process is
 * gone. Registration is a file, so it works no matter which terminal, shell or
 * session manager started us.
 */
import fs from "node:fs"
import path from "node:path"

/** Emulators we can recognise by process name; the registration is authoritative. */
export const KNOWN_TERMINALS = new Set([
  "wezterm-gui",
  "wezterm",
  "yakuake",
  "konsole",
  "gnome-terminal-server",
  "gnome-terminal",
  "kitty",
  "alacritty",
  "foot",
  "footclient",
  "xterm",
  "urxvt",
  "rxvt",
  "st",
  "terminator",
  "tilix",
  "xfce4-terminal",
  "lxterminal",
  "terminology",
  "hyper",
  "tabby",
  "ghostty",
  "warp-terminal",
  "ptyxis",
  "kgx",
])

export interface ProcInfo {
  pid: number
  ppid: number
  comm: string
  cmdline: string
  cgroup: string
}

export interface TerminalRef {
  pid: number
  cgroup: string
  name: string
}

/** Read one process; `undefined` when it is gone or unreadable. */
export function readProc(pid: number): ProcInfo | undefined {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8")
    // comm can contain spaces and parentheses; ppid is field 4 after the last ')'.
    const close = stat.lastIndexOf(")")
    const rest = stat.slice(close + 2).split(" ")
    const ppid = Number(rest[1])
    const comm = stat.slice(stat.indexOf("(") + 1, close)
    const cmdline = fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").replace(/\u0000/g, " ").trim()
    const cgroupRaw = fs.readFileSync(`/proc/${pid}/cgroup`, "utf8")
    const cgroup = cgroupRaw
      .split("\n")
      .filter((line) => line.startsWith("0:"))
      .map((line) => line.slice(3).trim())
      .find((value) => value.length > 0)
    return { pid, ppid: Number.isFinite(ppid) ? ppid : 0, comm, cmdline, cgroup: cgroup ?? "" }
  } catch {
    return undefined
  }
}

/**
 * Walk from this process to its terminal.
 *
 * The first ancestor outside `harness.slice` is the shell that ran `harness`;
 * its emitter is the terminal. If a known emulator is in the chain, that is the
 * answer (and the process to lower). Otherwise the first ancestor outside the
 * slice is returned: its cgroup is the terminal's cgroup, which is enough for
 * the memory ceiling, and it is still a valid registration target.
 */
export function findTerminal(input: {
  selfPid: number
  read: (pid: number) => ProcInfo | undefined
  known?: Set<string>
  sliceMarker?: string
}): TerminalRef | undefined {
  const known = input.known ?? KNOWN_TERMINALS
  const marker = input.sliceMarker ?? "/harness.slice/"
  let pid = input.selfPid
  let fallback: TerminalRef | undefined
  const seen = new Set<number>()

  for (let depth = 0; depth < 32 && pid > 1; depth++) {
    if (seen.has(pid)) break
    seen.add(pid)
    const proc = input.read(pid)
    if (!proc) break

    const insideSlice = proc.cgroup.includes(marker)
    if (!insideSlice) {
      const name = known.has(proc.comm) ? proc.comm : undefined
      if (name) return { pid: proc.pid, cgroup: proc.cgroup, name }
      // A known emulator can sit above a shell (ptyxis -> sh -> harness), so
      // keep walking the whole chain; the fallback only wins if none is found.
      fallback ??= { pid: proc.pid, cgroup: proc.cgroup, name: proc.comm }
    }
    pid = proc.ppid
  }
  return fallback
}

/** Directory shared with the root guard: under XDG_RUNTIME_DIR, not HOME. */
export function registrationDir(env: NodeJS.ProcessEnv = process.env): string {
  const runtime = env.XDG_RUNTIME_DIR ?? `/run/user/${process.getuid?.() ?? 1000}`
  return path.join(runtime, "nocowboy", "terminals")
}

/** Register this harness's terminal for the root guard. Best effort. */
export function registerTerminal(
  terminal: TerminalRef,
  env: NodeJS.ProcessEnv = process.env,
  write: (file: string, value: string) => void = (file, value) => {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, value)
  },
): boolean {
  try {
    const file = path.join(registrationDir(env), `${terminal.pid}.json`)
    write(file, JSON.stringify({ ...terminal, harnessPid: process.pid, at: Date.now() }))
    return true
  } catch {
    return false
  }
}

/** Register the terminal that launched this process, if one can be found. */
export function registerOwnTerminal(env: NodeJS.ProcessEnv = process.env): TerminalRef | undefined {
  const terminal = findTerminal({ selfPid: process.pid, read: readProc })
  if (!terminal) return undefined
  registerTerminal(terminal, env)
  return terminal
}
