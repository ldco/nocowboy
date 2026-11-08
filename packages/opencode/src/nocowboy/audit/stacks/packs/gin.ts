/**
 * Gin StackPack.
 *
 * Gin's defects are ordering and failure handling: middleware registered after a
 * route never applies to it, a discarded binding error turns invalid input into
 * an empty struct, a wildcard CORS origin with credentials lets any site call
 * the API, and the default proxy trust accepts a spoofed client address. The
 * route/middleware and CORS matchers are shared with Echo and Fiber.
 */

import { matchRegex } from "../../languages/matcher"
import { whenPath } from "../match"
import type { StackPack, StackRule, StackRuleMatch } from "../types"
import { bindingErrorDiscarded, corsWildcardCredentials, isGoSource, middlewareAfterRoute } from "./shared"

const VERSION = "1.0.0"
const SOURCE = "Gin documentation: middleware, binding, trusted proxies; gin-contrib/cors"

const GIN_ROUTER = /\bgin\.(?:Default|New)\s*\(/g

function trustedProxiesUnset(source: string): StackRuleMatch[] {
  if (!/\bgin\.(?:Default|New)\s*\(/.test(source)) return []
  if (/SetTrustedProxies\s*\(|TrustedProxies\s*:/.test(source)) return []
  return matchRegex(source, GIN_ROUTER)
}

const RULES: StackRule[] = [
  {
    id: "cors-wildcard-credentials",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "gin CORS middleware configuration",
    message: "A wildcard CORS origin is combined with credentials",
    match: whenPath(isGoSource, (file) => corsWildcardCredentials(file.source)),
    examples: {
      path: "cmd/api/main.go",
      bad: ["package main", "", 'import ("github.com/gin-contrib/cors"; "github.com/gin-gonic/gin")', "", "func main() {", "    router := gin.New()", "    router.SetTrustedProxies(nil)", "    router.Use(cors.New(cors.Config{AllowAllOrigins: true, AllowCredentials: true}))", "}", ""].join("\n"),
      good: ["package main", "", 'import ("time"; "github.com/gin-contrib/cors"; "github.com/gin-gonic/gin")', "", "func main() {", "    router := gin.New()", "    router.SetTrustedProxies(nil)", '    router.Use(cors.New(cors.Config{AllowOrigins: []string{"https://app.example.com"}, AllowCredentials: true, MaxAge: 12 * time.Hour}))', "}", ""].join("\n"),
    },
    rationale:
      "With credentials the middleware reflects the caller's origin, so any site can read an authenticated response.",
    fix: "List the exact origins that may call the API with credentials.",
    source: SOURCE,
  },
  {
    id: "binding-error-discarded",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "gin binding results",
    message: "A gin binding result is discarded",
    match: whenPath(isGoSource, (file) => bindingErrorDiscarded(file.source)),
    examples: {
      path: "internal/http/users.go",
      bad: ["package httpapi", "", 'import "github.com/gin-gonic/gin"', "", "func createUser(c *gin.Context) {", "    var payload CreateUser", "    _ = c.ShouldBindJSON(&payload)", "    c.JSON(200, payload)", "}", ""].join("\n"),
      good: ["package httpapi", "", 'import "net/http"; "github.com/gin-gonic/gin"', "", "func createUser(c *gin.Context) {", "    var payload CreateUser", "    if err := c.ShouldBindJSON(&payload); err != nil {", '        c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})', "        return", "    }", "    c.JSON(http.StatusCreated, payload)", "}", ""].join("\n"),
    },
    rationale:
      "A discarded binding error means validation failed silently and the handler writes a zero-valued struct.",
    fix: "Check the error, answer 400, and return before touching the payload.",
    source: SOURCE,
  },
  {
    id: "middleware-after-route",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "gin router middleware order",
    message: "Middleware is registered on a router after that router already has routes",
    match: whenPath(isGoSource, (file) => middlewareAfterRoute(file.source)),
    examples: {
      path: "cmd/api/main.go",
      bad: ["package main", "", 'import "github.com/gin-gonic/gin"', "", "func main() {", "    router := gin.New()", "    router.SetTrustedProxies(nil)", '    router.GET("/health", health)', "    router.Use(gin.Recovery())", "}", ""].join("\n"),
      good: ["package main", "", 'import "github.com/gin-gonic/gin"', "", "func main() {", "    router := gin.New()", "    router.SetTrustedProxies(nil)", "    router.Use(gin.Recovery())", '    router.GET("/health", health)', "}", ""].join("\n"),
    },
    rationale:
      "Gin applies middleware to routes registered after the `Use` call, so a middleware added later silently protects nothing.",
    fix: "Register middleware before the first route on the same router or group.",
    source: SOURCE,
  },
  {
    id: "trusted-proxies-unset",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "gin trusted proxy configuration",
    message: "A gin engine keeps the default trusted-proxy set",
    match: whenPath(isGoSource, (file) => trustedProxiesUnset(file.source)),
    examples: {
      path: "cmd/api/main.go",
      bad: ["package main", "", 'import "github.com/gin-gonic/gin"', "", "func main() {", "    router := gin.Default()", '    router.GET("/health", health)', "}", ""].join("\n"),
      good: ["package main", "", 'import "github.com/gin-gonic/gin"', "", "func main() {", "    router := gin.Default()", '    router.SetTrustedProxies([]string{"10.0.0.0/8"})', '    router.GET("/health", health)', "}", ""].join("\n"),
    },
    rationale:
      "Gin trusts every proxy by default, so `ClientIP` takes the first value of a client-controlled header and IP allowlists or rate limits become spoofable.",
    fix: "Call `SetTrustedProxies` with the networks that actually front the service, or `nil` behind no proxy.",
    source: SOURCE,
  },
]

export const GIN_PACK: StackPack = {
  id: "gin",
  title: "Gin",
  language: "go",
  frameworks: ["github.com/gin-gonic/gin"],
  priority: "P1",
  kind: "framework",
  detection: { dependencies: ["github.com/gin-gonic/gin"], configFiles: [], conventions: [] },
  rules: RULES,
  semantic: {
    focus: [
      "middleware order: auth, CORS and recovery registered before the routes they must cover",
      "binding and validation: a rejected payload answered with 400 before the handler continues",
      "error handling: a handler that writes a status and then keeps running",
      "trusted proxies, auth and rate limiting configured explicitly rather than left at the default",
    ],
    idioms: [
      "`router.Group` gives a route subtree its own middleware chain",
      "`c.ShouldBindJSON` returns an error that must be checked",
      "`SetTrustedProxies` controls which headers may name the client",
    ],
    contextRecipe: [
      "the router wiring and its middleware chain",
      "the handler that binds and validates the request",
      "the auth and rate-limit middleware applied to the group",
    ],
  },
  corpus: {
    clean: [
      {
        id: "gin-clean",
        files: [
          {
            path: "cmd/api/main.go",
            source: [
              "package main",
              "",
              'import ("net/http"; "time"; "github.com/gin-contrib/cors"; "github.com/gin-gonic/gin")',
              "",
              "func main() {",
              "    router := gin.New()",
              '    router.SetTrustedProxies([]string{"10.0.0.0/8"})',
              "    router.Use(gin.Recovery())",
              '    router.Use(cors.New(cors.Config{AllowOrigins: []string{"https://app.example.com"}, AllowCredentials: true, MaxAge: 12 * time.Hour}))',
              '    router.POST("/users", createUser)',
              "}",
              "",
              "func createUser(c *gin.Context) {",
              "    var payload CreateUser",
              "    if err := c.ShouldBindJSON(&payload); err != nil {",
              '        c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})',
              "        return",
              "    }",
              "    c.JSON(http.StatusCreated, payload)",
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
            source: ["package main", "", 'import ("github.com/gin-contrib/cors"; "github.com/gin-gonic/gin")', "", "func main() {", "    router := gin.New()", "    router.SetTrustedProxies(nil)", "    router.Use(cors.New(cors.Config{AllowAllOrigins: true, AllowCredentials: true}))", "}", ""].join("\n"),
          },
        ],
        expected: [{ ruleId: "cors-wildcard-credentials", path: "cmd/api/main.go" }],
      },
      {
        id: "binding-error-discarded",
        files: [
          {
            path: "internal/http/users.go",
            source: ["package httpapi", "", 'import "github.com/gin-gonic/gin"', "", "func createUser(c *gin.Context) {", "    var payload CreateUser", "    _ = c.ShouldBindJSON(&payload)", "    c.JSON(200, payload)", "}", ""].join("\n"),
          },
        ],
        expected: [{ ruleId: "binding-error-discarded", path: "internal/http/users.go" }],
      },
      {
        id: "middleware-after-route",
        files: [
          {
            path: "cmd/api/main.go",
            source: ["package main", "", 'import "github.com/gin-gonic/gin"', "", "func main() {", "    router := gin.New()", "    router.SetTrustedProxies(nil)", '    router.GET("/health", health)', "    router.Use(gin.Recovery())", "}", ""].join("\n"),
          },
        ],
        expected: [{ ruleId: "middleware-after-route", path: "cmd/api/main.go" }],
      },
      {
        id: "trusted-proxies-unset",
        files: [
          {
            path: "cmd/api/main.go",
            source: ["package main", "", 'import "github.com/gin-gonic/gin"', "", "func main() {", "    router := gin.Default()", '    router.GET("/health", health)', "}", ""].join("\n"),
          },
        ],
        expected: [{ ruleId: "trusted-proxies-unset", path: "cmd/api/main.go" }],
      },
    ],
  },
  source: SOURCE,
  version: VERSION,
}
