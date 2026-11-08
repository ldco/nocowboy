/**
 * P2 local StackPack loading.
 *
 * A developer extends the audit without touching core code: drop
 * `<root>/.nocowboy/audit/stacks/<id>/stack.json` with detection, declarative
 * rules, a semantic prompt recipe and a corpus. This module compiles that JSON
 * into the same `StackPack` the shipped packs use, so the same registry and the
 * same conformance suite gate it. No module is imported from the pack directory
 * and no network is touched: a rule is a regex, not arbitrary code.
 *
 * A pack that cannot be read is not registered; its error is returned so the
 * run can report it `unchecked` instead of silently skipping the extension.
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { FINDING_DETECTORS, FINDING_SEVERITIES, type FindingDetector, type FindingSeverity } from "../finding"
import { sourceMatches } from "./match"
import { runStackConformance } from "./conformance"
import type { StackCatalogEntry } from "./catalog"
import {
  STACK_PRIORITIES,
  type StackCorpus,
  type StackCorpusCleanCase,
  type StackCorpusDefectCase,
  type StackCorpusFile,
  type StackDetectionSpec,
  type StackKind,
  type StackPack,
  type StackPackLoader,
  type StackPriority,
  type StackPromptRecipe,
  type StackRule,
  type StackRuleDescriptor,
} from "./types"

/** Directory (relative to a repository root) that holds P2 local packs. */
export const LOCAL_STACKS_DIR = join(".nocowboy", "audit", "stacks")

export class LocalStackPackError extends Error {
  readonly packId: string

  constructor(packId: string, message: string) {
    super(`local stack pack ${packId}: ${message}`)
    this.name = "LocalStackPackError"
    this.packId = packId
  }
}

export interface LocalStackDiscoveryError {
  id: string
  message: string
}

