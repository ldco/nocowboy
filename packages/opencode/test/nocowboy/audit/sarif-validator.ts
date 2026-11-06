/**
 * SARIF 2.1.0 structural validator.
 *
 * Checks the invariants a SARIF consumer relies on: the version and `$schema`,
 * a driver with rules, and results whose rule index, level, message and
 * physical location are all well-formed. `nocowboy audit report --json` must
 * pass this with zero errors.
 */

const LEVELS = new Set(["none", "note", "warning", "error"])

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== ""
}

export function validateSarif(input: unknown): string[] {
  const errors: string[] = []
  if (!isObject(input)) return ["$: SARIF log must be an object"]
  if (input.version !== "2.1.0") errors.push(`$.version: expected "2.1.0", got ${JSON.stringify(input.version)}`)
  if (!isNonEmptyString(input.$schema) || !String(input.$schema).includes("sarif")) {
    errors.push("$.$schema: must be a SARIF schema URL")
  }
  if (!Array.isArray(input.runs) || input.runs.length === 0) {
    errors.push("$.runs: must be a non-empty array")
    return errors
  }

  input.runs.forEach((run, runIndex) => {
    const prefix = `$.runs[${runIndex}]`
    if (!isObject(run)) {
      errors.push(`${prefix}: must be an object`)
      return
    }
    const tool = run.tool
    if (!isObject(tool) || !isObject(tool.driver) || !isNonEmptyString(tool.driver.name)) {
      errors.push(`${prefix}.tool.driver.name: must be a non-empty string`)
    }
    const rules = isObject(tool) && isObject(tool.driver) ? tool.driver.rules : undefined
    if (!Array.isArray(rules)) {
      errors.push(`${prefix}.tool.driver.rules: must be an array`)
      return
    }
    const ruleIds = new Set<string>()
    rules.forEach((rule, ruleIndex) => {
      const rp = `${prefix}.tool.driver.rules[${ruleIndex}]`
      if (!isObject(rule)) {
        errors.push(`${rp}: must be an object`)
        return
      }
      if (!isNonEmptyString(rule.id)) errors.push(`${rp}.id: must be a non-empty string`)
      else if (ruleIds.has(rule.id)) errors.push(`${rp}.id: duplicate rule id ${rule.id}`)
      else ruleIds.add(rule.id)
      if (!isObject(rule.shortDescription) || !isNonEmptyString(rule.shortDescription.text)) {
        errors.push(`${rp}.shortDescription.text: must be a non-empty string`)
      }
      const level = isObject(rule.defaultConfiguration) ? rule.defaultConfiguration.level : undefined
      if (!LEVELS.has(String(level))) errors.push(`${rp}.defaultConfiguration.level: invalid level ${JSON.stringify(level)}`)
    })

    if (!Array.isArray(run.results)) {
      errors.push(`${prefix}.results: must be an array`)
      return
    }
    run.results.forEach((result, resultIndex) => {
      const rp = `${prefix}.results[${resultIndex}]`
      if (!isObject(result)) {
        errors.push(`${rp}: must be an object`)
        return
      }
      if (!isNonEmptyString(result.ruleId)) errors.push(`${rp}.ruleId: must be a non-empty string`)
      if (!LEVELS.has(String(result.level))) errors.push(`${rp}.level: invalid level ${JSON.stringify(result.level)}`)
      if (!isObject(result.message) || !isNonEmptyString(result.message.text)) {
        errors.push(`${rp}.message.text: must be a non-empty string`)
      }
      if (typeof result.ruleIndex !== "number" || !Number.isInteger(result.ruleIndex)) {
        errors.push(`${rp}.ruleIndex: must be an integer`)
      } else if (result.ruleIndex < 0 || result.ruleIndex >= rules.length) {
        errors.push(`${rp}.ruleIndex: out of range (${result.ruleIndex} of ${rules.length})`)
      } else if (isObject(rules[result.ruleIndex]) && rules[result.ruleIndex].id !== result.ruleId) {
        errors.push(`${rp}.ruleIndex: points to ${JSON.stringify(rules[result.ruleIndex].id)}, not ${JSON.stringify(result.ruleId)}`)
      }
      if (!Array.isArray(result.locations) || result.locations.length === 0) {
        errors.push(`${rp}.locations: must be a non-empty array`)
        return
      }
      result.locations.forEach((location, locationIndex) => {
        const lp = `${rp}.locations[${locationIndex}]`
        if (!isObject(location) || !isObject(location.physicalLocation)) {
          errors.push(`${lp}.physicalLocation: must be an object`)
          return
        }
        const physical = location.physicalLocation
        const artifact = isObject(physical.artifactLocation) ? physical.artifactLocation : undefined
        if (!artifact || !isNonEmptyString(artifact.uri) || /\s/.test(artifact.uri)) {
          errors.push(`${lp}.physicalLocation.artifactLocation.uri: must be a URI reference without whitespace`)
        }
        const region = isObject(physical.region) ? physical.region : undefined
        if (!region || typeof region.startLine !== "number" || !Number.isInteger(region.startLine) || region.startLine < 1) {
          errors.push(`${lp}.physicalLocation.region.startLine: must be an integer >= 1`)
        }
      })
    })
  })

  return errors
}
