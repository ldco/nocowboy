// `nocowboy backlog` — the human input surface for the roadmap.
//
// Creation is a scaffolder only: it writes one ticket into
// `docs/backlog/<release>/` and prints where it landed. Import into
// `docs/roadmap.json` stays the job of `nocowboy roadmap import`, which records
// the feature's `source` and moves the file to `working/`.

import { EOL } from "os"
import { createBacklogTicket } from "@/nocowboy/roadmap/backlog-new"
import { cmd } from "./cmd"

export const BacklogCommand = cmd({
  command: "backlog",
  describe: "manage the human backlog (docs/backlog/)",
  builder: (yargs: any) =>
    yargs
      // The positional is called `version`; without this yargs' global
      // --version boolean shadows it and argv.version becomes `true`.
      .version(false)
      .command({
        command: "new <version> <title>",
        describe: "create docs/backlog/<version>/<slug>.md from the ticket template",
        handler: (args: any) => {
          const result = createBacklogTicket({
            root: process.cwd(),
            version: String(args.version ?? ""),
            title: String(args.title ?? ""),
          })
          if (!result.ok) {
            process.stderr.write(`❌ ${result.error}${EOL}`)
            process.exit(1)
          }
          process.stdout.write(`✅ Created ${result.path}${EOL}`)
          process.exit(0)
        },
      })
      .demandCommand(),
  async handler() {},
})
