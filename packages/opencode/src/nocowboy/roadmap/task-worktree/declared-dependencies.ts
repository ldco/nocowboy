export function declaredDependencies(feature: unknown): string[] {
  if (!feature || typeof feature !== "object") return []
  const item = feature as { depends_on?: unknown; dependsOn?: unknown }
  const raw = item.depends_on ?? item.dependsOn
  if (!Array.isArray(raw)) return []
  return raw.filter((dep): dep is string => typeof dep === "string" && dep.length > 0)
}
