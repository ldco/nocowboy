/**
 * Embedded / OS profile — explicit scaffold.
 *
 * Firmware needs memory-safety proof, bounded stacks/heap, a signed update
 * chain and a recovery image. The audit cannot read a linker map, a device tree
 * or an update manifest yet, so the profile reports `unchecked` when detected.
 *
 * Pure: no filesystem.
 */

import { baseName, extensionOf } from "../../contract/domain/source"
import { declaresAny } from "./manifest"
import type { ProfileDefinition } from "./types"

const EMBEDDED_DEPENDENCIES = ["embedded-hal", "cortex-m", "esp-idf-sys", "zephyr", "freertos"] as const
const EMBEDDED_BASENAMES = ["prj.conf", "sdkconfig", "platformio.ini", "memory.x", "FreeRTOSConfig.h"] as const
const EMBEDDED_EXTENSIONS = ["ino", "dts", "dtsi"] as const

export const EMBEDDED_PROFILE: ProfileDefinition = {
  id: "embedded",
  title: "Embedded / OS",
  instantiates: "R as bounded resources and recovery; S as signed updates and memory safety",
  implemented: false,
  scaffoldReason:
    "scaffold: no firmware/device-tree adapter yet; intended checks are memory safety, bounded stack/heap, resource limits, signed updates and a recovery image",
  checks: [],
  detect(files) {
    const evidence: string[] = []
    const dependencies = declaresAny(files, EMBEDDED_DEPENDENCIES)
    if (dependencies.length > 0) evidence.push(`embedded dependency: ${dependencies.join(", ")}`)
    const configs = files
      .map((file) => baseName(file.path))
      .filter((name) => (EMBEDDED_BASENAMES as readonly string[]).includes(name))
    if (configs.length > 0) evidence.push(`embedded config: ${configs.join(", ")}`)
    const sources = files
      .filter((file) => (EMBEDDED_EXTENSIONS as readonly string[]).includes(extensionOf(file.path)))
      .map((file) => file.path)
    if (sources.length > 0) evidence.push(`embedded source: ${sources.slice(0, 3).join(", ")}`)
    return { detected: evidence.length > 0, evidence }
  },
  scan() {
    return { findings: [], files: 0, ranChecks: [] }
  },
}
