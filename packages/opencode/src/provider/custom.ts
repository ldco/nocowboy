// The built-in custom loaders, split by provider family. Each family module
// returns the same `Record<string, CustomLoader>` shape, so the merge point
// stays flat and a family can be edited without touching the others.

import type { CustomDep, CustomLoader } from "./types"
import { coreLoaders } from "./custom/core"
import { azureLoaders } from "./custom/azure"
import { bedrockLoaders } from "./custom/bedrock"
import { googleLoaders } from "./custom/google"
import { gitlabLoaders } from "./custom/gitlab"
import { cloudflareLoaders } from "./custom/cloudflare"

export function custom(dep: CustomDep): Record<string, CustomLoader> {
  return {
    ...coreLoaders(dep),
    ...azureLoaders(dep),
    ...bedrockLoaders(dep),
    ...googleLoaders(dep),
    ...gitlabLoaders(dep),
    ...cloudflareLoaders(dep),
  }
}
