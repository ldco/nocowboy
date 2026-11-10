/**
 * Shell detectors (bash/sh/zsh).
 *
 * The pack is deliberately small. A release script is read literally by the
 * shell, so only defects visible in the text are claimed as confirmed:
 * unquoted variables under `rm -rf`, download-and-execute pipelines, world
 * writable permissions, `eval` of a downloaded string, and a publish/deploy
 * script with no fail-fast. Quoted arguments and echoed examples are not
 * defects, so every matcher masks quotes and comments before deciding.
 *
 * No shell is spawned and nothing is expanded: the evidence is the line the
 * shell would read.
 */

import { lineAt, snippetAt } from "../matcher"
import type { LanguageRuleSpec, RuleMatch } from "../types"

const SCOPE = "**/*.{bash,sh,zsh}"
const SOURCE = "POSIX Shell Command Language; Bash Reference Manual; ShellCheck rule set (SC2086, SC2091, SC2164)"

interface ShellLine {
  /** Absolute offset of the line start. */
  index: number
  /** Original line, for evidence. */
  text: string
  /** Quoted strings blanked and the comment removed; same length as `text`. */
  code: string
}

/**
 * Blank single- and double-quoted content (keeping the line length) so a
 * matcher can ask "is this executable code?" while evidence still shows the
 * real line. `#` inside a quoted string is content, not a comment.
 */
function maskQuoted(line: string): string {
  const chars = line.split("")
  let quote: "'" | '"' | undefined
  for (let index = 0; index < chars.length; index += 1) {
    const char = chars[index]
    if (quote) {
      chars[index] = " "
      if (quote === '"' && char === "\\") {
        if (index + 1 < chars.length) chars[index + 1] = " "
        index += 1
        continue
      }
      if (char === quote) quote = undefined
      continue
    }
    if (char === "'" || char === '"') {
      quote = char
      chars[index] = " "
    }
  }
  return chars.join("")
}

/** Quote-masked line with the comment removed. */
function shellLines(source: string): ShellLine[] {
  const lines: ShellLine[] = []
  let offset = 0
  for (const text of source.split("\n")) {
    const masked = maskQuoted(text)
    let end = masked.length
    for (let index = 0; index < masked.length; index += 1) {
      if (masked[index] !== "#") continue
      if (index === 0 || /\s/.test(masked[index - 1])) {
        end = index
        break
      }
    }
    lines.push({ index: offset, text: text.slice(0, end), code: masked.slice(0, end) })
    offset += text.length + 1
  }
  return lines
}

/**
 * Variable expansions in a quote-masked command line. `$VAR` and `${VAR}`
 * qualify; `${VAR:-x}` and `${VAR:?msg}` are guarded forms and are not
 * reported. Positional and special parameters (`$1`, `$@`, `$?`) are skipped
 * by the name pattern.
 */
function unquotedVariables(text: string): string[] {
  const out: string[] = []
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] !== "$") continue
    const match = /^\$(?:\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*))/.exec(text.slice(index))
    if (!match) continue
    out.push(match[0])
    index += match[0].length - 1
  }
  return out
}

function matchesOf(lines: readonly ShellLine[]): RuleMatch[] {
  const offsets = lines.map((entry) => entry.index)
  return lines.map((entry) => ({
    line: lineAt(offsets, entry.index),
    evidence: snippetAt(entry.text, 0),
  }))
}

/** `rm` with recursive+force flags whose target expands an unquoted variable. */
const rmForcedRecursive = (source: string): RuleMatch[] => {
  const lines = shellLines(source)
  const offsets = lines.map((entry) => entry.index)
  const matches: RuleMatch[] = []
  for (const line of lines) {
    const tokens = line.code.trim().split(/\s+/)
    const rmAt = tokens.findIndex((token) => token === "rm" || token.endsWith("/rm"))
    if (rmAt === -1) continue
    let cursor = rmAt + 1
    const flags: string[] = []
    while (cursor < tokens.length && tokens[cursor].startsWith("-")) {
      flags.push(tokens[cursor])
      cursor += 1
    }
    const letters = flags.join("").replace(/[^A-Za-z]/g, "")
    const recursive = /[rR]/.test(letters) || flags.includes("--recursive")
    const force = /f/.test(letters) || flags.includes("--force")
    if (!recursive || !force) continue
    const variables = unquotedVariables(tokens.slice(cursor).join(" "))
    if (variables.length === 0) continue
    matches.push({
      line: lineAt(offsets, line.index),
      evidence: `${snippetAt(line.text, 0)} (${variables.join(", ")} expands unquoted)`,
    })
  }
  return matches
}

/** `curl`/`wget` piped straight into a shell interpreter. */
const CURL_PIPE_SHELL = /\b(?:curl|wget)\b[^|;]*\|\s*(?:sudo\s+)?(?:\/usr\/bin\/env\s+)?(?:ba|z|k)?sh\b/

const downloadAndExecute = (source: string): RuleMatch[] =>
  matchesOf(shellLines(source).filter((line) => CURL_PIPE_SHELL.test(line.code)))

