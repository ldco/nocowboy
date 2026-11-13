/**
 * On-demand StackPack registry.
 *
 * Only detected stacks are loaded. Each pack module is imported through a
 * loader the first time its id is requested, then memoized; a repository that
 * is not Next.js never pays for the Next.js pack. P2 local packs are appended
 * from `.nocowboy/audit/stacks/<id>/` by the same registry, so extending the
 * audit does not touch core code.
 *
 * Registration is gated exactly like the language packs: a loader whose id has
 * no conformance suite is refused at construction, and loading runs the suite
 * and throws with every issue. A pack without detection, fixtures, corpus or
 * prompt never registers.
 */

import { STACK_CATALOG, stackCatalogEntry, type StackCatalogEntry } from "./catalog"
import {
  defaultStackConformanceRegistry,
  MissingStackConformanceError,
  runStackConformance,
  STACK_CONFORMANCE_SUITE,
  StackPackConformanceError,
  type StackConformanceRegistry,
} from "./conformance"
import { detectStacks, type StackDetectionInput } from "./detect"
import { discoverLocalStackPacks, type LocalStackDiscovery } from "./local"
import type { DetectedStack, StackDetectionResult, StackPack, StackPackLoader } from "./types"

export class StackPackRegistry {
  private readonly loaders = new Map<string, StackPackLoader>()
  private readonly pending = new Map<string, Promise<StackPack>>()
  private readonly loadCounts = new Map<string, number>()
  private readonly conformance: StackConformanceRegistry
  private readonly local: LocalStackDiscovery

  constructor(
    loaders: readonly StackPackLoader[] = defaultStackPackLoaders(),
    conformance: StackConformanceRegistry = defaultStackConformanceRegistry(),
    local: LocalStackDiscovery = { ids: [], loaders: [], entries: [], errors: [] },
  ) {
    this.conformance = conformance
    this.local = local
    for (const loader of loaders) {
      const id = loader.id.trim().toLowerCase()
      if (!id) throw new Error("stack pack loader requires a non-empty id")
      if (this.loaders.has(id)) throw new Error(`duplicate stack pack loader: ${id}`)
      if (!conformance.has(id)) throw new MissingStackConformanceError(id)
      this.loaders.set(id, { id, load: loader.load })
    }
  }

  /** Catalogue the registry detects from: shipped packs plus local P2 rows. */
  catalog(): readonly StackCatalogEntry[] {
    return [...STACK_CATALOG, ...this.local.entries]
  }

  /** P2 packs that were found but could not be compiled. */
  discoveryErrors(): readonly { id: string; message: string }[] {
    return this.local.errors
  }

  /** Pack ids with a loader, sorted. */
  ids(): string[] {
    return [...this.loaders.keys()].sort()
  }

  has(id: string): boolean {
    return this.loaders.has(id.trim().toLowerCase())
  }

  /** Actual module loads for a pack; cache hits do not increment. */
  loadCount(id: string): number {
    return this.loadCounts.get(id.trim().toLowerCase()) ?? 0
  }

  /** Packs whose module has been imported, sorted. */
  loadedIds(): string[] {
    return [...this.pending.keys()].sort()
  }

  /** Load one pack, or `undefined` when no pack covers the id. */
  async load(id: string): Promise<StackPack | undefined> {
    const normalized = id.trim().toLowerCase()
    const loader = this.loaders.get(normalized)
    if (!loader) return undefined
    const cached = this.pending.get(normalized)
    if (cached) return cached
    this.loadCounts.set(normalized, (this.loadCounts.get(normalized) ?? 0) + 1)
    const promise = loader.load().then((pack) => {
      if (pack.id.trim().toLowerCase() !== normalized) {
        throw new Error(`stack pack loader for ${normalized} returned pack ${pack.id}`)
      }
      const descriptor: StackCatalogEntry | undefined = stackCatalogEntry(normalized)
      const suite = this.conformance.get(normalized)
      if (!suite) throw new MissingStackConformanceError(normalized)
      const issues = runStackConformance(descriptor ? { pack, descriptor } : { pack })
      if (issues.length > 0) throw new StackPackConformanceError(normalized, issues)
      return pack
    })
    this.pending.set(normalized, promise)
    return promise
  }

  /** Load exactly the detected stacks; absent packs are never touched. */
  async loadDetected(detected: readonly DetectedStack[] | readonly string[]): Promise<StackPack[]> {
    const ids = [
      ...new Set(
        detected
          .map((entry) => (typeof entry === "string" ? entry : entry.id).trim().toLowerCase())
          .filter((entry) => entry),
      ),
    ].sort()
    const packs: StackPack[] = []
    for (const id of ids) {
      const pack = await this.load(id)
      if (pack) packs.push(pack)
    }
    return packs
  }

  /** Detect and load in one call; the detection result carries the coverage. */
  async loadProject(
    input: StackDetectionInput,
  ): Promise<{ detection: StackDetectionResult; packs: StackPack[] }> {
    const detection = detectStacks(input)
    const packs = await this.loadDetected(detection.stacks)
    return { detection, packs }
  }
}

