/**
 * Fiber StackPack.
 *
 * Fiber is an Express-shaped API over fasthttp. The shared web-router defects
 * apply unchanged: middleware after a route, a discarded body-parser error and a
 * wildcard CORS origin with credentials. Fiber's default body limit exists, so
 * the pack does not claim a body-limit defect.
 */

import { whenPath } from "../match"
import type { StackPack, StackRule } from "../types"
import { bindingErrorDiscarded, corsWildcardCredentials, isGoSource, middlewareAfterRoute } from "./shared"

const VERSION = "1.0.0"
const SOURCE = "Fiber documentation: middleware, BodyParser, CORS"

const RULES: StackRule[] = [
  {
    id: "cors-wildcard-credentials",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "fiber CORS middleware configuration",
    message: "A wildcard CORS origin is combined with credentials",
    match: whenPath(isGoSource, (file) => corsWildcardCredentials(file.source)),
    examples: {
      path: "cmd/api/main.go",
      bad: ["package main", "", 'import ("github.com/gofiber/fiber/v2"; "github.com/gofiber/fiber/v2/middleware/cors")', "", "func main() {", "    app := fiber.New()", '    app.Use(cors.New(cors.Config{AllowOrigins: "*", AllowCredentials: true}))', "}", ""].join("\n"),
      good: ["package main", "", 'import ("github.com/gofiber/fiber/v2"; "github.com/gofiber/fiber/v2/middleware/cors")', "", "func main() {", "    app := fiber.New()", '    app.Use(cors.New(cors.Config{AllowOrigins: "https://app.example.com", AllowCredentials: true}))', '    app.Post("/users", createUser)', "}", ""].join("\n"),
    },
    rationale:
      "With credentials Fiber reflects the caller's origin, so a wildcard entry lets any site read an authenticated response.",
    fix: "List the exact origins that may call the API with credentials.",
    source: SOURCE,
  },
  {
    id: "binding-error-discarded",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "fiber binding results",
    message: "A Fiber body-parser result is discarded",
    match: whenPath(isGoSource, (file) => bindingErrorDiscarded(file.source)),
    examples: {
      path: "internal/http/users.go",
      bad: ["package httpapi", "", 'import "github.com/gofiber/fiber/v2"', "", "func createUser(c *fiber.Ctx) error {", "    var payload CreateUser", "    _ = c.BodyParser(&payload)", "    return c.JSON(200, payload)", "}", ""].join("\n"),
      good: ["package httpapi", "", 'import "github.com/gofiber/fiber/v2"', "", "func createUser(c *fiber.Ctx) error {", "    var payload CreateUser", "    if err := c.BodyParser(&payload); err != nil {", "        return fiber.NewError(fiber.StatusBadRequest, err.Error())", "    }", "    return c.Status(fiber.StatusCreated).JSON(payload)", "}", ""].join("\n"),
    },
    rationale:
      "A discarded parse error means validation failed silently and the handler writes a zero-valued struct.",
    fix: "Check the parse error, answer 400, and return before touching the payload.",
    source: SOURCE,
  },
  {
    id: "middleware-after-route",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "fiber router middleware order",
    message: "Middleware is registered on a Fiber app after it already has routes",
    match: whenPath(isGoSource, (file) => middlewareAfterRoute(file.source)),
    examples: {
      path: "cmd/api/main.go",
      bad: ["package main", "", 'import ("github.com/gofiber/fiber/v2"; "github.com/gofiber/fiber/v2/middleware/recover")', "", "func main() {", "    app := fiber.New()", '    app.Get("/health", health)', "    app.Use(recover.New())", "}", ""].join("\n"),
      good: ["package main", "", 'import ("github.com/gofiber/fiber/v2"; "github.com/gofiber/fiber/v2/middleware/recover")', "", "func main() {", "    app := fiber.New()", "    app.Use(recover.New())", '    app.Get("/health", health)', "}", ""].join("\n"),
    },
    rationale:
      "Fiber applies middleware to routes registered after the `Use` call, so middleware added later silently protects nothing.",
    fix: "Register middleware before the first route on the same app or group.",
    source: SOURCE,
  },
]

