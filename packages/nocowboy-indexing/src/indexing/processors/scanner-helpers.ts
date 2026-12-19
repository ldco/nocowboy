import path from "path"
import type { Ignore } from "ignore"
import type { IVectorStore } from "../interfaces"
import type { CacheManager } from "../cache-manager"
import { generateRelativeIgnorePath } from "../shared/get-relative-path"
import { scannerExtensions } from "../shared/supported-extensions"
import { FileIgnore } from "../../file/ignore"
import { sanitizeErrorMessage } from "../shared/validation-helpers"
import { Log } from "../../util/log"

const log = Log.create({ service: "indexing-scanner" })

export function filterSupportedPaths(
  allPaths: string[],
  scanWorkspace: string,
  ignoreInstance: Ignore,
): string[] {
  return allPaths.filter((filePath) => {
    const ext = path.extname(filePath).toLowerCase()
    const relativeFilePath = generateRelativeIgnorePath(filePath, scanWorkspace)
    if (!relativeFilePath) return false
    if (FileIgnore.match(relativeFilePath)) return false
    return scannerExtensions.includes(ext) && !ignoreInstance.ignores(relativeFilePath)
  })
}

export async function sweepDeletedFiles(
  processedFiles: Set<string>,
  oldHashes: Record<string, string>,
  vectorStore: IVectorStore | undefined,
  cacheManager: CacheManager,
  scanWorkspace: string,
  onError?: (error: Error) => void,
): Promise<void> {
  for (const cachedFilePath of Object.keys(oldHashes)) {
    if (processedFiles.has(cachedFilePath) || !vectorStore) continue
    try {
      await vectorStore.deletePointsByFilePath(cachedFilePath)
      cacheManager.deleteHash(cachedFilePath)
    } catch (error: any) {
      const errorStatus = error?.status || error?.response?.status || error?.statusCode
      const errorMessage = error instanceof Error ? error.message : String(error)

      log.error(`Failed to delete points for ${cachedFilePath} in workspace ${scanWorkspace}`, {
        error: sanitizeErrorMessage(errorMessage),
        stack: error instanceof Error ? sanitizeErrorMessage(error.stack || "") : undefined,
        location: "scanDirectory:deleteRemovedFiles",
        errorStatus,
      })

      if (!onError) continue
      onError(
        error instanceof Error
          ? new Error(`${error.message} (Workspace: ${scanWorkspace}, File: ${cachedFilePath})`)
          : new Error(`Unknown error deleting points for ${cachedFilePath} (Workspace: ${scanWorkspace})`),
      )
    }
  }
}
