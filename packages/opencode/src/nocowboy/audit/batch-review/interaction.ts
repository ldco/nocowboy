/**
 * The interaction surface of one batch.
 *
 * A batch is worth an LLM review only when its items can affect each other.
 * Four independent signals decide that, and every one of them is recorded —
 * a skipped review always carries its reason instead of silence:
 *
 *   - shared file        (a path two items both change);
 *   - shared one-hop neighbour (a file one item changes and the other imports);
 *   - shared contract    (type / route / schema / i18n / permission / config /
 *                         event key both items touch, even in disjoint files);
 *   - declared dependency (`depends_on` between items).
 *
 * File and neighbour overlap come from `roadmap/touch-map.ts`, the single
 * source of the deterministic touch map. This module adds nothing to that rule:
 * it only adds the contract signal and the skip reason.
 */

import {
  buildTouchMap,
  interactionSurface,
  type InteractionSurface,
  type TouchItemInput,
} from "@/nocowboy/roadmap/touch-map"
import { contractOverlaps, type ContractEntry, type ContractOverlap } from "./contracts"

/** One item of the batch, as far as the interaction surface is concerned. */
export interface BatchInteractionItem {
  id: string
  /** Repository-relative paths the item changed. */
  changed: readonly string[]
  /** Declared zone from the ticket; `roadmap/touch-map.ts` owns the parsing. */
  declared?: readonly string[]
  /** Declared `depends_on` ids. */
  dependsOn?: readonly string[]
  /** Contracts the item's diff adds or removes. */
  contracts?: readonly ContractEntry[]
}

/** What the batch-review must know before it spends a token. */
export interface BatchInteraction {
  /** True when at least one signal above fired. */
  present: boolean
  /**
   * Stable, human-readable reasons. `["no interaction surface"]` for a skip;
   * otherwise one line per signal that fired.
   */
  reasons: string[]
  /** The signals that were actually evaluated, so a skip cannot hide one. */
  checked: string[]
  /** Deterministic touch map windows, ordered as in `roadmap/touch-map.ts`. */
  surface: InteractionSurface
  /** Contract keys changed by more than one item. */
  contracts: ContractOverlap[]
  /** Overlapping pairs with their reasons, for the verdict. */
  pairs: Array<{ a: string; b: string; reasons: string[] }>
}

export const INTERACTION_SIGNALS = [
  "shared file",
  "shared neighbor",
  "shared contract",
  "declared dependency",
] as const

export const NO_INTERACTION_REASON = "no interaction surface"

export interface AnalyzeInteractionOptions {
  items: readonly BatchInteractionItem[]
  /**
   * One-hop import neighbours per file, both directions. Omitted means the
   * caller had no graph; the neighbour signal is then recorded as not observed
   * rather than reported as absent.
   */
  neighbors?: Readonly<Record<string, readonly string[]>>
}

/**
 * Compute the batch's interaction surface. Pure and deterministic: the same
 * items and neighbours always produce the same surface and the same reasons.
 */
function checkedSignals(neighbors: AnalyzeInteractionOptions["neighbors"]): string[] {
  const checked: string[] = ["shared file", "shared contract", "declared dependency"]
  if (neighbors !== undefined) checked.splice(1, 0, "shared neighbor")
  return checked
}

function mapInputs(items: readonly BatchInteractionItem[]): TouchItemInput[] {
  return items.map((item) => ({
    id: item.id,
    changed: [...item.changed],
    ...(item.declared ? { declared: [...item.declared] } : {}),
    ...(item.dependsOn ? { dependsOn: [...item.dependsOn] } : {}),
  }))
}

type PairMap = Map<string, { a: string; b: string; reasons: string[] }>

function addPairReason(pairs: PairMap, a: string, b: string, reason: string): void {
  const key = `${a}\u0000${b}`
  const pair = pairs.get(key) ?? { a, b, reasons: [] }
  if (!pair.reasons.includes(reason)) pair.reasons.push(reason)
  pairs.set(key, pair)
}

function addSurfacePairs(pairs: PairMap, overlaps: InteractionSurface["overlaps"]): void {
  for (const overlap of overlaps) addPairReason(pairs, overlap.a, overlap.b, overlap.reason)
}

function addContractPairs(pairs: PairMap, contracts: ContractOverlap[]): void {
  for (const overlap of contracts) {
    const ids = overlap.items.map((entry) => entry.id)
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        const a = ids[i]
        const b = ids[j]
        if (!a || !b) continue
        const [left, right] = a < b ? [a, b] : [b, a]
        addPairReason(pairs, left, right, `shared contract: ${overlap.kind}:${overlap.key}`)
      }
    }
  }
}

function collectReasons(overlaps: InteractionSurface["overlaps"], contracts: readonly ContractOverlap[]): string[] {
  const reasons: string[] = []
  for (const overlap of overlaps) {
    const files = overlap.files.length > 0 ? ` (${overlap.files.join(", ")})` : ""
    reasons.push(`${overlap.reason}: ${overlap.a} <-> ${overlap.b}${files}`)
  }
  for (const overlap of contracts) {
    reasons.push(
      `shared contract ${overlap.kind}:${overlap.key} (${overlap.items.map((entry) => entry.id).join(", ")})`,
    )
  }
  return reasons
}

function sortPairs(pairs: PairMap): BatchInteraction["pairs"] {
  return [...pairs.values()].sort((left, right) =>
    left.a === right.a ? left.b.localeCompare(right.b) : left.a.localeCompare(right.a),
  )
}

export function analyzeInteraction(options: AnalyzeInteractionOptions): BatchInteraction {
  const items = options.items
  const checked = checkedSignals(options.neighbors)
  const emptySurface: InteractionSurface = { version: 1, windows: items.map((item) => [item.id]), overlaps: [] }
  if (items.length < 2) {
    const contracts = contractOverlaps(items.map((item) => ({ id: item.id, contracts: item.contracts ?? [] })))
    return {
      present: false,
      reasons: ["batch has a single item"],
      checked,
      surface: emptySurface,
      contracts,
      pairs: [],
    }
  }

  const map = buildTouchMap({
    items: mapInputs(items),
    ...(options.neighbors ? { neighbors: options.neighbors } : {}),
    width: items.length,
  })
  const surface = interactionSurface(map)
  const contracts = contractOverlaps(items.map((item) => ({ id: item.id, contracts: item.contracts ?? [] })))

  const pairs: PairMap = new Map()
  addSurfacePairs(pairs, surface.overlaps)
  addContractPairs(pairs, contracts)
  const reasons = collectReasons(surface.overlaps, contracts)
  const orderedPairs = sortPairs(pairs)
  if (reasons.length === 0) {
    return { present: false, reasons: [NO_INTERACTION_REASON], checked, surface, contracts, pairs: orderedPairs }
  }
  return { present: true, reasons, checked, surface, contracts, pairs: orderedPairs }
}
