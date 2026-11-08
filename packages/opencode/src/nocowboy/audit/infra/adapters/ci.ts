/**
 * CI/CD adapter: GitHub Actions, GitLab CI, Jenkins, Drone and Woodpecker.
 *
 * The checks are the CI defects a config read can prove: an action or image
 * that is not pinned, a workflow with default write permissions, a
 * `pull_request_target` workflow that checks out the untrusted head, user input
 * interpolated into a shell command, a secret written as a literal, and a job
 * with no timeout. Every tool shares the plaintext-secret and image checks; the
 * workflow-specific checks run only for GitHub Actions.
 */

import type { AuditFinding } from "../../finding"
import { INFRA_RULE_IDS } from "../rules"
import { allLineMatches, infraFinding, maskHashComments } from "../checks"
import type { InfraAdapter, InfraFile } from "../types"
import { isCiFile, isGithubWorkflowPath } from "../detect"

const FULL_SHA = /^[0-9a-f]{40}$/i
const SECRET_KEY = /(?:PASSWORD|SECRET|TOKEN|API_KEY|ACCESS_KEY|PRIVATE_KEY|CREDENTIAL)/i
const SECRET_LINE = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*[:=]\s*["']?([^"'\s$#]{8,})["']?\s*$/gm
const USER_INPUT =
  /\$\{\{\s*(?:github\.head_ref\b|github\.event\.(?:inputs|client_payload)\.[A-Za-z0-9_.-]+|github\.event\.[A-Za-z0-9_]+\.[A-Za-z0-9_.-]*(?:title|body|message|head_ref|ref|label|name|email|branch))/
const IMAGE_VALUE = /^\s*image\s*:\s*["']?([^\s"']+)["']?/gim

function hasLatestTag(reference: string): boolean {
  if (reference.includes("@sha256:")) return false
  const slash = reference.lastIndexOf("/")
  const colon = reference.lastIndexOf(":")
  if (colon <= slash) return true
  return reference.slice(colon + 1).toLowerCase() === "latest"
}

interface ScriptBlock {
  line: number
  text: string
}

/** Every `run:` script, inline or a block scalar, with its start line. */
function scriptBlocks(source: string): ScriptBlock[] {
  const blocks: ScriptBlock[] = []
  for (const match of source.matchAll(/^(\s*)(?:-\s*)?run\s*:\s*(.*)$/gm)) {
    const indent = (match[1] ?? "").length
    const inline = (match[2] ?? "").trim()
    const line = source.slice(0, match.index ?? 0).split("\n").length
    if (inline !== "" && !/^[|>]/.test(inline)) {
      blocks.push({ line, text: inline })
      continue
    }
    const start = (match.index ?? 0) + match[0].length + 1
    let end = start
    while (end < source.length) {
      const nextEnd = source.indexOf("\n", end)
      const stop = nextEnd === -1 ? source.length : nextEnd
      const text = source.slice(end, stop)
      if (text.trim() !== "") {
        const childIndent = text.length - text.trimStart().length
        if (childIndent <= indent) break
      }
      end = nextEnd === -1 ? source.length : nextEnd + 1
    }
    blocks.push({ line, text: source.slice(start, end) })
  }
  return blocks
}

function githubFindings(file: { path: string; source: string }): AuditFinding[] {
  const masked = maskHashComments(file.source)
  const findings: AuditFinding[] = []

  for (const hit of allLineMatches(masked, /^\s*(?:-\s*)?uses\s*:\s*["']?([^\s"']+)["']?/gm)) {
    const value = hit.match[1] ?? ""
    if (value.startsWith("./") || value.startsWith("docker://")) continue
    const at = value.lastIndexOf("@")
    if (at === -1) {
      findings.push(
        infraFinding({
          ruleId: INFRA_RULE_IDS.ci.unpinnedAction,
          path: file.path,
          line: hit.line,
          message: `action ${value} has no pinned revision`,
          evidence: [`uses: ${value}`, "pin the action to a 40-character commit SHA"],
          symbol: `action:${value}`,
        }),
      )
      continue
    }
    const revision = value.slice(at + 1)
    if (FULL_SHA.test(revision)) continue
    findings.push(
      infraFinding({
        ruleId: INFRA_RULE_IDS.ci.unpinnedAction,
        path: file.path,
        line: hit.line,
        message: `action ${value} is pinned to a mutable ref`,
        evidence: [`uses: ${value}`, `revision: ${revision}`, "pin the action to a 40-character commit SHA"],
        symbol: `action:${value}`,
      }),
    )
  }

  const permissions = masked.match(/^\s*permissions\s*:\s*(.*)$/m)
  if (!permissions) {
    findings.push(
      infraFinding({
        ruleId: INFRA_RULE_IDS.ci.broadPermissions,
        path: file.path,
        line: 1,
        message: "the workflow declares no permissions block",
        evidence: ["GitHub Actions grants the default token scope", "declare the least-privilege permissions explicitly"],
        symbol: "permissions",
      }),
    )
  } else if (/write-all/.test(permissions[1] ?? "")) {
    findings.push(
      infraFinding({
        ruleId: INFRA_RULE_IDS.ci.broadPermissions,
        path: file.path,
        line: 1,
        message: "the workflow requests write-all permissions",
        evidence: ["permissions: write-all", "grant only the scopes the workflow needs"],
        symbol: "permissions",
        severity: "error",
      }),
    )
  }

  const pullRequestTarget = /^\s*(?:on\s*:\s*(?:\[[^\]]*)?pull_request_target|pull_request_target\s*:)/m.test(masked)
  const checksOutHead = /actions\/checkout@/.test(masked) && /\bref\s*:\s*\$\{\{\s*github\.event\.pull_request\.head/.test(masked)
  if (pullRequestTarget && checksOutHead) {
    findings.push(
      infraFinding({
        ruleId: INFRA_RULE_IDS.ci.pullRequestTarget,
        path: file.path,
        line: allLineMatches(masked, /pull_request_target/g)[0]?.line ?? 1,
        message: "pull_request_target checks out the untrusted head commit",
        evidence: ["pull_request_target with github.event.pull_request.head", "untrusted code runs with write secrets"],
        symbol: "pull-request-target",
        severity: "critical",
      }),
    )
  }

  for (const block of scriptBlocks(masked)) {
    if (!USER_INPUT.test(block.text)) continue
    findings.push(
      infraFinding({
        ruleId: INFRA_RULE_IDS.ci.scriptInjection,
        path: file.path,
        line: block.line,
        message: "user-controlled input is interpolated into a shell command",
        evidence: [block.text.trim().split("\n")[0]?.slice(0, 160) ?? "", "pass the value through an environment variable instead"],
        symbol: `injection:${block.line}`,
        severity: "critical",
      }),
    )
  }

  if (!/^\s*timeout-minutes\s*:/m.test(masked)) {
    findings.push(
      infraFinding({
        ruleId: INFRA_RULE_IDS.ci.missingTimeout,
        path: file.path,
        line: 1,
        message: "a workflow job has no timeout",
        evidence: ["no timeout-minutes", "a hung job holds a runner until the platform limit"],
        symbol: "timeout",
        severity: "info",
      }),
    )
  }
  return findings
}

function plaintextSecretFindings(file: { path: string; source: string }): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const hit of allLineMatches(maskHashComments(file.source), SECRET_LINE)) {
    const line = hit.match[0].trim()
    if (/^secrets\s*:/i.test(line)) continue
    const name = hit.match[1] ?? ""
    const value = (hit.match[2] ?? "").trim()
    if (!SECRET_KEY.test(name)) continue
    if (/\$\{\{|secrets\.|vars\.|env\./.test(value)) continue
    findings.push(
      infraFinding({
        ruleId: INFRA_RULE_IDS.ci.plaintextSecret,
        path: file.path,
        line: hit.line,
        message: `CI configuration stores ${name} as a literal`,
        evidence: [line, "store the value in the CI secret store and reference it"],
        symbol: `secret:${name}`,
        severity: "error",
      }),
    )
  }
  return findings
}

function imageFindings(file: { path: string; source: string }): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const hit of allLineMatches(maskHashComments(file.source), IMAGE_VALUE)) {
    const image = hit.match[1] ?? ""
    if (!hasLatestTag(image)) continue
    findings.push(
      infraFinding({
        ruleId: INFRA_RULE_IDS.ci.latestImage,
        path: file.path,
        line: hit.line,
        message: `CI job image ${image} is mutable`,
        evidence: [`image: ${image}`, "pin the image tag or digest"],
        symbol: `image:${image}`,
      }),
    )
  }
  return findings
}

export const CI_ADAPTER: InfraAdapter = {
  id: "ci",
  title: "CI/CD",
  category: "ci",
  tools: ["github-actions", "gitlab-ci", "jenkins", "drone", "woodpecker"],
  matches: isCiFile,
  analyze: analyzeCiFiles,
  conformance: {
    defect: [
      {
        path: ".github/workflows/ci.yml",
        source: [
          "name: ci",
          "on: [pull_request_target]",
          "jobs:",
          "  build:",
          "    runs-on: ubuntu-24.04",
          "    steps:",
          "      - uses: actions/checkout@v4",
          "        with:",
          "          ref: ${{ github.event.pull_request.head.sha }}",
          "      - uses: some/action@main",
          '      - run: echo "${{ github.event.pull_request.title }}"',
          "env:",
          '  API_TOKEN: "abc123456789"',
          "",
        ].join("\n"),
      },
    ],
    clean: [
      {
        path: ".github/workflows/ci.yml",
        source: [
          "name: ci",
          "on: pull_request",
          "permissions:",
          "  contents: read",
          "jobs:",
          "  build:",
          "    runs-on: ubuntu-24.04",
          "    timeout-minutes: 15",
          "    steps:",
          "      - uses: actions/checkout@0123456789abcdef0123456789abcdef01234567",
          "      - run: npm ci",
          "",
        ].join("\n"),
      },
    ],
  },
}

function analyzeCiFiles(files: readonly InfraFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of files.filter(isCiFile)) {
    if (isGithubWorkflowPath(file.path)) findings.push(...githubFindings(file))
    findings.push(...plaintextSecretFindings(file), ...imageFindings(file))
  }
  return findings
}
