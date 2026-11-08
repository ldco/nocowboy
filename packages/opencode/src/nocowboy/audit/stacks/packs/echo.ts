/**
 * Echo StackPack.
 *
 * Echo shares the web-router defects with Gin and Fiber: middleware registered
 * after a route misses it, a discarded bind error turns an invalid payload into
 * an empty struct, and a wildcard CORS origin with credentials reflects any
 * caller. Auth and rate limiting stay in the semantic recipe because they are
 * usually configured at the group level.
 */

import { whenPath } from "../match"
import type { StackPack, StackRule } from "../types"
import { bindingErrorDiscarded, corsWildcardCredentials, isGoSource, middlewareAfterRoute } from "./shared"

const VERSION = "1.0.0"
const SOURCE = "Echo documentation: middleware, binding, CORS"

const RULES: StackRule[] = [
  {
    id: "cors-wildcard-credentials",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "echo CORS middleware configuration",
    message: "A wildcard CORS origin is combined with credentials",
    match: whenPath(isGoSource, (file) => corsWildcardCredentials(file.source)),
    examples: {
      path: "cmd/api/main.go",
      bad: ["package main", "", 'import ("github.com/labstack/echo/v4"; "github.com/labstack/echo/v4/middleware")', "", "func main() {", "    e := echo.New()", '    e.Use(middleware.CORSWithConfig(middleware.CORSConfig{AllowOrigins: []string{"*"}, AllowCredentials: true}))', "}", ""].join("\n"),
      good: ["package main", "", 'import ("github.com/labstack/echo/v4"; "github.com/labstack/echo/v4/middleware")', "", "func main() {", "    e := echo.New()", '    e.Use(middleware.CORSWithConfig(middleware.CORSConfig{AllowOrigins: []string{"https://app.example.com"}, AllowCredentials: true}))', '    e.POST("/users", createUser)', "}", ""].join("\n"),
    },
    rationale:
      "With credentials Echo echoes the caller's origin, so a wildcard entry lets any site read an authenticated response.",
    fix: "List the exact origins that may call the API with credentials.",
    source: SOURCE,
  },
  {
    id: "binding-error-discarded",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "echo binding results",
    message: "A handler discards all three `c.Bind` outputs",
    match: whenPath(isGoSource, (file) => bindingErrorDiscarded(file.source)),
    examples: {
      path: "internal/http/users.go",
      bad: ["package httpapi", "", 'import "github.com/labstack/echo/v4"', "", "func createUser(c echo.Context) error {", "    var payload CreateUser", "    _ = c.Bind(&payload)", "    return c.JSON(200, payload)", "}", ""].join("\n"),
      good: ["package httpapi", "", 'import ("net/http"; "github.com/labstack/echo/v4")', "", "func createUser(c echo.Context) error {", "    var payload CreateUser", "    if err := c.Bind(&payload); err != nil {", "        return echo.NewHTTPError(http.StatusBadRequest, err.Error())", "    }", "    return c.JSON(http.StatusCreated, payload)", "}", ""].join("\n"),
    },
    rationale:
      "`c.Bind` reports both a bind error and an HTTP error; discarding them means validation failed silently and the handler writes a zero-valued struct.",
    fix: "Check the bind error, return the HTTP error, and stop before touching the payload.",
    source: SOURCE,
  },
  {
    id: "middleware-after-route",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "echo router middleware order",
    message: "Middleware is registered on an Echo instance after it already has routes",
    match: whenPath(isGoSource, (file) => middlewareAfterRoute(file.source)),
    examples: {
      path: "cmd/api/main.go",
      bad: ["package main", "", 'import ("github.com/labstack/echo/v4"; "github.com/labstack/echo/v4/middleware")', "", "func main() {", "    e := echo.New()", '    e.GET("/health", health)', "    e.Use(middleware.Recover())", "}", ""].join("\n"),
      good: ["package main", "", 'import ("github.com/labstack/echo/v4"; "github.com/labstack/echo/v4/middleware")', "", "func main() {", "    e := echo.New()", "    e.Use(middleware.Recover())", '    e.GET("/health", health)', "}", ""].join("\n"),
    },
    rationale:
      "Echo applies middleware to routes registered after the `Use` call, so middleware added later silently protects nothing.",
    fix: "Register middleware before the first route on the same instance or group.",
    source: SOURCE,
  },
]