/** `chmod 777` / `chmod -R 0777`, world-writable. */
const CHMOD_WORLD_WRITABLE = /\bchmod\b(?:\s+-[A-Za-z]+)*\s+0?777\b/

const worldWritable = (source: string): RuleMatch[] =>
  matchesOf(shellLines(source).filter((line) => CHMOD_WORLD_WRITABLE.test(line.code)))

/** `eval` of a value substituted from curl/wget, in the same line. */
const DOWNLOADED_SUBSTITUTION = /\$\(\s*(?:curl|wget)\b|`\s*(?:curl|wget)\b/

const evalDownloaded = (source: string): RuleMatch[] => {
  const lines = shellLines(source)
  const offsets = lines.map((entry) => entry.index)
  const matches: RuleMatch[] = []
  for (const line of lines) {
    const evalAt = line.code.search(/\beval\b/)
    if (evalAt === -1) continue
    if (!DOWNLOADED_SUBSTITUTION.test(line.text.slice(evalAt))) continue
    matches.push({ line: lineAt(offsets, line.index), evidence: snippetAt(line.text, 0) })
  }
  return matches
}

const PUBLISH_COMMAND =
  /\b(?:npm|pnpm|bun|yarn)\s+publish\b|\bdocker\s+push\b|\bkubectl\s+apply\b|\bterraform\s+apply\b|\bgh\s+release\b|\bcargo\s+publish\b/

const FAIL_FAST = /(?:^|\n)\s*set\s+-[A-Za-z]*e[A-Za-z]*\b|(?:^|\n)\s*set\s+-o\s+errexit\b|\btrap\b[^\n]*\bERR\b/

/** A script that publishes/deploys with no fail-fast directive. */
const publishWithoutErrexit = (source: string): RuleMatch[] => {
  const lines = shellLines(source)
  if (FAIL_FAST.test(lines.map((entry) => entry.code).join("\n"))) return []
  const offsets = lines.map((entry) => entry.index)
  for (const line of lines) {
    if (!PUBLISH_COMMAND.test(line.code)) continue
    return [
      {
        line: lineAt(offsets, line.index),
        evidence: `${snippetAt(line.text, 0)} (no set -e / -o errexit / trap ERR in this script)`,
      },
    ]
  }
  return []
}

export const SHELL_RULES: readonly LanguageRuleSpec[] = [
  {
    id: "sh-rm-rf-unquoted-variable",
    version: "1.0.0",
    severity: "error",
    detector: "deterministic",
    scope: SCOPE,
    message: "rm -rf deletes an unquoted variable path, which word-splitting or an unset value can redirect",
    security: true,
    match: rmForcedRecursive,
    examples: {
      bad: '#!/usr/bin/env bash\nTARGET="$1"\nrm -rf $TARGET\n',
      good: '#!/usr/bin/env bash\nset -euo pipefail\nTARGET="$1"\nrm -rf "$TARGET"\n',
    },
    source: SOURCE,
  },
  {
    id: "sh-curl-pipe-shell",
    version: "1.0.0",
    severity: "critical",
    detector: "deterministic",
    scope: SCOPE,
    message: "a download is piped straight into a shell, executing unverified remote code",
    security: true,
    match: downloadAndExecute,
    examples: {
      bad: 'curl -fsSL "$URL" | bash\n',
      good: 'curl -fsSL "$URL" -o install.sh\nsha256sum -c install.sh.sha256\nbash install.sh\n',
    },
    source: SOURCE,
  },
  {
    id: "sh-chmod-777",
    version: "1.0.0",
    severity: "warning",
    detector: "deterministic",
    scope: SCOPE,
    message: "chmod 777 makes the target world-writable",
    security: true,
    match: worldWritable,
    examples: {
      bad: "chmod -R 777 ./data\n",
      good: "chmod -R u+rwX,go+rX ./data\n",
    },
    source: SOURCE,
  },
  {
    id: "sh-eval-downloaded",
    version: "1.0.0",
    severity: "error",
    detector: "deterministic",
    scope: SCOPE,
    message: "eval executes a value downloaded at runtime, so the remote response becomes code",
    security: true,
    match: evalDownloaded,
    examples: {
      bad: 'eval "$(curl -fsSL $URL)"\n',
      good: 'APP_ENV="production"\nprintf \'%s\\n\' "$APP_ENV"\n',
    },
    source: SOURCE,
  },
  {
    id: "sh-publish-without-errexit",
    version: "1.0.0",
    severity: "warning",
    detector: "deterministic",
    scope: SCOPE,
    message: "a script that publishes or deploys has no fail-fast, so a failed step does not stop the release",
    security: false,
    match: publishWithoutErrexit,
    examples: {
      bad: "#!/usr/bin/env bash\nbun run typecheck\nbun run build\nbun publish\n",
      good: "#!/usr/bin/env bash\nset -euo pipefail\nbun run typecheck\nbun run build\nbun publish\n",
    },
    source: "Bash Reference Manual: set -e; GitHub Actions shell guidance",
  },
]
