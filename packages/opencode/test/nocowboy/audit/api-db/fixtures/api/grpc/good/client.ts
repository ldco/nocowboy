declare class UserServiceClient {
  constructor(target: string, credentials: unknown)
  getUser(input: { id: string }, options?: Record<string, unknown>): unknown
}

const client = new UserServiceClient("localhost:50051", {})

export function getUser(id: string) {
  return client.getUser({ id }, { deadline: Date.now() + 2_000, maxRetries: 2 });
}
