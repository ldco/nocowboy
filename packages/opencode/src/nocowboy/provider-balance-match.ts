type ProviderLike = {
  id: string
  key?: string
  name?: string
  options?: { baseURL?: string; baseUrl?: string }
}

type DescriptorLike = {
  id: string
  match(providerID: string, modelID: string): boolean
}

export type BalanceProviderMatch = {
  providerID: string
  apiKey: string
  name: string
  baseURL?: string
}

/** Provider ids are compared case-insensitively everywhere (matches the lowercased `match()` predicates). */
export function sameProvider(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase()
}

function toMatch(provider: ProviderLike, apiKey: string): BalanceProviderMatch {
  return {
    providerID: provider.id,
    apiKey,
    name: provider.name ?? provider.id,
    baseURL: provider.options?.baseURL ?? provider.options?.baseUrl,
  }
}

export function directBalanceProvider(
  providers: ReadonlyArray<ProviderLike>,
  descriptor: DescriptorLike,
  currentPID: string,
  currentModelID: string,
): BalanceProviderMatch | null {
  if (!descriptor.match(currentPID, currentModelID) || !sameProvider(descriptor.id, currentPID)) return null
  const provider = providers.find((item) => sameProvider(item.id, currentPID) && Boolean(item.key))
  return provider?.key ? toMatch(provider, provider.key) : null
}

export function modelBalanceProvider(
  providers: ReadonlyArray<ProviderLike>,
  descriptor: DescriptorLike,
): BalanceProviderMatch | null {
  const descriptorID = descriptor.id.toLowerCase()
  const provider = providers.find(
    (item) => (item.id + (item.name ?? "")).toLowerCase().includes(descriptorID) && Boolean(item.key),
  )
  return provider?.key ? toMatch(provider, provider.key) : null
}