export interface LocalStackDiscovery {
  ids: string[]
  loaders: StackPackLoader[]
  /** Catalogue-shaped rows so detection sees the local pack. */
  entries: StackCatalogEntry[]
  errors: LocalStackDiscoveryError[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function fail(id: string, message: string): never {
  throw new LocalStackPackError(id, message)
}

function strings(value: unknown, id: string, field: string): string[] {
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string" || entry.trim() === "")) {
    fail(id, `${field} must be an array of non-empty strings`)
  }
  return value as string[]
}

function detectionOf(raw: unknown, id: string): StackDetectionSpec {
  if (!isRecord(raw)) fail(id, "detection must be an object")
  return {
    dependencies: raw.dependencies === undefined ? [] : strings(raw.dependencies, id, "detection.dependencies"),
    configFiles: raw.configFiles === undefined ? [] : strings(raw.configFiles, id, "detection.configFiles"),
    conventions: raw.conventions === undefined ? [] : strings(raw.conventions, id, "detection.conventions"),
  }
}

function promptOf(raw: unknown, id: string): StackPromptRecipe {
  if (!isRecord(raw)) fail(id, "semantic must be an object")
  return {
    focus: strings(raw.focus, id, "semantic.focus"),
    idioms: strings(raw.idioms, id, "semantic.idioms"),
    contextRecipe: strings(raw.contextRecipe, id, "semantic.contextRecipe"),
  }
}

function corpusFile(raw: unknown, id: string, where: string): StackCorpusFile {
  if (!isRecord(raw)) fail(id, `${where} must be an object`)
  if (typeof raw.path !== "string" || raw.path.trim() === "") fail(id, `${where}.path must be a non-empty string`)
  if (typeof raw.source !== "string") fail(id, `${where}.source must be a string`)
  return { path: raw.path, source: raw.source }
}

function corpusOf(raw: unknown, id: string): StackCorpus {
  if (!isRecord(raw)) fail(id, "corpus must be an object")
  const cleanRaw = raw.clean
  const defectRaw = raw.defect
  if (!Array.isArray(cleanRaw)) fail(id, "corpus.clean must be an array")
  if (!Array.isArray(defectRaw)) fail(id, "corpus.defect must be an array")

  const clean: StackCorpusCleanCase[] = cleanRaw.map((entry, index) => {
    if (!isRecord(entry)) fail(id, `corpus.clean[${index}] must be an object`)
    if (typeof entry.id !== "string" || entry.id.trim() === "") fail(id, `corpus.clean[${index}].id is required`)
    if (!Array.isArray(entry.files)) fail(id, `corpus.clean[${index}].files must be an array`)
    return {
      id: entry.id,
      files: entry.files.map((file, fileIndex) => corpusFile(file, id, `corpus.clean[${index}].files[${fileIndex}]`)),
    }
  })

  const defect: StackCorpusDefectCase[] = defectRaw.map((entry, index) => {
    if (!isRecord(entry)) fail(id, `corpus.defect[${index}] must be an object`)
    if (typeof entry.id !== "string" || entry.id.trim() === "") fail(id, `corpus.defect[${index}].id is required`)
    if (!Array.isArray(entry.files)) fail(id, `corpus.defect[${index}].files must be an array`)
    if (!Array.isArray(entry.expected)) fail(id, `corpus.defect[${index}].expected must be an array`)
    const expected = entry.expected.map((expectation, expectIndex) => {
      if (!isRecord(expectation)) fail(id, `corpus.defect[${index}].expected[${expectIndex}] must be an object`)
      if (typeof expectation.ruleId !== "string" || expectation.ruleId.trim() === "") {
        fail(id, `corpus.defect[${index}].expected[${expectIndex}].ruleId is required`)
      }
      if (typeof expectation.path !== "string" || expectation.path.trim() === "") {
        fail(id, `corpus.defect[${index}].expected[${expectIndex}].path is required`)
      }
      return { ruleId: expectation.ruleId, path: expectation.path }
    })
    return {
      id: entry.id,
      files: entry.files.map((file, fileIndex) => corpusFile(file, id, `corpus.defect[${index}].files[${fileIndex}]`)),
      expected,
    }
  })

  return { clean, defect }
}

function severityOf(value: unknown, id: string): FindingSeverity {
  if (typeof value !== "string" || !(FINDING_SEVERITIES as readonly string[]).includes(value)) {
    fail(id, `rule severity must be one of ${FINDING_SEVERITIES.join(", ")}`)
  }
  return value as FindingSeverity
}

function detectorOf(value: unknown, id: string): FindingDetector {
  if (value === undefined) return "deterministic"
  if (typeof value !== "string" || !(FINDING_DETECTORS as readonly string[]).includes(value)) {
    fail(id, `rule detector must be one of ${FINDING_DETECTORS.join(", ")}`)
  }
  return value as FindingDetector
}

function pathPredicate(value: unknown, id: string, ruleId: string): ((path: string) => boolean) {
  if (value === undefined) return () => true
  if (typeof value !== "string" || value.trim() === "") fail(id, `rule ${ruleId}.path must be a non-empty string`)
  let compiled: RegExp
  try {
    compiled = new RegExp(value)
  } catch (error) {
    fail(id, `rule ${ruleId}.path is not a valid regex: ${error instanceof Error ? error.message : String(error)}`)
  }
  return (path) => compiled.test(path)
}

function ruleOf(raw: unknown, id: string, index: number): StackRule {
  if (!isRecord(raw)) fail(id, `rules[${index}] must be an object`)
  if (typeof raw.id !== "string" || !/^[a-z0-9][a-z0-9-]*$/.test(raw.id)) {
    fail(id, `rules[${index}].id must be a lowercase kebab-case id`)
  }
  const ruleId = raw.id
  if (typeof raw.message !== "string" || raw.message.trim() === "") fail(id, `rule ${ruleId}.message is required`)
  if (typeof raw.scope !== "string" || raw.scope.trim() === "") fail(id, `rule ${ruleId}.scope is required`)
  if (typeof raw.rationale !== "string" || raw.rationale.trim() === "") fail(id, `rule ${ruleId}.rationale is required`)
  if (typeof raw.fix !== "string" || raw.fix.trim() === "") fail(id, `rule ${ruleId}.fix is required`)
  if (typeof raw.pattern !== "string" || raw.pattern.trim() === "") fail(id, `rule ${ruleId}.pattern is required`)
  let flags = "g"
  if (raw.flags !== undefined) {
    const parsed = strings([raw.flags], id, `rule ${ruleId}.flags`)
    flags = parsed[0] ?? "g"
  }
  let compiled: RegExp
  try {
    compiled = new RegExp(raw.pattern, flags.includes("g") ? flags : `${flags}g`)
  } catch (error) {
    fail(id, `rule ${ruleId}.pattern is not a valid regex: ${error instanceof Error ? error.message : String(error)}`)
  }
  const accept = pathPredicate(raw.path, id, ruleId)
  const examplesRaw = raw.examples
  if (!isRecord(examplesRaw)) fail(id, `rule ${ruleId}.examples must be an object`)
  if (typeof examplesRaw.path !== "string" || examplesRaw.path.trim() === "") {
    fail(id, `rule ${ruleId}.examples.path is required`)
  }
  if (typeof examplesRaw.bad !== "string" || examplesRaw.bad.trim() === "") {
    fail(id, `rule ${ruleId}.examples.bad is required`)
  }
  if (typeof examplesRaw.good !== "string" || examplesRaw.good.trim() === "") {
    fail(id, `rule ${ruleId}.examples.good is required`)
  }
  return {
    id: ruleId,
    version: "1.0.0",
    severity: severityOf(raw.severity, id),
    detector: detectorOf(raw.detector, id),
    scope: raw.scope,
    message: raw.message,
    match: (file) => (accept(file.path) ? sourceMatches(file.source, compiled) : []),
    examples: { path: examplesRaw.path, bad: examplesRaw.bad, good: examplesRaw.good },
    rationale: raw.rationale,
    fix: raw.fix,
    source: typeof raw.source === "string" && raw.source.trim() !== "" ? raw.source : `local stack pack ${id}`,
  }
}

function ruleDescriptors(pack: StackPack): StackRuleDescriptor[] {
  return pack.rules.map((rule) => ({
    id: rule.id,
    version: rule.version,
    severity: rule.severity,
    detector: rule.detector,
    scope: rule.scope,
    language: pack.language,
  }))
}

/** Compile one `stack.json` value into a StackPack. */
export function compileLocalStackPack(raw: unknown, directoryId: string): StackPack {
  const id = directoryId.trim().toLowerCase()
  if (!id) fail(directoryId, "directory id is empty")
  if (!isRecord(raw)) fail(id, "stack.json must contain an object")
  if (typeof raw.id !== "string" || raw.id.trim().toLowerCase() !== id) {
    fail(id, `id must match the directory name (${directoryId})`)
  }
  if (typeof raw.title !== "string" || raw.title.trim() === "") fail(id, "title is required")
  if (typeof raw.language !== "string" || raw.language.trim() === "") fail(id, "language is required")
  if (!Array.isArray(raw.frameworks) || raw.frameworks.length === 0) fail(id, "frameworks must be a non-empty array")
  const priority: StackPriority = raw.priority === undefined ? "P2" : (raw.priority as StackPriority)
  if (!(STACK_PRIORITIES as readonly string[]).includes(priority)) fail(id, `invalid priority: ${String(raw.priority)}`)
  if (priority !== "P2") fail(id, "a local pack must declare priority P2")
  const kind: StackKind = raw.kind === undefined ? "framework" : (raw.kind as StackKind)
  if (!["framework", "library", "runtime"].includes(kind)) fail(id, `invalid kind: ${String(raw.kind)}`)
  if (!Array.isArray(raw.rules) || raw.rules.length === 0) fail(id, "rules must be a non-empty array")
  const rules = raw.rules.map((entry, index) => ruleOf(entry, id, index))

  const pack: StackPack = {
    id,
    title: raw.title,
    language: raw.language.trim().toLowerCase(),
    frameworks: raw.frameworks.map((entry) => {
      if (typeof entry !== "string" || entry.trim() === "") fail(id, "frameworks must contain non-empty strings")
      return entry
    }),
    priority,
    kind,
    detection: detectionOf(raw.detection, id),
    rules,
    semantic: promptOf(raw.semantic, id),
    corpus: corpusOf(raw.corpus, id),
    source: typeof raw.source === "string" && raw.source.trim() !== "" ? raw.source : `local stack pack ${id}`,
    version: "1.0.0",
  }
  return pack
}

function localEntry(pack: StackPack): StackCatalogEntry {
  return {
    id: pack.id,
    title: pack.title,
    language: pack.language,
    frameworks: pack.frameworks,
    priority: "P2",
    kind: pack.kind,
    implemented: true,
    detection: pack.detection,
    rules: ruleDescriptors(pack),
    source: pack.source,
    version: pack.version,
  }
}

/**
 * Discover P2 packs under `<root>/.nocowboy/audit/stacks/<id>/stack.json`.
 * A broken pack is returned in `errors` and is not registered; a read error
 * never crashes the audit.
 */
export function discoverLocalStackPacks(root: string): LocalStackDiscovery {
  const base = join(root, LOCAL_STACKS_DIR)
  const empty: LocalStackDiscovery = { ids: [], loaders: [], entries: [], errors: [] }
  if (!existsSync(base)) return empty

  let directories: string[]
  try {
    directories = readdirSync(base).sort()
  } catch (error) {
    return {
      ids: [],
      loaders: [],
      entries: [],
      errors: [{ id: "local-stacks", message: error instanceof Error ? error.message : String(error) }],
    }
  }

  const discovery: LocalStackDiscovery = { ids: [], loaders: [], entries: [], errors: [] }
  for (const directory of directories) {
    const full = join(base, directory)
    let isDirectory = false
    try {
      isDirectory = statSync(full).isDirectory()
    } catch {
      // An unreadable entry cannot be a pack directory.
      isDirectory = false
    }
    if (!isDirectory) continue

    const id = directory.toLowerCase()
    const file = join(full, "stack.json")
    if (!existsSync(file)) {
      discovery.errors.push({ id, message: `missing ${join(LOCAL_STACKS_DIR, directory, "stack.json")}` })
      continue
    }
    let pack: StackPack
    try {
      const raw = JSON.parse(readFileSync(file, "utf-8")) as unknown
      pack = compileLocalStackPack(raw, directory)
    } catch (error) {
      discovery.errors.push({ id, message: error instanceof Error ? error.message : String(error) })
      continue
    }
    // A local pack is held to the same gate as a shipped one at discovery time,
    // so a pack that can never pass conformance is not even registered and the
    // run reports it `unchecked` instead of silently ignoring it.
    const issues = runStackConformance({ pack })
    if (issues.length > 0) {
      discovery.errors.push({
        id,
        message: issues.map((issue) => `[${issue.check}] ${issue.detail}`).join("; "),
      })
      continue
    }
    discovery.ids.push(id)
    discovery.entries.push(localEntry(pack))
    discovery.loaders.push({ id, load: async () => pack })
  }
  discovery.ids.sort()
  discovery.entries.sort((left, right) => left.id.localeCompare(right.id))
  discovery.errors.sort((left, right) => left.id.localeCompare(right.id))
  return discovery
}
