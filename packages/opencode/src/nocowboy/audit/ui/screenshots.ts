/**
 * Screenshot artifacts for the three states a user meets first: loading, empty
 * and error.
 *
 * A screenshot is evidence only when the file exists. A missing artifact is
 * reported `unchecked` with a reason — never as a clean state, because nobody
 * looked at the screen. The default discovery path is
 * `docs/audit/ui-screenshots/`, where the convention is `<state>.png` or
 * `<state>-<screen>.png`.
 *
 * Filesystem read only in `discoverUiScreenshots`; formatting is pure.
 */

import { existsSync, readdirSync } from "node:fs"
import { join } from "node:path"

export const UI_SCREENSHOT_DIR = join("docs", "audit", "ui-screenshots")
export const UI_SCREENSHOT_STATES = ["loading", "empty", "error"] as const
export type UiScreenshotState = (typeof UI_SCREENSHOT_STATES)[number]

export interface UiScreenshotArtifact {
  state: UiScreenshotState
  /** Repository-relative path of the attached screenshot. */
  path: string
}

export interface UiScreenshotStatus {
  state: UiScreenshotState
  status: "attached" | "unchecked"
  /** Attached artifacts for this state. */
  artifacts: string[]
  /** Why the state is unchecked; empty when attached. */
  reason?: string
}

const IMAGE = /\.(?:png|jpe?g|webp|avif)$/i

function stateOfFile(name: string): UiScreenshotState | undefined {
  const lower = name.toLowerCase()
  return UI_SCREENSHOT_STATES.find((state) => lower === `${state}.png` || lower.startsWith(`${state}-`) || lower.startsWith(`${state}_`))
}

/**
 * Group artifacts by state. A path that does not exist is `unchecked` with an
 * `unreadable` reason rather than silently dropped.
 */
export function analyzeScreenshots(
  artifacts: readonly UiScreenshotArtifact[],
  exists: (path: string) => boolean = () => true,
): UiScreenshotStatus[] {
  return UI_SCREENSHOT_STATES.map((state) => {
    const candidates = artifacts.filter((artifact) => artifact.state === state)
    if (candidates.length === 0) {
      return {
        state,
        status: "unchecked",
        artifacts: [],
        reason: "no screenshot artifact was supplied; capture the state and attach it",
      }
    }
    const present = candidates.filter((artifact) => exists(artifact.path))
    const missing = candidates.filter((artifact) => !exists(artifact.path))
    if (present.length === 0) {
      return {
        state,
        status: "unchecked",
        artifacts: [],
        reason: `screenshot artifact(s) not found: ${missing.map((artifact) => artifact.path).join(", ")}`,
      }
    }
    return {
      state,
      status: "attached",
      artifacts: present.map((artifact) => artifact.path),
      ...(missing.length > 0 ? { reason: `missing: ${missing.map((artifact) => artifact.path).join(", ")}` } : {}),
    }
  })
}

/** Discover `<state>.png` / `<state>-<screen>.png` under the screenshot directory. */
export function discoverUiScreenshots(root: string): UiScreenshotArtifact[] {
  const directory = join(root, UI_SCREENSHOT_DIR)
  if (!existsSync(directory)) return []
  const artifacts: UiScreenshotArtifact[] = []
  for (const name of readdirSync(directory).sort()) {
    if (!IMAGE.test(name)) continue
    const state = stateOfFile(name)
    if (!state) continue
    artifacts.push({ state, path: `${UI_SCREENSHOT_DIR.replace(/\\/g, "/")}/${name}` })
  }
  return artifacts
}
