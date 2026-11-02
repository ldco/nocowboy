import fs from "node:fs"
import path from "node:path"

/**
 * LanceDB used to keep its vectors under `<state>/indexing/lancedb`. That backend
 * was removed: the indexing engine now writes vectors into the project's
 * `.nocowboy/vectors.db` (SQLite, one table per embedding model).
 *
 * Old vector files are never imported (the LanceDB reader is gone) and never
 * deleted automatically — deleting user data silently is worse than a reindex.
 * Instead the first boot with an empty SQLite store logs an explicit notice: the
 * index is rebuilt from source, and the stale directory can be removed by hand.
 */
export function legacyVectorDirectory(root: string): string {
  return path.join(root, "lancedb")
}

export function legacyVectorEntries(root: string): string[] {
  try {
    return fs.readdirSync(legacyVectorDirectory(root))
  } catch {
    return []
  }
}

export function cleanReindexNotice(input: {
  root: string
  sqlitePath: string
  sqliteVectors: number
}): string | undefined {
  if (input.sqliteVectors > 0) return undefined
  if (legacyVectorEntries(input.root).length === 0) return undefined
  return (
    `Legacy LanceDB vectors found in ${legacyVectorDirectory(input.root)}, but the SQLite store ` +
    `${input.sqlitePath} is empty. LanceDB support was removed, so the index will be rebuilt from ` +
    `source into SQLite. The old directory is left untouched; delete it manually to reclaim disk space.`
  )
}
