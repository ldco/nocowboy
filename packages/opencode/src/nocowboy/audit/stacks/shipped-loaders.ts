/**
 * Shipped StackPack loaders.
 *
 * Dynamic imports keep each pack module lazy: a repository that does not use a
 * stack never pays for loading its pack.
 */

import type { StackPackLoader } from "./types"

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
