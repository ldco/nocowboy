/**
 * Why a backlog import was refused, ticket by ticket.
 *
 * Refusing at the entrance is the only place the failure is cheap: a feature
 * imported without a runnable verify is refused by the merge queue and by the
 * completion audit, and admission never claims it, so a run spends hours of
 * parallel work and lands nothing (PM4 2026-11-14: 8 items, 2h22m, 0 merges).
 */

import { hasRunnableVerify } from "./verify"

/** The fields the refusal needs; `RoadmapFeature` satisfies this structurally. */
interface UnverifiableTicket {
  id: string
  title: string
}

export interface ImportRefusal {
  /** Feature ids the human must fix before the batch can be planned. */
  unverifiable: string[]
  /** What is wrong and how to fix it; shown in the import result. */
  message: string
}

/** `undefined` when every ticket is provable. */
export function refusalForUnverifiable(features: readonly UnverifiableTicket[]): ImportRefusal | undefined {
  const unprovable = features.filter((feature) => !hasRunnableVerify(feature))
  if (unprovable.length === 0) return undefined
  const list = unprovable.map((feature) => `  - ${feature.title} (${feature.id})`).join("\n")
  return {
    unverifiable: unprovable.map((feature) => feature.id),
    message: [
      `Import refused: ${unprovable.length} ticket(s) carry no runnable verify directive, so the merge queue would refuse them and the run would stall.`,
      list,
      "Add a section named Проверка or Verification with a fenced bash block, one runnable command per line, then import again. Nothing was written.",
    ].join("\n"),
  }
}
