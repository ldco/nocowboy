/**
 * Visual-regression comparison.
 *
 * The domain does not take screenshots: a browser is out of scope for the
 * deterministic pass. It owns the comparison interface. A snapshot with both
 * artifacts is compared — by RGBA bytes when they are supplied, by content
 * digest otherwise. A snapshot with a missing side is `unchecked` and named in
 * the coverage ledger; it is never rendered as a match.
 */

import type { AuditFinding } from "../finding"
import { DESIGN_RULE_IDS, type SnapshotArtifact, type UncoveredVisual, type VisualSnapshot } from "./types"
import { designFinding } from "./emit"

/** Pixel-difference ratio below this is treated as identical (anti-aliasing). */
export const VISUAL_DIFF_THRESHOLD = 0.001

export interface VisualCompareResult {
  findings: AuditFinding[]
  /** Snapshots with both artifacts and therefore a verdict. */
  compared: number
  /** Compared snapshots whose artifacts match. */
  matched: number
  /** Snapshots with at least one missing artifact. */
  uncovered: UncoveredVisual[]
  snapshots: number
}

function artifactReason(baseline: SnapshotArtifact | undefined, current: SnapshotArtifact | undefined): string | undefined {
  if (!baseline && !current) return "both baseline and current artifacts are missing"
  if (!baseline) return "baseline artifact is missing"
  if (!current) return "current artifact is missing"
  return undefined
}

function pixelRatio(baseline: SnapshotArtifact, current: SnapshotArtifact): number | undefined {
  const left = baseline.pixels
  const right = current.pixels
  if (!left || !right) return undefined
  if (left.length !== right.length || left.length === 0 || left.length % 4 !== 0) return undefined
  let different = 0
  for (let index = 0; index < left.length; index += 4) {
    if (
      left[index] !== right[index] ||
      left[index + 1] !== right[index + 1] ||
      left[index + 2] !== right[index + 2] ||
      left[index + 3] !== right[index + 3]
    ) {
      different += 1
    }
  }
  return different / (left.length / 4)
}

function dimensionsDiffer(baseline: SnapshotArtifact, current: SnapshotArtifact): string | undefined {
  const left = `${baseline.width ?? "?"}x${baseline.height ?? "?"}`
  const right = `${current.width ?? "?"}x${current.height ?? "?"}`
  if (baseline.width === undefined && baseline.height === undefined) return undefined
  if (current.width === undefined && current.height === undefined) return undefined
  if (baseline.width === current.width && baseline.height === current.height) return undefined
  return `${left} -> ${right}`
}

export function compareSnapshots(snapshots: readonly VisualSnapshot[]): VisualCompareResult {
  const findings: AuditFinding[] = []
  const uncovered: UncoveredVisual[] = []
  let compared = 0
  let matched = 0

  for (const snapshot of snapshots) {
    const reason = artifactReason(snapshot.baseline, snapshot.current)
    if (reason) {
      uncovered.push({ id: snapshot.id, path: snapshot.path, reason })
      continue
    }
    const baseline = snapshot.baseline as SnapshotArtifact
    const current = snapshot.current as SnapshotArtifact
    compared += 1

    const dimension = dimensionsDiffer(baseline, current)
    if (dimension) {
      findings.push(
        designFinding({
          ruleId: DESIGN_RULE_IDS.visualRegression,
          path: snapshot.path,
          line: 1,
          language: "any",
          message: `snapshot ${snapshot.id} changed size (${dimension})`,
          evidence: [`snapshot: ${snapshot.id}`, `dimensions: ${dimension}`],
          symbol: snapshot.id,
        }),
      )
      continue
    }

    const ratio = snapshot.diffRatio ?? pixelRatio(baseline, current)
    if (ratio !== undefined) {
      if (ratio > VISUAL_DIFF_THRESHOLD) {
        findings.push(
          designFinding({
            ruleId: DESIGN_RULE_IDS.visualRegression,
            path: snapshot.path,
            line: 1,
            language: "any",
            message: `snapshot ${snapshot.id} differs from the baseline in ${Math.round(ratio * 10000) / 100}% of pixels`,
            evidence: [`snapshot: ${snapshot.id}`, `pixel diff: ${Math.round(ratio * 10000) / 100}%`],
            symbol: snapshot.id,
          }),
        )
      } else {
        matched += 1
      }
      continue
    }

    if (baseline.digest !== current.digest) {
      findings.push(
        designFinding({
          ruleId: DESIGN_RULE_IDS.visualRegression,
          path: snapshot.path,
          line: 1,
          language: "any",
          message: `snapshot ${snapshot.id} differs from the baseline`,
          evidence: [`snapshot: ${snapshot.id}`, `baseline digest: ${baseline.digest}`, `current digest: ${current.digest}`],
          symbol: snapshot.id,
        }),
      )
      continue
    }
    matched += 1
  }

  return { findings, compared, matched, uncovered, snapshots: snapshots.length }
}
