/**
 * Universal terminal discovery (terminal-oom-protection).
 *
 * A harness can start from any emulator, and several can be open at once. The
 * walk must therefore be generic: it leaves the harness slice and finds the
 * emulator in the ancestor chain, whatever its name.
 */
import { describe, expect, test } from "bun:test"
import { KNOWN_TERMINALS, findTerminal, type ProcInfo } from "@/nocowboy/harness/terminal"

const SLICE = "/user.slice/user-1000.slice/user@1000.service/harness.slice/run-x.scope"
const APP = "/user.slice/user-1000.slice/user@1000.service/app.slice/app-org.wezfurlong.wezterm@a.service"

function proc(pid: number, ppid: number, comm: string, cgroup = APP): ProcInfo {
  return { pid, ppid, comm, cmdline: comm, cgroup }
}

function reader(procs: ProcInfo[]) {
  const map = new Map(procs.map((item) => [item.pid, item]))
  return (pid: number) => map.get(pid)
}

describe("findTerminal", () => {
  test("finds the emulator above the shell, even though the shell is closer", () => {
    const read = reader([
      proc(100, 200, "bun", SLICE),
      proc(200, 300, "zsh"),
      proc(300, 400, "wezterm-gui"),
      proc(400, 1, "systemd"),
    ])
    expect(findTerminal({ selfPid: 100, read })).toEqual({ pid: 300, cgroup: APP, name: "wezterm-gui" })
  })

  test("works for any registered emulator, not only wezterm", () => {
    for (const name of ["yakuake", "gnome-terminal-server", "konsole", "kitty", "foot", "ptyxis"]) {
      const read = reader([proc(10, 20, "bun", SLICE), proc(20, 30, "sh"), proc(30, 40, name), proc(40, 0, "systemd")])
      expect(findTerminal({ selfPid: 10, read })?.name).toBe(name)
    }
  })

  test("two sessions on one machine resolve independently", () => {
    const read = reader([
      proc(10, 20, "bun", SLICE),
      proc(20, 30, "zsh"),
      proc(30, 1, "wezterm-gui"),
      proc(11, 21, "bun", SLICE),
      proc(21, 31, "zsh"),
      proc(31, 1, "kitty"),
    ])
    expect(findTerminal({ selfPid: 10, read })?.name).toBe("wezterm-gui")
    expect(findTerminal({ selfPid: 11, read })?.name).toBe("kitty")
  })

  test("falls back to the first ancestor outside the slice when the name is unknown", () => {
    const custom = "/user.slice/user-1000.slice/user@1000.service/app.slice/app-custom-terminal.scope"
    const read = reader([proc(100, 200, "bun", SLICE), proc(200, 300, "myshell", custom), proc(300, 1, "unknown-emu", custom)])
    const found = findTerminal({ selfPid: 100, read })
    expect(found?.pid).toBe(200)
    expect(found?.name).toBe("myshell")
    expect(found?.cgroup).toBe(custom)
  })

  test("stops on a cycle instead of looping forever", () => {
    const read = reader([proc(1, 2, "bun", SLICE), proc(2, 1, "zsh")])
    expect(() => findTerminal({ selfPid: 1, read })).not.toThrow()
  })

  test("a dead process chain yields nothing", () => {
    expect(findTerminal({ selfPid: 100, read: () => undefined })).toBeUndefined()
  })

  test("the known list covers the common desktop emulators", () => {
    for (const name of ["wezterm-gui", "yakuake", "konsole", "gnome-terminal-server", "kitty", "alacritty", "foot", "xterm"]) {
      expect(KNOWN_TERMINALS.has(name)).toBe(true)
    }
  })
})
