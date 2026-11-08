// Worker sandbox policy — execution isolation for roadmap/autopilot workers.
//
// A task worktree isolates FILES: the worker edits a branch in its own
// directory. It does not isolate EXECUTION: the worker's shell inherits the
// host environment (DATABASE_URL, cloud credentials) and the host network.
// This module is the pure policy half of closing that gap:
//
//   - env scrub      — production and cloud credentials never reach a worker;
//                      model/provider keys stay (without them the agent cannot run);
//   - network policy — deny by default, explicit allowlist (package registry
//                      plus hosts a human named in sandbox.network.allow);
//   - docker mode    — optional hard isolation for `risk: high` items: the
//                      container sees ONE bind mount (the worktree) and no
//                      network, no host filesystem, no docker socket;
//   - fail-closed    — a high-risk item never runs unsandboxed; an ordinary
//                      item degrades with a warning, never silently;
//   - waiver         — `off` is legal only as a human waiver with owner,
//                      reason and expiry, and audit #2 reports it.
//
// Everything here is deterministic and I/O-free so tests can inject an env and
// a docker-availability answer instead of touching the host.

export const SANDBOX_MODE_INPUTS = ["auto", "git", "docker", "off"] as const
export type SandboxModeInput = (typeof SANDBOX_MODE_INPUTS)[number]
/** A resolved mode. `auto` is only an input; it never reaches a profile. */
export type SandboxMode = "git" | "docker" | "off"

/** Exact variable names that are never passed to a worker. */
export const ENV_DENY_EXACT = ["DATABASE_URL", "GOOGLE_APPLICATION_CREDENTIALS", "KUBECONFIG"] as const
/** Prefixes that are never passed to a worker. */
export const ENV_DENY_PREFIXES = ["AWS_", "GCP_", "AZURE_"] as const
/** Substrings that mark a production variable (`*_PROD_*`). */
export const ENV_DENY_CONTAINS = ["_PROD_"] as const
/** Suffixes that mark a database URL (`*_DATABASE_URL`). */
export const ENV_DENY_SUFFIXES = ["_DATABASE_URL"] as const

export interface SandboxWaiver {
  owner: string
  reason: string
  /** ISO date after which the waiver no longer applies. */
  expires: string
}

export interface SandboxConfig {
  mode?: SandboxModeInput
  network?: { allow?: readonly string[] }
  docker?: { image?: string }
  waiver?: SandboxWaiver
}

export interface NetworkPolicy {
  mode: "allowlist"
  allow: string[]
}

export interface DockerProfile {
  image: string
  /** Container path the worktree is mounted at. */
  workdir: string
}

export interface SandboxProfile {
  mode: SandboxMode
  network: NetworkPolicy
  /** Names of variables removed from the worker environment. */
  env_scrubbed: string[]
  /** Present only in docker mode. */
  docker?: DockerProfile
  /** Present only when a human waived the sandbox (`off`). */
  waiver?: SandboxWaiver
}

export type SandboxDecision =
  | { ok: true; profile: SandboxProfile; warnings: string[] }
  | { ok: false; error: string }

/** Container path the worktree is mounted at. Nothing else is mounted. */
export const DOCKER_WORKDIR = "/workspace"

/** Package registries and git forge endpoints a worker may reach. */
export const DEFAULT_ALLOWED_HOSTS = [
  "registry.npmjs.org",
  "registry.yarnpkg.com",
  "registry.npmmirror.com",
  "bun.sh",
  "github.com",
  "codeload.github.com",
  "raw.githubusercontent.com",
  "objects.githubusercontent.com",
] as const

/** Loopback is never egress; local test servers keep working under the policy. */
const LOOPBACK = new Set(["localhost", "127.0.0.1", "::1", "[::1]"])

export const DEFAULT_DOCKER_IMAGE = "oven/bun:1"

/** True when this environment variable must not reach the worker. */
export function isDeniedEnvName(name: string): boolean {
  if ((ENV_DENY_EXACT as readonly string[]).includes(name)) return true
  if (ENV_DENY_PREFIXES.some((prefix) => name.startsWith(prefix))) return true
  if (ENV_DENY_CONTAINS.some((part) => name.includes(part))) return true
  return ENV_DENY_SUFFIXES.some((suffix) => name.endsWith(suffix))
}

/**
 * Remove production/cloud variables from an environment. Model and provider
 * keys are deliberately untouched: the agent cannot run without them.
 */
export function scrubEnv(env: Record<string, string | undefined>): {
  env: Record<string, string | undefined>
  scrubbed: string[]
} {
  const out: Record<string, string | undefined> = {}
  const scrubbed: string[] = []
  for (const [name, value] of Object.entries(env)) {
    if (isDeniedEnvName(name)) {
      scrubbed.push(name)
      continue
    }
    out[name] = value
  }
  scrubbed.sort()
  return { env: out, scrubbed }
}