export const FIBER_PACK: StackPack = {
  id: "fiber",
  title: "Fiber",
  language: "go",
  frameworks: ["github.com/gofiber/fiber/v2"],
  priority: "P1",
  kind: "framework",
  detection: { dependencies: ["github.com/gofiber/fiber/v2"], configFiles: [], conventions: [] },
  rules: RULES,
  semantic: {
    focus: [
      "middleware order and group-level auth/rate-limit coverage",
      "BodyParser and validation: the handler answers 400 before it continues",
      "error handling: a returned error carries the status the client must see",
      "CORS configured explicitly rather than left permissive",
    ],
    idioms: [
      "`app.Group` carries its own middleware chain",
      "`c.BodyParser` returns an error that must be checked",
      "`fiber.NewError` is the status-aware error the framework serializes",
    ],
    contextRecipe: [
      "the Fiber app wiring and its middleware chain",
      "the handler that parses the request body",
      "the group that applies auth and rate limiting",
    ],
  },
  corpus: {
    clean: [
      {
        id: "fiber-clean",
        files: [
          {
            path: "cmd/api/main.go",
            source: [
              "package main",
              "",
              'import ("github.com/gofiber/fiber/v2"; "github.com/gofiber/fiber/v2/middleware/cors"; "github.com/gofiber/fiber/v2/middleware/recover")',
              "",
              "func main() {",
              "    app := fiber.New()",
              "    app.Use(recover.New())",
              '    app.Use(cors.New(cors.Config{AllowOrigins: "https://app.example.com", AllowCredentials: true}))',
              '    app.Post("/users", createUser)',
              "}",
              "",
              "func createUser(c *fiber.Ctx) error {",
              "    var payload CreateUser",
              "    if err := c.BodyParser(&payload); err != nil {",
              "        return fiber.NewError(fiber.StatusBadRequest, err.Error())",
              "    }",
              "    return c.Status(fiber.StatusCreated).JSON(payload)",
              "}",
              "",
            ].join("\n"),
          },
        ],
      },
    ],
    defect: [
      {
        id: "cors-wildcard-credentials",
        files: [
          {
            path: "cmd/api/main.go",
            source: ["package main", "", 'import ("github.com/gofiber/fiber/v2"; "github.com/gofiber/fiber/v2/middleware/cors")', "", "func main() {", "    app := fiber.New()", '    app.Use(cors.New(cors.Config{AllowOrigins: "*", AllowCredentials: true}))', "}", ""].join("\n"),
          },
        ],
        expected: [{ ruleId: "cors-wildcard-credentials", path: "cmd/api/main.go" }],
      },
      {
        id: "binding-error-discarded",
        files: [
          {
            path: "internal/http/users.go",
            source: ["package httpapi", "", 'import "github.com/gofiber/fiber/v2"', "", "func createUser(c *fiber.Ctx) error {", "    var payload CreateUser", "    _ = c.BodyParser(&payload)", "    return c.JSON(200, payload)", "}", ""].join("\n"),
          },
        ],
        expected: [{ ruleId: "binding-error-discarded", path: "internal/http/users.go" }],
      },
      {
        id: "middleware-after-route",
        files: [
          {
            path: "cmd/api/main.go",
            source: ["package main", "", 'import ("github.com/gofiber/fiber/v2"; "github.com/gofiber/fiber/v2/middleware/recover")', "", "func main() {", "    app := fiber.New()", '    app.Get("/health", health)', "    app.Use(recover.New())", "}", ""].join("\n"),
          },
        ],
        expected: [{ ruleId: "middleware-after-route", path: "cmd/api/main.go" }],
      },
    ],
  },
  source: SOURCE,
  version: VERSION,
}
