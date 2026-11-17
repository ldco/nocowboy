import * as Log from "@nocowboy/core/util/log"
import type { Opts, Proc } from "./pty"
import { preparePtyLib } from "./native-lib"

export type { Disp, Exit, Opts, Proc } from "./pty"

const log = Log.create({ service: "pty" })

// `bun-pty` resolves its native library and calls `dlopen` while its module body
// runs, so the environment must be ready before that module is evaluated: a
// compiled binary otherwise hands `dlopen` a virtual /$bunfs/... path and fails
// with ERR_DLOPEN_FAILED. See ./native-lib.ts.
await preparePtyLib().catch((error: unknown) => {
  log.error("could not materialise the bun-pty native library", { error })
})

const { spawn: create } = await import("bun-pty")

export function spawn(file: string, args: string[], opts: Opts): Proc {
  const pty = create(file, args, opts)
  return {
    pid: pty.pid,
    onData(listener) {
      return pty.onData(listener)
    },
    onExit(listener) {
      return pty.onExit(listener)
    },
    write(data) {
      pty.write(data)
    },
    resize(cols, rows) {
      pty.resize(cols, rows)
    },
    kill(signal) {
      pty.kill(signal)
    },
  }
}
