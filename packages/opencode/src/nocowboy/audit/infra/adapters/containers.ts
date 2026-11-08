/**
 * Container adapter: Dockerfile, Docker Compose and `.dockerignore`.
 *
 * The checks are the container defects that a text read can prove: a mutable
 * base image, a root runtime user, no healthcheck, a secret baked into a build
 * argument or copied `.env`, a missing or incomplete `.dockerignore`, and the
 * Compose escapes that break isolation (`privileged`, host networking, the
 * Docker socket, and data-store ports published on every interface).
 */

import type { AuditFinding } from "../../finding"
import { baseName } from "../../contract/domain/source"
import { INFRA_RULE_IDS } from "../rules"
import { allLineMatches, infraFinding, maskHashComments } from "../checks"
import type { InfraAdapter, InfraFile } from "../types"
import { isComposePath, isDockerfilePath, isDockerignorePath } from "../detect"

const SECRET_NAME = /(?:PASSWORD|SECRET|TOKEN|API_KEY|ACCESS_KEY|PRIVATE_KEY|CREDENTIAL)/i
const SENSITIVE_PORT = /^(?:5432|3306|27017|6379|5672|9092|15672|8080|9000)$/
const STAGE_REFERENCE = /^\s*FROM\s+(?:--platform=\S+\s+)?(\S+)(?:\s+AS\s+(\S+))?\s*$/gim
const SECRET_ARG = /^\s*(?:ARG|ENV)\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?:=|\s)\s*(.*)$/
const COPY_ENV = /^\s*(?:COPY|ADD)\s+.*(?:^|\s|["'])\.env(?:["'\s]|$)/i

interface ImageReference {
  image: string
  tag?: string
  digest?: string
}

function parseImage(reference: string): ImageReference {
  const at = reference.indexOf("@")
  const digest = at === -1 ? undefined : reference.slice(at + 1)
  const name = at === -1 ? reference : reference.slice(0, at)
  const slash = name.lastIndexOf("/")
  const colon = name.lastIndexOf(":")
  if (colon > slash) return { image: name.slice(0, colon), tag: name.slice(colon + 1), ...(digest ? { digest } : {}) }
  return { image: name, ...(digest ? { digest } : {}) }
}

function dockerfileFindings(file: InfraFile): AuditFinding[] {
  const masked = maskHashComments(file.source)
  const lines = masked.split("\n")
  const findings: AuditFinding[] = []
  const stages = new Set<string>()
  for (const match of masked.matchAll(STAGE_REFERENCE)) {
    const alias = match[2]
    if (alias) stages.add(alias.toLowerCase())
  }

  for (const [index, line] of lines.entries()) {
    const from = [...line.matchAll(STAGE_REFERENCE)][0]
    if (from) {
      const raw = from[1] ?? ""
      if (stages.has(raw.toLowerCase())) continue
      if (raw.includes("$")) continue
      const image = parseImage(raw)
      if (image.digest) continue
      if (image.tag && image.tag.toLowerCase() !== "latest") continue
      findings.push(
        infraFinding({
          ruleId: INFRA_RULE_IDS.docker.latestTag,
          path: file.path,
          line: index + 1,
          message: image.tag ? `base image ${image.image}:latest is mutable` : `base image ${image.image} has no version tag`,
          evidence: [
            `base image: ${raw}`,
            image.tag ? "tag: latest" : "tag: missing",
            "pin the image with a version tag or an @sha256 digest",
          ],
          symbol: `image:${image.image}`,
        }),
      )
    }

    const secret = line.match(SECRET_ARG)
    if (secret && secret[1] && secret[2] !== undefined) {
      const name = secret[1]
      const value = secret[2].trim()
      const literal = value !== "" && !value.startsWith("$") && !/^\$\{?/.test(value)
      if (SECRET_NAME.test(name) && literal) {
        findings.push(
          infraFinding({
            ruleId: INFRA_RULE_IDS.docker.secretInBuild,
            path: file.path,
            line: index + 1,
            message: `build argument ${name} bakes a literal secret into the image`,
            evidence: [`${name} is assigned a literal value`, "pass secrets at runtime, not as build args"],
            symbol: `secret:${name}`,
            severity: "error",
          }),
        )
      }
    }
    if (COPY_ENV.test(line)) {
      findings.push(
        infraFinding({
          ruleId: INFRA_RULE_IDS.docker.secretInBuild,
          path: file.path,
          line: index + 1,
          message: "a .env file is copied into the image",
          evidence: [`${line.trim()}`, "add .env to .dockerignore and mount secrets at runtime"],
          symbol: `copy-env:${index + 1}`,
          severity: "error",
        }),
      )
    }
  }

  const user = lines.findIndex((line) => /^\s*USER\s+/i.test(line))
  if (user === -1) {
    findings.push(
      infraFinding({
        ruleId: INFRA_RULE_IDS.docker.rootUser,
        path: file.path,
        line: 1,
        message: "the image runs as root: no USER instruction",
        evidence: ["no USER instruction in the Dockerfile", "create an unprivileged user and switch with USER"],
        symbol: "user",
      }),
    )
  } else {
    const value = (lines[user] ?? "").replace(/^\s*USER\s+/i, "").trim()
    if (value === "root" || value === "0") {
      findings.push(
        infraFinding({
          ruleId: INFRA_RULE_IDS.docker.rootUser,
          path: file.path,
          line: user + 1,
          message: "the image runs as root",
          evidence: [`USER ${value}`, "switch to an unprivileged user"],
          symbol: "user",
        }),
      )
    }
  }

  if (!/^\s*HEALTHCHECK\b/im.test(masked)) {
    findings.push(
      infraFinding({
        ruleId: INFRA_RULE_IDS.docker.missingHealthcheck,
        path: file.path,
        line: 1,
        message: "the image declares no HEALTHCHECK",
        evidence: ["no HEALTHCHECK instruction", "a healthcheck lets the runtime restart a wedged container"],
        symbol: "healthcheck",
        severity: "info",
      }),
    )
  }
  return findings
}

function composeFindings(file: InfraFile): AuditFinding[] {
  const masked = maskHashComments(file.source)
  const findings: AuditFinding[] = []
  const evidence = (message: string, line: string): string[] => [line.trim(), message]

  for (const hit of allLineMatches(masked, /^\s*privileged\s*:\s*true\s*$/im)) {
    findings.push(
      infraFinding({
        ruleId: INFRA_RULE_IDS.docker.privilegedContainer,
        path: file.path,
        line: hit.line,
        message: "a Compose service runs privileged",
        evidence: evidence("privileged containers bypass the default isolation", hit.match[0]),
        symbol: `privileged:${hit.line}`,
        severity: "error",
      }),
    )
  }
  for (const hit of allLineMatches(masked, /^\s*network_mode\s*:\s*["']?host["']?\s*$/im)) {
    findings.push(
      infraFinding({
        ruleId: INFRA_RULE_IDS.docker.hostNetwork,
        path: file.path,
        line: hit.line,
        message: "a Compose service uses the host network",
        evidence: evidence("host networking exposes every host port to the container", hit.match[0]),
        symbol: `host-network:${hit.line}`,
      }),
    )
  }
  for (const hit of allLineMatches(masked, /^\s*-\s*["']?\/var\/run\/docker\.sock:/im)) {
    findings.push(
      infraFinding({
        ruleId: INFRA_RULE_IDS.docker.dockerSocketMount,
        path: file.path,
        line: hit.line,
        message: "a Compose service mounts the Docker socket",
        evidence: evidence("the Docker socket grants host-level control", hit.match[0]),
        symbol: `docker-socket:${hit.line}`,
        severity: "error",
      }),
    )
  }
  for (const hit of allLineMatches(masked, /^\s*-\s*["']?((?:\d{1,3}(?:\.\d{1,3}){3}:)?(\d+):(\d+))["']?\s*$/gm)) {
    const host = hit.match[1] ?? ""
    const hostPort = hit.match[2] ?? ""
    if (!SENSITIVE_PORT.test(hostPort)) continue
    if (/^(?:127\.0\.0\.1|\[::1\]|::1):/.test(host)) continue
    findings.push(
      infraFinding({
        ruleId: INFRA_RULE_IDS.docker.exposedServicePort,
        path: file.path,
        line: hit.line,
        message: `data-store or admin port ${hostPort} is published on every interface`,
        evidence: evidence("bind the port to 127.0.0.1 or keep it on the internal network", hit.match[0]),
        symbol: `port:${hostPort}`,
      }),
    )
  }
  for (const hit of allLineMatches(masked, /^\s+([A-Za-z_][A-Za-z0-9_]*)\s*:\s*["']?([^"'\s$#]{8,})["']?\s*$/gm)) {
    const name = hit.match[1] ?? ""
    if (!SECRET_NAME.test(name)) continue
    findings.push(
      infraFinding({
        ruleId: INFRA_RULE_IDS.docker.secretInBuild,
        path: file.path,
        line: hit.line,
        message: `Compose passes ${name} as a literal value`,
        evidence: evidence("use a Compose secret or an environment file outside the repository", hit.match[0]),
        symbol: `secret:${name}`,
        severity: "error",
      }),
    )
  }
  return findings
}

function dockerignoreFindings(files: readonly InfraFile[], dockerfiles: readonly InfraFile[], dockerignores: readonly InfraFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  if (dockerfiles.length > 0 && dockerignores.length === 0) {
    for (const file of dockerfiles) {
      findings.push(
        infraFinding({
          ruleId: INFRA_RULE_IDS.docker.missingDockerignore,
          path: file.path,
          line: 1,
          message: "a Dockerfile has no sibling .dockerignore",
          evidence: ["no .dockerignore in the build context", "the whole context, including .git and .env, is sent to the daemon"],
          symbol: `dockerignore:${file.path}`,
          severity: "info",
        }),
      )
    }
  }
  for (const file of dockerignores) {
    const lines = file.source.split("\n").map((line) => line.trim()).filter((line) => line !== "" && !line.startsWith("#"))
    const missing = [".git", ".env"].filter((entry) => !lines.some((line) => line === entry || line === `${entry}/` || line === `${entry}*`))
    if (missing.length === 0) continue
    findings.push(
      infraFinding({
        ruleId: INFRA_RULE_IDS.docker.dockerignoreIncomplete,
        path: file.path,
        line: 1,
        message: `.dockerignore does not exclude ${missing.join(", ")}`,
        evidence: [`missing entries: ${missing.join(", ")}`, `ignored entries: ${lines.slice(0, 8).join(", ") || "none"}`],
        symbol: `dockerignore:${missing.join(",")}`,
        severity: "info",
      }),
    )
  }
  return findings
}

export const DOCKER_ADAPTER: InfraAdapter = {
  id: "docker",
  title: "Docker / Compose",
  category: "containers",
  tools: ["docker", "compose"],
  matches: (file) => isDockerfilePath(file.path) || isComposePath(file.path) || isDockerignorePath(file.path),
  analyze: analyzeDockerFiles,
  conformance: {
    defect: [
      {
        path: "Dockerfile",
        source: "FROM node:latest\nENV API_KEY=abc123secret\nCOPY .env /app/.env\nRUN npm ci\n",
      },
      {
        path: "docker-compose.yml",
        source: [
          "services:",
          "  app:",
          "    image: myapp:latest",
          "    privileged: true",
          "    network_mode: host",
          "    volumes:",
          "      - /var/run/docker.sock:/var/run/docker.sock",
          "  db:",
          "    image: postgres:16",
          "    ports:",
          '      - "5432:5432"',
          "",
        ].join("\n"),
      },
    ],
    clean: [
      {
        path: "Dockerfile",
        source: [
          "FROM node:22.11.0@sha256:0000000000000000000000000000000000000000000000000000000000000000 AS build",
          "WORKDIR /app",
          "COPY package*.json ./",
          "RUN npm ci",
          "FROM node:22.11.0@sha256:1111111111111111111111111111111111111111111111111111111111111111 AS runtime",
          "USER node",
          "HEALTHCHECK CMD curl -f http://localhost:3000/health || exit 1",
          "COPY --from=build /app /app",
          "",
        ].join("\n"),
      },
      {
        path: "docker-compose.yml",
        source: [
          "services:",
          "  app:",
          "    build: .",
          "    ports:",
          '      - "127.0.0.1:3000:3000"',
          "    environment:",
          "      LOG_LEVEL: info",
          "  db:",
          "    image: postgres:16.4",
          "    ports:",
          '      - "127.0.0.1:5432:5432"',
          "",
        ].join("\n"),
      },
      { path: ".dockerignore", source: ".git\n.env\nnode_modules\n" },
    ],
  },
}

function analyzeDockerFiles(files: readonly InfraFile[]): AuditFinding[] {
  const dockerfiles = files.filter((file) => isDockerfilePath(file.path))
  const compose = files.filter((file) => isComposePath(file.path))
  const dockerignores = files.filter((file) => isDockerignorePath(file.path))
  const findings: AuditFinding[] = []
  for (const file of dockerfiles) findings.push(...dockerfileFindings(file))
  for (const file of compose) findings.push(...composeFindings(file))
  findings.push(...dockerignoreFindings(files, dockerfiles, dockerignores))
  return findings
}
