/**
 * `nocowboy __smoke-pty` — the release gate that proves a compiled binary can
 * open a pty, not merely print its version.
 *
 * It runs before yargs so the check never bootstraps telemetry, auth or the
 * database, and it loads the pty through the same path the TUI uses, so a
 * native-library regression surfaces here instead of in a live session.
 *
 * Returns the process exit code: the caller is the entrypoint, and only it may
 * terminate the process (the quality ratchet forbids `process.exit` here).
 */
import { EOL } from "os"
import { errorMessage } from "../../util/error"

export async function runSmokePty(): Promise<number> {
  const { ptySmoke } = await import("../../pty/smoke")
  try {
    await ptySmoke()
    process.stdout.write("pty-smoke: ok" + EOL)
    return 0
  } catch (error) {
    process.stderr.write("pty-smoke: failed: " + errorMessage(error) + EOL)
    return 1
  }
}
