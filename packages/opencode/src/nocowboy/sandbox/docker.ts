// Docker availability probe for the worker sandbox.
//
// Docker mode is the hard isolation for `risk: high` items. If the daemon is
// not reachable the policy fails closed: a high-risk item is refused, an
// ordinary item degrades to git isolation with a warning. This probe is the
// single I/O seam; tests pass an explicit `dockerAvailable` and never spawn it.

export interface DockerProbe {
  ok: boolean
  error?: string
}

/** Run `docker info` with a short deadline. Never throws. */
export function probeDocker(timeoutMs = 3_000): DockerProbe {
  try {
    const result = Bun.spawnSync({
      cmd: ["docker", "info"],
      stdout: "ignore",
      stderr: "pipe",
      timeout: timeoutMs,
      env: { ...process.env },
    })
    if (result.exitCode === 0) return { ok: true }
    const stderr = new TextDecoder().decode(result.stderr).trim()
    return { ok: false, error: stderr || `docker info exited ${result.exitCode}` }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

/** Injected form used by callers that already have an answer. */
export function dockerAvailability(injected: boolean | undefined): boolean {
  return injected ?? probeDocker().ok
}
