import * as fs from "node:fs"
import * as path from "node:path"

export interface FileEntry {
  file: string
  lines: number
  size: number
  imports: string[]
  exports: string[]
}

const SKIP_DIRS = new Set(["node_modules", ".git", "dist", ".turbo", "__pycache__", ".next", "target", "build", ".output", ".cache"])
const SKIP_FILES = new Set([".DS_Store", "package-lock.json", "bun.lockb", "yarn.lock", "pnpm-lock.yaml"])
const CODE_EXTENSIONS = new Set([
  ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs",
  ".py", ".rs", ".go", ".java", ".kt", ".swift",
  ".c", ".cpp", ".h", ".hpp", ".cs", ".rb",
  ".vue", ".svelte", ".astro", ".css", ".scss",
  ".sql", ".graphql", ".proto", ".yaml", ".yml",
  ".toml", ".json", ".md", ".sh", ".bash", ".zsh",
  ".html", ".xml", ".svg",
])

const MAX_FILES = 500

function isSourceFile(name: string): boolean {
  return CODE_EXTENSIONS.has(path.extname(name).toLowerCase())
}

function shouldSkipDir(name: string): boolean {
  return SKIP_DIRS.has(name) || name.startsWith(".")
}

function collectImports(content: string): string[] {
  const importRegex = /(?:^|\n)(?:import\s+.*?from\s+["']([^"']+)["']|require\s*\(\s*["']([^"']+)["']\s*\)|from\s+["']([^"']+)["']\s+import|use\s+([^;\n]+))/g
  const imports: string[] = []
  let m
  while ((m = importRegex.exec(content)) !== null) {
    const raw = [m[1], m[2], m[3], m[4]].find((part) => part) ?? ""
    const imp = raw.trim().split("/").pop()?.split(".")[0] || ""
    if (imp && !imports.includes(imp)) imports.push(imp)
  }
  return imports
}

function collectExports(content: string): string[] {
  const exportRegex = /(?:^|\n)(?:export\s+(?:default\s+)?(?:class|function|const|let|var|interface|type|enum|async\s+function)\s+(\w+)|module\.exports\s*=\s*(\w+)|pub\s+(?:fn|struct|enum|trait|mod)\s+(\w+))/g
  const exports: string[] = []
  let m
  while ((m = exportRegex.exec(content)) !== null) {
    const exp = [m[1], m[2], m[3]].find((part) => part)
    if (exp && !exports.includes(exp)) exports.push(exp)
  }
  return exports
}

function readEntry(root: string, filePath: string): FileEntry | undefined {
  try {
    const content = fs.readFileSync(filePath, "utf-8")
    return {
      file: path.relative(root, filePath),
      lines: content.split("\n").length,
      size: content.length,
      imports: collectImports(content).slice(0, 5),
      exports: collectExports(content).slice(0, 10),
    }
  } catch {
    return undefined
  }
}

function walk(dir: string, root: string, entries: FileEntry[], onFile: (filePath: string) => void): void {
  if (entries.length >= MAX_FILES) return
  let items: fs.Dirent[]
  try {
    items = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }

  for (const item of items) {
    if (entries.length >= MAX_FILES) return
    const fullPath = path.join(dir, item.name)
    if (item.isDirectory()) {
      if (!shouldSkipDir(item.name)) walk(fullPath, root, entries, onFile)
    } else if (item.isFile() && isSourceFile(item.name) && !SKIP_FILES.has(item.name)) {
      onFile(fullPath)
    }
  }
}

export function scanDirectory(root: string): FileEntry[] {
  const entries: FileEntry[] = []
  walk(root, root, entries, (filePath) => {
    const entry = readEntry(root, filePath)
    if (entry) entries.push(entry)
  })
  return entries.sort((a, b) => b.lines - a.lines)
}
