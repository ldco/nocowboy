import { UI } from "../../../cli/ui"
import type { Provider } from "../../../provider/provider"

const HEADERS = ["Model", "Access", "Snippet", "Latency"]
const PADDING = 9

const tty = process.stderr.isTTY ?? false

export function color(style: string): string {
  return tty ? style : ""
}

function sanitize(text: string): string {
  return text.replace(/\x1b\[[0-9;]*m/g, "").replace(/[\x00-\x1f\x7f]/g, "")
}

function truncate(text: string, max: number): string {
  if (max < 4) return text.substring(0, max)
  return text.length > max ? text.substring(0, max - 3) + "..." : text
}

export function formatTable(rows: string[][], width: number): { header: string; separator: string; rows: string[] } {
  const clean = rows.map((row) => row.map((cell) => sanitize(cell ?? "")))
  const widths = HEADERS.map((h, i) => Math.max(h.length, ...clean.map((row) => row[i].length)))
  const total = widths.reduce((sum, item) => sum + item, 0) + PADDING
  const min = HEADERS[2].length + 3

  if (total > width && widths[2] > min) {
    const overflow = total - width
    widths[2] = Math.max(min, widths[2] - overflow)
  }

  const header = HEADERS.map((h, i) => h.padEnd(widths[i])).join(" | ")
  const separator = "-".repeat(header.length)
  const body = clean.map((row) => {
    const current = [row[0], row[1], row[2] ? truncate(row[2], widths[2]) : row[2], row[3]]
    return current.map((cell, i) => cell.padEnd(widths[i])).join(" | ")
  })

  return { header, separator, rows: body }
}

export function formatMarkdown(rows: string[][]): string {
  const escaped = rows.map((row) => row.map((cell) => sanitize(cell ?? "").replace(/\|/g, "\\|")))
  const widths = HEADERS.map((h, i) => Math.max(h.length, ...escaped.map((row) => row[i].length)))
  const pad = (text: string, i: number) => text.padEnd(widths[i])
  const header = "| " + HEADERS.map((h, i) => pad(h, i)).join(" | ") + " |"
  const separator = "| " + widths.map((w) => "-".repeat(w)).join(" | ") + " |"
  const body = escaped.map((row) => "| " + row.map((cell, i) => pad(cell, i)).join(" | ") + " |")

  return [header, separator, ...body].join("\n")
}

export function isTextModel(model: Provider.Model): boolean {
  return model.capabilities.input.text && model.capabilities.output.text
}

export interface Result {
  model: string
  access: boolean
  snippet: string
  latency: number | null
  errorType: string | null
  errorMessage: string | null
}

export function compileFilter(filter: string): RegExp | undefined {
  try {
    return new RegExp(filter, "i")
  } catch {
    UI.error(`Invalid filter regex: ${filter}`)
    process.exitCode = 1
    return undefined
  }
}

export function collectModels(
  providers: Record<string, { models: Record<string, Provider.Model> }>,
  regex: RegExp,
): Array<{ providerID: string; modelID: string; model: Provider.Model }> {
  return Object.entries(providers).flatMap(([providerID, provider]) =>
    Object.entries(provider.models)
      .filter(([modelID, model]) => regex.test(`${providerID}/${modelID}`) && isTextModel(model))
      .map(([modelID, model]) => ({ providerID, modelID, model })),
  )
}

export function emitEmpty(quiet: boolean, output: "table" | "json" | "md", structured: boolean): void {
  if (!quiet && !structured) {
    UI.println(`${color(UI.Style.TEXT_WARNING)}No models to test after filtering.${color(UI.Style.TEXT_NORMAL)}`)
  }
  if (output === "json") console.log(JSON.stringify([], null, 2))
  if (output === "md") console.log(formatMarkdown([]))
  if (structured) return
  process.exitCode = 1
}

export function emitStart(count: number, quiet: boolean, structured: boolean): void {
  if (!quiet && !structured) {
    UI.println(`${color(UI.Style.TEXT_INFO)}Prompting ${count} models...${color(UI.Style.TEXT_NORMAL)}`)
  }
}

export async function runModels(
  models: Array<{ providerID: string; modelID: string; model: Provider.Model }>,
  options: { prompt: string; timeout: number; parallel: number; verbose: boolean; quiet: boolean; structured: boolean },
  call: (model: Provider.Model, prompt: string, timeout: number, start: number) => Promise<Omit<Result, "model">>,
): Promise<Result[]> {
  const results: Result[] = []
  const queue = [...models]
  const active: Promise<void>[] = []

  const run = async (item: (typeof models)[0]) => {
    const name = `${item.providerID}/${item.modelID}`
    const start = Date.now()
    const result = await call(item.model, options.prompt, options.timeout, start)

    results.push({ model: name, ...result })

    if (!options.verbose || options.quiet || options.structured) return
    if (result.access) {
      UI.println(`${color(UI.Style.TEXT_SUCCESS)}✔${color(UI.Style.TEXT_NORMAL)} ${name} - ${result.latency}ms`)
      return
    }
    UI.println(
      `${color(UI.Style.TEXT_DANGER)}✘${color(UI.Style.TEXT_NORMAL)} ${name} - ${result.errorType}: ${result.errorMessage}`,
    )
  }

  while (queue.length > 0 || active.length > 0) {
    while (queue.length > 0 && active.length < options.parallel) {
      const item = queue.shift()
      if (!item) continue
      const promise = run(item).finally(() => {
        const index = active.indexOf(promise)
        if (index > -1) active.splice(index, 1)
      })
      active.push(promise)
    }
    if (active.length > 0) await Promise.race(active)
  }

  return results
}

export function buildRows(results: Result[]): string[][] {
  return results.map((result) => [
    result.model,
    result.access ? "YES" : "NO",
    result.access ? result.snippet : result.errorMessage ? `(${result.errorMessage})` : "",
    result.latency !== null ? `${result.latency}ms` : "N/A",
  ])
}

export function printTable(results: Result[], rows: string[][]): void {
  const width = parseInt(process.env.COLUMNS || "", 10) || process.stdout.columns || 80
  const table = formatTable(rows, width)

  UI.println(table.header)
  UI.println(table.separator)
  table.rows.forEach((line, index) => {
    const style = results[index].access ? UI.Style.TEXT_SUCCESS : UI.Style.TEXT_DANGER
    UI.println(color(style) + line + color(UI.Style.TEXT_NORMAL))
  })
}

export function printSummary(results: Result[]): void {
  const successful = results.filter((result) => result.access).length
  const failed = results.length - successful
  UI.println("")
  UI.println(
    `${color(UI.Style.TEXT_SUCCESS)}${successful} accessible${color(UI.Style.TEXT_NORMAL)}, ${color(UI.Style.TEXT_DANGER)}${failed} failed${color(UI.Style.TEXT_NORMAL)}`,
  )
}
