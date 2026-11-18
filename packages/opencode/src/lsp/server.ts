// LSP server definitions, one module per language family.
//
// The public surface is the namespace import `LSPServer.X` used by config and
// the client: every definition is re-exported here so call sites do not change.

export type { Handle, Info } from "./server/shared"
export { Deno, Typescript } from "./server/typescript"
export { Vue, Svelte, Astro } from "./server/web-frameworks"
export { ESLint, Oxlint } from "./server/eslint-oxlint"
export { Biome } from "./server/biome"
export { Gopls, RustAnalyzer } from "./server/go-rust"
export { Rubocop, Ty, Pyright } from "./server/python-ruby"
export { ElixirLS, Zls } from "./server/elixir-zig"
export { CSharp, Razor, FSharp } from "./server/dotnet"
export { SourceKit, Clangd } from "./server/apple-clang"
export { JDTLS } from "./server/jvm-jdtls"
export { KotlinLS } from "./server/jvm-kotlin"
export { YamlLS } from "./server/yaml"
export { LuaLS, PHPIntelephense } from "./server/lua-php"
export { Prisma, Dart, Ocaml, BashLS } from "./server/prisma-dart-ocaml-bash"
export { TerraformLS, Gleam, Clojure, Nixd } from "./server/terraform-gleam-clojure-nix"
export { TexLab, DockerfileLS } from "./server/tex-docker"
export { Tinymist, HLS, JuliaLS } from "./server/tinymist-hls-julia"
