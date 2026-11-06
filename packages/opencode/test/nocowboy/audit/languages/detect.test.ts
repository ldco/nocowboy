import { afterEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import {
  detectLanguages,
  detectProjectLanguages,
  fileLanguage,
  listManifests,
  manifestLanguage,
} from "../../../../src/nocowboy/audit/languages/detect"

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "nocowboy-detect-"))
  roots.push(root)
  return root
}

function write(root: string, path: string, content = ""): void {
  const full = join(root, path)
  mkdirSync(dirname(full), { recursive: true })
  writeFileSync(full, content, "utf-8")
}

describe("detection by extension", () => {
  test("a TypeScript file selects the TypeScript pack", () => {
    const result = detectLanguages({ files: ["src/app.ts", "src/util.tsx"] })
    expect(result.languages).toEqual([{ language: "typescript", extensions: ["ts", "tsx"], manifests: [] }])
    expect(result.unsupported).toEqual([])
    expect(result.files).toBe(2)
  })

  test("the JS/TS family folds into one pack extension set", () => {
    expect(fileLanguage("src/legacy.js")).toEqual({ language: "typescript", extension: "js" })
    expect(fileLanguage("src/legacy.mjs")).toEqual({ language: "typescript", extension: "mjs" })
    expect(fileLanguage("src/view.jsx")).toEqual({ language: "typescript", extension: "jsx" })
  })

  test("non-code files do not prove a language", () => {
    const result = detectLanguages({
      files: ["README.md", "styles.css", "data.json", "config.yaml", "Cargo.lock"],
    })
    expect(result.languages).toEqual([])
    expect(result.unsupported).toEqual([])
  })
})

describe("detection by manifest", () => {
  test("manifests alone select a pack", () => {
    expect(manifestLanguage("pyproject.toml")).toBe("python")
    expect(manifestLanguage("nested/go.mod")).toBe("go")
    expect(manifestLanguage("src/Api/Service.csproj")).toBe("csharp")

    const result = detectLanguages({ manifests: ["pyproject.toml"] })
    expect(result.languages).toEqual([{ language: "python", extensions: [], manifests: ["pyproject.toml"] }])
    expect(result.unsupported).toEqual([])
  })

  test("a manifest without a pack is an explicit unsupported entry", () => {
    const result = detectLanguages({ manifests: ["Cargo.toml", "pom.xml", "src/Api/Service.csproj"] })
    expect(result.languages).toEqual([])
    expect(result.unsupported).toEqual([
      { language: "csharp", reason: "unsupported-language", source: "manifest", path: "src/Api/Service.csproj" },
      { language: "java", reason: "unsupported-language", source: "manifest", path: "pom.xml" },
      { language: "rust", reason: "unsupported-language", source: "manifest", path: "Cargo.toml" },
    ])
  })
})

describe("multilingual repositories", () => {
  test("extension and manifest signals select every relevant pack", () => {
    const result = detectLanguages({
      files: ["web/src/app.ts", "services/api/main.go", "tools/migrate.py"],
      manifests: ["package.json", "go.mod", "pyproject.toml"],
    })
    expect(result.languages.map((entry) => entry.language)).toEqual(["go", "python", "typescript"])
    expect(result.languages.find((entry) => entry.language === "go")!.manifests).toEqual(["go.mod"])
    expect(result.languages.find((entry) => entry.language === "typescript")!.extensions).toEqual(["ts"])
    expect(result.unsupported).toEqual([])
  })

  test("one language keeps both signals without duplicating the pack", () => {
    const result = detectLanguages({ files: ["main.go"], manifests: ["go.mod", "go.sum"] })
    expect(result.languages).toEqual([
      { language: "go", extensions: ["go"], manifests: ["go.mod", "go.sum"] },
    ])
  })
})

describe("unknown language coverage", () => {
  test("an unsupported extension is a coverage entry, not a silent clean result", () => {
    const result = detectLanguages({ files: ["src/main.rs", "native/lib.c", "src/unknown.xyz"] })
    expect(result.languages).toEqual([])
    expect(result.unsupported).toEqual([
      { language: "c", reason: "unsupported-language", source: "extension", path: "native/lib.c" },
      { language: "rust", reason: "unsupported-language", source: "extension", path: "src/main.rs" },
    ])
    // The critical distinction: empty findings with empty coverage is "clean".
    expect(result.languages.length + result.unsupported.length).toBeGreaterThan(0)
  })
})

describe("project directory detection", () => {
  test("manifest discovery skips ignored trees such as .nocowboy worktrees", () => {
    const root = tempRoot()
    write(root, "package.json", "{}")
    write(root, "web/app.ts", "export const value = 1\n")
    write(root, "service/go.mod", "module example.com/service\n")
    write(root, "service/main.go", "package main\n")
    write(root, ".nocowboy/worktrees/copy/pyproject.toml", "")
    write(root, ".nocowboy/worktrees/copy/script.py", "print('copy')\n")
    write(root, "node_modules/pkg/index.py", "print('vendored')\n")

    expect(listManifests(root)).toEqual(["package.json", "service/go.mod"])

    const result = detectProjectLanguages(root)
    expect(result.languages.map((entry) => entry.language)).toEqual(["go", "typescript"])
    expect(result.unsupported).toEqual([])
  })

  test("a real project with only Rust files reports unsupported coverage", () => {
    const root = tempRoot()
    write(root, "Cargo.toml", "[package]\nname = 'demo'\n")
    write(root, "src/main.rs", "fn main() {}\n")

    const result = detectProjectLanguages(root)
    expect(result.languages).toEqual([])
    expect(result.unsupported).toEqual([
      { language: "rust", reason: "unsupported-language", source: "extension", path: "src/main.rs" },
      { language: "rust", reason: "unsupported-language", source: "manifest", path: "Cargo.toml" },
    ])
  })
})
