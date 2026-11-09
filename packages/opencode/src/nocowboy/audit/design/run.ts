/**
 * Filesystem adapter for the design domain.
 *
 * The pure detector (`detect`) takes sources; this module is the only place
 * that reads a tree. It reuses the shared asset classifier, so the design pass
 * sees exactly the stylesheets the asset pass sees: fixtures, generated output
 * and the human backlog stay out of the scope, and an unreadable or oversized
 * stylesheet is named instead of dropped.
 *
 * Visual artifacts are not captured here: a browser is out of scope for the
 * deterministic pass. A caller that runs screenshots supplies `snapshots`; with
 * none supplied the visual-regression zone is `unchecked`, never clean.
 */

import { classifyAssetFiles, type UncheckedBucket } from "../rules/assets/classify"
import { usageCorpus } from "../rules/assets/scan-files"
import { detect } from "./detect"
import type {
  DesignReadFailure,
  DesignResult,
  DesignScopeExclusion,
  SourceFile,
  VisualSnapshot,
} from "./types"

const READ_REASONS: ReadonlySet<UncheckedBucket["reason"]> = new Set(["too-large", "unreadable"])
const SCOPE_REASONS: ReadonlySet<UncheckedBucket["reason"]> = new Set(["generated", "fixture", "backlog"])

export interface DesignAuditOptions {
  /** Explicit repository-relative stylesheet paths; defaults to the asset walk. */
  files?: readonly string[]
  /** Screenshot artifacts from an external visual runner. */
  snapshots?: readonly VisualSnapshot[]
  /** Restrict findings to these rule ids. */
  only?: readonly string[]
}

function readFailures(unchecked: ReadonlyMap<string, UncheckedBucket>): DesignReadFailure[] {
  const out: DesignReadFailure[] = []
  for (const bucket of unchecked.values()) {
    if (bucket.language !== "css" || !READ_REASONS.has(bucket.reason)) continue
    out.push({ reason: bucket.reason as DesignReadFailure["reason"], files: bucket.files, examples: bucket.examples })
  }
  return out.sort((left, right) => left.reason.localeCompare(right.reason))
}

function scopeExclusions(unchecked: ReadonlyMap<string, UncheckedBucket>): DesignScopeExclusion[] {
  const out: DesignScopeExclusion[] = []
  for (const bucket of unchecked.values()) {
    if (bucket.language !== "excluded" || !SCOPE_REASONS.has(bucket.reason)) continue
    out.push({ reason: bucket.reason as DesignScopeExclusion["reason"], files: bucket.files, examples: bucket.examples })
  }
  return out.sort((left, right) => left.reason.localeCompare(right.reason))
}

/**
 * Run the design pass over a repository tree.
 *
 * Deterministic: the walk is sorted, no clock is read and no browser is
 * launched. Findings are hypotheses about intent unless the fact is structural;
 * the coverage ledger and the unread/excluded lists are part of the result.
 */
export function runDesignAudit(root: string, options: DesignAuditOptions = {}): DesignResult {
  const classified = classifyAssetFiles({
    root,
    types: ["css"],
    ...(options.files ? { files: options.files } : {}),
  })

  const files: SourceFile[] = []
  for (const path of classified.groups.get("css") ?? []) {
    const source = classified.sources.get(path)
    if (source === undefined) continue
    files.push({ path, source })
  }

  // The shared corpus builder reads every markup/source/text file once; the
  // detector does not re-read the tree. An empty corpus cannot prove an unused
  // selector or token, so dead-CSS stays `unchecked` in that case.
  const corpus = usageCorpus(root, classified.candidates)
  const corpusAvailable = corpus.tokens.size > 0 || corpus.usedTokens.size > 0 || corpus.declaredTokens.size > 0

  const result = detect({
    files,
    ...(options.snapshots ? { snapshots: options.snapshots } : {}),
    ...(options.only ? { only: options.only } : {}),
    usage: corpus,
    corpusAvailable,
  })

  const unread = readFailures(classified.unchecked)
  const excluded = scopeExclusions(classified.unchecked)
  return {
    ...result,
    ...(unread.length > 0 ? { unread } : {}),
    ...(excluded.length > 0 ? { excluded } : {}),
  }
}