export const ECHO_PACK: StackPack = {
  id: "echo",
  title: "Echo",
  language: "go",
  frameworks: ["github.com/labstack/echo/v4"],
  priority: "P1",
  kind: "framework",
  detection: { dependencies: ["github.com/labstack/echo/v4"], configFiles: [], conventions: [] },
  rules: RULES,
  semantic: {
    focus: [
      "middleware order and group-level auth/rate-limit coverage",
      "binding and validation: the handler answers 400 before it continues",
      "error handling: a returned error carries the HTTP status the client must see",
      "CORS and body limits configured explicitly rather than left at the default",
    ],
    idioms: [
      "`e.Group` carries its own middleware chain",
      "`c.Bind` returns both a bind error and an HTTP error",
      "`echo.HTTPError` is the status-aware error the framework serializes",
    ],
    contextRecipe: [
      "the Echo instance wiring and its middleware chain",
      "the handler that binds the request",
      "the group that applies auth and rate limiting",
    ],
  },
  corpus: {
    clean: [
      {
        id: "echo-clean",
        files: [
          {
            path: "cmd/api/main.go",
            source: [
              "package main",
              "",
              'import ("net/http"; "github.com/labstack/echo/v4"; "github.com/labstack/echo/v4/middleware")',
              "",
              "func main() {",
              "    e := echo.New()",
              "    e.Use(middleware.Recover())",
              '    e.Use(middleware.CORSWithConfig(middleware.CORSConfig{AllowOrigins: []string{"https://app.example.com"}, AllowCredentials: true}))',
              "    e.Use(middleware.RateLimiter(middleware.NewRateLimiterMemoryStore(20)))",
              '    e.POST("/users", createUser)',
              "}",
              "",
              "func createUser(c echo.Context) error {",
              "    var payload CreateUser",
              "    if err := c.Bind(&payload); err != nil {",
              "        return echo.NewHTTPError(http.StatusBadRequest, err.Error())",
              "    }",
              "    return c.JSON(http.StatusCreated, payload)",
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
            source: ["package main", "", 'import ("github.com/labstack/echo/v4"; "github.com/labstack/echo/v4/middleware")', "", "func main() {", "    e := echo.New()", '    e.Use(middleware.CORSWithConfig(middleware.CORSConfig{AllowOrigins: []string{"*"}, AllowCredentials: true}))', "}", ""].join("\n"),
          },
        ],
        expected: [{ ruleId: "cors-wildcard-credentials", path: "cmd/api/main.go" }],
      },
      {
        id: "binding-error-discarded",
        files: [
          {
            path: "internal/http/users.go",
            source: ["package httpapi", "", 'import "github.com/labstack/echo/v4"', "", "func createUser(c echo.Context) error {", "    var payload CreateUser", "    _ = c.Bind(&payload)", "    return c.JSON(200, payload)", "}", ""].join("\n"),
          },
        ],
        expected: [{ ruleId: "binding-error-discarded", path: "internal/http/users.go" }],
      },
      {
        id: "middleware-after-route",
        files: [
          {
            path: "cmd/api/main.go",
            source: ["package main", "", 'import ("github.com/labstack/echo/v4"; "github.com/labstack/echo/v4/middleware")', "", "func main() {", "    e := echo.New()", '    e.GET("/health", health)', "    e.Use(middleware.Recover())", "}", ""].join("\n"),
          },
        ],
        expected: [{ ruleId: "middleware-after-route", path: "cmd/api/main.go" }],
      },
    ],
  },
  source: SOURCE,
  version: VERSION,
}
