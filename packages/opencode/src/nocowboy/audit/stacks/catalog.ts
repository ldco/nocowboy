/**
 * The default StackPack catalogue.
 *
 * One entry per stack the audit knows about: detection inputs, the language its
 * rules are registered under, the priority, and — for an implemented pack — the
 * rule metadata. The catalogue is lightweight on purpose: it never imports a
 * pack module or a matcher, so detection can consult every signature without
 * loading every pack. `conformance.ts` refuses a pack whose metadata drifts
 * from this catalogue.
 *
 * The matrix is deliberately honest about absence:
 *
 *   - `implemented: true` — a pack module exists and its rules run;
 *   - `implemented: false` and `kind: "framework"` — detected and reported
 *     `unchecked` with the framework name, never a silent clean;
 *   - `kind: "library"` / `kind: "runtime"` — recorded for the project profiles
 *     and the report matrix, but not forced into an `unchecked` hole: the
 *     database, API, devops and language domains already audit them.
 *
 * Priority is not a language tier. P0 is the concrete stack the shipped
 * ProjectProfiles (PuppetMaster, NoCowboy) depend on; P1 is the default
 * catalogue; P2 is a developer extension under `.nocowboy/audit/stacks/<id>/`.
 *
 * Pure data.
 */

import type {
  StackDetectionSpec,
  StackKind,
  StackPriority,
  StackRuleDescriptor,
} from "./types"
import { stackRuleId } from "./types"

export interface StackCatalogEntry {
  id: string
  title: string
  /** Language id the pack's rules are registered under. */
  language: string
  /** Framework names this entry covers. */
  frameworks: readonly string[]
  priority: StackPriority
  kind: StackKind
  implemented: boolean
  detection: StackDetectionSpec
  /** Rule metadata; empty for a declared-but-absent stack. */
  rules: readonly StackRuleDescriptor[]
  source: string
  version: string
}

/** Registry descriptor shape `CORE_RULES` accepts, without importing the registry. */
export interface StackRegistryRule {
  language: string
  id: string
  version: string
  scope: string
  detector: StackRuleDescriptor["detector"]
  autofixable: boolean
}

const V = "1.0.0"

function rule(
  id: string,
  language: string,
  severity: StackRuleDescriptor["severity"],
  scope: string,
): StackRuleDescriptor {
  return { id, version: V, severity, detector: "deterministic", scope, language }
}

function detection(
  dependencies: readonly string[] = [],
  configFiles: readonly string[] = [],
  conventions: readonly string[] = [],
): StackDetectionSpec {
  return { dependencies, configFiles, conventions }
}

const SPRING_RULES: readonly StackRuleDescriptor[] = [
  rule("jpa-n-plus-one", "java", "error", "Spring Data repository call inside a loop in a service or controller"),
  rule("admin-route-no-auth", "java", "error", "Spring MVC mapping whose path contains `/admin`"),
  rule("field-injection", "java", "warning", "Spring component with `@Autowired` on a field"),
  rule("unvalidated-request-body", "java", "warning", "Spring MVC handler parameter annotated `@RequestBody`"),
]

const LARAVEL_RULES: readonly StackRuleDescriptor[] = [
  rule("mass-assignment", "php", "error", "Laravel Eloquent write call or `$guarded` declaration"),
  rule("env-outside-config", "php", "warning", "Laravel application code outside `config/`"),
  rule("csrf-except-wildcard", "php", "error", "Laravel `app/Http/Middleware/VerifyCsrfToken.php`"),
]

const RAILS_RULES: readonly StackRuleDescriptor[] = [
  rule("n-plus-one", "ruby", "error", "Rails controller or model iterating an association inside a loop"),
  rule("strong-params", "ruby", "error", "Rails controller action"),
  rule("csrf-skip", "ruby", "error", "Rails controller skipping the authenticity check"),
]

const DOTNET_RULES: readonly StackRuleDescriptor[] = [
  rule("ef-n-plus-one", "csharp", "error", ".NET service or controller looping over entities"),
  rule("admin-route-no-auth", "csharp", "error", ".NET controller action with an `/admin` route"),
  rule("async-void", "csharp", "error", ".NET asynchronous method declaration"),
  rule("sync-over-async", "csharp", "warning", ".NET source consuming a Task without await"),
]

const ROADRUNNER_RULES: readonly StackRuleDescriptor[] = [
  rule("worker-state-leak", "php", "error", "RoadRunner worker source storing request state in static/global storage"),
  rule("blocking-in-worker", "php", "warning", "RoadRunner worker source calling a blocking sleep"),
  rule("missing-graceful-shutdown", "php", "error", "RoadRunner worker entry point"),
]

const FRANKENPHP_RULES: readonly StackRuleDescriptor[] = [
  rule("worker-state-leak", "php", "error", "FrankenPHP worker source storing request state in static/global storage"),
  rule("blocking-in-worker", "php", "warning", "FrankenPHP worker source calling a blocking sleep"),
  rule("missing-graceful-shutdown", "php", "error", "FrankenPHP worker entry point"),
]

const SWOOLE_RULES: readonly StackRuleDescriptor[] = [
  rule("worker-state-leak", "php", "error", "Swoole worker source storing request state in static/global storage"),
  rule("blocking-in-worker", "php", "warning", "Swoole worker source calling a blocking sleep"),
  rule("missing-graceful-shutdown", "php", "error", "Swoole server bootstrap"),
]

const OCTANE_RULES: readonly StackRuleDescriptor[] = [
  rule("worker-state-leak", "php", "error", "Laravel Octane worker source storing request state in static/global storage"),
  rule("blocking-in-worker", "php", "warning", "Laravel Octane worker source calling a blocking sleep"),
  rule("missing-graceful-shutdown", "php", "error", "Laravel Octane worker entry point"),
]

const NEXTJS_RULES: readonly StackRuleDescriptor[] = [
  rule("public-secret", "typescript", "error", "next.js source reading `process.env.NEXT_PUBLIC_*`"),
  rule("server-component-hook", "typescript", "error", "next.js app/** module without the client directive"),
  rule("route-handler-no-method", "typescript", "warning", "next.js app/**/route.{ts,js,tsx,jsx}"),
  rule("client-async-component", "typescript", "error", "next.js app/** module with the client directive"),
  rule("server-action-no-auth", "typescript", "warning", "next.js server action module or function (`\"use server\"`)"),
  rule("segment-config-conflict", "typescript", "error", "next.js route segment config"),
  rule("middleware-no-matcher", "typescript", "warning", "next.js middleware.ts"),
  rule("client-metadata", "typescript", "error", "next.js client component metadata export"),
  rule("image-raw-tag", "typescript", "warning", "next.js app/** and pages/** components"),
]

