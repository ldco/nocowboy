/**
 * Environment for release smokes: the compiled binary must not read the
 * developer's project config, and a provider route has to exist so the models
 * snapshot can be listed without a real key.
 */
export function smokeEnv(): Record<string, string | undefined> {
  return {
    ...process.env,
    // Upstream Flag system reads KILO_* env vars — these are the runtime interface, not branding
    NOCOWBOY_DISABLE_PROJECT_CONFIG: "1",
    NOCOWBOY_CONFIG_CONTENT: JSON.stringify({ enabled_providers: ["anthropic"] }),
    ANTHROPIC_API_KEY: "dummy",
  }
}
