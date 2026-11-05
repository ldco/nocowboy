import open from "open"
import { cmd } from "@/cli/cmd/cmd"
import { withNetworkOptions, resolveNetworkOptions } from "@/cli/network"
import { AppRuntime } from "@/effect/app-runtime"
import { Server } from "@/server/server"
import { ServerAuth } from "@/server/auth"

async function launch(url: string) {
  const child = await open(url)
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, 500)
    child.once("error", (err) => {
      clearTimeout(timer)
      reject(err)
    })
    child.once("exit", (code) => {
      if (code === null || code === 0) {
        clearTimeout(timer)
        resolve()
        return
      }
      clearTimeout(timer)
      reject(new Error(`Browser open failed with exit code ${code}`))
    })
  })
}

export const NocowboyConsoleCommand = cmd({
  command: "console",
  describe: "open the local NoCowboy Console",
  builder: (yargs) => withNetworkOptions(yargs),
  handler: async (args) => {
    const opts = await AppRuntime.runPromise(resolveNetworkOptions(args))
    // No shared daemon: the console runs its own embedded server in this
    // process. It lives exactly as long as this command does (Ctrl+C stops it),
    // so there is no server without a client.
    const server = await Server.listen(opts)
    const url = new URL("/console", server.url.toString())
    const password = ServerAuth.resolvePassword()
    if (password) {
      url.username = process.env["NOCOWBOY_SERVER_USERNAME"] ?? "nocowboy"
      url.password = password
    }
    await launch(url.toString()).catch((err) => {
      console.warn(`Could not open browser automatically: ${err instanceof Error ? err.message : String(err)}`)
    })
    console.log(`NoCowboy Console: ${url.toString()}`)
    console.log("Press Ctrl+C to stop.")
    await new Promise<void>((resolve) => {
      process.once("SIGINT", resolve)
      process.once("SIGTERM", resolve)
    })
    await server.stop(true)
  },
})
