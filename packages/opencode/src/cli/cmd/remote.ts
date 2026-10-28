import { cmd } from "./cmd"
import { bootstrap } from "../bootstrap"
import { Gateway } from "@/nocowboy-sessions/gateway"
import { Sessions } from "@/nocowboy-sessions/sessions"
import { context } from "@/project/instance-context"
import { InstanceRuntime } from "@/project/instance-runtime"

export const RemoteCommand = cmd({
  command: "remote",
  describe: "enable remote connection for real-time session relay",
  builder: (yargs) =>
    yargs.option("status", {
      describe: "show the configured relay gateway, connection state and last error, then exit",
      type: "boolean",
    }),
  handler: async (args) => {
    await bootstrap(process.cwd(), async () => {
      if (args.status) {
        console.log(Gateway.formatStatus(await Sessions.remoteStatusReport()))
        return
      }

      try {
        await Sessions.enableRemote()
      } catch (error) {
        console.error(error instanceof Error ? error.message : String(error))
        process.exitCode = 1
        return
      }
      console.log("Remote connection enabled.")

      const abort = new AbortController()
      const shutdown = async () => {
        try {
          Sessions.disableRemote()
          await InstanceRuntime.disposeInstance(context.use())
        } finally {
          abort.abort()
        }
      }
      process.on("SIGTERM", shutdown)
      process.on("SIGINT", shutdown)
      process.on("SIGHUP", shutdown)
      await new Promise((resolve) => abort.signal.addEventListener("abort", resolve))
    })
  },
})
