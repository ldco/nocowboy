/**
 * The artifact-profile registry.
 *
 * Detection order is fixed so report output is stable. Implemented profiles run
 * their checks; scaffolds are detected and reported `unchecked` with the reason.
 */

import type { ProfileDefinition } from "./types"
import { WEB_PROFILE } from "./web"
import { PUPPETMASTER_PROFILE } from "./puppetmaster"
import { CLI_PROFILE } from "./cli"
import { MCP_PROFILE } from "./mcp"
import { LIBRARY_PROFILE } from "./library"
import { DESKTOP_PROFILE } from "./desktop"
import { MOBILE_PROFILE } from "./mobile"
import { DATA_PROFILE } from "./data"
import { EMBEDDED_PROFILE } from "./embedded"

export const RISE_PROFILES: readonly ProfileDefinition[] = [
  WEB_PROFILE,
  PUPPETMASTER_PROFILE,
  CLI_PROFILE,
  MCP_PROFILE,
  LIBRARY_PROFILE,
  DESKTOP_PROFILE,
  MOBILE_PROFILE,
  DATA_PROFILE,
  EMBEDDED_PROFILE,
]

export {
  WEB_PROFILE,
  PUPPETMASTER_PROFILE,
  CLI_PROFILE,
  MCP_PROFILE,
  LIBRARY_PROFILE,
  DESKTOP_PROFILE,
  MOBILE_PROFILE,
  DATA_PROFILE,
  EMBEDDED_PROFILE,
}
export type { ProfileCheck, ProfileDefinition, ProfileDetection, ProfileScanResult } from "./types"
