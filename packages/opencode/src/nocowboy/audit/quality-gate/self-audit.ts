/**
 * The release gate measured on the running repository.
 *
 * The release artifact must contain the audit's own quality measurement, not a
 * number copied from a previous release. This module runs the deterministic
 * corpus and the pack corpora once per process (they are static inputs, so the
 * cache cannot hide a change within a run) and reads the stored trend from the
 * tree being audited. It never writes the trend: recording belongs to the
 * release command, so generating a report twice cannot move a baseline.
 */

import type { AuditFinding } from "../finding"
import { runSemanticCorpus, type SemanticCorpusRun } from "../semantic/corpus"
import type { QualityTargets } from "./core"
import {
  createFileQualityBaselineStore,
  qualityBaselinePath,
  type QualityBaselineRecord,
} from "./baseline"
import { measureStackCorpus, type StackCorpusReport } from "./stack-corpus"
import { evaluateReleaseQualityGate, type ReleaseQualityGate } from "./release"
import type { ArtifactMeasurement } from "./profiles"

let corpusCache: Promise<SemanticCorpusRun> | undefined
let stackCache: Promise<StackCorpusReport> | undefined

/** The corpus run shared by every self-audit in one process. */
export function selfAuditCorpusRun(): Promise<SemanticCorpusRun> {
  corpusCache ??= runSemanticCorpus()
  return corpusCache
}

/** The pack-corpus measurement shared by every self-audit in one process. */
export function selfAuditStackCorpus(root?: string): Promise<StackCorpusReport> {
  stackCache ??= measureStackCorpus(root ? { root } : {})
  return stackCache
}

export interface SelfAuditOptions {
  root: string
  targets?: QualityTargets
  confirmedFindings?: readonly AuditFinding[]
  artifacts?: readonly ArtifactMeasurement[]
  /** Test seam: replace the corpus/pack runs. */
  run?: SemanticCorpusRun
  stackCorpus?: StackCorpusReport
  /** Test seam: replace the stored history. */
  history?: readonly QualityBaselineRecord[]
}

/**
 * Build the self-audit verdict for one tree. A malformed trend file is not
 * swallowed: the gate fails with the parse error, because a release that lost
 * its trend cannot claim "no regression".
 */
export async function buildSelfAuditGate(options: SelfAuditOptions): Promise<ReleaseQualityGate> {
  const run = options.run ?? (await selfAuditCorpusRun())
  const stackCorpus = options.stackCorpus ?? (await selfAuditStackCorpus(options.root))
  let history = options.history ?? []
  let baselineError: string | undefined
  if (!options.history) {
    try {
      history = createFileQualityBaselineStore(qualityBaselinePath(options.root)).load()
    } catch (error) {
      history = []
      baselineError = `stored trend is unreadable: ${error instanceof Error ? error.message : String(error)}`
    }
  }
  return evaluateReleaseQualityGate({
    run,
    stackCorpus,
    ...(options.targets ? { targets: options.targets } : {}),
    history,
    ...(options.confirmedFindings ? { confirmedFindings: options.confirmedFindings } : {}),
    ...(options.artifacts ? { artifacts: options.artifacts } : {}),
    ...(baselineError ? { baselineError } : {}),
  })
}
