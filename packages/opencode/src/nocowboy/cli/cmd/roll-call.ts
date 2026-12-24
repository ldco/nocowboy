import type { Argv } from "yargs"
import { provide } from "../../instance"
import { Provider } from "../../../provider/provider"
import { ProviderTransform } from "../../../provider/transform"
import { cmd } from "../../../cli/cmd/cmd"
import { UI } from "../../../cli/ui"
import { AppRuntime } from "../../../effect/app-runtime"
import { RuntimeFlags } from "../../../effect/runtime-flags"
import { generateText } from "ai"
import { randomUUID } from "crypto"
import {
  buildRows,
  color,
  collectModels,
  compileFilter,
  emitEmpty,
  emitStart,
  formatMarkdown,
  formatTable,
  isTextModel,
  printSummary,
  printTable,
  runModels,
  type Result,
} from "./roll-call-support"

export { formatMarkdown, formatTable, isTextModel }

export const RollCallCommand = cmd({
  command: "roll-call <filter>",
  describe: "batch-test text models matching a filter for connectivity and latency",
  builder: (yargs: Argv) => {
    return yargs
      .positional("filter", {
        type: "string",
        describe: "regex to filter models by provider/modelID (required)",
        demandOption: true,
      })
      .option("prompt", {
        type: "string",
        default: "Hello",
        describe: "Prompt to send to each model",
      })
      .option("timeout", {
        type: "number",
        default: 25000,
        describe: "Timeout for each model call in milliseconds",
      })
      .option("parallel", {
        type: "number",
        default: 5,
        describe: "Number of parallel model calls",
      })
      .option("verbose", {
        type: "boolean",
        default: false,
        describe: "Show verbose output",
      })
      .option("quiet", {
        type: "boolean",
        default: false,
        describe: "Suppress progress and decoration",
      })
      .option("output", {
        type: "string",
        choices: ["table", "json", "md"],
        default: "table",
        describe: "Output format (table, json, or md)",
      })
  },
  handler: async (args) => {
    await handle({
      prompt: args.prompt,
      timeout: args.timeout,
      filter: args.filter,
      parallel: args.parallel,
      output: args.output === "json" || args.output === "md" ? args.output : "table",
      verbose: args.verbose,
      quiet: args.quiet,
    })
  },
})

function list() {
  return AppRuntime.runPromise(Provider.Service.use((svc) => svc.list()))
}

function lang(model: Provider.Model) {
  return AppRuntime.runPromise(Provider.Service.use((svc) => svc.getLanguage(model)))
}

export function outputLimit(model: Provider.Model, outputTokenMax?: number) {
  return ProviderTransform.maxOutputTokens(model, outputTokenMax)
}

export async function handle(args: ArgumentsCamelCase) {
  const load = args.list ?? list

  if (args.parallel < 1) {
    UI.error("--parallel must be at least 1")
    process.exitCode = 1
    return
  }

  if (args.timeout < 1) {
    UI.error("--timeout must be at least 1")
    process.exitCode = 1
    return
  }

  if (!args.filter.trim()) {
    UI.error("filter is required and cannot be empty")
    process.exitCode = 1
    return
  }

  const json = args.output === "json"
  const structured = json || args.output === "md"

  if (!args.quiet && !structured) {
    UI.println(
      `${color(UI.Style.TEXT_INFO)}Starting roll call for models with prompt: "${args.prompt}"${color(UI.Style.TEXT_NORMAL)}`,
    )
    UI.println(
      `${color(UI.Style.TEXT_INFO)}Timeout per model: ${args.timeout}ms, Parallel calls: ${args.parallel}${color(UI.Style.TEXT_NORMAL)}`,
    )
  }

  await provide({
    directory: process.cwd(),
    async fn() {
      const providers = await load()
      const regex = compileFilter(args.filter)
      if (!regex) return

      const models = collectModels(providers, regex)
      if (models.length === 0) {
        emitEmpty(args.quiet, args.output, structured)
        return
      }

      emitStart(models.length, args.quiet, structured)
      const results = await runModels(
        models,
        {
          prompt: args.prompt,
          timeout: args.timeout,
          parallel: args.parallel,
          verbose: args.verbose,
          quiet: args.quiet,
          structured,
        },
        call,
      )

      if (json) {
        console.log(JSON.stringify(results, null, 2))
        return
      }

      const rows = buildRows(results)
      if (args.output === "md") {
        console.log(formatMarkdown(rows))
        return
      }

      printTable(results, rows)
      if (args.quiet) return
      printSummary(results)
    },
  })
}

async function call(
  model: Provider.Model,
  prompt: string,
  timeout: number,
  start: number,
): Promise<Omit<Result, "model">> {
  try {
    const language = await lang(model)
    const sessionID = randomUUID()
    const options = ProviderTransform.options({ model, sessionID })
    const providerOptions = ProviderTransform.providerOptions(model, options)
    const maxOutputTokens = await AppRuntime.runPromise(
      RuntimeFlags.Service.useSync((flags) => outputLimit(model, flags.outputTokenMax)),
    )
    const temperature = ProviderTransform.temperature(model)
    const topP = ProviderTransform.topP(model)
    const topK = ProviderTransform.topK(model)
    const messages: Parameters<typeof generateText>[0]["messages"] = [{ role: "user", content: prompt }]
    const transformed = ProviderTransform.message(messages, model, options)
    const result = await generateText({
      model: language,
      messages: transformed,
      abortSignal: AbortSignal.timeout(timeout),
      maxOutputTokens,
      temperature,
      topP,
      topK,
      providerOptions,
    })

    return {
      access: true,
      snippet: result.text.replace(/\n/g, " "),
      latency: Date.now() - start,
      errorType: null,
      errorMessage: null,
    }
  } catch (cause) {
    const err = error(cause)
    return {
      access: false,
      snippet: "",
      latency: Date.now() - start,
      errorType: err.type,
      errorMessage: err.message,
    }
  }
}

function error(cause: unknown) {
  if (
    cause instanceof Error &&
    (cause.name === "AbortError" || cause.message.includes("abort") || cause.message.includes("timeout"))
  ) {
    return { type: "timeout", message: "The operation timed out." }
  }

  if (typeof cause === "object" && cause && "error" in cause) {
    const data = cause.error as { type?: unknown; message?: unknown }
    if (typeof data.type === "string" || typeof data.message === "string") {
      return {
        type: typeof data.type === "string" ? data.type : "api_error",
        message: typeof data.message === "string" ? data.message : cause instanceof Error ? cause.message : "API error",
      }
    }
  }

  if (cause instanceof Error) return { type: "unknown", message: cause.message }
  return { type: "unknown", message: "An unknown error occurred" }
}

type ArgumentsCamelCase = {
  prompt: string
  timeout: number
  filter: string
  parallel: number
  output: "table" | "json" | "md"
  verbose: boolean
  quiet: boolean
  list?: typeof list
}
