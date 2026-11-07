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

const PERMISSIVE_ANNOTATIONS = new Set(["dict", "Dict", "Mapping", "MutableMapping", "Any", "object"])
const CONTAINER_ANNOTATIONS = new Set([
  "list",
  "List",
  "Sequence",
  "MutableSequence",
  "tuple",
  "Tuple",
  "set",
  "Set",
  "frozenset",
  "FrozenSet",
  "Collection",
  "Iterable",
  "Iterator",
])
const COMBINATOR_ANNOTATIONS = new Set(["Optional", "Union"])
const NULL_ANNOTATIONS = new Set(["None", "NoneType"])

const ROUTE_START = /^\s*@(app|router|api)\.(get|post|put|patch|delete)\(/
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

interface AnnotationNode {
  outer: string
  args: AnnotationNode[]
  raw: string
}

function splitTopLevel(text: string, separator: string): string[] {
  const parts: string[] = []
  let depth = 0
  let quote: string | undefined
  let current = ""
  for (const char of text) {
    if (quote) {
      current += char
      if (char === quote) quote = undefined
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      current += char
      continue
    }
    if (char === "[" || char === "(" || char === "{") depth += 1
    if (char === "]" || char === ")" || char === "}") depth -= 1
    if (char === separator && depth === 0) {
      parts.push(current)
      current = ""
      continue
    }
    current += char
  }
  if (current.trim()) parts.push(current)
  return parts
}

function unquoteForwardRef(expression: string): string {
  if (expression.length < 2) return expression
  const first = expression[0]
  const last = expression[expression.length - 1]
  if ((first === '"' || first === "'") && first === last) return expression.slice(1, -1).trim()
  return expression
}

function genericOpen(expression: string): number {
  let parenDepth = 0
  let braceDepth = 0
  let quote: string | undefined
  for (let index = 0; index < expression.length; index += 1) {
    const char = expression[index]
    if (quote) {
      if (char === quote) quote = undefined
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      continue
    }
    if (char === "(") parenDepth += 1
    if (char === ")") parenDepth -= 1
    if (char === "{") braceDepth += 1
    if (char === "}") braceDepth -= 1
    if (char === "[" && parenDepth === 0 && braceDepth === 0) return index
  }
  return -1
}

function genericClose(expression: string, open: number): number {
  let depth = 0
  let quote: string | undefined
  for (let index = open; index < expression.length; index += 1) {
    const char = expression[index]
    if (quote) {
      if (char === quote) quote = undefined
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      continue
    }
    if (char === "[") depth += 1
    if (char === "]") {
      depth -= 1
      if (depth === 0) return index
    }
  }
  return -1
}

function parseAnnotation(annotation: string): AnnotationNode {
  const raw = annotation.trim()
  const unquoted = unquoteForwardRef(raw)
  if (unquoted !== raw) return parseAnnotation(unquoted)

  // PEP 604 union: split on top-level `|` before any generic handling.
  const arms = splitTopLevel(raw, "|")
  if (arms.length > 1) return { outer: "Union", args: arms.map(parseAnnotation), raw }

  const open = genericOpen(raw)
  if (open === -1) {
    const dot = raw.lastIndexOf(".")
    return { outer: (dot === -1 ? raw : raw.slice(dot + 1)).trim(), args: [], raw }
  }
  const close = genericClose(raw, open)
  if (close === -1) return { outer: raw, args: [], raw }
  const tail = raw.slice(close + 1).trim()
  // Do not silently drop a tail after the closing bracket.
  if (tail !== "") return { outer: raw, args: [], raw }

  const outerExpression = raw.slice(0, open).trim()
  const dot = outerExpression.lastIndexOf(".")
  const outer = (dot === -1 ? outerExpression : outerExpression.slice(dot + 1)).trim()
  const inner = raw.slice(open + 1, close)
  return { outer, args: splitTopLevel(inner, ",").map(parseAnnotation), raw }
}

function isModelNode(node: AnnotationNode): boolean {
  return (
    node.args.length === 0 &&
    /^[A-Z]/.test(node.outer) &&
    node.outer !== "Request" &&
    !SCALAR_ANNOTATIONS.has(node.outer) &&
    !PERMISSIVE_ANNOTATIONS.has(node.outer) &&
    !COMBINATOR_ANNOTATIONS.has(node.outer) &&
    !CONTAINER_ANNOTATIONS.has(node.outer) &&
    node.outer !== "Literal" &&
    node.outer !== "Annotated" &&
    node.outer !== "Union"
  )
}

function validateAnnotation(node: AnnotationNode): boolean {
  const name = node.outer
  if (name === "Request") return false
  // Literal arguments are values, not types: the annotation itself validates.
  if (name === "Literal") return node.args.length > 0
  // Annotated[X, ...metadata] validates only X; metadata is not a type.
  if (name === "Annotated") {
    const first = node.args[0]
    return first !== undefined && validateAnnotation(first)
  }
  if (node.args.length > 0) {
    const every = node.args.every(validateAnnotation)
    if (
      PERMISSIVE_ANNOTATIONS.has(name) ||
      COMBINATOR_ANNOTATIONS.has(name) ||
      CONTAINER_ANNOTATIONS.has(name)
    ) {
      return every
    }
    // A generic model-shaped annotation (`Model[T]`) is validated only when
    // every type argument is validated.
    return /^[A-Z]/.test(name) && every
  }
  if (PERMISSIVE_ANNOTATIONS.has(name)) return false
  if (NULL_ANNOTATIONS.has(name)) return true
  if (SCALAR_ANNOTATIONS.has(name)) return true
  if (COMBINATOR_ANNOTATIONS.has(name) || CONTAINER_ANNOTATIONS.has(name)) return false
  // A bare PascalCase identifier is an imported pydantic model (`UserCreate`).
  return /^[A-Z]/.test(name)
}

function isAnnotationValidated(annotation: string): boolean {
  return validateAnnotation(parseAnnotation(annotation))
}

function isModelAnnotation(annotation: string): boolean {
  return isModelNode(parseAnnotation(annotation))
}

function isBodyAnnotation(annotation: string): boolean {
  const node = parseAnnotation(annotation)
  return node.outer === "Request" || PERMISSIVE_ANNOTATIONS.has(node.outer) || isModelNode(node)
}

function isBodyShapedNode(node: AnnotationNode): boolean {
  if (node.outer === "Request" || PERMISSIVE_ANNOTATIONS.has(node.outer) || isModelNode(node)) return true
  if (node.outer === "Annotated") return node.args.length > 0 && node.args[0] ? isBodyShapedNode(node.args[0]) : false
  if (node.outer === "Union" || COMBINATOR_ANNOTATIONS.has(node.outer)) return node.args.some(isBodyShapedNode)
  if (CONTAINER_ANNOTATIONS.has(node.outer)) return true
  if (node.args.length > 0) return node.args.some(isBodyShapedNode)
  return false
}

function isBodyShapedAnnotation(annotation: string): boolean {
  return isBodyShapedNode(parseAnnotation(annotation))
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

function routeDecorator(
  lines: readonly string[],
  start: number,
): { method: string; route: string; end: number } | undefined {
  const match = ROUTE_START.exec(lines[start] ?? "")
  if (!match) return undefined
  let depth = 0
  let seenOpen = false
  let text = ""
  let end = start
  for (let index = start; index < lines.length; index += 1) {
    const line = lines[index] ?? ""
    text += (index === start ? "" : "\n") + line
    for (const char of line) {
      if (char === "(") {
        depth += 1
        seenOpen = true
      }
      if (char === ")") depth -= 1
    }
    if (seenOpen && depth <= 0) {
      end = index
      break
    }
  }
  const route = /\(\s*["']([^"']+)["']/.exec(text)
  if (!route) return undefined
  return { method: match[2] ?? "", route: route[1] ?? "", end }
}

function routeSites(
  file: BoundaryFile,
  lines: readonly string[],
  validations: BoundaryValidation[],
): BoundarySite[] {
  const sites: BoundarySite[] = []
  for (let index = 0; index < lines.length; index += 1) {
    const decorator = routeDecorator(lines, index)
    if (!decorator) continue
    const method = decorator.method.toUpperCase()
    const route = decorator.route
    let defIndex = decorator.end + 1
    while (defIndex < lines.length && !DEF_LINE.test(lines[defIndex] ?? "")) {
      if ((lines[defIndex] ?? "").trim() !== "" && !/^\s*@/.test(lines[defIndex] ?? "")) break
      defIndex += 1
    }
    if (!DEF_LINE.test(lines[defIndex] ?? "")) continue
    const signature = signatureOf(lines, defIndex)
    const body = functionBody(lines, defIndex)
    const parameters = parametersOf(signature.text)
    // Validation is semantic, recursively over generic arguments:
    // `list[int]` / `Dict[str, str]` / `Optional[list[str]]` are validated;
    // `Dict[str, Any]` / `Optional[dict]` / `Union[dict, str]` are not.
    const allValidated =
      parameters.length > 0 && parameters.every((parameter) => isAnnotationValidated(parameter.annotation))
    const bodyParameter = parameters.find((parameter) => isBodyAnnotation(parameter.annotation))
    const bodyShapedParameter = parameters.find((parameter) => isBodyShapedAnnotation(parameter.annotation))
    const modelParameter = parameters.find((parameter) => isModelAnnotation(parameter.annotation))
    const modelName = modelParameter ? parseAnnotation(modelParameter.annotation).outer : undefined
    const readsBody = RAW_BODY.test(body.text)
    const validationMatch = VALIDATION_CALL.exec(body.text)
    const explicitValidation = validationMatch
      ? validations.find((validation) => validation.line >= lineOf(defIndex) && validation.line <= lineOf(body.end))
      : undefined
    const hasInput = parameters.length > 0 || readsBody
    if (!hasInput) continue
    const validated = Boolean(explicitValidation) || Boolean(validationMatch) || (allValidated && !readsBody)
    const mutating = ["POST", "PUT", "PATCH"].includes(method)
    const bodyInput = readsBody || Boolean(bodyParameter) || (mutating && Boolean(bodyShapedParameter))
    sites.push({
      path: file.path,
      line: lineOf(index),
      language: "python",
      kind: "http",
      framework: "fastapi",
      symbol: `${method} ${route}`,
      input: bodyInput ? "request body" : "request parameters",
      evidence: `${file.path}:${lineOf(index)} ${(lines[index] ?? "").trim()}`,
      validated,
      ...(validated && modelParameter && modelName
        ? {
            schema: modelName,
            validation: {
              schema: modelName,
              line: lineOf(index),
              detail: `FastAPI validates ${modelParameter.name}: ${modelParameter.annotation}`,
            },
          }
        : explicitValidation
          ? { schema: explicitValidation.schema, validation: explicitValidation }
          : {}),
      ...(!validated
        ? {
            reason: bodyInput
              ? "request body is read without a pydantic model or model_validate call"
              : "request parameters have no validated FastAPI annotation",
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
