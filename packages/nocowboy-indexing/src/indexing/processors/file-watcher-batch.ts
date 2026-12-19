import type { FileProcessingResult, PointStruct } from "../interfaces"

interface ChunkProcessingState {
  batchResults: FileProcessingResult[]
  pointsForBatchUpsert: PointStruct[]
  successfullyProcessedForUpsert: Array<{ path: string; newHash?: string }>
  processedCountInBatch: number
}

export function recordFileProcessingResult(
  state: ChunkProcessingState,
  path: string,
  result: FileProcessingResult | undefined,
  directError: Error | undefined,
): void {
  if (directError) {
    state.batchResults.push({ path, status: "error", error: directError })
    return
  }
  if (!result) {
    state.batchResults.push({
      path,
      status: "error",
      error: new Error(`Fulfilled promise with no result or error for file ${path}`),
    })
    return
  }
  if (result.status === "skipped" || result.status === "local_error") {
    state.batchResults.push(result)
    return
  }
  if (result.status !== "processed_for_batching" || !result.pointsToUpsert) {
    state.batchResults.push({
      path,
      status: "error",
      error: new Error(`Unexpected result status from processFile: ${result.status} for file ${path}`),
    })
    return
  }
  state.pointsForBatchUpsert.push(...result.pointsToUpsert)
  if (result.path) {
    state.successfullyProcessedForUpsert.push(
      result.newHash ? { path: result.path, newHash: result.newHash } : { path: result.path },
    )
  }
}