const SVELTEKIT_RULES: readonly StackRuleDescriptor[] = [
  rule("universal-load-private-env", "typescript", "error", "sveltekit +page.ts / +layout.ts"),
  rule("server-load-secret-return", "typescript", "error", "sveltekit +page.server.ts / +layout.server.ts"),
  rule("client-private-env", "typescript", "error", "sveltekit .svelte component"),
  rule("server-lib-in-client", "typescript", "error", "sveltekit .svelte components and universal load modules"),
  rule("form-action-unvalidated", "typescript", "warning", "sveltekit +page.server.ts form actions"),
  rule("hooks-handle-no-resolve", "typescript", "error", "sveltekit hooks.server.ts"),
  rule("prerender-request", "typescript", "error", "sveltekit route modules with `prerender = true`"),
  rule("csrf-disabled", "typescript", "warning", "sveltekit svelte.config.*"),
  rule("adapter-auto", "typescript", "warning", "sveltekit svelte.config.*"),
  rule("svelte5-legacy-rune", "typescript", "error", "svelte .svelte component"),
  rule("svelte5-export-let", "typescript", "error", "svelte .svelte component"),
  rule("svelte5-create-event-dispatcher", "typescript", "error", "svelte .svelte component"),
  rule("svelte5-legacy-slot", "typescript", "error", "svelte .svelte component"),
  rule("svelte5-effect-mutation", "typescript", "warning", "svelte .svelte component"),
  rule("svelte-redirect-in-catch", "typescript", "error", "sveltekit server modules"),
  rule("svelte-browser-global-on-server", "typescript", "warning", "sveltekit server modules"),
  rule("svelte-cookies-insecure", "typescript", "error", "sveltekit server modules"),
  rule("svelte-server-shared-state", "typescript", "warning", "sveltekit server modules"),
]

const NUXT_RULES: readonly StackRuleDescriptor[] = [
  rule("runtime-config-secret-leak", "typescript", "error", "nuxt server/api/** and server/routes/**"),
  rule("client-process-env", "typescript", "error", "nuxt client components, composables, pages"),
  rule("client-nonpublic-config", "typescript", "error", "nuxt client components, composables, pages"),
  rule("async-data-in-mounted", "typescript", "warning", "nuxt pages, components, composables"),
  rule("server-route-unvalidated-body", "typescript", "warning", "nuxt server/api/** and server/routes/**"),
  rule("server-route-no-auth", "typescript", "warning", "nuxt server/api/** and server/routes/**"),
  rule("public-config-secret", "typescript", "error", "nuxt runtimeConfig.public and client reads of it"),
  rule("use-state-module-scope", "typescript", "warning", "nuxt client modules"),
]

const REACT_RULES: readonly StackRuleDescriptor[] = [
  rule("hook-in-condition", "typescript", "error", "React components and hooks"),
  rule("list-key-missing", "typescript", "warning", "React JSX list rendering"),
  rule("effect-no-deps", "typescript", "warning", "React useEffect"),
  rule("lazy-outside-suspense", "typescript", "warning", "React modules using React.lazy"),
  rule("clickable-without-role", "typescript", "warning", "React JSX interactive elements"),
]

const VUE_RULES: readonly StackRuleDescriptor[] = [
  rule("v-for-no-key", "typescript", "error", "Vue SFC templates"),
  rule("v-html", "typescript", "error", "Vue SFC templates"),
  rule("reactive-destructure", "typescript", "warning", "Vue reactivity in SFC `<script>` blocks and composables"),
  rule("computed-side-effect", "typescript", "error", "Vue computed properties"),
]

const SOLID_RULES: readonly StackRuleDescriptor[] = [
  rule("async-create-effect", "typescript", "error", "SolidJS createEffect"),
  rule("destructured-props", "typescript", "warning", "SolidJS components"),
  rule("ssr-module-dom", "typescript", "error", "SolidJS hydration entry modules"),
]

const ASTRO_RULES: readonly StackRuleDescriptor[] = [
  rule("set-html", "typescript", "error", "Astro templates"),
  rule("prerender-request", "typescript", "error", "Astro pages with `prerender = true`"),
  rule("island-client-directive-missing", "typescript", "warning", "Astro pages rendering framework components"),
]

const REMIX_RULES: readonly StackRuleDescriptor[] = [
  rule("client-process-env-secret", "typescript", "error", "remix app/routes/** route modules"),
  rule("module-scope-window", "typescript", "error", "remix app/routes/** route modules"),
  rule("action-unvalidated", "typescript", "warning", "remix app/routes/** actions"),
  rule("loader-secret-return", "typescript", "error", "remix app/routes/** loaders"),
]

const EXPRESS_RULES: readonly StackRuleDescriptor[] = [
  rule("error-handler-order", "typescript", "error", "Express app/router registration"),
  rule("unvalidated-body", "typescript", "warning", "Express route handlers"),
  rule("admin-route-no-auth", "typescript", "warning", "Express admin routes"),
  rule("cors-wildcard", "typescript", "warning", "Express CORS middleware"),
]

const FASTIFY_RULES: readonly StackRuleDescriptor[] = [
  rule("unvalidated-body", "typescript", "warning", "Fastify route registrations"),
  rule("admin-route-no-auth", "typescript", "warning", "Fastify admin routes"),
  rule("cors-wildcard", "typescript", "warning", "Fastify CORS plugin registration"),
]

const NEST_RULES: readonly StackRuleDescriptor[] = [
  rule("body-any", "typescript", "error", "NestJS controller handlers"),
  rule("controller-no-guard", "typescript", "warning", "NestJS controllers with write routes"),
  rule("manual-service-instantiation", "typescript", "warning", "NestJS providers"),
]

const HONO_RULES: readonly StackRuleDescriptor[] = [
  rule("unvalidated-body", "typescript", "warning", "Hono route handlers"),
  rule("admin-route-no-auth", "typescript", "warning", "Hono admin routes"),
  rule("cors-wildcard", "typescript", "warning", "Hono CORS middleware"),
]

