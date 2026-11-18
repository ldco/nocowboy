/**
 * The deterministic post-merge audit and the conflict-file reader.
 *
 * Both are pure: they turn git output and git facts into a verdict, so the
 * finish stages can decide to roll back without owning any of the measurement.
 */

export interface AuditCheck {
  name: string
  ok: boolean
  detail?: string
}

export interface MergeAudit {
  ok: boolean
  checks: AuditCheck[]
}

/**
 * Deterministic post-merge audit of the merge itself (not the feature's
 * behaviour — that is the roadmap-wide audit). A fast-forward merge must leave
 * HEAD exactly on the branch tip and the same tree; a mismatch means the merge
 * did not land what the branch contained, so the trunk is rolled back.
 */
export function evaluateMergeAudit(input: {
  head: string
  branchTip: string
  ancestor: boolean
  treeEqual: boolean
  trunkDirty: string[]
  /**
   * A retry after an interrupted cleanup finds the branch already merged. The
   * trunk may legitimately have moved on, so "HEAD is the branch tip" and
   * "tree equals branch" no longer apply — only history and cleanliness do.
   */
  alreadyMerged?: boolean
}): MergeAudit {
  const checks: AuditCheck[] = input.alreadyMerged
    ? [
        { name: "branch-in-trunk-history", ok: input.ancestor },
        ...(input.trunkDirty.length > 0
          ? [{ name: "trunk-clean-after-merge", ok: false, detail: input.trunkDirty.join(", ") } satisfies AuditCheck]
          : [{ name: "trunk-clean-after-merge", ok: true } satisfies AuditCheck]),
      ]
    : [
        { name: "head-is-branch-tip", ok: input.head === input.branchTip, detail: `${input.head.slice(0, 12)} vs ${input.branchTip.slice(0, 12)}` },
        { name: "branch-in-trunk-history", ok: input.ancestor },
        { name: "tree-matches-branch", ok: input.treeEqual },
        ...(input.trunkDirty.length > 0
          ? [{ name: "trunk-clean-after-merge", ok: false, detail: input.trunkDirty.join(", ") } satisfies AuditCheck]
          : [{ name: "trunk-clean-after-merge", ok: true } satisfies AuditCheck]),
      ]
  return { ok: checks.every((check) => check.ok), checks }
}

/** Files named in a rebase/merge failure, deduped. */
export function conflictsFromOutput(text: string): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  const add = (file: string) => {
    const value = file.trim()
    if (!value || seen.has(value)) return
    seen.add(value)
    out.push(value)
  }
  for (const line of text.split("\n")) {
    const plain = /Merge conflict in (.+?)\s*$/.exec(line.trim())
    if (plain) {
      add(plain[1])
      continue
    }
    const tagged = /CONFLICT \([^)]*\):\s*(.+?)(?:\s+(?:deleted|modified|added|renamed)\b.*)?$/.exec(line.trim())
    if (tagged) add(tagged[1])
  }
  return out
}
