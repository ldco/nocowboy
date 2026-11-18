// The provider service. This file is the public surface: callers import the
// namespace and use `Provider.Model`, `Provider.Service`, `Provider.layer`.
// The work lives in sibling modules —
//   ./info        provider and model shapes
//   ./errors      typed failures
//   ./catalog     the models.dev projection
//   ./suggest     "did you mean" model ids
//   ./helpers     merge/sort/parse, SSE wrapper
//   ./bundled     bundled SDK loaders
//   ./types       loader contracts
//   ./custom      built-in custom loaders, one module per family
//   ./sdk         SDK resolution (options, fetch, load)
//   ./init        the per-instance catalog build
//   ./service     API methods read from the instance state
//   ./select      small-model and default-model selection
//   ./layer       composition

export * as Provider from "./provider"

export { Model, Info, ListResult, ConfigProvidersResult } from "./info"
export { ModelNotFoundError, InitError, type Error } from "./errors"
export type { Interface } from "./interface"
export { Service } from "./service-def"
export { fromModelsDevProvider } from "./catalog"
export { toPublicInfo, defaultModelIDs, sort, parseModel } from "./helpers"
export { layer, defaultLayer } from "./layer"
