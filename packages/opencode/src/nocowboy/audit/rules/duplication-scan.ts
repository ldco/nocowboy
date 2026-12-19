/**
 * Stream collection and rolling-hash candidates for the duplication rule.
 *
 * Pure helpers called by `detectDuplication`; splitting the scan loop out keeps
 * the public detector under the structure limits.
 */

import { join } from "node:path"
import { parseTokensForFile } from "@nocowboy/indexing"
import { isExcludedPath, normalizeAstTokens, SOURCE_EXTENSIONS } from "./duplication-tokens"

export interface TokenStream {
  path: string
  types: number[]
  lines: number[]
  endLines: number[]
}

export interface Candidate {
  aStream: number
  aStart: number
  bStream: number
  bStart: number
}

interface Occurrence {
  stream: number
  start: number
}

const HASH_BASE = 0x01000193

function windowHash(types: readonly number[], start: number, threshold: number): number {
  let hash = 0
  for (let offset = 0; offset < threshold; offset++) {
    hash = (Math.imul(hash, HASH_BASE) + types[start + offset]!) >>> 0
  }
  return hash
}

function rollHash(hash: number, outgoing: number, incoming: number, power: number): number {
  const withoutOutgoing = (hash - Math.imul(outgoing, power)) >>> 0
  return (Math.imul(withoutOutgoing, HASH_BASE) + incoming) >>> 0
}

export async function collectTokenStreams(
  root: string,
  discovered: readonly string[],
  patterns: readonly string[],
  threshold: number,
): Promise<{ streams: TokenStream[]; excludedFiles: number; tokens: number }> {
  const typeIds = new Map<string, number>()
  const intern = (type: string): number => {
    const existing = typeIds.get(type)
    if (existing !== undefined) return existing
    const id = typeIds.size
    typeIds.set(type, id)
    return id
  }

  const streams: TokenStream[] = []
  let excludedFiles = 0
  let tokens = 0

  for (const file of discovered) {
    if (!SOURCE_EXTENSIONS.some((extension) => file.endsWith(extension))) continue
    if (isExcludedPath(file, patterns)) {
      excludedFiles++
      continue
    }
    const raw = await parseTokensForFile(join(root, file))
    if (raw.length === 0) continue
    const normalized = normalizeAstTokens(raw)
    if (normalized.length < threshold) continue
    streams.push({
      path: file.replace(/\\/g, "/"),
      types: normalized.map((token) => intern(token.type)),
      lines: normalized.map((token) => token.line),
      endLines: normalized.map((token) => token.endLine),
    })
    tokens += normalized.length
  }

  return { streams, excludedFiles, tokens }
}

function addStreamWindows(
  buckets: Map<number, Occurrence[]>,
  streamIndex: number,
  types: readonly number[],
  threshold: number,
): void {
  let hash = windowHash(types, 0, threshold)
  let power = 1
  for (let index = 1; index < threshold; index++) power = Math.imul(power, HASH_BASE) >>> 0
  for (let start = 0; start + threshold <= types.length; start++) {
    if (start > 0) {
      hash = rollHash(hash, types[start - 1]!, types[start + threshold - 1]!, power)
    }
    const bucket = buckets.get(hash)
    if (bucket) bucket.push({ stream: streamIndex, start })
    else buckets.set(hash, [{ stream: streamIndex, start }])
  }
}

function buildBuckets(streams: readonly TokenStream[], threshold: number): Map<number, Occurrence[]> {
  const buckets = new Map<number, Occurrence[]>()
  for (let streamIndex = 0; streamIndex < streams.length; streamIndex++) {
    const types = streams[streamIndex]!.types
    if (types.length < threshold) continue
    addStreamWindows(buckets, streamIndex, types, threshold)
  }
  return buckets
}

function collectBucketCandidates(
  bucket: readonly Occurrence[],
  threshold: number,
  candidates: Candidate[],
): void {
  for (let index = 0; index < bucket.length; index++) {
    const a = bucket[index]!
    // Consecutive windows of the same block overlap; only the first window of
    // a run is a cluster anchor. This keeps bucket work proportional to the
    // number of copies instead of the square of the window count.
    const previous = index > 0 ? bucket[index - 1]! : undefined
    if (previous && previous.stream === a.stream && a.start - previous.start < threshold) continue
    let next = index + 1
    while (next < bucket.length) {
      const b = bucket[next]!
      if (b.stream !== a.stream || b.start - a.start >= threshold) {
        candidates.push({ aStream: a.stream, aStart: a.start, bStream: b.stream, bStart: b.start })
        break
      }
      next++
    }
  }
}

function extractCandidates(buckets: ReadonlyMap<number, readonly Occurrence[]>, threshold: number): Candidate[] {
  const candidates: Candidate[] = []
  for (const bucket of buckets.values()) {
    if (bucket.length < 2) continue
    collectBucketCandidates(bucket, threshold, candidates)
  }
  return candidates
}

export function collectCandidates(streams: readonly TokenStream[], threshold: number): Candidate[] {
  const candidates = extractCandidates(buildBuckets(streams, threshold), threshold)
  candidates.sort(
    (left, right) =>
      left.aStream - right.aStream ||
      left.aStart - right.aStart ||
      left.bStream - right.bStream ||
      left.bStart - right.bStart,
  )
  return candidates
}
