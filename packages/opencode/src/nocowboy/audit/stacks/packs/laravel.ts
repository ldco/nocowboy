/**
 * Laravel StackPack.
 *
 * Laravel hides three classes of defect behind a convenient API: `$guarded = []`
 * and `$request->all()` make every column mass assignable, `env()` outside
 * `config/` silently returns null once the configuration is cached, and an
 * `$except` list on the CSRF middleware disables the token check for routes the
 * client can reach.
 *
 * The rules are per-file and path-aware: `env()` is correct inside `config/`,
 * which is why the rule never reads those files.
 *
 * Pure: source text in, matches out.
 */

import { matchRegexInCode } from "../../languages/matcher"
import { whenPath } from "../match"
import type { StackPack, StackRule, StackRuleMatch } from "../types"

import FIXTURES from "./fixtures/laravel.json"

const VERSION = "1.0.0"

function isPhp(path: string): boolean {
  return path.endsWith(".php")
}

/**
 * Application code; `config/` owns `env()` legitimately, and vendor, tests and
 * storage are not the repository's code. Everything else — `app/`, `routes/`,
 * `bootstrap/`, `database/`, `resources/` — reads `.env` at runtime only by
 * accident, because `config:cache` stops loading it.
 */
function isApplicationCode(path: string): boolean {
  return isPhp(path) && !/(?:^|\/)(?:config|vendor|tests?|storage|node_modules)\//.test(path)
}

const MASS_ASSIGNMENT =
  /(?:->|::)\s*(?:create|update|fill|forceFill|firstOrCreate)\s*\(\s*\$request\s*->\s*(?:all|input)\s*\(\s*\)|\$guarded\s*=\s*\[\s*\]/g

const ENV_CALL = /\benv\s*\(\s*['"][A-Z0-9_]+['"]\s*\)/g

/** An `$except` entry with `*` in it disables the check for a route pattern. */
const CSRF_EXCEPT = /\$except\s*=\s*\[[^\]]*['"][^'"]*\*[^'"]*['"]/g

const RULES: StackRule[] = [
  {
    id: "mass-assignment",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "Laravel Eloquent write call or `$guarded` declaration",
    message: "A model write accepts unvalidated request data or disables mass-assignment guards",
    match: whenPath(isPhp, (file) => matchRegexInCode(file.source, MASS_ASSIGNMENT)),
    examples: FIXTURES.examples["mass-assignment"],
    rationale:
      "`$guarded = []` marks every column fillable, and `$request->all()` passes whichever fields the client sent. Together they let a caller set a column the form never shows, for example `is_admin`.",
    fix: "Use a FormRequest (`$request->validated()`), declare `$fillable`, and keep authorization on the policy.",
    source: "Laravel documentation: Eloquent mass assignment and form request validation",
  },
  {
    id: "env-outside-config",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "Laravel application code outside `config/`",
    message: "`env()` is called outside `config/`, so it returns null once the configuration is cached",
    match: whenPath(isApplicationCode, (file) => matchRegexInCode(file.source, ENV_CALL)),
    examples: FIXTURES.examples["env-outside-config"],
    rationale:
      "`php artisan config:cache` loads `config/*.php` and stops loading `.env`; every other `env()` call then returns null, which surfaces as an empty key in production only.",
    fix: "Read the value through `config('services.<name>.<key>')` and declare it in a config file.",
    source: "Laravel documentation: configuration caching and environment variables",
  },
  {
    id: "csrf-except-wildcard",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "Laravel `app/Http/Middleware/VerifyCsrfToken.php`",
    message: "The CSRF middleware exempts a route pattern from token verification",
    match: whenPath(
      (path) => isPhp(path) && /VerifyCsrfToken\.php$/.test(path),
      (file) => matchRegexInCode(file.source, CSRF_EXCEPT),
    ),
    examples: FIXTURES.examples["csrf-except-wildcard"],
    rationale:
      "An entry in `$except` removes the token check for a route pattern; with `['*']` every state-changing request from any origin is accepted with the user's cookies.",
    fix: "Name the exact routes (no `*`) and send the CSRF token from the form or the `X-XSRF-TOKEN` header.",
    source: "Laravel documentation: CSRF protection and the `$except` list",
  },
]

export const LARAVEL_PACK: StackPack = {
  id: "laravel",
  title: "Laravel",
  language: "php",
  frameworks: ["laravel/framework"],
  priority: "P1",
  kind: "framework",
  detection: {
    dependencies: ["laravel/framework"],
    configFiles: ["artisan"],
    conventions: [],
  },
  rules: RULES,
  semantic: {
    focus: [
      "mass assignment: `$guarded`, `$fillable` and `$request->all()` reaching a write",
      "validation: FormRequest versus a controller that trusts the request",
      "authorization: policies and gates on admin and owner paths",
      "Eloquent access: relationship reads in loops and missing eager loading",
      "configuration: `env()` outside `config/` and cached config",
    ],
    idioms: [
      "a FormRequest validates before the controller action runs",
      "`config:cache` stops `.env` from being loaded at runtime",
      "`$except` on VerifyCsrfToken disables the token check per route pattern",
    ],
    contextRecipe: [
      "the controller action and its FormRequest",
      "the Eloquent model with `$fillable`/`$guarded`",
      "the policy or gate that guards the action",
      "the middleware and config files that change request handling",
    ],
  },
  corpus: FIXTURES.corpus,
  source: "Laravel documentation: Eloquent mass assignment, configuration caching, CSRF middleware",
  version: VERSION,
}
