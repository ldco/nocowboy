/**
 * Desktop profile — explicit scaffold.
 *
 * A Tauri/Electron artifact needs capability allow-lists, CSP, IPC validation
 * and an updater signature; a native GUI (egui/iced/slint/Dioxus/gpui/relm4)
 * needs packaging, signing, a11y, high-DPI and IME checks. None of these is a
 * web check, and no adapter exists yet, so the profile reports `unchecked`.
 *
 * Pure: no filesystem.
 */

import { baseName } from "../../contract/domain/source"
import { declaresAny } from "./manifest"
import type { ProfileDefinition } from "./types"

const DESKTOP_DEPENDENCIES = ["electron", "@tauri-apps/api", "@tauri-apps/cli", "nw", "neutralinojs"] as const
const DESKTOP_FILES = ["tauri.conf.json", "Cargo.toml", "package.json"] as const

export const DESKTOP_PROFILE: ProfileDefinition = {
  id: "desktop",
  title: "Desktop (webview or native GUI)",
  instantiates: "S as capability/CSP/IPC; R as updater and crash recovery",
  implemented: false,
  scaffoldReason:
    "scaffold: no capability/IPC/updater adapter yet; intended checks are Tauri capabilities, webview CSP, IPC validation, updater signature, packaging and notarization, high-DPI and a11y",
  checks: [],
  detect(files) {
    const evidence: string[] = []
    const dependencies = declaresAny(files, DESKTOP_DEPENDENCIES)
    if (dependencies.length > 0) evidence.push(`desktop dependency: ${dependencies.join(", ")}`)
    const configs = files
      .map((file) => baseName(file.path))
      .filter((name) => name === "tauri.conf.json")
    if (configs.length > 0) evidence.push(`desktop config: ${configs.join(", ")}`)
    const srcTauri = files.some((file) => file.path.includes("src-tauri/")) && files.some((file) => baseName(file.path) === "Cargo.toml")
    if (srcTauri) evidence.push("src-tauri workspace")
    return { detected: evidence.length > 0, evidence }
  },
  scan() {
    return { findings: [], files: 0, ranChecks: [] }
  },
}

export { DESKTOP_FILES }
