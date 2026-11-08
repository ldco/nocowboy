/**
 * NestJS StackPack.
 *
 * Nest makes the dependency-injection graph and the guard pipeline explicit,
 * so the three defects here are structural: a controller method that accepts
 * `any` in `@Body()` has no DTO contract, a write controller with no
 * `@UseGuards` is unguarded, and `new XService()` bypasses the injector and the
 * lifecycle Nest manages.
 */

import { sourceMatches, whenPath } from "../match"
import type { StackPack, StackRule } from "../types"

import FIXTURES from "./fixtures/nest.json"

const VERSION = "1.0.0"

const BODY_ANY = /@Body\(\s*\)\s*\w+\s*:\s*any\b/g
const WRITE_ROUTE = /@(?:Post|Put|Patch|Delete)\s*\(/
const CONTROLLER = /@Controller\s*\(/
const GUARD = /@UseGuards\s*\(/
const NEW_SERVICE = /\bnew\s+[A-Z]\w*Service\s*\(/g

const RULES: StackRule[] = [
  {
    id: "body-any",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "NestJS controller handlers",
    message: "A controller accepts `@Body()` as `any`, bypassing the DTO validation pipeline",
    match: whenPath(
      (path) => /\.(?:ts|js)$/.test(path),
      (file) => sourceMatches(file.source, BODY_ANY),
    ),
    examples: FIXTURES.examples["body-any"],
    rationale:
      "Nest validates a body only against the parameter type; `any` removes the class metadata and the global `ValidationPipe` has nothing to check.",
    fix: "Type the parameter with a DTO class that uses `class-validator` decorators.",
    source: "Nest documentation: validation and DTOs",
  },
  {
    id: "controller-no-guard",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "NestJS controllers with write routes",
    message: "A write controller has no `@UseGuards`, so its routes are unauthenticated",
    match: whenPath(
      (path) => /\.(?:ts|js)$/.test(path),
      (file) => {
        if (!CONTROLLER.test(file.source) || !WRITE_ROUTE.test(file.source) || GUARD.test(file.source)) return []
        const index = file.source.search(CONTROLLER)
        return [{ line: file.source.slice(0, index).split("\n").length, evidence: "controller without @UseGuards" }]
      },
    ),
    examples: FIXTURES.examples["controller-no-guard"],
    rationale:
      "A guard is the only thing that rejects a Nest request before the handler; a write controller without `@UseGuards` is reachable by any caller.",
    fix: "Guard the controller (or each write method) and assert the role in the guard.",
    source: "Nest documentation: guards",
  },
  {
    id: "manual-service-instantiation",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "NestJS providers",
    message: "A provider constructs a service with `new`, bypassing dependency injection",
    match: whenPath(
      (path) => /\.(?:ts|js)$/.test(path),
      (file) => sourceMatches(file.source, NEW_SERVICE),
    ),
    examples: FIXTURES.examples["manual-service-instantiation"],
    rationale:
      "`new XService()` skips the injector: the instance has no injected dependencies, no request scope and no lifecycle hooks Nest would call.",
    fix: "Inject the service through the constructor and register it in the module providers.",
    source: "Nest documentation: dependency injection",
  },
]

export const NEST_PACK: StackPack = {
  id: "nest",
  title: "NestJS",
  language: "typescript",
  frameworks: ["@nestjs/core"],
  priority: "P1",
  kind: "framework",
  detection: {
    dependencies: ["@nestjs/core"],
    configFiles: [],
    conventions: [],
  },
  rules: RULES,
  semantic: {
    focus: [
      "DTO validation: `any` bodies and missing class-validator metadata",
      "guards: write controllers and privileged methods",
      "dependency injection: manual construction and module providers",
      "exception filters and global pipes",
    ],
    idioms: [
      "`ValidationPipe` validates against the parameter's DTO class",
      "guards run before pipes and handlers",
      "the injector owns provider construction and lifecycle",
    ],
    contextRecipe: [
      "the controller and its route decorators",
      "the DTO and its class-validator decorators",
      "the module providers and the guard registration",
    ],
  },
  corpus: FIXTURES.corpus,
  source: "Nest documentation: validation, guards, dependency injection",
  version: VERSION,
}
