import { describe, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { discoverAuditInputs } from "../../../../src/nocowboy/audit/deps/scan"
import { parseDependencyFile, parseDependencyFiles } from "../../../../src/nocowboy/audit/deps/parsers"
import { parseDockerfileImages, parseWorkflowActions } from "../../../../src/nocowboy/audit/deps/parsers/supply-chain"
import type { SourceFile } from "../../../../src/nocowboy/audit/deps/types"

function fixture(relative: string): SourceFile {
  return {
    path: relative,
    content: readFileSync(join(import.meta.dir, "fixtures", relative), "utf-8"),
  }
}

describe("dependency parsers", () => {
  test("npm lockfile v3 yields resolved dependencies", () => {
    const parsed = parseDependencyFile(fixture("vulnerable/package-lock.json"))
    expect(parsed.unchecked).toEqual([])
    expect(parsed.dependencies.map((entry) => `${entry.name}@${entry.version}`).sort()).toEqual([
      "lodash@4.17.20",
      "minimist@1.2.5",
    ])
    expect(parsed.dependencies[0]?.integrity).toBeDefined()
  })

  test("npm manifest yields dependencies and peer requirements", () => {
    const parsed = parseDependencyFile(fixture("peers/package.json"))
    expect(parsed.dependencies.some((entry) => entry.name === "react" && entry.kind === "manifest")).toBe(true)
    expect(parsed.peers).toEqual([
      expect.objectContaining({ name: "react", range: ">=17", peerOf: "peer-fixture" }),
    ])
  })

  test("bun text lockfile yields the resolved package", () => {
    const parsed = parseDependencyFile(fixture("bun/bun.lock"))
    expect(parsed.dependencies).toEqual([
      expect.objectContaining({ ecosystem: "npm", name: "lodash", version: "4.17.20", kind: "lockfile" }),
    ])
    expect(parsed.dependencies[0]?.integrity).toStartWith("sha512-")
  })

  test("requirements.txt pins exact versions and carries hashes", () => {
    const parsed = parseDependencyFile(fixture("python/requirements.txt"))
    expect(parsed.dependencies.map((entry) => `${entry.name}==${entry.version}`)).toEqual([
      "requests==2.19.0",
      "urllib3==2.3.0",
    ])
    expect(parsed.dependencies[0]?.integrity).toContain("sha256:")
    expect(parsed.unchecked).toEqual([])
  })

  test("uv.lock is read as TOML tables", () => {
    const parsed = parseDependencyFile(fixture("uv/uv.lock"))
    expect(parsed.dependencies.map((entry) => entry.name)).toEqual(["requests", "urllib3"])
  })

  test("go.mod keeps indirect dependencies as transitive", () => {
    const parsed = parseDependencyFile(fixture("go/go.mod"))
    expect(parsed.dependencies).toEqual([
      expect.objectContaining({ name: "golang.org/x/text", version: "v0.3.7", direct: true }),
      expect.objectContaining({ name: "github.com/stretchr/testify", direct: false }),
    ])
  })

  test("Cargo.lock carries checksums", () => {
    const parsed = parseDependencyFile(fixture("cargo/Cargo.lock"))
    expect(parsed.dependencies).toHaveLength(2)
    expect(parsed.dependencies[0]).toMatchObject({ ecosystem: "cargo", name: "time", version: "0.1.44" })
    expect(parsed.dependencies[0]?.integrity).toHaveLength(64)
  })

  test("composer.lock carries licenses and dist shasums", () => {
    const parsed = parseDependencyFile(fixture("composer/composer.lock"))
    expect(parsed.dependencies.map((entry) => `${entry.name}:${entry.license}`)).toEqual([
      "symfony/console:MIT",
      "acme/gpl:GPL-3.0-only",
    ])
  })

  test("Gemfile.lock resolves direct dependencies", () => {
    const parsed = parseDependencyFile(fixture("gem/Gemfile.lock"))
    expect(parsed.dependencies).toEqual([
      expect.objectContaining({ ecosystem: "gem", name: "rails", version: "5.2.0", direct: true }),
    ])
  })

  test("NuGet lockfile and project file are both read", () => {
    const lock = parseDependencyFile(fixture("nuget/packages.lock.json"))
    expect(lock.dependencies).toEqual([
      expect.objectContaining({ name: "Newtonsoft.Json", version: "12.0.1", direct: true }),
    ])
    const project = parseDependencyFile(fixture("nuget/app.csproj"))
    expect(project.dependencies).toEqual([
      expect.objectContaining({ name: "Microsoft.Extensions.Logging", version: "8.0.0", kind: "manifest" }),
    ])
  })

  test("Maven reads resolved versions and reports property versions as unchecked", () => {
    const parsed = parseDependencyFile(fixture("maven/pom.xml"))
    expect(parsed.dependencies).toEqual([
      expect.objectContaining({
        ecosystem: "maven",
        name: "org.apache.logging.log4j:log4j-core",
        version: "2.14.0",
      }),
    ])
    expect(parsed.unchecked).toEqual([
      expect.objectContaining({ reason: "unresolved-version", detail: "org.example:managed" }),
    ])
  })

  test("gradle.lockfile is parsed line by line", () => {
    const parsed = parseDependencyFile(fixture("gradle/gradle.lockfile"))
    expect(parsed.dependencies).toEqual([
      expect.objectContaining({ name: "com.google.guava:guava", version: "31.0-jre", ecosystem: "gradle" }),
    ])
  })

  test("malformed JSON is unchecked, never thrown", () => {
    const parsed = parseDependencyFile(fixture("broken/package-lock.json"))
    expect(parsed.dependencies).toEqual([])
    expect(parsed.unchecked[0]).toMatchObject({ format: "npm-lock", reason: "unparsable" })
  })

  test("unknown formats are unchecked", () => {
    const parsed = parseDependencyFiles([{ path: "Chart.yaml", content: "name: x\n" }])
    expect(parsed.unchecked).toEqual([
      expect.objectContaining({ path: "Chart.yaml", reason: "unsupported-format" }),
    ])
  })

  test("a recognized but unsupported lockfile is discovered as unchecked", () => {
    const root = mkdtempSync(join(tmpdir(), "nocowboy-deps-discover-"))
    try {
      writeFileSync(join(root, "yarn.lock"), "# yarn lockfile v1\n")
      writeFileSync(join(root, "package.json"), '{"name":"x","version":"1.0.0"}\n')
      const inputs = discoverAuditInputs({ root })
      expect(inputs.unchecked).toEqual([
        expect.objectContaining({ path: "yarn.lock", format: "yarn", reason: "unsupported-format" }),
      ])
      expect(inputs.dependencies.map((file) => file.path)).toEqual(["package.json"])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("Dockerfile and workflow parsers extract image and action references", () => {
    const docker = fixture("supply/Dockerfile")
    const workflow = fixture("supply/.github/workflows/ci.yml")
    expect(parseDockerfileImages(docker)).toEqual([
      expect.objectContaining({ image: "node", tag: "latest", line: 1 }),
      expect.objectContaining({
        image: "alpine",
        digest: "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        line: 2,
      }),
    ])
    expect(parseWorkflowActions(workflow)).toEqual([
      expect.objectContaining({ uses: "actions/checkout@v4" }),
      expect.objectContaining({ uses: "actions/setup-node@0123456789abcdef0123456789abcdef01234567" }),
      expect.objectContaining({ uses: "docker://alpine:3" }),
    ])
  })
})
