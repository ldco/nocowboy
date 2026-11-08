/**
 * The artifact-profile registry.
 *
 * Detection order is fixed so report output is stable. Implemented profiles run
 * their checks; scaffolds are detected and reported `unchecked` with the reason.
 */

import type { ProfileDefinition } from "./types"
import { WEB_PROFILE } from "./web"
import { CLI_PROFILE } from "./cli"
import { MCP_PROFILE } from "./mcp"
import { LIBRARY_PROFILE } from "./library"
import { DESKTOP_PROFILE } from "./desktop"
import { DATA_PROFILE } from "./data"

export const RISE_PROFILES: readonly ProfileDefinition[] = [
  WEB_PROFILE,
  CLI_PROFILE,
  MCP_PROFILE,
  LIBRARY_PROFILE,
  DESKTOP_PROFILE,
  DATA_PROFILE,
]

export { WEB_PROFILE, CLI_PROFILE, MCP_PROFILE, LIBRARY_PROFILE, DESKTOP_PROFILE, DATA_PROFILE }
export type { ProfileCheck, ProfileDefinition, ProfileDetection, ProfileScanResult } from "./types"
