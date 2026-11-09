/**
 * Tauri and Phoenix StackPacks: detection, the required web-shell and Ecto
 * defect classes, clean-case zero false positives, the unsupported-framework
 * hole and the report section with its evidence.
 *
 * The packs' own bad/good fixtures and corpus are executed by the shared
 * conformance suite; this file proves the end-to-end run: detection from the
 * real manifests/configs, rules over a file set, coverage and the section.
 */

import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import {
  createStackPackRegistry,
  detectStacks,
  readStackDetectionInput,
  renderStackSection,
  runStackAudit,
  stackRuleId,
  type StackDetectionInput,
  type StackSource,
} from "../../../../src/nocowboy/audit/stacks"
import { splitTopLevel } from "../../../../src/nocowboy/audit/stacks/match"
import { isStackManifestPath } from "../../../../src/nocowboy/audit/stacks/manifest"
import { PHOENIX_PACK } from "../../../../src/nocowboy/audit/stacks/packs/phoenix"
import { TAURI_PACK } from "../../../../src/nocowboy/audit/stacks/packs/tauri"

function source(path: string, source: string): StackSource {
  return { path, source }
}

function detectionInput(files: readonly StackSource[]): StackDetectionInput {
  return {
    paths: files.map((file) => file.path),
    manifests: files.filter((file) => isStackManifestPath(file.path)),
  }
}

const TAURI_MANIFEST = '[package]\nname = "app"\nversion = "0.1.0"\n\n[dependencies]\ntauri = { version = "2", features = ["protocol-asset"] }\n'

const TAURI_BAD = [
  source("src-tauri/Cargo.toml", TAURI_MANIFEST),
  source(
    "src-tauri/tauri.conf.json",
    '{\n  "app": {\n    "security": {\n      "csp": null\n    }\n  }\n}\n',
  ),
  source(
    "src-tauri/capabilities/default.json",
    '{\n  "identifier": "default",\n  "permissions": ["core:default", "*"]\n}\n',
  ),
  source(
    "src-tauri/src/commands.rs",
    "#[tauri::command]\npub fn save_note(note: String) {\n    let _ = note;\n}\n",
  ),
]

const TAURI_CLEAN = [
  source("src-tauri/Cargo.toml", TAURI_MANIFEST),
  source(
    "src-tauri/tauri.conf.json",
    '{\n  "app": {\n    "security": {\n      "csp": "default-src \'self\'; script-src \'self\'"\n    }\n  }\n}\n',
  ),
  source(
    "src-tauri/capabilities/default.json",
    '{\n  "identifier": "default",\n  "permissions": ["core:default", "dialog:allow-open"]\n}\n',
  ),
  source(
    "src-tauri/src/commands.rs",
    "#[tauri::command]\npub fn save_note(input: SaveNoteInput, state: State<AppState>) -> Result<(), String> {\n    state.notes.save(input).map_err(|error| error.to_string())\n}\n",
  ),
]

const PHOENIX_MANIFEST =
  'defmodule App.MixProject do\n  use Mix.Project\n\n  def project do\n    [app: :app, version: "0.1.0", deps: deps()]\n  end\n\n  defp deps do\n    [{:phoenix, "~> 1.7"}, {:phoenix_live_view, "~> 1.0"}, {:ecto_sql, "~> 3.12"}]\n  end\nend\n'

const PHOENIX_BAD = [
  source("mix.exs", PHOENIX_MANIFEST),
  source(
    "lib/app_web/live/admin/users_live.ex",
    [
      "defmodule AppWeb.Admin.UsersLive do",
      "  use AppWeb, :live_view",
      "",
      "  def mount(_params, _session, socket) do",
      "    {:ok, assign(socket, :users, Accounts.list_users())}",
      "  end",
      "end",
      "",
    ].join("\n"),
  ),
  source(
    "lib/app_web/live/feed_live.ex",
    [
      "defmodule AppWeb.FeedLive do",
      "  use AppWeb, :live_view",
      "",
      "  defp with_authors(posts) do",
      "    Enum.map(posts, fn post ->",
      "      Repo.preload(post, :author)",
      "    end)",
      "  end",
      "end",
      "",
    ].join("\n"),
  ),
  source(
    "priv/repo/migrations/20260101000000_backfill_status.exs",
    [
      "defmodule App.Repo.Migrations.BackfillStatus do",
      "  use Ecto.Migration",
      "",
      "  def change do",
      '    execute("UPDATE users SET status = \'active\'")',
      "  end",
      "end",
      "",
    ].join("\n"),
  ),
]