const KOA_RULES: readonly StackRuleDescriptor[] = [
  rule("double-next", "typescript", "error", "Koa middleware"),
  rule("missing-await-next", "typescript", "error", "Koa middleware"),
  rule("unvalidated-body", "typescript", "warning", "Koa request body"),
  rule("admin-route-no-auth", "typescript", "warning", "Koa router admin routes"),
  rule("cors-wildcard", "typescript", "warning", "Koa CORS middleware"),
  rule("module-state-leak", "typescript", "error", "Koa middleware"),
  rule("error-handler-missing", "typescript", "warning", "Koa app creation"),
]

const TRPC_RULES: readonly StackRuleDescriptor[] = [
  rule("unvalidated-procedure", "typescript", "error", "tRPC router procedures"),
  rule("destructive-public-procedure", "typescript", "warning", "tRPC router procedures"),
]

const ZOD_RULES: readonly StackRuleDescriptor[] = [
  rule("zod-parse-in-boundary", "typescript", "error", "zod request handlers and server boundaries"),
  rule("zod-passthrough", "typescript", "warning", "zod object schemas"),
  rule("zod-coerce-boolean", "typescript", "warning", "zod coercions"),
  rule("zod-async-transform", "typescript", "error", "zod transform and refine callbacks"),
  rule("zod-insert-schema-unfiltered", "typescript", "error", "drizzle-zod generated schemas on a public boundary"),
]

const PRISMA_RULES: readonly StackRuleDescriptor[] = [
  rule("loop-query", "typescript", "warning", "Prisma queries inside a loop"),
  rule("query-raw-unsafe", "typescript", "error", "Prisma raw SQL"),
  rule("delete-many-no-where", "typescript", "error", "Prisma deleteMany"),
]

const DRIZZLE_RULES: readonly StackRuleDescriptor[] = [
  rule("delete-without-where", "typescript", "error", "Drizzle delete statements"),
  rule("sql-raw", "typescript", "error", "Drizzle raw SQL"),
  rule("loop-query", "typescript", "warning", "Drizzle queries inside a loop"),
  rule("update-without-where", "typescript", "error", "Drizzle update statements"),
  rule("select-without-projection", "typescript", "warning", "Drizzle select statements"),
  rule("query-without-limit", "typescript", "warning", "Drizzle relational queries"),
  rule("find-many-then-index", "typescript", "warning", "Drizzle relational queries"),
  rule("tx-global-db", "typescript", "error", "Drizzle transactions"),
  rule("fk-missing-references", "typescript", "warning", "Drizzle schema columns"),
]

const VITE_RULES: readonly StackRuleDescriptor[] = [
  rule("public-secret", "typescript", "error", "Vite client environment (`import.meta.env.VITE_*`)"),
  rule("define-env-spread", "typescript", "warning", "Vite config `define` option"),
]

const BUN_RULES: readonly StackRuleDescriptor[] = [
  rule("public-secret", "typescript", "error", "Bun client environment (`BUN_PUBLIC_*`)"),
  rule("build-define-env", "typescript", "warning", "Bun.build define map"),
]


const FASTAPI_RULES = [
  rule("route-without-response-model", "python", "error", "fastapi path operation decorators"),
  rule("blocking-call-in-async", "python", "warning", "fastapi async path operations"),
  rule("deprecated-on-event", "python", "warning", "fastapi application and router events"),
  rule("cors-wildcard-credentials", "python", "error", "fastapi CORSMiddleware configuration"),
] as const

const SQLALCHEMY_RULES = [
  rule("module-level-session", "python", "error", "sqlalchemy module scope"),
  rule("engine-per-call", "python", "warning", "sqlalchemy engine construction inside a function"),
  rule("legacy-query-api", "python", "warning", "sqlalchemy 2.0 select style"),
] as const

const PYDANTIC_RULES = [
  rule("extra-allow", "python", "warning", "pydantic model configuration"),
  rule("deprecated-validator", "python", "warning", "pydantic v1 field validators"),
  rule("orm-mode-v1", "python", "warning", "pydantic v1 ORM configuration"),
] as const

const GO_NET_HTTP_RULES = [
  rule("server-without-timeouts", "go", "error", "go net/http server construction"),
  rule("request-without-context", "go", "warning", "go net/http outbound requests"),
  rule("body-without-limit", "go", "warning", "go net/http request body decoding"),
  rule("no-graceful-shutdown", "go", "warning", "go net/http server lifecycle"),
] as const

const GIN_RULES = [
  rule("cors-wildcard-credentials", "go", "error", "gin CORS middleware configuration"),
  rule("binding-error-discarded", "go", "error", "gin binding results"),
  rule("middleware-after-route", "go", "warning", "gin router middleware order"),
  rule("trusted-proxies-unset", "go", "warning", "gin trusted proxy configuration"),
] as const

const ECHO_RULES = [
  rule("cors-wildcard-credentials", "go", "error", "echo CORS middleware configuration"),
  rule("binding-error-discarded", "go", "error", "echo binding results"),
  rule("middleware-after-route", "go", "warning", "echo router middleware order"),
] as const

const FIBER_RULES = [
  rule("cors-wildcard-credentials", "go", "error", "fiber CORS middleware configuration"),
  rule("binding-error-discarded", "go", "error", "fiber binding results"),
  rule("middleware-after-route", "go", "warning", "fiber router middleware order"),
] as const

const GORM_RULES = [
  rule("open-error-ignored", "go", "error", "gorm.Open results"),
  rule("unscoped-delete", "go", "error", "gorm Unscoped delete and update"),
  rule("auto-migrate-at-startup", "go", "warning", "gorm AutoMigrate outside a migration"),
] as const

const AXUM_RULES = [
  rule("unwrap-panic", "rust", "error", "axum handler unwrap"),
  rule("blocking-in-async", "rust", "error", "axum async handlers"),
  rule("client-without-timeout", "rust", "warning", "axum outbound HTTP client configuration"),
] as const

const ACTIX_RULES = [
  rule("unwrap-panic", "rust", "error", "actix handler unwrap"),
  rule("blocking-in-async", "rust", "error", "actix async handlers"),
  rule("app-data-deprecated", "rust", "warning", "actix App::data registration"),
] as const

