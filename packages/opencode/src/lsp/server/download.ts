// Download/extract helpers for LSP servers that install themselves from a
// release archive when no binary is on PATH. Every helper keeps the caller's
// failure mode: log and report false, never throw.

import fs from "fs/promises"
import path from "path"
import { Archive } from "@/util/archive"
import { Filesystem } from "@/util/filesystem"
import { log, run } from "./shared"

export type ArchiveKind = "zip" | "tar.xz" | "tar.gz"

/** Stream `url` into `dest`. False when the request failed. */
export async function fetchTo(url: string, dest: string, label: string): Promise<boolean> {
  const response = await fetch(url)
  if (!response.ok || !response.body) {
    log.error(`Failed to download ${label}`, { status: response.status, statusText: response.statusText })
    return false
  }
  await Filesystem.writeStream(dest, response.body)
  return true
}

/**
 * Extract `archive` into `dest`. A zip failure is reported here; a tar result is
 * left to the caller, which checks that the binary actually appeared — the same
 * check the per-server code always made.
 */
export async function extract(
  archive: string,
  dest: string,
  kind: ArchiveKind,
  tarArgs: string[] = [],
): Promise<boolean> {
  if (kind === "zip") {
    return Archive.extractZip(archive, dest).then(
      () => true,
      (error) => {
        log.error(`Failed to extract ${path.basename(archive)}`, { error })
        return false
      },
    )
  }
  await run(["tar", "-xf", archive, ...tarArgs], { cwd: dest })
  return true
}

/** chmod the installed binary; Windows has no executable bit to set. */
export async function executable(bin: string): Promise<void> {
  if (process.platform !== "win32") await fs.chmod(bin, 0o755).catch(() => {})
}

/** Download `url`, extract it into `dest`, drop the archive. */
export async function install(opts: {
  url: string
  label: string
  archive: string
  kind: ArchiveKind
  dest: string
  tarArgs?: string[]
}): Promise<boolean> {
  if (!(await fetchTo(opts.url, opts.archive, opts.label))) return false
  const ok = await extract(opts.archive, opts.dest, opts.kind, opts.tarArgs)
  await fs.rm(opts.archive, { force: true })
  return ok
}