const PHOENIX_CLEAN = [
  source("mix.exs", PHOENIX_MANIFEST),
  source(
    "lib/app_web/live/home_live.ex",
    [
      "defmodule AppWeb.HomeLive do",
      "  use AppWeb, :live_view",
      "",
      "  def mount(_params, _session, socket) do",
      "    {:ok, assign(socket, :posts, Blog.list_public_posts())}",
      "  end",
      "end",
      "",
    ].join("\n"),
  ),
  source(
    "lib/app_web/live/admin/dashboard_live.ex",
    [
      "defmodule AppWeb.Admin.DashboardLive do",
      "  use AppWeb, :live_view",
      "",
      "  def mount(_params, _session, socket) do",
      "    {:ok, assign(socket, :current_scope, socket.assigns.current_scope)}",
      "  end",
      "end",
      "",
    ].join("\n"),
  ),
  source(
    "lib/app_web/live/posts_live.ex",
    [
      "defmodule AppWeb.PostsLive do",
      "  use AppWeb, :live_view",
      "",
      "  defp with_authors(posts) do",
      "    Repo.preload(posts, :author)",
      "  end",
      "end",
      "",
    ].join("\n"),
  ),
  source(
    "priv/repo/migrations/20260101000000_add_status.exs",
    [
      "defmodule App.Repo.Migrations.AddStatus do",
      "  use Ecto.Migration",
      "",
      "  def change do",
      "    alter table(:users) do",
      '      add :status, :string, default: "active"',
      "    end",
      "  end",
      "end",
      "",
    ].join("\n"),
  ),
]

const GPUI_PROJECT = [
  source("Cargo.toml", '[package]\nname = "ui"\nversion = "0.1.0"\n\n[dependencies]\ngpui = "0.2"\n'),
  source("src/main.rs", "fn main() {}\n"),
]

const registry = createStackPackRegistry()

describe("Tauri and Phoenix detection", () => {
  test("Tauri is detected from the Cargo dependency and its config file", async () => {
    const detection = detectStacks(detectionInput(TAURI_BAD))
    const tauri = detection.stacks.find((stack) => stack.id === "tauri")
    if (!tauri) throw new Error("Tauri was not detected")
    expect(tauri.packageRoot).toBe("src-tauri")
    expect(tauri.evidence.some((entry) => entry.includes("declares tauri"))).toBe(true)
    expect(tauri.evidence.some((entry) => entry.includes("tauri.conf.json"))).toBe(true)
    expect(detection.unsupported.map((entry) => entry.id)).not.toContain("tauri")

    const result = await runStackAudit({ registry, detection: detectionInput(TAURI_BAD), files: TAURI_BAD })
    const row = result.coverage.find((entry) => entry.id === "tauri")
    expect(row?.status).toBe("checked")
    expect(row?.language).toBe("rust")
    expect(row?.ranRules).toContain(stackRuleId("tauri", "capabilities-all"))
  })

  test("Phoenix is detected at the repository root when a nested manifest exists", () => {
    const detection = detectStacks(
      detectionInput([...PHOENIX_BAD, source("assets/package.json", '{"name":"assets","private":true}\n')]),
    )
    const phoenix = detection.stacks.find((stack) => stack.id === "phoenix")
    if (!phoenix) throw new Error("Phoenix was not detected next to a nested manifest")
    expect(phoenix.packageRoot).toBe("")
    expect(phoenix.evidence.some((entry) => entry.includes("mix.exs"))).toBe(true)
    expect(phoenix.evidence.some((entry) => entry.includes("lib/[^/]+_web"))).toBe(true)
    expect(detection.unsupported.map((entry) => entry.id)).not.toContain("phoenix")
  })

  test("Phoenix is detected from mix.exs and the lib/*_web convention", async () => {
    const detection = detectStacks(detectionInput(PHOENIX_BAD))
    const phoenix = detection.stacks.find((stack) => stack.id === "phoenix")
    if (!phoenix) throw new Error("Phoenix was not detected")
    expect(phoenix.evidence.some((entry) => entry.includes("mix.exs"))).toBe(true)
    expect(phoenix.evidence.some((entry) => entry.includes("lib/[^/]+_web"))).toBe(true)
    expect(detection.unsupported.map((entry) => entry.id)).not.toContain("phoenix")

    const result = await runStackAudit({ registry, detection: detectionInput(PHOENIX_BAD), files: PHOENIX_BAD })
    const row = result.coverage.find((entry) => entry.id === "phoenix")
    expect(row?.status).toBe("checked")
    expect(row?.language).toBe("elixir")
    expect(row?.ranRules).toContain(stackRuleId("phoenix", "liveview-no-auth"))
  })
})

