/**
 * Python trust-boundary adapter.
 *
 * Pydantic and FastAPI are one adapter because the validation point is the
 * route signature: a parameter annotated with a `BaseModel` subclass is
 * validated by FastAPI before the handler body runs, while a raw `Request`
 * (or an untyped/`dict` parameter) reads JSON without a schema.
 *
 * The adapter is line-oriented on purpose: Python has no structured parser in
 * the audit dependency set, and route/model declarations are line-delimited.
 * It records schema declarations (including nested models and partial models
 * with every field optional) and requires a real validation point before a
 * boundary is considered validated.
 */

import type {
  BoundaryAnalysis,
  BoundaryFile,
  BoundarySchema,
  BoundarySite,
  BoundaryValidation,
} from "./types"

/** FastAPI validates these scalar/pseudo-scalar annotations (422 on bad input). */
const SCALAR_ANNOTATIONS = new Set([
  "str",
  "int",
  "float",
  "bool",
  "bytes",
  "datetime",
  "date",
  "time",
  "Decimal",
  "UUID",
  "EmailStr",
  "HttpUrl",
])

const ROUTE_DECORATOR =
  /^\s*@(app|router|api)\.(get|post|put|patch|delete)\(\s*["']([^"']+)["']/
const CLASS_DECLARATION = /^\s*class\s+([A-Za-z_]\w*)\s*\(([^)]*)\)\s*:/
const DEF_LINE = /^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/
const VALIDATION_CALL =
  /(?:([A-Za-z_]\w*)\.(model_validate|model_validate_json)|parse_obj_as\(\s*([A-Za-z_]\w*)|TypeAdapter\(\s*([A-Za-z_]\w*))/
const RAW_BODY = /(?:await\s+)?request\.json\(|(?:await\s+)?request\.body\(/

interface PythonClass {
  name: string
  line: number
  baseModel: boolean
  start: number
  end: number
  fields: Array<{ name: string; annotation: string; line: number; optional: boolean }>
}

function lineOf(index: number): number {
  return index + 1
}

function classBlocks(lines: readonly string[]): PythonClass[] {
  const blocks: PythonClass[] = []
  for (let index = 0; index < lines.length; index += 1) {
    const match = CLASS_DECLARATION.exec(lines[index] ?? "")
    if (!match) continue
    const name = match[1] ?? ""
    const bases = (match[2] ?? "").split(",").map((base) => base.trim().split(".").pop() ?? "")
    const start = index
    let end = lines.length
    for (let next = index + 1; next < lines.length; next += 1) {
      const line = lines[next] ?? ""
      if (/^\S/.test(line) && line.trim() !== "") {
        end = next
        break
      }
    }
    blocks.push({ name, line: lineOf(index), baseModel: bases.includes("BaseModel"), start, end, fields: [] })
    index = end - 1
  }
  // Subclasses of a declared BaseModel are schemas too.
  const names = new Set(blocks.filter((block) => block.baseModel).map((block) => block.name))
  for (const block of blocks) {
    if (block.baseModel) continue
    const match = CLASS_DECLARATION.exec(lines[block.start] ?? "")
    const bases = (match?.[2] ?? "").split(",").map((base) => base.trim().split(".").pop() ?? "")
    block.baseModel = bases.some((base) => names.has(base))
  }
  return blocks
}

function collectFields(lines: readonly string[], block: PythonClass): void {
  for (let index = block.start + 1; index < block.end; index += 1) {
    const line = lines[index] ?? ""
    if (!/^\s+/.test(line)) continue
    const match = /^\s+([A-Za-z_]\w*)\s*:\s*(.+?)(?:\s*=\s*(.*))?$/.exec(line)
    if (!match) continue
    const annotation = (match[2] ?? "").trim()
    const assigned = (match[3] ?? "").trim()
    block.fields.push({
      name: match[1] ?? "",
      annotation,
      line: lineOf(index),
      optional: /^Optional\[/.test(annotation) || assigned === "None",
    })
  }
}

function annotationBase(annotation: string): string {
  const stripped = annotation.replace(/\[.*\]/g, "").trim()
  return stripped.split(".").pop() ?? stripped
}

function schemasOf(lines: readonly string[]): BoundarySchema[] {
  const blocks = classBlocks(lines)
  for (const block of blocks) collectFields(lines, block)
  const names = new Set(blocks.filter((block) => block.baseModel).map((block) => block.name))
  return blocks
    .filter((block) => block.baseModel)
    .map((block) => ({
      name: block.name,
      line: block.line,
      framework: "pydantic",
      permissive: false,
      nested: block.fields
        .map((field) => annotationBase(field.annotation))
        .filter((annotation) => names.has(annotation) && annotation !== block.name),
      partial: block.fields.length > 0 && block.fields.every((field) => field.optional),
    }))
}

function signatureOf(lines: readonly string[], start: number): { text: string; end: number } {
  const parts: string[] = []
  let depth = 0
  let seenOpen = false
  for (let index = start; index < Math.min(lines.length, start + 64); index += 1) {
    const line = lines[index] ?? ""
    parts.push(line)
    for (const char of line) {
      if (char === "(") {
        depth += 1
        seenOpen = true
      }
      if (char === ")") depth -= 1
    }
    if (seenOpen && depth <= 0) return { text: parts.join("\n"), end: index }
  }
  return { text: parts.join("\n"), end: start }
}

function functionBody(lines: readonly string[], start: number): { text: string; end: number } {
  let end = lines.length
  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index] ?? ""
    if (line.trim() === "") continue
    if (/^(?:@|class\s|def\s)/.test(line) || (/^\S/.test(line) && !/^\)/.test(line))) {
      end = index
      break
    }
  }
  return { text: lines.slice(start, end).join("\n"), end }
}

interface Parameter {
  name: string
  annotation: string
}

function parametersOf(signature: string): Parameter[] {
  const open = signature.indexOf("(")
  const close = signature.lastIndexOf(")")
  if (open === -1 || close === -1) return []
  const raw = signature.slice(open + 1, close)
  const parts: string[] = []
  let depth = 0
  let current = ""
  for (const char of raw) {
    if (char === "(" || char === "[" || char === "{") depth += 1
    if (char === ")" || char === "]" || char === "}") depth -= 1
    if (char === "," && depth === 0) {
      parts.push(current)
      current = ""
      continue
    }
    current += char
  }
  if (current.trim()) parts.push(current)
  return parts
    .map((part) => {
      const cleaned = part.trim()
      // Bare `*` / `/` separators and variadics are not request parameters.
      if (!cleaned || cleaned === "*" || cleaned === "/" || cleaned.startsWith("*")) return undefined
      const match = /^([A-Za-z_]\w*)\s*(?::\s*(.+?))?(?:\s*=\s*[\s\S]*)?$/.exec(cleaned)
      if (!match) return undefined
      const name = match[1] ?? ""
      if (name === "self" || name === "cls") return undefined
      return { name, annotation: (match[2] ?? "").trim() }
    })
    .filter((parameter): parameter is Parameter => Boolean(parameter))
}

function routeSites(
  file: BoundaryFile,
  lines: readonly string[],
  validations: BoundaryValidation[],
): BoundarySite[] {
  const sites: BoundarySite[] = []
  for (let index = 0; index < lines.length; index += 1) {
    const match = ROUTE_DECORATOR.exec(lines[index] ?? "")
    if (!match) continue
    const method = (match[2] ?? "").toUpperCase()
    const route = match[3] ?? ""
    let defIndex = index + 1
    while (defIndex < lines.length && !DEF_LINE.test(lines[defIndex] ?? "")) {
      if ((lines[defIndex] ?? "").trim() !== "" && !/^\s*@/.test(lines[defIndex] ?? "")) break
      defIndex += 1
    }
    if (!DEF_LINE.test(lines[defIndex] ?? "")) continue
    const signature = signatureOf(lines, defIndex)
    const body = functionBody(lines, defIndex)
    const parameters = parametersOf(signature.text)
    const rawParameter = parameters.find((parameter) =>
      ["Request", "dict", "Any"].includes(annotationBase(parameter.annotation)),
    )
    const untypedBodyParameter = parameters.find((parameter) => parameter.name === "body")
    // FastAPI validates scalar annotations (`limit: int`, `created: datetime`)
    // and pydantic models. A PascalCase annotation may be an imported model
    // (`payload: UserCreate`), so it is accepted symmetrically with the
    // TypeScript rule. `dict`, `Any`, `Request` and unannotated parameters are
    // not validated.
    const scalarParameter = parameters.find((parameter) =>
      SCALAR_ANNOTATIONS.has(annotationBase(parameter.annotation)),
    )
    const modelParameter = parameters.find((parameter) => {
      const base = annotationBase(parameter.annotation)
      return /^[A-Z]/.test(base) && !["Request", "Any"].includes(base)
    })
    const readsBody = RAW_BODY.test(body.text)
    const validationMatch = VALIDATION_CALL.exec(body.text)
    const explicitValidation = validationMatch
      ? validations.find((validation) => validation.line >= lineOf(defIndex) && validation.line <= lineOf(body.end))
      : undefined
    const hasInput = parameters.length > 0 || readsBody
    if (!hasInput) continue
    const unvalidatedRawInput = Boolean(rawParameter || untypedBodyParameter || readsBody)
    const validatedAnnotation = Boolean(modelParameter || scalarParameter)
    const validated =
      Boolean(explicitValidation) || Boolean(validationMatch) || (validatedAnnotation && !unvalidatedRawInput)
    const mutating = ["POST", "PUT", "PATCH"].includes(method)
    sites.push({
      path: file.path,
      line: lineOf(index),
      language: "python",
      kind: "http",
      framework: "fastapi",
      symbol: `${method} ${route}`,
      input:
        readsBody || rawParameter || untypedBodyParameter || (modelParameter && mutating)
          ? "request body"
          : "request parameters",
      evidence: `${file.path}:${lineOf(index)} ${(lines[index] ?? "").trim()}`,
      validated,
      ...(modelParameter
        ? {
            schema: annotationBase(modelParameter.annotation),
            validation: {
              schema: annotationBase(modelParameter.annotation),
              line: lineOf(index),
              detail: `FastAPI validates ${modelParameter.name}: ${modelParameter.annotation}`,
            },
          }
        : explicitValidation
          ? { schema: explicitValidation.schema, validation: explicitValidation }
          : {}),
      ...(!validated
        ? {
            reason:
              rawParameter || untypedBodyParameter || readsBody
                ? "request body is read without a pydantic model or model_validate call"
                : "request parameters have no pydantic schema",
          }
        : {}),
    })
  }
  return sites
}

function validationsOf(lines: readonly string[], schemas: readonly BoundarySchema[]): BoundaryValidation[] {
  const names = new Set(schemas.map((schema) => schema.name))
  const validations: BoundaryValidation[] = []
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? ""
    const match = VALIDATION_CALL.exec(line)
    if (!match) continue
    const schema = match[1] ?? match[3] ?? match[4]
    if (!schema || !names.has(schema)) continue
    validations.push({ schema, line: lineOf(index), detail: line.trim() })
  }
  return validations
}

export function analyzePython(file: BoundaryFile): BoundaryAnalysis {
  const lines = file.source.split(/\r?\n/)
  const schemas = schemasOf(lines)
  const validations = validationsOf(lines, schemas)
  const sites = routeSites(file, lines, validations)
  return { sites, schemas, validations, unsupported: [] }
}