const TAURI_RULES = [
  rule("capabilities-all", "rust", "error", "Tauri capabilities and allowlist"),
  rule("csp-disabled", "rust", "warning", "Tauri webview security configuration"),
  rule("ipc-unvalidated", "rust", "warning", "Tauri IPC commands"),
] as const

const PHOENIX_RULES = [
  rule("liveview-no-auth", "elixir", "error", "privileged Phoenix LiveView modules"),
  rule("ecto-n-plus-one", "elixir", "warning", "Ecto queries inside an enumeration or comprehension"),
  rule("migration-no-rollback", "elixir", "warning", "Ecto migrations"),
] as const

const CAPACITOR_RULES = [
  rule("android-scheme-insecure", "typescript", "error", "Capacitor `server.androidScheme`"),
  rule("mixed-content", "typescript", "error", "Capacitor `android.allowMixedContent`"),
  rule("excess-permission", "typescript", "warning", "Capacitor Android manifest permissions"),
  rule("cleartext-server", "typescript", "error", "Capacitor `server.cleartext` and `server.url`"),
  rule("wildcard-allow-navigation", "typescript", "warning", "Capacitor `server.allowNavigation`"),
  rule("missing-app-id", "typescript", "warning", "Capacitor config identity"),
] as const

const FLUTTER_RULES = [
  rule("insecure-token-storage", "dart", "error", "Flutter credential storage on `SharedPreferences`"),
  rule("cleartext-http", "dart", "error", "Flutter HTTP client base URL"),
  rule("excess-permission", "dart", "warning", "Flutter Android manifest permissions"),
  rule("unverified-app-link", "dart", "warning", "Flutter Android app links"),
  rule("release-debug-signing", "dart", "error", "Flutter release signing in `android/app/build.gradle`"),
  rule("arbitrary-loads", "dart", "error", "Flutter iOS App Transport Security"),
] as const

const REACT_NATIVE_RULES = [
  rule("insecure-token-storage", "typescript", "error", "React Native credential storage on `AsyncStorage`"),
  rule("cleartext-http", "typescript", "error", "React Native API base URL"),
  rule("excess-permission", "typescript", "warning", "React Native Android manifest permissions"),
  rule("unverified-app-link", "typescript", "warning", "React Native Android app links"),
  rule("release-debug-signing", "typescript", "error", "React Native release signing in `android/app/build.gradle`"),
  rule("arbitrary-loads", "typescript", "error", "React Native iOS App Transport Security"),
] as const

const EGUI_RULES = [
  rule("blocking-ui-thread", "rust", "error", "egui/eframe update and event handlers"),
  rule("scale-factor-override", "rust", "warning", "egui viewport scale factor"),
  rule("button-empty-label", "rust", "warning", "egui interactive widget labels"),
  rule("thread-without-repaint", "rust", "warning", "egui background work and repaint"),
] as const

const ICED_RULES = [
  rule("blocking-in-update", "rust", "error", "iced `update` function"),
  rule("blocking-in-view", "rust", "error", "iced `view` function"),
  rule("mouse-area-as-control", "rust", "warning", "iced interactive widget semantics"),
] as const

const SLINT_RULES = [
  rule("license-undeclared", "rust", "error", "slint crate manifest license"),
  rule("touch-area-no-accessible-role", "rust", "warning", "slint `TouchArea` components"),
  rule("callback-blocking", "rust", "error", "slint Rust callbacks"),
] as const

const DIOXUS_RULES = [
  rule("blocking-in-component", "rust", "error", "dioxus `#[component]` render"),
  rule("div-click-no-role", "rust", "warning", "dioxus rsx interactive elements"),
  rule("nondeterministic-in-rsx", "rust", "warning", "dioxus components under SSR and hydration"),
] as const

const LEPTOS_RULES = [
  rule("blocking-in-server-fn", "rust", "error", "leptos `#[server]` functions"),
  rule("div-click-no-role", "rust", "warning", "leptos `view!` interactive elements"),
  rule("nondeterministic-in-view", "rust", "warning", "leptos `view!` under SSR and hydration"),
] as const

const RUST_GUI_RULES = [
  rule("unsafe-without-safety", "rust", "warning", "Rust GUI `unsafe` blocks"),
  rule("transmute", "rust", "warning", "Rust GUI `transmute` calls"),
  rule("blocking-in-event-loop", "rust", "error", "winit/gtk event loop callbacks"),
  rule("ime-bypassed", "rust", "warning", "winit keyboard text input"),
  rule("physical-window-size", "rust", "warning", "Rust GUI window size"),
] as const