describe("root-based run", () => {
  test("a project tree on disk is detected and scanned through the reader", async () => {
    const root = mkdtempSync(join(tmpdir(), "audit-tauri-phoenix-"))
    try {
      for (const file of [...TAURI_BAD, ...PHOENIX_BAD]) {
        const full = join(root, file.path)
        mkdirSync(dirname(full), { recursive: true })
        writeFileSync(full, file.source)
      }
      const result = await runStackAudit({
        registry,
        detection: readStackDetectionInput(root),
        readFile: (path) => {
          try {
            return readFileSync(join(root, path), "utf-8")
          } catch {
            return undefined
          }
        },
      })

      const tauri = result.coverage.find((entry) => entry.id === "tauri")
      expect(tauri?.status).toBe("checked")
      expect(tauri?.files).toBeGreaterThan(0)
      expect(tauri?.ranRules).toContain(stackRuleId("tauri", "capabilities-all"))

      const phoenix = result.coverage.find((entry) => entry.id === "phoenix")
      expect(phoenix?.status).toBe("checked")
      expect(phoenix?.files).toBeGreaterThan(0)

      const rules = new Set(result.findings.map((entry) => entry.ruleId))
      for (const id of [
        stackRuleId("tauri", "capabilities-all"),
        stackRuleId("tauri", "csp-disabled"),
        stackRuleId("tauri", "ipc-unvalidated"),
        stackRuleId("phoenix", "liveview-no-auth"),
        stackRuleId("phoenix", "ecto-n-plus-one"),
        stackRuleId("phoenix", "migration-no-rollback"),
      ]) {
        expect(rules.has(id)).toBe(true)
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe("required defect classes", () => {
  test("Tauri capabilities 'all', CSP off and unvalidated IPC are flagged", async () => {
    const result = await runStackAudit({ registry, detection: detectionInput(TAURI_BAD), files: TAURI_BAD })
    const rules = new Set(result.findings.map((entry) => entry.ruleId))
    expect(rules.has(stackRuleId("tauri", "capabilities-all"))).toBe(true)
    expect(rules.has(stackRuleId("tauri", "csp-disabled"))).toBe(true)
    expect(rules.has(stackRuleId("tauri", "ipc-unvalidated"))).toBe(true)

    const capabilities = result.findings.find((entry) => entry.ruleId === stackRuleId("tauri", "capabilities-all"))
    expect(capabilities?.path).toBe("src-tauri/capabilities/default.json")
    expect(capabilities?.evidence[0]).toContain("*")
    const csp = result.findings.find((entry) => entry.ruleId === stackRuleId("tauri", "csp-disabled"))
    expect(csp?.path).toBe("src-tauri/tauri.conf.json")
    const ipc = result.findings.find((entry) => entry.ruleId === stackRuleId("tauri", "ipc-unvalidated"))
    expect(ipc?.path).toBe("src-tauri/src/commands.rs")
    expect(ipc?.evidence[0]).toContain("fn save_note")
  })

  test("Phoenix LiveView without auth, Ecto N+1 and irreversible migration are flagged", async () => {
    const result = await runStackAudit({ registry, detection: detectionInput(PHOENIX_BAD), files: PHOENIX_BAD })
    const rules = new Set(result.findings.map((entry) => entry.ruleId))
    expect(rules.has(stackRuleId("phoenix", "liveview-no-auth"))).toBe(true)
    expect(rules.has(stackRuleId("phoenix", "ecto-n-plus-one"))).toBe(true)
    expect(rules.has(stackRuleId("phoenix", "migration-no-rollback"))).toBe(true)

    const liveview = result.findings.find((entry) => entry.ruleId === stackRuleId("phoenix", "liveview-no-auth"))
    expect(liveview?.path).toBe("lib/app_web/live/admin/users_live.ex")
    expect(liveview?.evidence[0]).toContain("def mount")
    const nplusone = result.findings.find((entry) => entry.ruleId === stackRuleId("phoenix", "ecto-n-plus-one"))
    expect(nplusone?.path).toBe("lib/app_web/live/feed_live.ex")
    const migration = result.findings.find((entry) => entry.ruleId === stackRuleId("phoenix", "migration-no-rollback"))
    expect(migration?.path).toBe("priv/repo/migrations/20260101000000_backfill_status.exs")
    expect(migration?.evidence[0]).toContain("execute")
  })
})

describe("honesty: clean cases and unsupported stacks", () => {
  test("clean Tauri and Phoenix projects produce no finding", async () => {
    for (const project of [TAURI_CLEAN, PHOENIX_CLEAN]) {
      const result = await runStackAudit({ registry, detection: detectionInput(project), files: project })
      expect(result.findings).toEqual([])
    }
  })

  test("a Rust GUI framework without a pack stays unchecked, not clean", async () => {
    // egui has its own pack now; gpui still does not, so it is the row that
    // proves an absent pack is `unchecked` instead of a silent clean.
    const result = await runStackAudit({
      registry,
      detection: detectionInput(GPUI_PROJECT),
      files: GPUI_PROJECT,
    })
    const row = result.coverage.find((entry) => entry.id === "gpui")
    expect(row?.status).toBe("unchecked")
    expect(row?.reason).toContain("gpui")
    expect(result.findings).toEqual([])
  })
})

describe("matcher edge cases: state, closures and comprehensions", () => {
  function rule<T extends { id: string }>(rules: readonly T[], id: string): T {
    const found = rules.find((entry) => entry.id === id)
    if (!found) throw new Error(`${id} rule missing`)
    return found
  }

  test("the v1 allowlist rule does not carry regex state between files", () => {
    const capabilities = rule(TAURI_PACK.rules, "capabilities-all")
    const path = "src-tauri/tauri.conf.json"
    const long = `{\n  "build": { "beforeDevCommand": "${"x".repeat(120)}" },\n  "tauri": { "allowlist": { "all": true } }\n}\n`
    const short = '{\n  "tauri": { "allowlist": { "all": true } }\n}\n'
    expect(capabilities.match({ path, source: long })).toHaveLength(1)
    expect(capabilities.match({ path, source: short })).toHaveLength(1)
  })

  test("a capability file is judged by its permissions, not by an `all` key", () => {
    const capabilities = rule(TAURI_PACK.rules, "capabilities-all")
    const findings = capabilities.match({
      path: "src-tauri/capabilities/default.json",
      source: '{\n  "identifier": "default",\n  "windows": ["main"],\n  "all": true\n}\n',
    })
    expect(findings).toEqual([])
  })

  test("splitTopLevel keeps a closure arrow from breaking the argument split", () => {
    expect(splitTopLevel("posts, fn post -> Repo.get(post) end, :author")).toEqual([
      "posts",
      "fn post -> Repo.get(post) end",
      ":author",
    ])
    expect(splitTopLevel("Box<dyn Fn() -> bool>, name: String")).toEqual(["Box<dyn Fn() -> bool>", "name: String"])
  })

  test("a one-line `for ..., do:` comprehension with a per-element query is flagged", () => {
    const nplusone = rule(PHOENIX_PACK.rules, "ecto-n-plus-one")
    const findings = nplusone.match({
      path: "lib/app_web/live/feed_live.ex",
      source: "defp with_authors(posts) do\n  for post <- posts, do: Repo.preload(post, :author)\nend\n",
    })
    expect(findings).toHaveLength(1)
  })

  test("a wrapped `for ..., do:` comprehension is flagged and a query-free one is not", () => {
    const nplusone = rule(PHOENIX_PACK.rules, "ecto-n-plus-one")
    const wrapped = nplusone.match({
      path: "lib/app_web/live/feed_live.ex",
      source: "defp with_authors(posts) do\n  for post <- posts,\n      do: Repo.preload(post, :author)\nend\n",
    })
    expect(wrapped).toHaveLength(1)
    const clean = nplusone.match({
      path: "lib/app_web/live/feed_live.ex",
      source: "defp titles(posts) do\n  for post <- posts, do: post.title\nend\n",
    })
    expect(clean).toEqual([])
  })
})

describe("pack fixtures, boundary and report evidence", () => {
  test("Tauri and Phoenix rules fire on bad and stay silent on good", () => {
    for (const pack of [TAURI_PACK, PHOENIX_PACK]) {
      for (const rule of pack.rules) {
        expect(rule.match({ path: rule.examples.path, source: rule.examples.bad }).length).toBeGreaterThan(0)
        expect(rule.match({ path: rule.examples.path, source: rule.examples.good })).toEqual([])
      }
    }
  })

  test("the Tauri pack owns only the web-shell rules, not the Rust GUI rules", () => {
    expect(TAURI_PACK.rules.map((rule) => rule.id)).toEqual([
      "capabilities-all",
      "csp-disabled",
      "ipc-unvalidated",
    ])
    for (const rule of TAURI_PACK.rules) {
      expect(rule.id).not.toMatch(/unsafe|ffi|blocking|packag|bundle|notariz|a11y|dpi|ime/)
    }
  })

  test("the stack report carries detection evidence and rule evidence", async () => {
    const result = await runStackAudit({ registry, detection: detectionInput(TAURI_BAD), files: TAURI_BAD })
    const text = renderStackSection(result.coverage).join("\n")
    expect(text).toContain("## Stack packs")
    expect(text).toContain("| pack |")
    expect(text).toContain("`tauri`")
    expect(text).toContain("checked")
    expect(text).toContain("Cargo.toml declares tauri")
    expect(text).toContain("### Framework rule evidence")
    expect(text).toContain("stack/tauri/capabilities-all")
    expect(text).toContain("stack/tauri/csp-disabled")
    expect(text).toContain("stack/tauri/ipc-unvalidated")
  })
})
