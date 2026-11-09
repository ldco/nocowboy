/**
 * Spring Boot StackPack.
 *
 * Spring's defects are structural. A repository call inside a loop is a query
 * per row, not one query; a controller class that maps an `/admin` path and
 * carries no method security trusts every caller; `@Autowired` on a field
 * bypasses constructor injection and hides a required dependency; and a
 * `@RequestBody` parameter without `@Valid` reaches the handler unvalidated.
 *
 * Every rule is path-aware and reads one file. Only the declarations the file
 * actually contains are reported, so a Kotlin or Java controller with the good
 * shape stays silent.
 *
 * Pure: source text in, matches out.
 */

import { matchAt, matchRegex, matchRegexInCode } from "../../languages/matcher"
import { blockBodies, lineAt, lineText, whenPath } from "../match"
import type { StackPack, StackRule, StackRuleMatch } from "../types"

import FIXTURES from "./fixtures/spring.json"

const VERSION = "1.0.0"

function isSpringSource(path: string): boolean {
  return /\.(?:java|kt|kts)$/.test(path)
}

/** Java/Kotlin loops: `for`, `while`, and Kotlin's `forEach` block. */
const LOOP = /\b(?:for|while)\s*\([^)]*\)\s*\{|\.(?:forEach|forEachIndexed)\s*\{/g
const REPOSITORY_FINDER =
  /\.\s*(?:findAll|findAllById|findById|findOne|findBy\w+|getById|getOne|getReferenceById)\s*\(/g

const ADMIN_MAPPING =
  /@(?:RequestMapping|GetMapping|PostMapping|PutMapping|PatchMapping|DeleteMapping)\s*\(\s*(?:value\s*=\s*|path\s*=\s*)?["'][^"']*\/admin(?:[/"'])/g

const SECURITY = /@(?:PreAuthorize|PostAuthorize|Secured|RolesAllowed|PreFilter|PostFilter)\b/

const FIELD_INJECTION =
  /@(?:Autowired|Inject)(?:\s*\([^)]*\))?\s+(?:(?:private|protected|public)\s+)?(?:final\s+)?[A-Z][\w$]*(?:\s*<[^;{}()]*>)?\s+\w+\s*;/g

const REQUEST_BODY = /@RequestBody\b/g
const VALIDATED = /@(?:Valid|Validated)\b/

/** Repository finder calls inside a loop body: one query per iteration. */
function jpaNPlusOne(source: string): StackRuleMatch[] {
  const out: StackRuleMatch[] = []
  for (const loop of blockBodies(source, LOOP)) {
    const pattern = new RegExp(REPOSITORY_FINDER.source, "g")
    let match: RegExpExecArray | null
    while ((match = pattern.exec(loop.body)) !== null) {
      const index = loop.open + 1 + match.index
      out.push({ line: lineAt(source, index), evidence: lineText(source, index) })
    }
  }
  return out
}

/** Start of the parameter that contains `index`, delimited by `(` or `,`. */
function parameterStart(source: string, index: number): number {
  let depth = 0
  for (let cursor = index - 1; cursor >= 0; cursor--) {
    const char = source[cursor]
    if (char === ")" || char === "}" || char === "]") depth++
    else if (char === "(" || char === "{" || char === "[") {
      if (depth === 0) return cursor + 1
      depth--
    } else if (char === "," && depth === 0) return cursor + 1
  }
  return 0
}

function unvalidatedRequestBody(source: string): StackRuleMatch[] {
  const out: StackRuleMatch[] = []
  const pattern = new RegExp(REQUEST_BODY.source, "g")
  let match: RegExpExecArray | null
  while ((match = pattern.exec(source)) !== null) {
    const start = parameterStart(source, match.index)
    if (VALIDATED.test(source.slice(start, match.index))) continue
    out.push(matchAt(source, match.index))
  }
  return out
}

const RULES: StackRule[] = [
  {
    id: "jpa-n-plus-one",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "Spring Data repository call inside a loop in a service or controller",
    message: "A repository finder runs inside a loop, issuing one query per iteration",
    match: whenPath(isSpringSource, (file) => jpaNPlusOne(file.source)),
    examples: FIXTURES.examples["jpa-n-plus-one"],
    rationale:
      "Each iteration asks the database again. With N parents that is N+1 round trips; a lazy association adds one more per child, which is why the fix is an eager query, not a bigger connection pool.",
    fix: "Fetch the children in one query (`findAllByParentIdIn`) or with an entity graph / fetch join, then iterate the loaded collection.",
    source: "Spring Data JPA reference: query methods and fetch strategies",
  },
  {
    id: "admin-route-no-auth",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "Spring MVC mapping whose path contains `/admin`",
    message: "An `/admin` mapping has no method or class security annotation in the module",
    match: whenPath(isSpringSource, (file) =>
      SECURITY.test(file.source) ? [] : matchRegex(file.source, ADMIN_MAPPING),
    ),
    examples: FIXTURES.examples["admin-route-no-auth"],
    rationale:
      "An admin path is a privileged surface. Without `@PreAuthorize`/`@Secured`/`@RolesAllowed` the handler is reachable by any authenticated or anonymous caller, depending on the filter chain.",
    fix: "Annotate the class or the method with a role check and keep the URL rule in the security configuration as a second layer.",
    source: "Spring Security reference: method security and request authorization",
  },
  {
    id: "field-injection",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "Spring component with `@Autowired` on a field",
    message: "A dependency is injected into a field instead of the constructor",
    match: whenPath(isSpringSource, (file) => matchRegexInCode(file.source, FIELD_INJECTION)),
    examples: FIXTURES.examples["field-injection"],
    rationale:
      "Field injection hides required dependencies, prevents `final` immutability and makes the bean unconstructable outside a container, so a unit test has to reflect into it.",
    fix: "Declare the dependency `final` and inject it through the constructor.",
    source: "Spring Framework reference: constructor-based dependency injection",
  },
  {
    id: "unvalidated-request-body",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "Spring MVC handler parameter annotated `@RequestBody`",
    message: "A `@RequestBody` parameter has no `@Valid` in its declaration",
    match: whenPath(isSpringSource, (file) => unvalidatedRequestBody(file.source)),
    examples: FIXTURES.examples["unvalidated-request-body"],
    rationale:
      "Spring deserializes the body and skips bean validation unless the parameter is marked `@Valid`; the handler then receives whichever fields the client sent.",
    fix: "Annotate the parameter `@Valid` (or `@Validated`) and declare the constraints on the request type.",
    source: "Spring Framework reference: validation of method parameters",
  },
]

export const SPRING_PACK: StackPack = {
  id: "spring-boot",
  title: "Spring Boot",
  language: "java",
  frameworks: ["spring-boot-starter-web", "spring-boot-starter-webflux"],
  priority: "P1",
  kind: "framework",
  detection: {
    dependencies: ["spring-boot-starter-web", "spring-boot-starter-webflux"],
    configFiles: [],
    conventions: [],
  },
  rules: RULES,
  semantic: {
    focus: [
      "JPA access patterns: repository calls in loops, lazy associations, missing fetch joins",
      "authorization: method security on privileged controllers and admin paths",
      "transactions: boundaries, propagation and self-invocation",
      "request validation: `@Valid` on bodies and constraint annotations on DTOs",
    ],
    idioms: [
      "a `@Transactional` method only proxies through an external call",
      "constructor injection is the only dependency the bean graph can verify",
      "`@PreAuthorize` is evaluated after the security filter chain resolved the principal",
    ],
    contextRecipe: [
      "the controller and its mappings plus security annotations",
      "the service and its repository calls, including loops",
      "the JPA entities and their association fetch types",
      "the security configuration and the filter chain",
    ],
  },
  corpus: FIXTURES.corpus,
  source: "Spring Framework and Spring Boot documentation: Data JPA, method security, dependency injection, validation",
  version: VERSION,
}
