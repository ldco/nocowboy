// Loading one provider SDK: a bundled package when this tree ships it, an npm
// install (or a local `file://` entrypoint) otherwise.

import { pathToFileURL } from "url"
import type { Provider as SDK } from "ai"
import { Npm } from "@nocowboy/core/npm"
import { BUNDLED_PROVIDERS } from "../bundled"
import { log } from "../helpers"
import type { Model } from "../info"
import type { State } from "../init/context"

/** Resolve the SDK factory for `model`, caching it in `s.sdk` under `key`. */
export async function loadSdk(model: Model, options: Record<string, any>, s: State, key: string): Promise<SDK> {
  const bundledLoader = BUNDLED_PROVIDERS[model.api.npm]
  if (bundledLoader) {
    log.info("using bundled provider", {
      providerID: model.providerID,
      pkg: model.api.npm,
    })
    const factory = await bundledLoader()
    const loaded = factory({
      name: model.providerID,
      ...options,
    })
    s.sdk.set(key, loaded)
    return loaded as SDK
  }

  let installedPath: string
  if (!model.api.npm.startsWith("file://")) {
    const item = await Npm.add(model.api.npm)
    if (!item.entrypoint) throw new Error(`Package ${model.api.npm} has no import entrypoint`)
    installedPath = item.entrypoint
  } else {
    log.info("loading local provider", { pkg: model.api.npm })
    installedPath = model.api.npm
  }

  // `installedPath` is a local entry path or an existing `file://` URL. Normalize
  // only path inputs so Node on Windows accepts the dynamic import.
  const importSpec = installedPath.startsWith("file://") ? installedPath : pathToFileURL(installedPath).href
  const mod = await import(importSpec)

  const fn = mod[Object.keys(mod).find((key) => key.startsWith("create"))!]
  const loaded = fn({
    name: model.providerID,
    ...options,
  })
  s.sdk.set(key, loaded)
  return loaded as SDK
}
