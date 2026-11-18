/** LSP servers:
JDTLS. */
import type { Info } from "./shared"
import { NearestRoot, log, pathExists, run } from "./shared"
import path from "path"
import os from "os"
import { Global } from "@nocowboy/core/global"
import { Filesystem } from "@/util/filesystem"
import { which } from "../../util/which"
import fs from "fs/promises"
import { spawn } from "../launch"
import { install } from "./download"
import type { RuntimeFlags } from "@/effect/runtime-flags"

/** The installed JDK's major version, parsed from `java -version`. */
async function javaMajor(): Promise<number | undefined> {
  const result = await run(["java", "-version"])
  const m = /"(\d+)\.\d+\.\d+"/.exec(result.stderr.toString())
  return !m ? undefined : parseInt(m[1])
}

/** Download and unpack JDTLS into `distPath`; returns the launcher jar. */
async function ensureJdtls(distPath: string, flags: RuntimeFlags.Info): Promise<string | undefined> {
  const launcherDir = path.join(distPath, "plugins")
  if (!(await pathExists(launcherDir))) {
    if (flags.disableLspDownload) return
    log.info("Downloading JDTLS LSP server.")
    await fs.mkdir(distPath, { recursive: true })
    const url =
      "https://www.eclipse.org/downloads/download.php?file=/jdtls/snapshots/jdt-language-server-latest.tar.gz"
    log.info("Downloading JDTLS archive", { url, dest: distPath })
    if (!(await install({ url, label: "JDTLS", archive: path.join(distPath, "release.tar.gz"), kind: "tar.gz", dest: distPath })))
      return
    log.info("JDTLS download and extraction completed")
  }
  const jarFileName =
    (await fs.readdir(launcherDir).catch(() => []))
      .find((item) => /^org\.eclipse\.equinox\.launcher_.*\.jar$/.test(item))
      ?.trim() ?? ""
  const launcherJar = path.join(launcherDir, jarFileName)
  if (!(await pathExists(launcherJar))) {
    log.error(`Failed to locate the JDTLS launcher module in the installed directory: ${distPath}.`)
    return
  }
  return launcherJar
}

/** The Eclipse config directory shipped with JDTLS for this platform. */
function jdtlsConfigDir(distPath: string): string {
  switch (process.platform) {
    case "darwin":
      return path.join(distPath, "config_mac")
    case "win32":
      return path.join(distPath, "config_win")
    default:
      return path.join(distPath, "config_linux")
  }
}

/** JVM flags JDTLS needs to start its OSGi launcher. */
function jdtlsArgs(launcherJar: string, configFile: string, dataDir: string): string[] {
  return [
    "-Djava.import.generatesMetadataFilesAtProjectRoot=false",
    "-jar",
    launcherJar,
    "-configuration",
    configFile,
    "-data",
    dataDir,
    "-Declipse.application=org.eclipse.jdt.ls.core.id1",
    "-Dosgi.bundles.defaultStartLevel=4",
    "-Declipse.product=org.eclipse.jdt.ls.core.product",
    "-Dlog.level=ALL",
    "--add-modules=ALL-SYSTEM",
    "--add-opens java.base/java.util=ALL-UNNAMED",
    "--add-opens java.base/java.lang=ALL-UNNAMED",
  ]
}

export const JDTLS: Info = {
  id: "jdtls",
  root: async (file, ctx) => {
    // Without exclusions, NearestRoot defaults to instance directory so we can't
    // distinguish between a) no project found and b) project found at instance dir.
    // So we can't choose the root from (potential) monorepo markers first.
    // Look for potential subproject markers first while excluding potential monorepo markers.
    const settingsMarkers = ["settings.gradle", "settings.gradle.kts"]
    const gradleMarkers = ["gradlew", "gradlew.bat"]
    const exclusionsForMonorepos = gradleMarkers.concat(settingsMarkers)

    const [projectRoot, wrapperRoot, settingsRoot] = await Promise.all([
      NearestRoot(["pom.xml", "build.gradle", "build.gradle.kts", ".project", ".classpath"], exclusionsForMonorepos)(
        file,
        ctx,
      ),
      NearestRoot(gradleMarkers, settingsMarkers)(file, ctx),
      NearestRoot(settingsMarkers)(file, ctx),
    ])

    // If projectRoot is undefined we know we are in a monorepo or no project at all.
    // So can safely fall through to the other roots
    if (projectRoot) return projectRoot
    if (wrapperRoot) return wrapperRoot
    if (settingsRoot) return settingsRoot
  },
  extensions: [".java"],
  async spawn(root, _ctx, flags) {
    const java = which("java")
    if (!java) {
      log.error("Java 21 or newer is required to run the JDTLS. Please install it first.")
      return
    }
    const javaMajorVersion = await javaMajor()
    if (javaMajorVersion == null || javaMajorVersion < 21) {
      log.error("JDTLS requires at least Java 21.")
      return
    }
    const distPath = path.join(Global.Path.bin, "jdtls")
    const launcherJar = await ensureJdtls(distPath, flags)
    if (!launcherJar) return
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "nocowboy-jdtls-data"))
    return {
      process: spawn(java, jdtlsArgs(launcherJar, jdtlsConfigDir(distPath), dataDir), {
        cwd: root,
      }),
    }
  },
}