/** Loaders for the packs that ship today. Dynamic imports keep them lazy. */
export function defaultStackPackLoaders(): StackPackLoader[] {
  return [
    { id: "actix", load: async () => (await import("./packs/actix")).ACTIX_PACK },
    { id: "astro", load: async () => (await import("./packs/astro")).ASTRO_PACK },
    { id: "axum", load: async () => (await import("./packs/axum")).AXUM_PACK },
    { id: "bun", load: async () => (await import("./packs/bun")).BUN_PACK },
    { id: "capacitor", load: async () => (await import("./packs/capacitor")).CAPACITOR_PACK },
    { id: "dioxus", load: async () => (await import("./packs/dioxus")).DIOXUS_PACK },
    { id: "dotnet", load: async () => (await import("./packs/dotnet")).DOTNET_PACK },
    { id: "drizzle", load: async () => (await import("./packs/drizzle")).DRIZZLE_PACK },
    { id: "echo", load: async () => (await import("./packs/echo")).ECHO_PACK },
    { id: "egui", load: async () => (await import("./packs/egui")).EGUI_PACK },
    { id: "express", load: async () => (await import("./packs/express")).EXPRESS_PACK },
    { id: "fastapi", load: async () => (await import("./packs/fastapi")).FASTAPI_PACK },
    { id: "fastify", load: async () => (await import("./packs/fastify")).FASTIFY_PACK },
    { id: "fiber", load: async () => (await import("./packs/fiber")).FIBER_PACK },
    { id: "flutter", load: async () => (await import("./packs/flutter")).FLUTTER_PACK },
    { id: "frankenphp", load: async () => (await import("./packs/php-runtime")).FRANKENPHP_PACK },
    { id: "gin", load: async () => (await import("./packs/gin")).GIN_PACK },
    { id: "go-net-http", load: async () => (await import("./packs/go-net-http")).GO_NET_HTTP_PACK },
    { id: "gorm", load: async () => (await import("./packs/gorm")).GORM_PACK },
    { id: "hono", load: async () => (await import("./packs/hono")).HONO_PACK },
    { id: "iced", load: async () => (await import("./packs/iced")).ICED_PACK },
    { id: "koa", load: async () => (await import("./packs/koa")).KOA_PACK },
    { id: "laravel", load: async () => (await import("./packs/laravel")).LARAVEL_PACK },
    { id: "laravel-octane", load: async () => (await import("./packs/php-runtime")).LARAVEL_OCTANE_PACK },
    { id: "leptos", load: async () => (await import("./packs/leptos")).LEPTOS_PACK },
    { id: "nest", load: async () => (await import("./packs/nest")).NEST_PACK },
    { id: "nextjs", load: async () => (await import("./packs/nextjs")).NEXTJS_PACK },
    { id: "nuxt", load: async () => (await import("./packs/nuxt")).NUXT_PACK },
    { id: "phoenix", load: async () => (await import("./packs/phoenix")).PHOENIX_PACK },
    { id: "prisma", load: async () => (await import("./packs/prisma")).PRISMA_PACK },
    { id: "pydantic", load: async () => (await import("./packs/pydantic")).PYDANTIC_PACK },
    { id: "rails", load: async () => (await import("./packs/rails")).RAILS_PACK },
    { id: "react", load: async () => (await import("./packs/react")).REACT_PACK },
    { id: "react-native", load: async () => (await import("./packs/react-native")).REACT_NATIVE_PACK },
    { id: "remix", load: async () => (await import("./packs/remix")).REMIX_PACK },
    { id: "roadrunner", load: async () => (await import("./packs/php-runtime")).ROADRUNNER_PACK },
    { id: "rust-gui", load: async () => (await import("./packs/rust-gui")).RUST_GUI_PACK },
    { id: "slint", load: async () => (await import("./packs/slint")).SLINT_PACK },
    { id: "solid", load: async () => (await import("./packs/solid")).SOLID_PACK },
    { id: "spring-boot", load: async () => (await import("./packs/spring")).SPRING_PACK },
    { id: "sqlalchemy", load: async () => (await import("./packs/sqlalchemy")).SQLALCHEMY_PACK },
    { id: "sveltekit", load: async () => (await import("./packs/sveltekit")).SVELTEKIT_PACK },
    { id: "swoole", load: async () => (await import("./packs/php-runtime")).SWOOLE_PACK },
    { id: "tauri", load: async () => (await import("./packs/tauri")).TAURI_PACK },
    { id: "trpc", load: async () => (await import("./packs/trpc")).TRPC_PACK },
    { id: "vite", load: async () => (await import("./packs/vite")).VITE_PACK },
    { id: "vue", load: async () => (await import("./packs/vue")).VUE_PACK },
    { id: "zod", load: async () => (await import("./packs/zod")).ZOD_PACK },
  ]
}

export interface CreateStackPackRegistryOptions {
  /** Repository root; local P2 packs are discovered under it. */
  root?: string
  /** Extra loaders appended after the shipped ones (tests, embeddings). */
  loaders?: readonly StackPackLoader[]
}

/**
 * Registry with the shipped packs plus any P2 local packs under
 * `<root>/.nocowboy/audit/stacks/`. A local pack's conformance suite is the
 * shared suite; it is registered for the discovered id, so the pack must pass
 * the same detection/rules/corpus/prompt gate as a core pack.
 */
export function createStackPackRegistry(options: CreateStackPackRegistryOptions = {}): StackPackRegistry {
  const conformance = defaultStackConformanceRegistry()
  const local = options.root
    ? discoverLocalStackPacks(options.root)
    : { ids: [], loaders: [], entries: [], errors: [] }
  for (const id of local.ids) {
    conformance.register(id, STACK_CONFORMANCE_SUITE)
  }
  return new StackPackRegistry(
    [...defaultStackPackLoaders(), ...local.loaders, ...(options.loaders ?? [])],
    conformance,
    local,
  )
}
