/**
 * Minimal JSON Schema (draft-07 subset) validator for the finding contract.
 *
 * The repository does not ship a schema validator dependency, and the finding
 * schema uses only a small, well-defined subset. This validator exists so the
 * test proves the schema itself accepts a real sample and rejects malformed
 * ones — not merely that the producer and consumer agree with each other.
 */

export type JsonSchema = Record<string, unknown>

function typeOf(value: unknown): string {
  if (value === null) return "null"
  if (Array.isArray(value)) return "array"
  if (Number.isInteger(value)) return "integer"
  return typeof value
}

function typeMatches(expected: unknown, value: unknown): boolean {
  if (Array.isArray(expected)) return expected.some((item) => typeMatches(item, value))
  if (typeof expected !== "string") return false
  if (expected === "number") return typeof value === "number"
  if (expected === "integer") return typeof value === "number" && Number.isInteger(value)
  return typeOf(value) === expected
}

export function validateJsonSchema(schema: JsonSchema, value: unknown, path = "$"): string[] {
  const errors: string[] = []

  if (Array.isArray(schema.enum)) {
    const allowed = schema.enum as unknown[]
    if (!allowed.some((item) => JSON.stringify(item) === JSON.stringify(value))) {
      errors.push(`${path}: ${JSON.stringify(value)} is not one of ${JSON.stringify(allowed)}`)
    }
  }

  if (schema.type !== undefined && !typeMatches(schema.type, value)) {
    errors.push(`${path}: expected ${JSON.stringify(schema.type)}, got ${typeOf(value)}`)
    return errors
  }

  if (typeof value === "string") {
    if (typeof schema.minLength === "number" && value.length < schema.minLength) {
      errors.push(`${path}: string shorter than ${schema.minLength}`)
    }
    if (typeof schema.pattern === "string" && !new RegExp(schema.pattern).test(value)) {
      errors.push(`${path}: ${JSON.stringify(value)} does not match pattern ${schema.pattern}`)
    }
  }

  if (typeof value === "number" && typeof schema.minimum === "number" && value < schema.minimum) {
    errors.push(`${path}: ${value} is less than ${schema.minimum}`)
  }

  if (Array.isArray(value)) {
    if (typeof schema.minItems === "number" && value.length < schema.minItems) {
      errors.push(`${path}: array has ${value.length} item(s), minimum ${schema.minItems}`)
    }
    if (schema.items && typeof schema.items === "object") {
      value.forEach((item, index) => errors.push(...validateJsonSchema(schema.items as JsonSchema, item, `${path}[${index}]`)))
    }
  }

  if (value && typeof value === "object" && !Array.isArray(value)) {
    const record = value as Record<string, unknown>
    const properties = (schema.properties ?? {}) as Record<string, JsonSchema>
    if (Array.isArray(schema.required)) {
      for (const key of schema.required as string[]) {
        if (!(key in record)) errors.push(`${path}: missing required property ${key}`)
      }
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(record)) {
        if (!(key in properties)) errors.push(`${path}: unexpected property ${key}`)
      }
    }
    for (const [key, child] of Object.entries(properties)) {
      if (key in record) errors.push(...validateJsonSchema(child, record[key], `${path}.${key}`))
    }
  }

  return errors
}