function normalizeHost(host: string): string {
  return host
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "")
    .replace(/:\d+$/, "")
}

/** Reject an allowlist entry that is not a bare host or `*.suffix` wildcard. */
export function validAllowedHost(value: string): boolean {
  const host = value.trim()
  if (!host || host.includes(" ") || host.includes("/") || host.includes("://")) return false
  if (host.startsWith("*.")) return host.length > 2 && !host.slice(2).includes("*")
  return !host.includes("*")
}

/** Merge the registry defaults with the hosts a human explicitly allowed. */
export function resolveAllowlist(allow: readonly string[] | undefined): NetworkPolicy {
  const seen = new Set<string>()
  const out: string[] = []
  for (const host of [...DEFAULT_ALLOWED_HOSTS, ...(allow ?? [])]) {
    const normalized = host.trim().toLowerCase()
    if (!normalized || seen.has(normalized)) continue
    seen.add(normalized)
    out.push(normalized)
  }
  return { mode: "allowlist", allow: out }
}

/** Whether egress to `host` is permitted by the allowlist. */
export function networkAllows(host: string, policy: NetworkPolicy): boolean {
  const target = normalizeHost(host)
  if (!target) return false
  if (LOOPBACK.has(target)) return true
  return policy.allow.some((entry) => {
    const allowed = normalizeHost(entry)
    if (!allowed) return false
    if (allowed.startsWith("*.")) {
      const suffix = allowed.slice(1) // ".example.com"
      return target.endsWith(suffix) && target.length > suffix.length
    }
    return target === allowed
  })
}

/** The hostname of an absolute URL, or undefined when it is not one. */
export function networkHost(url: string): string | undefined {
  try {
    return new URL(url).hostname.toLowerCase() || undefined
  } catch (error) {
    if (error instanceof TypeError) return undefined
    throw error
  }
}

