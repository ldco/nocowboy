/**
 * What the human selected to import from `docs/backlog/`.
 *
 * The inbox has two shapes: idea files at its root, and release folders
 * (`docs/backlog/1.12.0/`) that group ideas for a version. A human can import
 * everything, only the loose root files, or one release folder. The selection
 * is serialized into the `workspace.import-backlog` RPC argument, so it must
 * stay tiny and dependency-free (no filesystem imports — the TUI also reads it).
 */

export type BacklogImportScope =
  | { kind: "all" }
  | { kind: "files" }
  | { kind: "dir"; name: string }

/** `1.8.6`, `v1.8.6`, `1.9.0-rc.1` — the only folder names read as releases. */
export const RELEASE_FOLDER = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.]+))?$/

export function isReleaseFolderName(name: string): boolean {
  return RELEASE_FOLDER.test(name.trim())
}

export const BACKLOG_SCOPE_ALL: BacklogImportScope = { kind: "all" }

/** Serialize a scope for the RPC argument. */
export function formatBacklogScope(scope: BacklogImportScope): string {
  switch (scope.kind) {
    case "files":
      return "files"
    case "dir":
      return `dir:${scope.name}`
    default:
      return "all"
  }
}

/**
 * Parse the scope. Anything unrecognized means "import everything"; the RPC
 * refuses a request without a human approval anyway, so a bare scope string is
 * only reachable from the CLI (which asks for a confirmation on the terminal).
 */
export function parseBacklogScope(raw: string | undefined): BacklogImportScope {
  const value = (raw ?? "").trim()
  if (value === "files") return { kind: "files" }
  if (value.startsWith("dir:")) {
    const name = value.slice("dir:".length).trim()
    if (name) return { kind: "dir", name }
  }
  return BACKLOG_SCOPE_ALL
}

/**
 * What the toolbar sends: the chosen scope plus the one-shot approval it minted
 * when a person confirmed the dialog. Both travel in the single RPC argument,
 * because `session.command` has no room for a second field.
 */
type BacklogImportRequest = { scope: BacklogImportScope; approval: string | undefined }

const APPROVAL_MARKER = "approval:"

export function formatBacklogImportRequest(scope: BacklogImportScope, approval: string): string {
  return `${formatBacklogScope(scope)} ${APPROVAL_MARKER}${approval}`
}

export function parseBacklogImportRequest(raw: string | undefined): BacklogImportRequest {
  const value = (raw ?? "").trim()
  const marker = value.indexOf(APPROVAL_MARKER)
  if (marker < 0) return { scope: parseBacklogScope(value), approval: undefined }
  const approval = value.slice(marker + APPROVAL_MARKER.length).trim()
  return {
    scope: parseBacklogScope(value.slice(0, marker)),
    approval: approval === "" ? undefined : approval,
  }
}
