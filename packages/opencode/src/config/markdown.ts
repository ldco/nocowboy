import { NamedError } from "@nocowboy/core/util/error"
import { Schema } from "effect"
import { Filesystem } from "@/util/filesystem"
import { NoCowboyMarkdown } from "../nocowboy/config/markdown"
import { Frontmatter } from "@/util/frontmatter"

export const FILE_REGEX = /(?<![\w`])@(\.?[^\s`,.]*(?:\.[^\s`,.]+)*)/g
export const SHELL_REGEX = /!`([^`]+)`/g

export function files(template: string) {
  return Array.from(template.matchAll(FILE_REGEX))
}

export function shell(template: string) {
  return Array.from(template.matchAll(SHELL_REGEX))
}

// other coding agents like claude code allow invalid yaml in their
// frontmatter, we need to fallback to a more permissive parser for those cases
export function fallbackSanitization(content: string): string {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---/)
  if (!match) return content

  const frontmatter = match[1]
  const lines = frontmatter.split(/\r?\n/)
  const result: string[] = []

  for (const line of lines) {
    // skip comments and empty lines
    if (line.trim().startsWith("#") || line.trim() === "") {
      result.push(line)
      continue
    }

    // skip lines that are continuations (indented)
    if (line.match(/^\s+/)) {
      result.push(line)
      continue
    }

    // match key: value pattern
    const kvMatch = line.match(/^([a-zA-Z_][a-zA-Z0-9_]*)\s*:\s*(.*)$/)
    if (!kvMatch) {
      result.push(line)
      continue
    }

    const key = kvMatch[1]
    const value = kvMatch[2].trim()

    // skip if value is empty, already quoted, or uses block scalar
    if (value === "" || value === ">" || value === "|" || value.startsWith('"') || value.startsWith("'")) {
      result.push(line)
      continue
    }

    if (value.includes(":")) {
      result.push(`${key}: "${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`)
      continue
    }

    result.push(line)
  }

  const processed = result.join("\n")
  return content.replace(frontmatter, () => processed)
}

// nocowboy_change start - ported from upstream KiloCode 032f3bb (v7.4.7): accept source trust and
// confine untrusted markdown source reads to a project scope.
export async function parse(filePath: string, options: NoCowboyMarkdown.Options) {
  const template = options.trusted
    ? await Filesystem.readText(filePath)
    : await NoCowboyMarkdown.read(filePath, options)
  // nocowboy_change end

  try {
    const md = Frontmatter.parse(template)
    md.content = await NoCowboyMarkdown.substitute(md.content, filePath, options)
    return md
  } catch {
    try {
      const md = Frontmatter.parse(fallbackSanitization(template))
      md.content = await NoCowboyMarkdown.substitute(md.content, filePath, options)
      return md
    } catch (err) {
      throw new FrontmatterError(
        {
          path: filePath,
          message: `${filePath}: Failed to parse YAML frontmatter: ${err instanceof Error ? err.message : String(err)}`,
        },
        { cause: err },
      )
    }
  }
}

export const FrontmatterError = NamedError.create("ConfigFrontmatterError", {
  path: Schema.String,
  message: Schema.String,
})

export const ConfigMarkdown = {
  FILE_REGEX,
  SHELL_REGEX,
  files,
  shell,
  fallbackSanitization,
  parse,
  FrontmatterError,
}
