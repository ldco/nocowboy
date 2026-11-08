/**
 * Run the real adapters over the clean corpus.
 *
 * The corpus declares files and expectations; this module is the only place
 * that turns them into findings. It uses the shipping scanners, not copies:
 * `scanBoundaryFiles` for trust boundaries, `scanSource` for language packs and
 * `auditContractTree` for registry drift. A case is scanned by exactly one
 * family, so a boundary case cannot be polluted by pack rules it never claimed.
 */

import type { ContractTree } from "../contract/files"
import { fileLanguage } from "../languages/detect"
import { createLanguagePackRegistry, scanSource } from "../languages/registry"
import type { AuditFinding } from "../finding"
import { scanBoundaryFiles } from "../rules/boundary"
import { auditContractTree } from "../rules/contract"
import { scanCodeQualitySources } from "../rules/code-quality"
import { CLEAN_CORPUS, type CorpusCase } from "./corpus"

export interface CorpusFinding {
  caseId: string
  finding: AuditFinding
}

export interface CorpusScan {
  cases: readonly CorpusCase[]
  findings: CorpusFinding[]
}

function contractTree(corpusCase: CorpusCase): ContractTree {
  return {
    root: "",
    paths: corpusCase.files.map((entry) => entry.path),
    files: corpusCase.files.map((entry) => ({ path: entry.path, source: entry.source })),
  }
}

/** Scan every case with the adapter family it declares. */
export async function scanCorpus(cases: readonly CorpusCase[] = CLEAN_CORPUS): Promise<CorpusScan> {
  const languages = [
    ...new Set(
      cases
        .filter((entry) => entry.kind === "pack")
        .flatMap((entry) => entry.files.map((source) => fileLanguage(source.path)?.language))
        .filter((language): language is string => typeof language === "string"),
    ),
  ].sort()
  const packs = new Map(
    languages.length === 0
      ? []
      : (await createLanguagePackRegistry().loadDetected(languages)).map((pack) => [pack.language, pack]),
  )

  const findings: CorpusFinding[] = []
  for (const corpusCase of cases) {
    if (corpusCase.kind === "boundary") {
      const result = scanBoundaryFiles(corpusCase.files)
      for (const finding of result.findings) findings.push({ caseId: corpusCase.id, finding })
      continue
    }
    if (corpusCase.kind === "contract") {
      const result = auditContractTree(contractTree(corpusCase), { allowlist: [], taskLinks: false })
      for (const finding of result.findings) findings.push({ caseId: corpusCase.id, finding })
      continue
    }
    if (corpusCase.kind === "quality") {
      const result = scanCodeQualitySources(corpusCase.files)
      for (const finding of result.findings) findings.push({ caseId: corpusCase.id, finding })
      continue
    }
    for (const source of corpusCase.files) {
      const language = fileLanguage(source.path)?.language
      const pack = language ? packs.get(language) : undefined
      if (!pack) continue
      for (const finding of scanSource(pack, source.path, source.source)) {
        findings.push({ caseId: corpusCase.id, finding })
      }
    }
  }
  return { cases, findings }
}

let defaultScan: Promise<CorpusScan> | undefined

/**
 * The shipped corpus scan, memoized. The corpus is immutable data, so one scan
 * per process is enough; the merge gate in `workflow.ts` must stay cheap.
 */
export function scanCleanCorpus(): Promise<CorpusScan> {
  defaultScan ??= scanCorpus(CLEAN_CORPUS)
  return defaultScan
}