const URL_HOST = /\b[a-z][a-z0-9+.-]*:\/\/([^/\s'"`]+)/gi
const SCP_HOST = /\b[\w.-]+@([\w.-]+):[^\s'"]*/g

/**
 * The first host a command names that the allowlist denies, if any.
 *
 * This is a boundary guard, not a firewall: it inspects explicit URLs and scp
 * remotes. A command that reconstructs a host at runtime is not detectable
 * here — docker mode and the dedicated network policy are the hard controls.
 */
export function networkViolation(command: string, policy: NetworkPolicy): string | undefined {
  const hosts: string[] = []
  for (const match of command.matchAll(URL_HOST)) hosts.push(match[1])
  for (const match of command.matchAll(SCP_HOST)) hosts.push(match[1])
  for (const host of hosts) {
    if (!networkAllows(host, policy)) return normalizeHost(host)
  }
  return undefined
}

/** Validate a human waiver. `off` is never a silent configuration. */
export function validateWaiver(
  waiver: SandboxWaiver | undefined,
  now: Date = new Date(),
): { ok: true } | { ok: false; error: string } {
  if (!waiver) {
    return {
      ok: false,
      error:
        'sandbox mode "off" is a human waiver: set sandbox.waiver = { owner, reason, expires } (ISO date). ' +
        "Workers do not waive their own isolation.",
    }
  }
  if (!waiver.owner?.trim()) return { ok: false, error: "the sandbox waiver has no owner" }
  if (!waiver.reason?.trim()) return { ok: false, error: "the sandbox waiver has no reason" }
  const expires = Date.parse(waiver.expires)
  if (!Number.isFinite(expires)) {
    return { ok: false, error: `the sandbox waiver expiry is not a date: ${JSON.stringify(waiver.expires)}` }
  }
  if (expires <= now.getTime()) {
    return { ok: false, error: `the sandbox waiver expired at ${waiver.expires}; renew it or re-enable the sandbox` }
  }
  return { ok: true }
}

/** Whether resolving this configuration needs a docker probe. */
export function needsDocker(config: SandboxConfig | undefined, risk: "high" | undefined): boolean {
  const mode = config?.mode ?? "auto"
  if (mode === "off" || mode === "git") return false
  return mode === "docker" || risk === "high"
}

export interface DecideInput {
  config?: SandboxConfig
  risk?: "high"
  /** Injected by tests; production probes `docker info`. */
  dockerAvailable: boolean
  /** Environment the worker would inherit (defaults to process.env). */
  env?: Record<string, string | undefined>
  now?: Date
}

/**
 * Resolve the profile to apply. Fail-closed rules:
 *   - `risk: high` never runs in git mode and never runs without docker;
 *   - `off` is refused without a valid human waiver;
 *   - an ordinary item degrades to git with a warning when docker is missing.
 */
export function decideProfile(input: DecideInput): SandboxDecision {
  const config = input.config
  const requested = config?.mode ?? "auto"
  const warnings: string[] = []

  if (requested === "off") {
    const waiver = validateWaiver(config?.waiver, input.now)
    if (!waiver.ok) return { ok: false, error: waiver.error }
    const profile: SandboxProfile = {
      mode: "off",
      network: resolveAllowlist(config?.network?.allow),
      env_scrubbed: [],
      waiver: config?.waiver,
    }
    return {
      ok: true,
      profile,
      warnings: [
        `sandbox disabled by human waiver (owner: ${config?.waiver?.owner}, expires: ${config?.waiver?.expires}); audit #2 will report it.`,
      ],
    }
  }

  const extra = config?.network?.allow ?? []
  const invalid = extra.filter((host) => !validAllowedHost(host))
  if (invalid.length > 0) {
    return { ok: false, error: `sandbox.network.allow has invalid host(s): ${invalid.map((host) => JSON.stringify(host)).join(", ")}` }
  }
  const network = resolveAllowlist(extra)
  const { scrubbed } = scrubEnv(input.env ?? process.env)

  if (input.risk === "high") {
    if (requested === "git") {
      return {
        ok: false,
        error:
          '"risk: high" requires the Docker sandbox; mode "git" isolates files only and the worker would inherit the host execution environment. ' +
          'Set sandbox.mode = "docker" (or "auto") and make docker available.',
      }
    }
    if (!input.dockerAvailable) {
      return {
        ok: false,
        error:
          '"risk: high" requires the Docker sandbox, but Docker is not available (`docker info` failed). ' +
          "Refusing to run the item unsandboxed; install/start Docker or obtain an explicit human waiver.",
      }
    }
    return {
      ok: true,
      profile: {
        mode: "docker",
        network,
        env_scrubbed: scrubbed,
        docker: { image: config?.docker?.image?.trim() || DEFAULT_DOCKER_IMAGE, workdir: DOCKER_WORKDIR },
      },
      warnings,
    }
  }

  if (requested === "docker") {
    if (!input.dockerAvailable) {
      warnings.push(
        "Docker sandbox requested but Docker is not available (`docker info` failed); falling back to git isolation (files only, no execution isolation).",
      )
      return { ok: true, profile: { mode: "git", network, env_scrubbed: scrubbed }, warnings }
    }
    return {
      ok: true,
      profile: {
        mode: "docker",
        network,
        env_scrubbed: scrubbed,
        docker: { image: config?.docker?.image?.trim() || DEFAULT_DOCKER_IMAGE, workdir: DOCKER_WORKDIR },
      },
      warnings,
    }
  }

  return { ok: true, profile: { mode: "git", network, env_scrubbed: scrubbed }, warnings }
}

/** True when the risk marker on a roadmap feature is `high`. */
export function isHighRisk(value: unknown): value is "high" {
  return typeof value === "string" && value.trim().toLowerCase() === "high"
}

/**
 * Docker arguments for one worker command.
 *
 * Hard isolation invariants: exactly one bind mount (the worktree), no
 * network, no host namespaces, no docker socket, no added capabilities. The
 * root filesystem is read-only; the worktree mount stays writable.
 */
export function dockerRunArgs(input: { directory: string; image: string; command: string }): string[] {
  return [
    "run",
    "--rm",
    "--interactive",
    "--network=none",
    "--read-only",
    "--tmpfs",
    "/tmp:rw,nosuid,nodev,size=512m",
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges",
    "--pids-limit=512",
    "--memory=2g",
    "--cpus=2",
    "--mount",
    `type=bind,source=${input.directory},target=${DOCKER_WORKDIR}`,
    "--workdir",
    DOCKER_WORKDIR,
    input.image,
    "sh",
    "-lc",
    input.command,
  ]
}

/** POSIX single-quote a value for the container's `sh -lc` argument. */
export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`
}

/**
 * Wrap a host command so it runs inside the worker container. `cwd` must be
 * inside the mounted worktree; anything else is refused by the caller.
 */
export function dockerExecCommand(input: {
  directory: string
  cwd: string
  image: string
  command: string
}): string {
  const relative = worktreeRelative(input.directory, input.cwd)
  if (!relative) throw new Error("docker sandbox: the working directory is outside the worktree mount")
  const workdir = relative !== "." ? `${DOCKER_WORKDIR}/${relative}` : DOCKER_WORKDIR
  const args = dockerRunArgs({ directory: input.directory, image: input.image, command: input.command })
  const index = args.indexOf("--workdir")
  if (index >= 0) args[index + 1] = workdir
  return args.map(shellQuote).join(" ")
}

/** Relative path of `to` inside `from`; "" when it escapes the mount. */
export function worktreeRelative(from: string, to: string): string {
  const base = from.replaceAll("\\", "/").replace(/\/+$/, "")
  const target = to.replaceAll("\\", "/").replace(/\/+$/, "")
  if (target === base) return "."
  if (!target.startsWith(base + "/")) return ""
  return target.slice(base.length + 1)
}
