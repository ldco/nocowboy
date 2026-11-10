/**
 * Shell pack (bash/sh/zsh).
 *
 * Tree-sitter routes shell files, but structured definitions and call edges are
 * TS/JS-only, so the pack declares `parse: true` with `confidence: none`. The
 * detectors are deterministic text matchers; no shell is executed.
 *
 * `.shellcheckrc` is the one manifest that proves shell tooling in a project
 * whose scripts have no extension (a CI `run:` block still lives in YAML and is
 * audited by the devops domain).
 */

import { annotateRules, type LanguagePack } from "../types"
import { SHELL_RULES } from "./rules"

const NOTES = {
  "sh-rm-rf-unquoted-variable": {
    rationale:
      "An unquoted expansion is split on whitespace and globbed; an unset variable collapses the argument, so `rm -rf $DIR` can delete a different path than the author saw.",
    fix: 'Quote the expansion and require it to be set: `rm -rf "${DIR:?DIR is required}"`.',
  },
  "sh-curl-pipe-shell": {
    rationale:
      "Piping a download into a shell executes whatever the server returns at that moment; the reviewed bytes and the executed bytes are not the same artifact.",
    fix: "Download to a file, verify a pinned checksum or signature, then execute the verified file.",
  },
  "sh-chmod-777": {
    rationale:
      "777 grants write access to every local user; anything that can write the file can change what a privileged process later executes.",
    fix: "Grant the minimum mode the program needs, and prefer ownership over world-writable bits.",
  },
  "sh-eval-downloaded": {
    rationale:
      "eval parses a runtime string as shell code, so a compromised or spoofed response executes with the script's privileges.",
    fix: "Parse the response as data (key/value, JSON) and assign validated fields instead of evaluating it.",
  },
  "sh-publish-without-errexit": {
    rationale:
      "Without fail-fast the shell runs every later command after a failed check or build, so a publish step can ship the artifact the previous step rejected.",
    fix: "Start the script with `set -euo pipefail`, or guard each step explicitly and exit on failure.",
  },
} as const

export const shellPack: LanguagePack = {
  language: "shell",
  title: "Shell (bash, sh, zsh)",
  detection: {
    extensions: ["bash", "sh", "zsh"],
    manifests: [".shellcheckrc"],
  },
  parser: { parse: true, definitions: false, calls: false, confidence: "none" },
  security: [
    {
      rule: "sh-rm-rf-unquoted-variable",
      threat: "unquoted expansion deletes an unintended path",
      control: "quote the variable and require it to be set",
    },
    {
      rule: "sh-curl-pipe-shell",
      threat: "remote code execution from an unverified download",
      control: "download, verify a pinned checksum, then execute",
    },
    {
      rule: "sh-chmod-777",
      threat: "a world-writable file is later executed with elevated privileges",
      control: "grant the minimum mode",
    },
    {
      rule: "sh-eval-downloaded",
      threat: "a runtime response is executed as shell code",
      control: "parse the response as data and assign validated fields",
    },
  ],
  rules: annotateRules(SHELL_RULES, NOTES),
  idioms: [
    "unquoted expansions in destructive commands",
    "download-and-execute installers",
    "world-writable permissions on shipped files",
    "eval of command substitution",
    "release scripts without fail-fast",
    "`cd` without a guard in a multi-step script",
    "`[` tests without quoting the variable",
  ],
  testConventions: [
    "`set -euo pipefail` at the top of every executable script",
    "ShellCheck runs as part of the gate",
    "a bad/good source pair per detector is required",
    "destructive commands quote every expansion",
    "downloads are checksum-verified before execution",
  ],
  source: "POSIX Shell Command Language; Bash Reference Manual; ShellCheck rule set (SC2086, SC2091, SC2164)",
  version: "1.0.0",
}