/** The default catalogue. Ordered by priority, then id, for stable output. */
export const STACK_CATALOG: readonly StackCatalogEntry[] = [
  {
      id: "sveltekit",
      title: "SvelteKit",
      language: "typescript",
      frameworks: ["@sveltejs/kit", "svelte"],
      priority: "P0",
      kind: "framework",
      implemented: true,
      detection: detection(["@sveltejs/kit"], ["svelte.config.js", "svelte.config.ts", "svelte.config.mjs"], ["(?:^|/)src/routes/(?:.+/)?\\+page\\.server\\.(?:ts|js)$", "(?:^|/)src/routes/(?:.+/)?\\+(?:page|layout)\\.svelte$"]),
      rules: SVELTEKIT_RULES,
      source: "SvelteKit documentation: routing, load functions, $env modules",
      version: V,
    },
  {
      id: "capacitor",
      title: "Capacitor",
      language: "typescript",
      frameworks: ["@capacitor/core"],
      priority: "P0",
      kind: "framework",
      implemented: true,
      detection: detection(["@capacitor/core"], [
        "capacitor.config.ts",
        "capacitor.config.js",
        "capacitor.config.json",
      ]),
      rules: CAPACITOR_RULES,
      source: "Capacitor documentation: config, Android platform, security",
      version: V,
    },
  {
      id: "hono",
      title: "Hono",
      language: "typescript",
      frameworks: ["hono"],
      priority: "P0",
      kind: "framework",
      implemented: true,
      detection: detection(["hono"], [], []),
      rules: HONO_RULES,
      source: "Hono documentation: routing, middleware, validation, CORS",
      version: V,
    },
  {
      id: "drizzle",
      title: "Drizzle ORM",
      language: "typescript",
      frameworks: ["drizzle-orm"],
      priority: "P0",
      kind: "library",
      implemented: true,
      detection: detection(["drizzle-orm"], ["drizzle.config.ts", "drizzle.config.js"], []),
      rules: DRIZZLE_RULES,
      source: "Drizzle documentation: delete, sql template, query filters",
      version: V,
    },
  {
      id: "solid",
      title: "SolidJS",
      language: "typescript",
      frameworks: ["solid-js"],
      priority: "P0",
      kind: "library",
      implemented: true,
      detection: detection(["solid-js"], [], []),
      rules: SOLID_RULES,
      source: "Solid documentation: reactivity, createEffect, SSR and hydration",
      version: V,
    },
  {
      id: "effect",
      title: "Effect",
      language: "typescript",
      frameworks: ["effect"],
      priority: "P0",
      kind: "library",
      implemented: false,
      detection: detection(["effect"]),
      rules: [],
      source: "NoCowboy ProjectProfile stack list",
      version: V,
    },
  {
      id: "mcp-sdk",
      title: "MCP TypeScript SDK",
      language: "typescript",
      frameworks: ["@modelcontextprotocol/sdk"],
      priority: "P0",
      kind: "library",
      implemented: false,
      detection: detection(["@modelcontextprotocol/sdk"]),
      rules: [],
      source: "NoCowboy ProjectProfile stack list",
      version: V,
    },
  {
      id: "sqlite-libsql",
      title: "SQLite / libSQL",
      language: "typescript",
      frameworks: ["@libsql/client", "better-sqlite3"],
      priority: "P0",
      kind: "library",
      implemented: false,
      detection: detection(["@libsql/client", "better-sqlite3"]),
      rules: [],
      source: "NoCowboy and PuppetMaster ProjectProfile stack lists",
      version: V,
    },
  {
      id: "opentelemetry",
      title: "OpenTelemetry",
      language: "typescript",
      frameworks: ["@opentelemetry/api"],
      priority: "P0",
      kind: "library",
      implemented: false,
      detection: detection(["@opentelemetry/api"]),
      rules: [],
      source: "NoCowboy ProjectProfile stack list",
      version: V,
    },
  {
      id: "tree-sitter",
      title: "tree-sitter",
      language: "typescript",
      frameworks: ["tree-sitter", "web-tree-sitter"],
      priority: "P0",
      kind: "library",
      implemented: false,
      detection: detection(["tree-sitter", "web-tree-sitter"]),
      rules: [],
      source: "NoCowboy ProjectProfile stack list",
      version: V,
    },
  {
      id: "nextjs",
      title: "Next.js",
      language: "typescript",
      frameworks: ["next"],
      priority: "P1",
      kind: "framework",
      implemented: true,
      detection: detection(["next"], ["next.config.js", "next.config.mjs", "next.config.ts", "next.config.cjs"], ["(?:^|/)app/(?:page|layout|route|loading|error|not-found|template)\\.(?:tsx?|jsx?)$", "(?:^|/)pages/.+\\.(?:tsx?|jsx?)$"]),
      rules: NEXTJS_RULES,
      source: "Next.js documentation: App Router, route handlers, server/client components",
      version: V,
    },
  {
      id: "nuxt",
      title: "Nuxt",
      language: "typescript",
      frameworks: ["nuxt"],
      priority: "P1",
      kind: "framework",
      implemented: true,
      detection: detection(["nuxt"], ["nuxt.config.ts", "nuxt.config.js", "nuxt.config.mjs"], ["(?:^|/)server/api/.+\\.(?:ts|js|mjs)$", "(?:^|/)app\\.vue$"]),
      rules: NUXT_RULES,
      source: "Nuxt documentation: runtime config, server routes, auto-imports",
      version: V,
    },
  {
      id: "astro",
      title: "Astro",
      language: "typescript",
      frameworks: ["astro"],
      priority: "P1",
      kind: "framework",
      implemented: true,
      detection: detection(["astro"], ["astro.config.mjs", "astro.config.ts", "astro.config.js", "astro.config.mts"], []),
      rules: ASTRO_RULES,
      source: "Astro documentation: islands, client directives, prerender",
      version: V,
    },
  {
      id: "remix",
      title: "Remix",
      language: "typescript",
      frameworks: ["@remix-run/react", "@remix-run/node"],
      priority: "P1",
      kind: "framework",
      implemented: true,
      detection: detection(["@remix-run/react", "@remix-run/node"], ["remix.config.js", "remix.config.ts"], ["(?:^|/)app/routes/.+\\.(?:tsx?|jsx?)$"]),
      rules: REMIX_RULES,
      source: "Remix documentation: route modules, loaders, actions",
      version: V,
    },
  {
      id: "express",
      title: "Express",
      language: "typescript",
      frameworks: ["express"],
      priority: "P1",
      kind: "framework",
      implemented: true,
      detection: detection(["express"], [], []),
      rules: EXPRESS_RULES,
      source: "Express documentation: middleware, error handling, CORS",
      version: V,
    },
  {
      id: "fastify",
      title: "Fastify",
      language: "typescript",
      frameworks: ["fastify"],
      priority: "P1",
      kind: "framework",
      implemented: true,
      detection: detection(["fastify"], [], []),
      rules: FASTIFY_RULES,
      source: "Fastify documentation: validation, hooks, CORS",
      version: V,
    },
  {
      id: "nest",
      title: "NestJS",
      language: "typescript",
      frameworks: ["@nestjs/core"],
      priority: "P1",
      kind: "framework",
      implemented: true,
      detection: detection(["@nestjs/core"], [], []),
      rules: NEST_RULES,
      source: "Nest documentation: validation, guards, dependency injection",
      version: V,
    },
  {
      id: "koa",
      title: "Koa",
      language: "typescript",
      frameworks: ["koa"],
      priority: "P1",
      kind: "framework",
      implemented: true,
      detection: detection(["koa"], [], []),
      rules: KOA_RULES,
      source: "Koa documentation: middleware cascade, ctx, error handling",
      version: V,
    },
  {
      id: "fastapi",
      title: "FastAPI",
      language: "python",
      frameworks: ["fastapi"],
      priority: "P1",
      kind: "framework",
      implemented: true,
      detection: detection(["fastapi"]),
      rules: FASTAPI_RULES,
      source: "FastAPI documentation: response models, dependencies, lifespan and CORS",
      version: V,
    },
  {
      id: "go-net-http",
      title: "Go net/http",
      language: "go",
      frameworks: ["net/http"],
      priority: "P1",
      kind: "framework",
      implemented: true,
      detection: detection([], [], ["(?:^|/)go\\.mod$"]),
      rules: GO_NET_HTTP_RULES,
      source: "Go standard library: net/http server, client and graceful shutdown",
      version: V,
    },
  {
      id: "django",
      title: "Django",
      language: "python",
      frameworks: ["django"],
      priority: "P1",
      kind: "framework",
      implemented: false,
      detection: detection(["django"], ["manage.py"]),
      rules: [],
      source: "default StackPack catalogue",
      version: V,
    },
  {
      id: "gin",
      title: "Gin",
      language: "go",
      frameworks: ["github.com/gin-gonic/gin"],
      priority: "P1",
      kind: "framework",
      implemented: true,
      detection: detection(["github.com/gin-gonic/gin"]),
      rules: GIN_RULES,
      source: "Gin documentation: middleware, binding, trusted proxies; gin-contrib/cors",
      version: V,
    },
  {
      id: "echo",
      title: "Echo",
      language: "go",
      frameworks: ["github.com/labstack/echo/v4"],
      priority: "P1",
      kind: "framework",
      implemented: true,
      detection: detection(["github.com/labstack/echo/v4"]),
      rules: ECHO_RULES,
      source: "Echo documentation: middleware, binding, CORS",
      version: V,
    },
  {
      id: "fiber",
      title: "Fiber",
      language: "go",
      frameworks: ["github.com/gofiber/fiber/v2"],
      priority: "P1",
      kind: "framework",
      implemented: true,
      detection: detection(["github.com/gofiber/fiber/v2"]),
      rules: FIBER_RULES,
      source: "Fiber documentation: middleware, BodyParser, CORS",
      version: V,
    },
  {
      id: "axum",
      title: "Axum",
      language: "rust",
      frameworks: ["axum"],
      priority: "P1",
      kind: "framework",
      implemented: true,
      detection: detection(["axum"]),
      rules: AXUM_RULES,
      source: "Axum, Tokio and reqwest documentation: handlers, blocking work, client timeouts",
      version: V,
    },
  {
      id: "actix",
      title: "Actix Web",
      language: "rust",
      frameworks: ["actix-web"],
      priority: "P1",
      kind: "framework",
      implemented: true,
      detection: detection(["actix-web"]),
      rules: ACTIX_RULES,
      source: "Actix Web documentation: application state, async handlers",
      version: V,
    },
  {
      id: "tauri",
      title: "Tauri",
      language: "rust",
      frameworks: ["@tauri-apps/api", "tauri"],
      priority: "P1",
      kind: "framework",
      implemented: true,
      detection: detection(
        ["@tauri-apps/api", "tauri"],
        ["tauri.conf.json", "tauri.conf.json5"],
        ["(?:^|/)src-tauri/"],
      ),
      rules: TAURI_RULES,
      source: "Tauri documentation: capabilities, CSP and IPC commands",
      version: V,
    },
  {
      id: "react-native",
      title: "React Native",
      language: "typescript",
      frameworks: ["react-native", "expo"],
      priority: "P1",
      kind: "framework",
      implemented: true,
      detection: detection(
        ["react-native", "expo"],
        ["metro.config.js", "metro.config.ts", "metro.config.cjs", "app.config.ts", "app.config.js"],
        [],
      ),
      rules: REACT_NATIVE_RULES,
      source: "React Native documentation: security, linking, publishing",
      version: V,
    },
  {
      id: "flutter",
      title: "Flutter",
      language: "dart",
      frameworks: ["flutter"],
      priority: "P1",
      kind: "framework",
      implemented: true,
      detection: detection([], ["pubspec.yaml"]),
      rules: FLUTTER_RULES,
      source: "Flutter documentation: security, app links, Android signing",
      version: V,
    },
  {
      id: "spring-boot",
      title: "Spring Boot",
      language: "java",
      frameworks: ["spring-boot-starter-web", "spring-boot-starter-webflux"],
      priority: "P1",
      kind: "framework",
      implemented: true,
      detection: detection(["spring-boot-starter-web", "spring-boot-starter-webflux"]),
      rules: SPRING_RULES,
      source: "Spring Framework and Spring Boot documentation: Data JPA, method security, dependency injection, validation",
      version: V,
    },
  {
      id: "ktor",
      title: "Ktor",
      language: "kotlin",
      frameworks: ["ktor-server-core"],
      priority: "P1",
      kind: "framework",
      implemented: false,
      detection: detection([
        "ktor-server-core",
        "ktor-server-core-jvm",
        "ktor-server-netty",
        "ktor-server-netty-jvm",
        "ktor-server-cio",
      ]),
      rules: [],
      source: "default StackPack catalogue",
      version: V,
    },
  {
      id: "laravel",
      title: "Laravel",
      language: "php",
      frameworks: ["laravel/framework"],
      priority: "P1",
      kind: "framework",
      implemented: true,
      detection: detection(["laravel/framework"], ["artisan"]),
      rules: LARAVEL_RULES,
      source: "Laravel documentation: Eloquent mass assignment, configuration caching, CSRF middleware",
      version: V,
    },
  {
      id: "symfony",
      title: "Symfony",
      language: "php",
      frameworks: ["symfony/framework-bundle"],
      priority: "P1",
      kind: "framework",
      implemented: false,
      detection: detection(["symfony/framework-bundle"], ["bin/console"]),
      rules: [],
      source: "default StackPack catalogue",
      version: V,
    },
  {
      id: "rails",
      title: "Ruby on Rails",
      language: "ruby",
      frameworks: ["rails"],
      priority: "P1",
      kind: "framework",
      implemented: true,
      detection: detection(["rails"], ["config/application.rb"]),
      rules: RAILS_RULES,
      source: "Rails documentation: Active Record associations, strong parameters, request forgery protection",
      version: V,
    },
  {
      id: "dotnet",
      title: ".NET (ASP.NET Core)",
      language: "csharp",
      frameworks: ["Microsoft.AspNetCore.App"],
      priority: "P1",
      kind: "framework",
      implemented: true,
      detection: detection(["Microsoft.AspNetCore.App", "Microsoft.NET.Sdk.Web"]),
      rules: DOTNET_RULES,
      source: "ASP.NET Core and EF Core documentation: authorization, async guidance, efficient querying",
      version: V,
    },
  {
      id: "roadrunner",
      title: "RoadRunner",
      language: "php",
      frameworks: ["spiral/roadrunner-worker", "spiral/roadrunner-http"],
      priority: "P1",
      kind: "runtime",
      implemented: true,
      detection: detection(
        ["spiral/roadrunner-worker", "spiral/roadrunner-http", "spiral/roadrunner", "spiral/roadrunner-cli"],
        [".rr.yaml", "rr.yaml"],
      ),
      rules: ROADRUNNER_RULES,
      source: "RoadRunner documentation: worker lifecycle, HTTP workers, graceful shutdown",
      version: V,
    },
  {
      id: "frankenphp",
      title: "FrankenPHP",
      language: "php",
      frameworks: ["dunglas/frankenphp"],
      priority: "P1",
      kind: "runtime",
      implemented: true,
      detection: detection(
        ["dunglas/frankenphp", "dunglas/frankenphp-symfony"],
        ["Caddyfile.frankenphp"],
        ["(?:^|/)frankenphp-worker\\.php$"],
      ),
      rules: FRANKENPHP_RULES,
      source: "FrankenPHP documentation: worker mode, Caddy auto-HTTPS, graceful reload",
      version: V,
    },
  {
      id: "swoole",
      title: "Swoole",
      language: "php",
      frameworks: ["ext-swoole", "openswoole/core"],
      priority: "P1",
      kind: "runtime",
      implemented: true,
      detection: detection(
        ["ext-swoole", "openswoole/core", "swoole/swoole"],
        [],
        ["(?:^|/)swoole[^/]*\\.php$"],
      ),
      rules: SWOOLE_RULES,
      source: "Swoole documentation: coroutine servers, worker lifecycle, signals",
      version: V,
    },
  {
      id: "laravel-octane",
      title: "Laravel Octane",
      language: "php",
      frameworks: ["laravel/octane"],
      priority: "P1",
      kind: "framework",
      implemented: true,
      detection: detection(["laravel/octane"], ["config/octane.php"], ["(?:^|/)octane-worker\\.php$"]),
      rules: OCTANE_RULES,
      source: "Laravel Octane documentation: worker lifecycle, request isolation, state leakage",
      version: V,
    },
  {
      id: "phoenix",
      title: "Phoenix",
      language: "elixir",
      frameworks: ["phoenix"],
      priority: "P1",
      kind: "framework",
      implemented: true,
      detection: detection([], ["mix.exs"], ["(?:^|/)lib/[^/]+_web/", "(?:^|/)config/runtime\\.exs$"]),
      rules: PHOENIX_RULES,
      source: "Phoenix documentation: LiveView, Ecto and migrations",
      version: V,
    },
  {
      id: "react",
      title: "React",
      language: "typescript",
      frameworks: ["react", "react-dom"],
      priority: "P1",
      kind: "library",
      implemented: true,
      detection: detection(["react"], [], []),
      rules: REACT_RULES,
      source: "React documentation: rules of hooks, lists and keys, lazy/Suspense, accessibility",
      version: V,
    },
  {
      id: "vue",
      title: "Vue",
      language: "typescript",
      frameworks: ["vue"],
      priority: "P1",
      kind: "library",
      implemented: true,
      detection: detection(["vue"], [], []),
      rules: VUE_RULES,
      source: "Vue documentation: list rendering, raw HTML, reactivity and computed",
      version: V,
    },
  {
      id: "zod",
      title: "Zod",
      language: "typescript",
      frameworks: ["zod"],
      priority: "P1",
      kind: "library",
      implemented: true,
      detection: detection(["zod"], [], []),
      rules: ZOD_RULES,
      source: "Zod documentation: parsing, coercion, transform; drizzle-zod generated schemas",
      version: V,
    },
  {
      id: "trpc",
      title: "tRPC",
      language: "typescript",
      frameworks: ["@trpc/server", "@trpc/client"],
      priority: "P1",
      kind: "library",
      implemented: true,
      detection: detection(["@trpc/server", "@trpc/client"], [], []),
      rules: TRPC_RULES,
      source: "tRPC documentation: input validators and protected procedures",
      version: V,
    },
  {
      id: "prisma",
      title: "Prisma",
      language: "typescript",
      frameworks: ["prisma", "@prisma/client"],
      priority: "P1",
      kind: "library",
      implemented: true,
      detection: detection(["prisma", "@prisma/client"], ["schema.prisma"], []),
      rules: PRISMA_RULES,
      source: "Prisma documentation: queries, raw SQL, deleteMany",
      version: V,
    },
  {
      id: "sqlalchemy",
      title: "SQLAlchemy",
      language: "python",
      frameworks: ["SQLAlchemy", "sqlalchemy"],
      priority: "P1",
      kind: "library",
      implemented: true,
      detection: detection(["SQLAlchemy", "sqlalchemy"]),
      rules: SQLALCHEMY_RULES,
      source: "SQLAlchemy documentation: sessions, engine lifecycle, 2.0 select style",
      version: V,
    },
  {
      id: "pydantic",
      title: "Pydantic",
      language: "python",
      frameworks: ["pydantic"],
      priority: "P1",
      kind: "library",
      implemented: true,
      detection: detection(["pydantic"]),
      rules: PYDANTIC_RULES,
      source: "Pydantic documentation: model config, field validators, ORM mode",
      version: V,
    },
  {
      id: "gorm",
      title: "GORM",
      language: "go",
      frameworks: ["gorm.io/gorm"],
      priority: "P1",
      kind: "library",
      implemented: true,
      detection: detection(["gorm.io/gorm"]),
      rules: GORM_RULES,
      source: "GORM documentation: opening a connection, soft delete, migration",
      version: V,
    },
  {
      id: "sqlx",
      title: "SQLx",
      language: "rust",
      frameworks: ["sqlx"],
      priority: "P1",
      kind: "library",
      implemented: false,
      detection: detection(["sqlx"]),
      rules: [],
      source: "default StackPack catalogue",
      version: V,
    },
  {
      id: "egui",
      title: "egui / eframe",
      language: "rust",
      frameworks: ["egui", "eframe"],
      priority: "P1",
      kind: "framework",
      implemented: true,
      detection: detection(["egui", "eframe"]),
      rules: EGUI_RULES,
      source: "egui/eframe documentation and accesskit guidance: App::update, ViewportBuilder, widget labels, request_repaint",
      version: V,
    },
  {
      id: "iced",
      title: "iced",
      language: "rust",
      frameworks: ["iced"],
      priority: "P1",
      kind: "framework",
      implemented: true,
      detection: detection(["iced"]),
      rules: ICED_RULES,
      source: "iced documentation and guide: Elm architecture (update/view), Task commands, widget accessibility",
      version: V,
    },
  {
      id: "slint",
      title: "Slint",
      language: "rust",
      frameworks: ["slint"],
      priority: "P1",
      kind: "framework",
      implemented: true,
      detection: detection(["slint"], [], ["(?:^|/)[^/]+\\.slint$"]),
      rules: SLINT_RULES,
      source: "Slint documentation: licensing (GPL/commercial/royalty-free), accessibility properties, UI-thread callbacks",
      version: V,
    },
  {
      id: "dioxus",
      title: "Dioxus",
      language: "rust",
      frameworks: ["dioxus"],
      priority: "P1",
      kind: "framework",
      implemented: true,
      detection: detection(["dioxus"]),
      rules: DIOXUS_RULES,
      source: "Dioxus documentation and guide: components and rsx!, SSR/hydration, event handlers, accessibility",
      version: V,
    },
  {
      id: "leptos",
      title: "Leptos",
      language: "rust",
      frameworks: ["leptos"],
      priority: "P1",
      kind: "framework",
      implemented: true,
      detection: detection(["leptos"]),
      rules: LEPTOS_RULES,
      source: "Leptos documentation and book: server functions, view! macros, SSR and hydration, accessibility",
      version: V,
    },
  {
      id: "rust-gui",
      title: "Rust GUI",
      language: "rust",
      frameworks: ["egui", "iced", "slint", "dioxus", "leptos", "gpui", "relm4", "gtk-rs", "winit", "wgpu", "tauri"],
      priority: "P1",
      kind: "framework",
      implemented: true,
      detection: detection(["egui", "eframe", "iced", "slint", "dioxus", "leptos", "gpui", "relm4", "gtk4", "gtk", "winit", "wgpu", "tauri"]),
      rules: RUST_GUI_RULES,
      source: "winit, wgpu, gtk-rs and platform guidance: event-loop threading, IME input, HiDPI sizing, unsafe/FFI, packaging",
      version: V,
    },
  {
      id: "gpui",
      title: "GPUI",
      language: "rust",
      frameworks: ["gpui"],
      priority: "P1",
      kind: "framework",
      implemented: false,
      detection: detection(["gpui"]),
      rules: [],
      source: "default StackPack catalogue",
      version: V,
    },
  {
      id: "relm4",
      title: "relm4 / gtk-rs",
      language: "rust",
      frameworks: ["relm4", "gtk4"],
      priority: "P1",
      kind: "framework",
      implemented: false,
      detection: detection(["relm4", "gtk4"]),
      rules: [],
      source: "default StackPack catalogue",
      version: V,
    },
  {
      id: "winit",
      title: "winit / wgpu",
      language: "rust",
      frameworks: ["winit", "wgpu"],
      priority: "P1",
      kind: "framework",
      implemented: false,
      detection: detection(["winit", "wgpu"]),
      rules: [],
      source: "default StackPack catalogue",
      version: V,
    },
  {
      id: "node",
      title: "Node.js runtime",
      language: "typescript",
      frameworks: ["node"],
      priority: "P0",
      kind: "runtime",
      implemented: false,
      detection: detection(["@types/node"]),
      rules: [],
      source: "PuppetMaster ProjectProfile stack list",
      version: V,
    },
  {
      id: "bun",
      title: "Bun runtime",
      language: "typescript",
      frameworks: ["bun"],
      priority: "P0",
      kind: "runtime",
      implemented: true,
      detection: detection(["bun-types", "@types/bun"], ["bunfig.toml"], []),
      rules: BUN_RULES,
      source: "Bun documentation: environment variables and Bun.build",
      version: V,
    },
  {
      id: "docker",
      title: "Docker",
      language: "any",
      frameworks: ["docker"],
      priority: "P0",
      kind: "runtime",
      implemented: false,
      detection: detection([], ["Dockerfile", "docker-compose.yml", "docker-compose.yaml", "compose.yml", "compose.yaml"]),
      rules: [],
      source: "devops domain owns these files",
      version: V,
    },
  {
      id: "traefik",
      title: "Traefik",
      language: "any",
      frameworks: ["traefik"],
      priority: "P0",
      kind: "runtime",
      implemented: false,
      detection: detection([], ["traefik.yml", "traefik.yaml", "traefik.toml"]),
      rules: [],
      source: "PuppetMaster ProjectProfile stack list",
      version: V,
    },
  {
      id: "ansible",
      title: "Ansible",
      language: "any",
      frameworks: ["ansible"],
      priority: "P0",
      kind: "runtime",
      implemented: false,
      detection: detection([], [], ["(?:^|/)ansible/", "(?:^|/)playbook[^/]*\\.ya?ml$"]),
      rules: [],
      source: "PuppetMaster ProjectProfile stack list",
      version: V,
    },
  {
      id: "vite",
      title: "Vite",
      language: "typescript",
      frameworks: ["vite"],
      priority: "P1",
      kind: "runtime",
      implemented: true,
      detection: detection(["vite"], ["vite.config.ts", "vite.config.js", "vite.config.mjs", "vite.config.mts", "vite.config.cjs"], []),
      rules: VITE_RULES,
      source: "Vite documentation: env variables and define",
      version: V,
    },
]


/** Ids of packs that ship a module. */
export function implementedStackIds(): string[] {
  return STACK_CATALOG.filter((entry) => entry.implemented).map((entry) => entry.id).sort()
}

/** Catalogue entry by id. */
export function stackCatalogEntry(id: string): StackCatalogEntry | undefined {
  return STACK_CATALOG.find((entry) => entry.id === id)
}

/**
 * Registry rules the stack packs own, for `CORE_RULES`. Only implemented packs
 * contribute; a local P2 pack registers its own rules at load time.
 */
export const STACK_RULES: readonly StackRegistryRule[] = STACK_CATALOG.filter(
  (entry) => entry.implemented,
).flatMap((entry) =>
  entry.rules.map((entryRule) => ({
    language: entryRule.language,
    id: stackRuleId(entry.id, entryRule.id),
    version: entryRule.version,
    scope: entryRule.scope,
    detector: entryRule.detector,
    autofixable: false,
  })),
)
